import { scheduleEventArchive } from "./eventArchive";
import { alignEventOccurrence } from "./timeclock";
import { calendarEntryTaken, eventOccurrences } from "./lib/timeclockReads";
import { ConvexError, v } from "convex/values";
import { action, env, internalMutation, internalQuery, internalAction, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { activeSeason, audit, viewer, isCoachOrTravelLead } from "./lib/access";
import { hashId, serviceToken } from "./lib/calendarAuth";
import { chicagoDate, chicagoMidnight } from "./lib/calendarDates";
import { timeclockTransitionLocked } from "./lib/timeclockTransition";
import { eventLocation } from "./lib/transportation";
import { notifyEventScheduleChange, notifyFormsReset, notifyScheduleAudience, resetFormStudentIds } from "./lib/notificationTriggers";
import { volunteerEventChanged } from "./lib/volunteerNotices";
import { chicagoDateKey, chicagoParts } from "./lib/reminderSchedule";
import { outsideCalendarYears } from "./lib/calendarNormalize";
import { zonedWallTimeToUtc } from "../shared/chicago-time";

const calendarBase = "https://www.googleapis.com/calendar/v3/calendars/";
const mediaMarker = "Media Support Requested";
export const MEDIA_MARKER = mediaMarker;
const writeScope = "https://www.googleapis.com/auth/calendar.events";
const productionCloudUrl = "https://amicable-eel-413.convex.cloud";
const choice = v.union(v.object({ kind: v.literal("create") }), v.object({ kind: v.literal("link"), eventId: v.string() }));
const observedArgs = { eventId: v.string(), title: v.string(), location: v.string(), start: v.optional(v.number()), end: v.optional(v.number()), allDay: v.boolean(), allDayStartDate: v.optional(v.string()), allDayEndDate: v.optional(v.string()), recurring: v.boolean(), cancelled: v.boolean(), etag: v.optional(v.string()), providerUpdatedAt: v.optional(v.number()), authoritativeGone: v.optional(v.boolean()), expectedRevision: v.optional(v.number()), description: v.string(),
  /** Series reconcile (eventSeriesCalendar.linkInstances) sends one representative notice per series per sync itself. */
  suppressNotice: v.optional(v.boolean()),
  /**
   * Main Team Calendar sync paths (calendar.ts refresh, reconcileOne/reconcileLinked): a series meeting's notice is not sent
   * here; its before-state is returned so the action sends one notice per series per sync (sendDeferredSeriesNotices).
   */
  deferSeriesNotice: v.optional(v.boolean()) };
const deferredNotice = v.object({ seriesId: v.id("eventSeries"), eventId: v.id("events"), key: v.string(), name: v.string(), destination: v.string(), startsAt: v.number(), endsAt: v.number(), cancelled: v.boolean(), foundAt: v.optional(v.number()) });
export type DeferredSeriesNotice = typeof deferredNotice.type;

/**
 * At most ONE schedule notice per series per sync. A Google "all events" edit (e.g. a new location) or several single-meeting
 * cancellations would otherwise notify every audience member once per meeting. `befores` are the changed meetings as they
 * were before the sync; the representative is the first upcoming one (earliest occurrence key; the earliest changed meeting
 * if none is upcoming) and its own change decides the notice (cancelled, restored or changed). Other changed meetings are
 * already saved and visible in the app, with permission coverage reset by applyObserved.
 */
export async function notifySeriesRepresentative(ctx: MutationCtx, befores: Doc<"events">[]) {
  if (!befores.length) return;
  const told = representative(befores);
  await notifyEventScheduleChange(ctx, told, await restoredAmong(ctx, befores.filter(before => before !== told)));
}
/** The other meetings one notice covers that were canceled before, as saved now: their Parents may have to sign again. */
async function restoredAmong(ctx: MutationCtx, befores: Doc<"events">[]) {
  return (await Promise.all(befores.filter(before => before.cancelled).map(before => ctx.db.get(before._id)))).filter(event => event !== null);
}
function representative(befores: Doc<"events">[]) {
  const now = Date.now();
  const ordered = [...befores].sort((a, b) => (a.seriesOccurrenceKey ?? "").localeCompare(b.seriesOccurrenceKey ?? "") || a.startsAt - b.startsAt);
  return ordered.find(row => row.endsAt >= now) ?? ordered[0];
}

type Schedule = Pick<Doc<"events">, "startsAt" | "endsAt" | "destination" | "cancelled">;
/** Whether notifyEventScheduleChange has something to say about the difference. */
const scheduleDiffers = (a: Schedule, b: Schedule) => (a.cancelled ?? false) !== (b.cancelled ?? false) || a.startsAt !== b.startsAt || a.endsAt !== b.endsAt || a.destination !== b.destination;

const GOOGLE_NOTICE_GAP_MS = 60 * 60_000;
const MAX_HELD_CHANGES = 200;
/** `ms`, or 6 AM Central when `ms` is at night (10 PM to 6 AM). */
function outsideNight(ms: number) {
  const { hour } = chicagoParts(ms);
  return hour >= 6 && hour < 22 ? ms : zonedWallTimeToUtc(chicagoDateKey(ms, hour >= 22 ? 1 : 0), "06:00");
}

/** A meeting that starts before its notice would go out is told at once, at most this often per key in 24 hours. */
const MAX_SOON_NOTICES = 3, SOON_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Tells people about changes found on Team Calendar, which is checked every 15 minutes: at most one notice an hour per `key`
 * (the series, or the event without one) and none at night. Until then the changes wait in googleNotices, and one notice then
 * gives the final details. If the schedule is the same again, only Parents whose form those changes reset are told, or nobody.
 * A meeting still ahead that starts before the notice would go out is told at once (MAX_SOON_NOTICES); the others stay held.
 * Volunteers don't wait: their time slots move here, and their pushes already wait for the 5 PM summary.
 * `found`: the changed meetings as they were before this check; none when a scheduled sendHeldNotice looks again.
 * `foundAt`: when the check first changed one of them, so a form asked for since then was reset by an untold change.
 */
async function noticeGoogleChanges(ctx: MutationCtx, key: string, found: Doc<"events">[], foundAt = Date.now()) {
  if (found.length) {
    const before = representative(found), after = await ctx.db.get(before._id);
    if (after) await volunteerEventChanged(ctx, before, after);
  }
  const now = Date.now();
  const row = await ctx.db.query("googleNotices").withIndex("by_key", q => q.eq("key", key)).unique();
  const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
  const held = row?.held ?? [], known = new Set(held.map(item => item.eventId));
  // Each untold meeting. studentIds: set when its schedule is the same again but these students' forms must be signed again.
  const changes: { before: Doc<"events">; after: Doc<"events">; since: number; studentIds?: Id<"students">[] }[] = [];
  for (const { eventId, destination, startsAt, endsAt, cancelled, since } of [...held, ...found.filter(item => !known.has(item._id)).map(item => ({ ...item, eventId: item._id, since: foundAt }))]) {
    const after = await ctx.db.get(eventId);
    if (!after || after.archived || after.endsAt < now || after.seasonId !== season?._id) continue;
    const before = { ...after, destination, startsAt, endsAt, cancelled };
    if (scheduleDiffers(before, after)) { changes.push({ before, after, since }); continue; }
    // A change of the title alone is never told.
    const studentIds = known.has(eventId) && !after.cancelled ? await resetFormStudentIds(ctx, after, since, true) : [];
    if (studentIds.length) changes.push({ before, after, since, studentIds });
  }
  const soonAt = (row?.soonAt ?? []).filter(at => at > now - SOON_WINDOW_MS);
  const nextAt = row?.lastSentAt === undefined ? now : row.lastSentAt + GOOGLE_NOTICE_GAP_MS;
  if (!changes.length) {
    if (row && now >= nextAt && !soonAt.length) await ctx.db.delete(row._id);
    else if (row && (held.length || soonAt.length !== (row.soonAt ?? []).length)) await ctx.db.patch(row._id, { held: [], dueAt: undefined, soonAt });
    return;
  }
  const wakeAt = async (at: number) => { await ctx.scheduler.runAt(at, internal.eventCalendar.sendHeldNotice, { key }); };
  /** Saves the row with `waiting` held until `dueAt`. */
  const save = async (waiting: typeof changes, dueAt: number, sent: Pick<Doc<"googleNotices">, "lastSentAt" | "soonAt">) => {
    const next = waiting.sort((a, b) => a.after.startsAt - b.after.startsAt).slice(0, MAX_HELD_CHANGES)
      .map(({ before, since }) => ({ eventId: before._id, destination: before.destination, startsAt: before.startsAt, endsAt: before.endsAt, cancelled: before.cancelled ?? false, since }));
    const fields = { ...sent, held: next, dueAt: next.length ? dueAt : undefined };
    if (row) await ctx.db.patch(row._id, fields); else await ctx.db.insert("googleNotices", { key, ...fields });
    if (next.length && row?.dueAt !== dueAt) await wakeAt(dueAt);
  };
  const differing = changes.filter(change => !change.studentIds);
  // Held changes keep their time, even when another meeting was told at once meanwhile.
  const dueAt = outsideNight(Math.max(now, row?.dueAt ?? nextAt));
  if (dueAt > now) {
    const soon = soonAt.length < MAX_SOON_NOTICES ? differing.filter(({ before, after }) => [before, after].some(at => at.startsAt >= now && at.startsAt < dueAt)) : [];
    if (!soon.length) return await save(changes, dueAt, { lastSentAt: row?.lastSentAt, soonAt });
    const told = first(soon);
    await save(changes.filter(change => known.has(change.after._id) && change !== told), dueAt, { lastSentAt: now, soonAt: [...soonAt, now] });
    // Looks again to delete the row, once the hour and the 24 hours are over.
    await wakeAt(now + GOOGLE_NOTICE_GAP_MS);
    await wakeAt(now + SOON_WINDOW_MS);
    return await notifyScheduleAudience(ctx, told.before, told.after, await restoredAmong(ctx, changes.filter(change => change !== told && !known.has(change.after._id)).map(change => change.before)));
  }
  // Reset forms wait for the next notice when this one is about a schedule.
  await save(differing.length ? changes.filter(change => change.studentIds) : [], outsideNight(now + GOOGLE_NOTICE_GAP_MS), { lastSentAt: now, soonAt });
  await wakeAt(now + GOOGLE_NOTICE_GAP_MS);
  if (!differing.length) return await notifyFormsReset(ctx, changes.map(change => ({ event: change.after, studentIds: change.studentIds ?? [] })));
  const told = first(differing);
  await notifyScheduleAudience(ctx, told.before, told.after, await restoredAmong(ctx, differing.filter(change => change !== told).map(change => change.before)));
}
/** The change a series notice is about (see representative). */
function first<T extends { before: Doc<"events"> }>(changes: T[]): T {
  const before = representative(changes.map(change => change.before));
  return changes.find(change => change.before === before)!;
}

/** Sends a held Team Calendar notice that is due, and deletes a row that is no longer needed (see noticeGoogleChanges). */
export const sendHeldNotice = internalMutation({ args: { key: v.string() }, returns: v.null(), handler: async (ctx, args) => {
  await noticeGoogleChanges(ctx, args.key, []);
  return null;
} });

/** Collects deferred series notices across one sync (an action) and sends them once per series at the end. */
export function seriesNoticeCollector() {
  const items: DeferredSeriesNotice[] = [];
  return {
    add(result: DeferredSeriesNotice | null) { if (result && items.length < 2000) items.push(result); },
    async flush(ctx: ActionCtx) {
      if (!items.length) return;
      const batch = items.splice(0, items.length);
      try { await ctx.runMutation(internal.eventCalendar.sendDeferredSeriesNotices, { items: batch }); } catch (error) {
        // A failed notice must not fail the Calendar sync; the changes themselves are already saved.
        console.error("Series schedule notices could not be sent.", error instanceof Error ? error.message : "unknown error");
      }
    },
  };
}
export type SeriesNoticeCollector = ReturnType<typeof seriesNoticeCollector>;

const GOOGLE_TIMEOUT_MS = 20_000;
/** Every Team Calendar request goes through here so a hung Google response ends in the caller's failure handling instead of waiting for the action to die. */
export function googleFetch(input: string | URL, init: RequestInit = {}) {
  const controller = new AbortController();
  // Not cleared on completion: the abort must also cut off a body that stalls after the headers arrive; it does nothing once the request is done.
  setTimeout(() => controller.abort(), GOOGLE_TIMEOUT_MS);
  return fetch(input, { ...init, signal: controller.signal });
}
export function configured() { return !!(env.TIMECLOCK_CALENDAR_ID && env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL && env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY); }
export function writeEnabled() { return configured() && env.CONVEX_CLOUD_URL === productionCloudUrl && env.STUDENT_STATUS_CALENDAR_WRITE_ENABLED === "true"; }
/** Google Calendar event, master and instance ids (base32hex, or "<master>_<start>" instances) — nothing else reaches a URL. */
export function validCalendarEventId(id: string) { return /^[A-Za-z0-9_]{1,1024}$/.test(id); }
export function eventUrl(eventId?: string) {
  if (eventId !== undefined && !validCalendarEventId(eventId)) throw new Error("Invalid Team Calendar event id.");
  return `${calendarBase}${encodeURIComponent(env.TIMECLOCK_CALENDAR_ID!)}/events${eventId !== undefined ? `/${encodeURIComponent(eventId)}` : ""}`;
}
export async function token(write: boolean) { return serviceToken(env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL!, env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY!, write ? writeScope : undefined); }
export function calendarError(status: number) {
  if (status === 401 || status === 403) return "Venom Status can't edit Team Calendar. Ask the Calendar owner to give Venom Status editor access, then try again.";
  if (status === 404) return "The selected Calendar entry no longer exists. Choose another entry or try again.";
  if (status === 412) return "This entry changed in Team Calendar. Reload Calendar details, then try again.";
  return `Team Calendar could not be updated (error ${status}). Try again in a few minutes. If it keeps happening, contact a Coach.`;
}
function stripMarker(description: string) {
  const separator = description.includes("\r\n") ? "\r\n" : "\n";
  return description.split(/\r?\n/).filter(line => line !== mediaMarker).join(separator);
}
export function withMediaMarker(description: string, requested: boolean) {
  const other = stripMarker(description);
  const separator = description.includes("\r\n") ? "\r\n" : "\n";
  return requested ? other ? `${other}${other.endsWith(separator) ? "" : separator}${mediaMarker}` : mediaMarker : other;
}
function dateTime(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const field = value as { dateTime?: unknown };
  if (typeof field.dateTime !== "string") return null;
  const parsed = Date.parse(field.dateTime);
  return Number.isFinite(parsed) ? parsed : null;
}
function dateOnly(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const date = (value as { date?: unknown }).date;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T12:00:00Z`)) ? date : null;
}
export function googleDetails(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Calendar returned an invalid event.");
  const item = raw as Record<string, unknown>;
  const startDate = dateOnly(item.start), endDate = dateOnly(item.end);
  const start = dateTime(item.start) ?? (startDate ? chicagoMidnight(startDate) : null), end = dateTime(item.end) ?? (endDate ? chicagoMidnight(endDate) : null);
  return { id: typeof item.id === "string" ? item.id : "", title: typeof item.summary === "string" ? item.summary : "Untitled event", location: typeof item.location === "string" ? item.location : "", startsAt: start, endsAt: end, startDate, endDate, recurring: typeof item.recurringEventId === "string" || !!item.recurrence, parentSeries: Array.isArray(item.recurrence) && typeof item.recurringEventId !== "string", allDay: !!startDate && !!endDate, cancelled: item.status === "cancelled", etag: typeof item.etag === "string" ? item.etag : undefined, updatedAt: typeof item.updated === "string" && Number.isFinite(Date.parse(item.updated)) ? Date.parse(item.updated) : undefined, description: typeof item.description === "string" ? item.description : "" };
}
function overlap(a: number, b: number, c: number, d: number) { return a < d && c < b; }
function safeDeadlines(event: Doc<"events">, startsAt: number) {
  return {
    ...(event.signupClosesAt !== undefined && event.signupClosesAt > startsAt ? { signupClosesAt: startsAt } : {}),
    ...(event.roomDeadline !== undefined && event.roomDeadline > startsAt ? { roomDeadline: startsAt } : {}),
  };
}
function requireStaff(actor: Doc<"appUsers">) { if (!isCoachOrTravelLead(actor)) throw new ConvexError("Only a Coach or Travel Lead can manage Calendar events."); }
export async function boundCalendar(ctx: { runQuery: (reference: typeof internal.eventCalendar.sourceBound, args: { calendarIdHash: string }) => Promise<boolean> }) {
  return configured() && await ctx.runQuery(internal.eventCalendar.sourceBound, { calendarIdHash: await hashId(env.TIMECLOCK_CALENDAR_ID!) });
}
async function activeEvent(ctx: MutationCtx, eventId: Id<"events">) {
  return await activeEventFor(ctx, await viewer(ctx), eventId);
}
/** `pastTablet`: also a past meeting started on VenomTime, for a Coach (updateEventDetailsFor then takes only a new title). */
async function activeEventFor(ctx: MutationCtx, actor: Doc<"appUsers">, eventId: Id<"events">, pastTablet = false) {
  requireStaff(actor);
  const event = await ctx.db.get(eventId), season = await activeSeason(ctx);
  if (!event || event.seasonId !== season._id || event.archived && !(pastTablet && event.importedFrom === "tablet" && actor.role === "coach")) throw new ConvexError("This event is no longer active. It may have moved to Past events. Reload to see current events.");
  return { actor, event };
}
/**
 * A series meeting is edited under the series' rules (same as eventSeries.editOccurrence): a mandatory Whole Team or
 * subteam series is Coach-only, so a Travel Lead can't change or cancel its meetings through the single-event path.
 */
async function requireSeriesOccurrenceEditor(ctx: MutationCtx, actor: Doc<"appUsers">, seriesId: Id<"eventSeries">) {
  const series = await ctx.db.get(seriesId);
  if (!series) throw new ConvexError("This series is no longer available. Reload to see the latest.");
  if (series.template.mandatory && (series.template.audienceKind === "everyone" || series.template.audienceKind === "subteams") && actor.role !== "coach") throw new ConvexError("Only a Coach can change a required series for the whole team or a subteam.");
}
/**
 * Who may change, connect or retry one event's Calendar details: a Coach always; a Travel Lead only for events that aren't
 * Coach-only. Coach-only single events are the ones only a Coach can create: Travel Team or Whole Team assignment, or required
 * for the whole team or a subteam. Series meetings follow the series' rules (requireSeriesOccurrenceEditor).
 */
async function requireEventEditor(ctx: MutationCtx, actor: Doc<"appUsers">, event: Doc<"events">) {
  if (event.seriesId) return await requireSeriesOccurrenceEditor(ctx, actor, event.seriesId);
  if (actor.role === "coach") return;
  const groupRequired = event.audienceKind !== undefined && event.mandatory === true && (event.audienceKind === "everyone" || event.audienceKind === "subteams");
  if (event.assignmentScope === "travelTeam" || event.assignmentScope === "wholeTeam" || groupRequired) throw new ConvexError("Only a Coach can change a Travel Team, Whole Team or required group event.");
}
export async function invalidatePermissionCoverage(ctx: MutationCtx, event: Doc<"events">, actorId: Id<"appUsers">) {
  const rows = await ctx.db.query("permissionCoverage").withIndex("by_seasonId_and_eventId", q => q.eq("seasonId", event.seasonId).eq("eventId", event._id)).take(501);
  if (rows.length > 500) throw new ConvexError("This event has too many permission forms to update its schedule here. Contact a Coach.");
  const now = Date.now();
  for (const row of rows) {
    if (row.state === "required" && row.signatureRequestedAt !== undefined) continue;
    await ctx.db.patch(row._id, { state: "required", revision: row.revision + 1, updatedAt: now, updatedBy: actorId, signatureRequestedAt: now, resetNoticeDue: true, reason: "The event's title, place, schedule or cancellation changed, so this permission form needs a new signature.", correctionField: undefined, sealedSnapshotFormat: undefined, sealedSnapshotHash: undefined, synthetic: undefined, source: undefined });
  }
}

export const candidates = action({
  args: { startsAt: v.number(), endsAt: v.number() },
  returns: v.object({ items: v.array(v.object({ id: v.string(), title: v.string(), location: v.string(), startsAt: v.number(), endsAt: v.number(), recurring: v.boolean(), allDay: v.boolean() })), error: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    await ctx.runQuery(internal.eventCalendar.authorize, {});
    if (!Number.isFinite(args.startsAt) || !Number.isFinite(args.endsAt) || args.endsAt <= args.startsAt || args.endsAt - args.startsAt > 31 * 86_400_000) throw new ConvexError("Choose an end after the start, no more than 31 days apart.");
    if (!configured()) return { items: [], error: "Team Calendar isn't set up. Contact a Coach." };
    if (!await boundCalendar(ctx)) return { items: [], error: "Team Calendar settings changed or haven't been checked yet. Try again after the next Calendar update, or contact a Coach." };
    try {
      const url = new URL(eventUrl());
      url.searchParams.set("singleEvents", "true"); url.searchParams.set("showDeleted", "false"); url.searchParams.set("timeMin", new Date(args.startsAt).toISOString()); url.searchParams.set("timeMax", new Date(args.endsAt).toISOString()); url.searchParams.set("maxResults", "100");
      const auth = `Bearer ${await token(false)}`;
      const matches: ReturnType<typeof googleDetails>[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 5; page++) {
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const response = await googleFetch(url, { headers: { authorization: auth } });
        if (!response.ok) return { items: [], error: calendarError(response.status) };
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("items" in body) || !Array.isArray(body.items)) return { items: [], error: "Team Calendar sent entries that couldn't be read. Try again." };
        matches.push(...body.items.map(googleDetails));
        pageToken = "nextPageToken" in body && typeof body.nextPageToken === "string" ? body.nextPageToken : undefined;
        if (!pageToken) break;
      }
      if (pageToken) return { items: [], error: "Too many Calendar events overlap this window. Narrow the dates to see all choices." };
      return { items: matches.filter(item => !!item.id && !item.cancelled && !item.parentSeries && item.startsAt !== null && item.endsAt !== null && overlap(args.startsAt, args.endsAt, item.startsAt, item.endsAt)).map(item => ({ id: item.id, title: item.title, location: item.location, startsAt: item.startsAt!, endsAt: item.endsAt!, recurring: item.recurring, allDay: item.allDay })), error: null };
    } catch { return { items: [], error: "Team Calendar could not be read. Try again." }; }
  },
});

export const authorize = internalQuery({ args: {}, returns: v.null(), handler: async ctx => { requireStaff(await viewer(ctx)); return null; } });
export const sourceBound = internalQuery({ args: { calendarIdHash: v.string() }, returns: v.boolean(), handler: async (ctx, args) => {
  const row = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
  return !!row && row.calendarIdHash === args.calendarIdHash;
} });

export const status = query({
  args: { eventId: v.id("events") },
  returns: v.object({ state: v.union(v.literal("unlinked"), v.literal("pending"), v.literal("synced"), v.literal("failed"), v.literal("conflict"), v.literal("disabled")), error: v.union(v.string(), v.null()), calendarEventId: v.union(v.string(), v.null()), mediaSupportRequested: v.boolean(), cancelled: v.boolean(), allDay: v.boolean(), recurring: v.boolean(), revision: v.number(), canReselect: v.boolean(),
    /** False for a meeting started on VenomTime: `connect` refuses it, so the screen offers no Team Calendar choice. */
    canConnect: v.boolean() }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireStaff(actor);
    const event = await ctx.db.get(args.eventId), season = await activeSeason(ctx);
    if (!event || event.seasonId !== season._id) throw new ConvexError("This event is no longer in the current season. Reload to see current events.");
    const disabled = !!event.calendarChoice && !writeEnabled();
    const state: "unlinked" | "pending" | "synced" | "failed" | "conflict" | "disabled" = !event.calendarChoice ? "unlinked" : disabled ? "disabled" : event.calendarSyncState ?? "pending";
    return { state, error: disabled ? "Calendar updates are turned off in this copy of Venom Status, so changes here won't reach Team Calendar." : event.calendarSyncError ?? null, calendarEventId: event.calendarEventId ?? null, mediaSupportRequested: event.mediaSupportRequested ?? false, cancelled: event.cancelled ?? false, allDay: !!event.calendarAllDayStartDate, recurring: event.calendarRecurring ?? false, revision: event.calendarRevision ?? 0, canReselect: event.calendarChoice === "link" && event.calendarSyncState === "failed" && !!event.calendarLinkReplaceable && !event.calendarEtag, canConnect: event.importedFrom !== "tablet" };
  },
});

const SYNC_PROBLEMS_SHOWN = 10;
const SYNC_REASON_LENGTH = 200;
const syncProblem = v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number(), state: v.union(v.literal("failed"), v.literal("conflict")), reason: v.union(v.string(), v.null()) });

/**
 * Coach and Travel Lead Home alert: upcoming (not ended, not archived) current-season events whose Team Calendar update
 * failed or conflicts, soonest start first, so someone opens the event's Team Calendar controls to retry or reload. Event
 * name, start and the stored plain-language reason only. Same staff-only rule as `status`, so Mentors never see sync state.
 * Mirrors `status`: while Calendar writes are turned off every entry reads "disabled", not failed, so nothing is listed.
 * `asOf` is the browser's clock (queries can't read it).
 *
 * Each state is read in start order (by_seasonId_and_calendarSyncState_and_archived_and_startsAt) with the "still linked and
 * not over" filter applied before take, so each state's first SYNC_PROBLEMS_SHOWN + 1 rows are its soonest qualifying ones:
 * the overall soonest SYNC_PROBLEMS_SHOWN are among them, and `more` is exact. The scan covers only that season's
 * non-archived failed/conflict rows (an event is archived once it ends), and the result is bounded by take.
 */
export const syncProblems = query({
  args: { asOf: v.number() },
  returns: v.object({ items: v.array(syncProblem), more: v.boolean() }),
  handler: async (ctx, args) => {
    requireStaff(await viewer(ctx));
    if (!Number.isFinite(args.asOf)) throw new ConvexError("Reload the page, then try again.");
    if (!writeEnabled()) return { items: [], more: false };
    const season = await activeSeason(ctx);
    const rows: Doc<"events">[] = [];
    for (const state of ["failed", "conflict"] as const) {
      rows.push(...await ctx.db.query("events").withIndex("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("calendarSyncState", state).eq("archived", false))
        .filter(q => q.and(q.gt(q.field("endsAt"), args.asOf), q.neq(q.field("calendarChoice"), undefined)))
        .take(SYNC_PROBLEMS_SHOWN + 1));
    }
    rows.sort((a, b) => a.startsAt - b.startsAt);
    return {
      items: rows.slice(0, SYNC_PROBLEMS_SHOWN).map(event => ({ eventId: event._id, name: event.name, startsAt: event.startsAt, state: event.calendarSyncState === "conflict" ? "conflict" as const : "failed" as const, reason: event.calendarSyncError?.slice(0, SYNC_REASON_LENGTH) ?? null })),
      more: rows.length > SYNC_PROBLEMS_SHOWN,
    };
  },
});

/** Neither copied to Team Calendar nor joined to an entry there: that would let Google's details change a meeting people clocked in to. */
const TABLET_NOT_ON_CALENDAR = "This meeting was started on VenomTime, so it can't be added to Team Calendar or connected to an entry there. Nothing was changed. Reload the page.";

export const connect = mutation({
  args: { eventId: v.id("events"), calendarChoice: choice }, returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, event } = await activeEvent(ctx, args.eventId);
    await requireEventEditor(ctx, actor, event);
    if (event.importedFrom === "tablet") throw new ConvexError(TABLET_NOT_ON_CALENDAR);
    if (args.calendarChoice.kind === "link" && !validCalendarEventId(args.calendarChoice.eventId)) throw new ConvexError("Choose a Team Calendar event from the list, then try again.");
    const replacing = event.calendarChoice === "link" && event.calendarSyncState === "failed" && !!event.calendarLinkReplaceable && !event.calendarEtag;
    if (event.calendarChoice && !replacing) throw new ConvexError("This event is already connected to Team Calendar. Reload to see it.");
    if (replacing) {
      const oldClaim = await ctx.db.query("eventCalendarClaims").withIndex("by_eventId", q => q.eq("eventId", event._id)).unique();
      if (oldClaim) await ctx.db.delete(oldClaim._id);
    }
    if (args.calendarChoice.kind === "link" && (!args.calendarChoice.eventId || args.calendarChoice.eventId.length > 512)) throw new ConvexError("Choose a Calendar entry from the list, then try again.");
    if (args.calendarChoice.kind === "link") {
      const selectedId = args.calendarChoice.eventId;
      if (await calendarEntryTaken(ctx, selectedId, event._id)) throw new ConvexError("This Calendar entry is already connected to another event. Choose a different entry.");
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: args.calendarChoice.eventId, eventId: event._id });
    }
    const revision = (event.calendarRevision ?? 0) + 1;
    await ctx.db.patch(event._id, { calendarChoice: args.calendarChoice.kind, calendarEventId: args.calendarChoice.kind === "link" ? args.calendarChoice.eventId : undefined, calendarSyncState: "pending", calendarSyncError: undefined, calendarLinkReplaceable: undefined, calendarRevision: revision, calendarActorId: actor._id });
    await alignEventOccurrence(ctx, event._id);
    await ctx.scheduler.runAfter(0, internal.eventCalendar.push, { eventId: event._id, revision });
    await audit(ctx, actor, "events", event._id, "connectCalendar", null, args.calendarChoice);
    return null;
  },
});

/** Shown when another person saved this event after the editor opened it (matched by the edit form, keep the wording). */
export const EVENT_CHANGED_MESSAGE = "This event changed since you opened it. Someone else saved a change. Reload to see the latest, then try again.";

export const updateArgs = { eventId: v.id("events"), expectedRevision: v.optional(v.number()), name: v.optional(v.string()), destination: v.optional(v.string()), startsAt: v.optional(v.number()), endsAt: v.optional(v.number()), mediaSupportRequested: v.optional(v.boolean()), cancelled: v.optional(v.boolean()) };
export type UpdateEventDetailsArgs = { eventId: Id<"events">; expectedRevision?: number; name?: string; destination?: string; startsAt?: number; endsAt?: number; mediaSupportRequested?: boolean; cancelled?: boolean };

export const update = mutation({
  args: updateArgs, returns: v.null(),
  handler: (ctx, args) => updateEventDetails(ctx, args),
});

/**
 * The single-event edit path (also "this meeting only" for a series occurrence, see eventSeries.editOccurrence).
 * A series occurrence may change its title, place or schedule without a Calendar link, and any material change marks it
 * `seriesDetached` so later series edits keep its override.
 */
export async function updateEventDetails(ctx: MutationCtx, args: UpdateEventDetailsArgs): Promise<null> {
  return await updateEventDetailsFor(ctx, await viewer(ctx), args);
}

/** The single-event edit (and cancel) as this actor: the signed-in viewer, or an assistant key's Coach. */
export async function updateEventDetailsFor(ctx: MutationCtx, actor: Doc<"appUsers">, args: UpdateEventDetailsArgs): Promise<null> {
  {
    const { event } = await activeEventFor(ctx, actor, args.eventId, true);
    await requireEventEditor(ctx, actor, event);
    // Optimistic concurrency: the edit form sends the revision it opened with, so two staff editing at once can't silently
    // overwrite each other. A Team Calendar event always needs it; any other event is checked whenever the client sends it
    // (the app's edit forms always do). calendarRevision is bumped on every edit below, on Team Calendar or not.
    if ((event.calendarChoice || args.expectedRevision !== undefined) && args.expectedRevision !== (event.calendarRevision ?? 0)) throw new ConvexError(EVENT_CHANGED_MESSAGE);
    const name = args.name?.trim() ?? event.name, destination = args.destination?.trim() ?? event.destination;
    const startsAt = args.startsAt ?? event.startsAt, endsAt = args.endsAt ?? event.endsAt;
    if (!name || name.length > 250 || destination.length > 500 || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) throw new ConvexError("Enter a title up to 250 characters, a place up to 500, and an end time after the start.");
    if (event.onsite && destination !== event.destination && destination !== eventLocation(event)) throw new ConvexError("This event is on site at the DSHS STEM Center, so its location stays On site. Change the title or schedule instead.");
    // Anyone at the tablet typed this title and families read it, so a Coach can still replace it once the meeting is over.
    if (event.archived && (destination !== event.destination || startsAt !== event.startsAt || endsAt !== event.endsAt || (args.cancelled ?? event.cancelled ?? false) !== (event.cancelled ?? false) || (args.mediaSupportRequested ?? event.mediaSupportRequested ?? false) !== (event.mediaSupportRequested ?? false))) throw new ConvexError("This meeting is over, so only its title can be changed. Nothing was changed.");
    // An event not on Team Calendar ("Don't add to Team Calendar") is edited here only: saved, noticed, and no Calendar push.
    if (event.calendarChoice === "link" && !event.calendarEtag && (args.name !== undefined || args.destination !== undefined || args.startsAt !== undefined || args.endsAt !== undefined)) throw new ConvexError("Wait for the Team Calendar connection to finish before changing the title, place or schedule.");
    const material = name !== event.name || destination !== event.destination || startsAt !== event.startsAt || endsAt !== event.endsAt || (args.cancelled ?? event.cancelled ?? false) !== (event.cancelled ?? false);
    if (material) await invalidatePermissionCoverage(ctx, event, actor._id);
    const revision = (event.calendarRevision ?? 0) + 1;
    await ctx.db.patch(event._id, { name, destination, startsAt, endsAt, ...safeDeadlines(event, startsAt), mediaSupportRequested: args.mediaSupportRequested ?? event.mediaSupportRequested ?? false, cancelled: args.cancelled ?? event.cancelled ?? false, ...(event.seriesId && material ? { seriesDetached: true } : {}), calendarRevision: revision, ...(event.calendarChoice ? { calendarSyncState: "pending" as const, calendarSyncError: undefined, calendarActorId: actor._id } : {}) });
    if (endsAt !== event.endsAt) await scheduleEventArchive(ctx, event._id);
    await alignEventOccurrence(ctx, event._id);
    if (args.cancelled && !event.cancelled) await ctx.runMutation(internal.eventEnrollment.stopCancelledEnrollment, { eventId: event._id });
    await notifyEventScheduleChange(ctx, event);
    if (event.calendarChoice) await ctx.scheduler.runAfter(0, internal.eventCalendar.push, { eventId: event._id, revision });
    await audit(ctx, actor, "events", event._id, "updateCalendarDetails", { name: event.name, destination: event.destination, startsAt: event.startsAt, endsAt: event.endsAt, mediaSupportRequested: event.mediaSupportRequested, cancelled: event.cancelled }, { name, destination, startsAt, endsAt, mediaSupportRequested: args.mediaSupportRequested ?? event.mediaSupportRequested, cancelled: args.cancelled ?? event.cancelled });
    return null;
  }
}

export const retry = mutation({ args: { eventId: v.id("events") }, returns: v.null(), handler: async (ctx, args) => {
  const { actor, event } = await activeEvent(ctx, args.eventId);
  if (!event.calendarChoice) throw new ConvexError("Connect this event to Team Calendar first.");
  // Retried under the same editor rules as update (Coach-only events and required group series are Coach-only).
  await requireEventEditor(ctx, actor, event);
  const revision = (event.calendarRevision ?? 0) + 1;
  await ctx.db.patch(event._id, { calendarRevision: revision, calendarSyncState: "pending", calendarSyncError: undefined, calendarActorId: actor._id, calendarReconcileOnRetry: event.calendarSyncState === "conflict" });
  await ctx.scheduler.runAfter(0, internal.eventCalendar.push, { eventId: event._id, revision });
  return null;
} });

export const pushSnapshot = internalQuery({ args: { eventId: v.id("events"), revision: v.number() }, returns: v.union(v.null(), v.object({ eventId: v.id("events"), choice: v.union(v.literal("create"), v.literal("link")), calendarEventId: v.union(v.string(), v.null()), etag: v.union(v.string(), v.null()), name: v.string(), destination: v.string(), startsAt: v.number(), endsAt: v.number(), media: v.boolean(), cancelled: v.boolean(), reconcile: v.boolean(), revision: v.number() })), handler: async (ctx, args) => {
  const event = await ctx.db.get(args.eventId);
  if (!event?.calendarChoice || event.calendarRevision !== args.revision || event.calendarSyncState !== "pending" || event.archived) return null;
  const season = await activeSeason(ctx);
  if (event.seasonId !== season._id || await timeclockTransitionLocked(ctx, season._id)) return null;
  return { eventId: event._id, choice: event.calendarChoice, calendarEventId: event.calendarEventId ?? null, etag: event.calendarEtag ?? null, name: event.name, destination: event.destination, startsAt: event.startsAt, endsAt: event.endsAt, media: event.mediaSupportRequested ?? false, cancelled: event.cancelled ?? false, reconcile: event.calendarReconcileOnRetry ?? false, revision: args.revision };
} });

export const finishPush = internalMutation({ args: { eventId: v.id("events"), revision: v.number(), calendarEventId: v.optional(v.string()), etag: v.optional(v.string()), providerUpdatedAt: v.optional(v.number()), error: v.optional(v.string()), conflict: v.optional(v.boolean()), replaceable: v.optional(v.boolean()), observed: v.optional(v.object({ title: v.string(), location: v.string(), startsAt: v.number(), endsAt: v.number(), cancelled: v.boolean(), media: v.boolean(), startDate: v.optional(v.string()), endDate: v.optional(v.string()), recurring: v.boolean() })) }, returns: v.null(), handler: async (ctx, args) => {
  const event = await ctx.db.get(args.eventId);
  if (!event || event.calendarRevision !== args.revision) return null;
  if (args.error) await ctx.db.patch(event._id, { calendarSyncState: args.conflict ? "conflict" : "failed", calendarSyncError: args.error, calendarLinkReplaceable: args.replaceable ?? false });
  else {
    const observed = args.observed;
    // On-site events keep their school location even if the linked Calendar entry lists another place.
    const observedLocation = observed && !event.onsite ? observed.location : event.destination;
    if (observed && (observed.title !== event.name || observedLocation !== event.destination || observed.startsAt !== event.startsAt || observed.endsAt !== event.endsAt || observed.cancelled !== (event.cancelled ?? false))) await invalidatePermissionCoverage(ctx, event, event.calendarActorId!);
    if (args.calendarEventId) {
      const claim = await ctx.db.query("eventCalendarClaims").withIndex("by_calendarEventId", q => q.eq("calendarEventId", args.calendarEventId!)).unique();
      if (claim && claim.eventId !== event._id) throw new ConvexError("This Calendar entry is already connected to another event. Choose a different entry.");
      if (!claim) await ctx.db.insert("eventCalendarClaims", { calendarEventId: args.calendarEventId, eventId: event._id });
    }
    await ctx.db.patch(event._id, { calendarEventId: args.calendarEventId ?? event.calendarEventId, calendarEtag: args.etag, calendarProviderUpdatedAt: args.providerUpdatedAt ?? event.calendarProviderUpdatedAt, calendarSyncState: "synced", calendarSyncError: undefined, calendarLinkReplaceable: undefined, calendarReconcileOnRetry: undefined, calendarRevision: args.revision + (observed ? 1 : 0), ...(observed ? { name: observed.title, destination: observedLocation, startsAt: observed.startsAt, endsAt: observed.endsAt, ...safeDeadlines(event, observed.startsAt), cancelled: observed.cancelled, mediaSupportRequested: observed.media, calendarAllDayStartDate: observed.startDate, calendarAllDayEndDate: observed.endDate, calendarRecurring: observed.recurring } : {}) });
    if (observed && observed.endsAt !== event.endsAt) await scheduleEventArchive(ctx, event._id);
    await alignEventOccurrence(ctx, event._id, { from: "google" });
    if (observed?.cancelled && !event.cancelled) await ctx.runMutation(internal.eventEnrollment.stopCancelledEnrollment, { eventId: event._id });
    if (observed) await notifyEventScheduleChange(ctx, event);
  }
  return null;
} });

/**
 * pushSnapshot returns null both when a newer push owns the event (correct no-op) and when this push can't run for the event
 * itself. In the second case nothing else would ever settle it, so the event is marked failed here, with a plain-language reason
 * and the usual Retry. Failed (not a delayed re-run) is the safe exit: an archived or past-season event never becomes
 * pushable again, and a season change can last a long time, so a person retries once it finishes. Only the matching revision
 * that is still pending changes state; a newer push or an already settled state is left alone.
 */
export const settleSkippedPush = internalMutation({ args: { eventId: v.id("events"), revision: v.number() }, returns: v.null(), handler: async (ctx, args) => {
  const event = await ctx.db.get(args.eventId);
  if (!event?.calendarChoice || event.calendarRevision !== args.revision || event.calendarSyncState !== "pending") return null;
  let error: string | null = null;
  if (event.archived) error = "This event has ended and moved to Past events, so its Team Calendar entry wasn't updated. Reload to see current events.";
  else {
    const season = await activeSeason(ctx);
    if (event.seasonId !== season._id) error = "This event belongs to a past season, so its Team Calendar entry wasn't updated. Reload to see this season's events.";
    else if (await timeclockTransitionLocked(ctx, season._id)) error = "A season change is in progress, so this event's Team Calendar update didn't go through. Try again after the season change finishes.";
  }
  if (error) await ctx.db.patch(event._id, { calendarSyncState: "failed", calendarSyncError: error, calendarLinkReplaceable: false });
  return null;
} });

export const push = internalAction({ args: { eventId: v.id("events"), revision: v.number() }, returns: v.null(), handler: async (ctx, args) => {
  const snapshot = await ctx.runQuery(internal.eventCalendar.pushSnapshot, args);
  if (!snapshot) { await ctx.runMutation(internal.eventCalendar.settleSkippedPush, args); return null; }
  const fail = async (error: string, conflict = false, replaceable = false) => ctx.runMutation(internal.eventCalendar.finishPush, { ...args, error, conflict, replaceable });
  if (!writeEnabled()) { await fail("Calendar updates are turned off in this copy of Venom Status, so changes here won't reach Team Calendar."); return null; }
  if (!await boundCalendar(ctx)) { await fail("Team Calendar settings changed or haven't been checked yet. Try again after the next Calendar update, or contact a Coach.", true); return null; }
  try {
    const auth = `Bearer ${await token(true)}`;
    if (snapshot.reconcile && snapshot.calendarEventId) {
      const response = await googleFetch(eventUrl(snapshot.calendarEventId), { headers: { authorization: auth } });
      if (!response.ok) { await fail(calendarError(response.status), false, response.status === 404); return null; }
      const detail = googleDetails(await response.json());
      if (detail.parentSeries || (!detail.cancelled && (detail.startsAt === null || detail.endsAt === null))) { await fail("This Calendar entry has a schedule Venom Status can't use. Fix it in Team Calendar, then try again.", true); return null; }
      await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: detail.id, etag: detail.etag, providerUpdatedAt: detail.updatedAt, observed: { title: detail.cancelled ? snapshot.name : detail.title, location: detail.cancelled ? snapshot.destination : detail.location, startsAt: detail.startsAt ?? snapshot.startsAt, endsAt: detail.endsAt ?? snapshot.endsAt, cancelled: detail.cancelled, media: detail.cancelled ? snapshot.media : detail.description.split(/\r?\n/).some(line => line.trim() === mediaMarker), startDate: detail.startDate ?? undefined, endDate: detail.endDate ?? undefined, recurring: detail.recurring } });
      return null;
    }
    if (snapshot.choice === "link" && !snapshot.etag) {
      const response = await googleFetch(eventUrl(snapshot.calendarEventId!), { headers: { authorization: auth } });
      if (!response.ok) { await fail(calendarError(response.status), false, response.status === 404); return null; }
      const detail = googleDetails(await response.json());
      if (detail.parentSeries || detail.cancelled || detail.startsAt === null || detail.endsAt === null) { await fail("Choose one active, dated Calendar entry. A whole repeating series can't be connected.", false, true); return null; }
      if (!overlap(snapshot.startsAt, snapshot.endsAt, detail.startsAt, detail.endsAt)) { await fail("The Calendar event no longer overlaps this event. Select a different Calendar event.", false, true); return null; }
      const description = withMediaMarker(detail.description, snapshot.media);
      let etag = detail.etag;
      let updatedAt = detail.updatedAt;
      if (description !== detail.description || snapshot.cancelled) {
        // Never write without the entry's etag: an empty if-match would overwrite a concurrent Calendar edit.
        if (!detail.etag) { await fail("Team Calendar didn't return the latest copy of this entry. Try again."); return null; }
        const patched = await googleFetch(eventUrl(detail.id), { method: "PATCH", headers: { authorization: auth, "content-type": "application/json", "if-match": detail.etag }, body: JSON.stringify(snapshot.cancelled ? { status: "cancelled" } : { description }) });
        if (!patched.ok) { await fail(calendarError(patched.status), patched.status === 412); return null; }
        const patchedDetail = googleDetails(await patched.json());
        etag = patchedDetail.etag;
        updatedAt = patchedDetail.updatedAt;
      }
      await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: detail.id, etag, providerUpdatedAt: updatedAt, observed: { title: detail.title, location: detail.location, startsAt: detail.startsAt, endsAt: detail.endsAt, cancelled: snapshot.cancelled, media: snapshot.cancelled ? detail.description.split(/\r?\n/).some(line => line.trim() === mediaMarker) : snapshot.media, startDate: detail.startDate ?? undefined, endDate: detail.endDate ?? undefined, recurring: detail.recurring } });
      return null;
    }
    if (snapshot.choice === "create" && !snapshot.calendarEventId) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot.eventId));
      const id = "ss" + Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 40);
      const response = await googleFetch(eventUrl(), { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ id, summary: snapshot.name, location: snapshot.destination, start: { dateTime: new Date(snapshot.startsAt).toISOString() }, end: { dateTime: new Date(snapshot.endsAt).toISOString() }, description: snapshot.media ? mediaMarker : "", extendedProperties: { private: { studentStatusEventId: snapshot.eventId } } }) });
      if (response.status === 409) {
        const existingResponse = await googleFetch(eventUrl(id), { headers: { authorization: auth } });
        if (!existingResponse.ok) { await fail(calendarError(existingResponse.status)); return null; }
        const existingRaw: unknown = await existingResponse.json();
        const props = existingRaw && typeof existingRaw === "object" && "extendedProperties" in existingRaw ? existingRaw.extendedProperties as { private?: { studentStatusEventId?: string } } : undefined;
        if (props?.private?.studentStatusEventId !== snapshot.eventId) { await fail("This Calendar entry is connected to a different event. Choose another entry or contact a Coach.", true); return null; }
        const existing = googleDetails(existingRaw);
        if (!existing.etag) { await fail("Team Calendar didn't return the latest copy of this entry. Try again.", true); return null; }
        if (existing.cancelled && !snapshot.cancelled) { await fail("This entry was canceled in Team Calendar. Reload Calendar details before editing.", true); return null; }
        if (existing.cancelled && snapshot.cancelled) { await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: id, etag: existing.etag, providerUpdatedAt: existing.updatedAt }); return null; }
        // The entry may have been inserted by a newer revision's push that ran while this one waited. Writing this snapshot now
        // would put older details over newer ones, so stop unless this revision is still the one to push (the newer push, or
        // its retry, owns the entry). The If-Match etag below still guards writes that land after this check.
        if (!await ctx.runQuery(internal.eventCalendar.pushSnapshot, args)) { await ctx.runMutation(internal.eventCalendar.settleSkippedPush, args); return null; }
        const patched = await googleFetch(eventUrl(id), { method: "PATCH", headers: { authorization: auth, "content-type": "application/json", "if-match": existing.etag }, body: JSON.stringify(snapshot.cancelled ? { status: "cancelled" } : { summary: snapshot.name, location: snapshot.destination, start: { dateTime: new Date(snapshot.startsAt).toISOString() }, end: { dateTime: new Date(snapshot.endsAt).toISOString() }, description: withMediaMarker(existing.description, snapshot.media) }) });
        if (!patched.ok) { await fail(calendarError(patched.status), patched.status === 412); return null; }
        const latest = googleDetails(await patched.json());
        await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: id, etag: latest.etag, providerUpdatedAt: latest.updatedAt });
        return null;
      }
      if (!response.ok) { await fail(calendarError(response.status)); return null; }
      let detail = googleDetails(await response.json());
      if (snapshot.cancelled) {
        if (!detail.etag) { await fail("Team Calendar didn't return the latest copy of this entry. Try again."); return null; }
        const patched = await googleFetch(eventUrl(detail.id), { method: "PATCH", headers: { authorization: auth, "content-type": "application/json", "if-match": detail.etag }, body: JSON.stringify({ status: "cancelled" }) });
        if (!patched.ok) { await fail(calendarError(patched.status), patched.status === 412); return null; }
        detail = googleDetails(await patched.json());
      }
      await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: detail.id, etag: detail.etag, providerUpdatedAt: detail.updatedAt });
      return null;
    }
    const get = await googleFetch(eventUrl(snapshot.calendarEventId!), { headers: { authorization: auth } });
    if (!get.ok) { await fail(calendarError(get.status)); return null; }
    const raw: unknown = await get.json(), current = googleDetails(raw);
    if (current.parentSeries || !current.etag) { await fail("A whole repeating series can't be edited here. Edit it in Team Calendar.", true); return null; }
    if (snapshot.etag && current.etag !== snapshot.etag) { await fail(calendarError(412), true); return null; }
    if (current.cancelled && !snapshot.cancelled) { await fail("This entry was canceled in Team Calendar. Reload Calendar details before editing.", true); return null; }
    if (current.cancelled && snapshot.cancelled) { await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: snapshot.calendarEventId!, etag: current.etag, providerUpdatedAt: current.updatedAt }); return null; }
    let start: { date: string } | { dateTime: string } = { dateTime: new Date(snapshot.startsAt).toISOString() };
    let end: { date: string } | { dateTime: string } = { dateTime: new Date(snapshot.endsAt).toISOString() };
    if (current.allDay) {
      const startDate = chicagoDate(snapshot.startsAt), endDate = chicagoDate(snapshot.endsAt);
      if (chicagoMidnight(startDate) !== snapshot.startsAt || chicagoMidnight(endDate) !== snapshot.endsAt || endDate <= startDate) { await fail("All-day event dates must remain Chicago midnight boundaries.", true); return null; }
      start = { date: startDate }; end = { date: endDate };
    }
    const body = snapshot.cancelled ? { status: "cancelled" } : { summary: snapshot.name, location: snapshot.destination, start, end, description: withMediaMarker(current.description, snapshot.media) };
    const patched = await googleFetch(eventUrl(snapshot.calendarEventId!), { method: "PATCH", headers: { authorization: auth, "content-type": "application/json", "if-match": current.etag }, body: JSON.stringify(body) });
    if (!patched.ok) { await fail(calendarError(patched.status), patched.status === 412); return null; }
    const detail = googleDetails(await patched.json());
    await ctx.runMutation(internal.eventCalendar.finishPush, { ...args, calendarEventId: snapshot.calendarEventId!, etag: detail.etag, providerUpdatedAt: detail.updatedAt });
  } catch { await fail("Team Calendar couldn't be updated. Check your connection and try again."); }
  return null;
} });

export const linkOwner = internalQuery({ args: { calendarEventId: v.string() }, returns: v.union(v.id("events"), v.null()), handler: async (ctx, args) => (await ctx.db.query("events").withIndex("by_calendarEventId", q => q.eq("calendarEventId", args.calendarEventId)).first())?._id ?? null });

/**
 * Claimed Calendar ids of the active season's synced events (archived ones too). A full refresh reconciles only
 * these, so its work stays one season's size; earlier seasons' linked events are deliberately left alone (the
 * incremental sync still applies Google changes to them).
 */
export const linkedPage = internalQuery({ args: { cursor: v.union(v.string(), v.null()) }, returns: v.object({ ids: v.array(v.string()), cursor: v.union(v.string(), v.null()), done: v.boolean() }), handler: async (ctx, args) => {
  const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
  if (!season) return { ids: [], cursor: null, done: true };
  const page = await ctx.db.query("events").withIndex("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("calendarSyncState", "synced")).paginate({ cursor: args.cursor, numItems: 50 });
  const ids: string[] = [];
  for (const event of page.page) {
    for (const claim of await ctx.db.query("eventCalendarClaims").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(5)) ids.push(claim.calendarEventId);
  }
  return { ids, cursor: page.continueCursor, done: page.isDone };
} });

export const observationRevision = internalQuery({ args: { calendarEventId: v.string() }, returns: v.union(v.number(), v.null()), handler: async (ctx, args) => {
  const claim = await ctx.db.query("eventCalendarClaims").withIndex("by_calendarEventId", q => q.eq("calendarEventId", args.calendarEventId)).unique();
  const event = claim ? await ctx.db.get(claim.eventId) : null;
  return event?.calendarSyncState === "synced" ? event.calendarRevision ?? 0 : null;
} });

/** A sparse cancellation has no timestamp; read the current event before applying it. */
export async function reconcileOneNow(ctx: ActionCtx, calendarEventId: string, notices?: SeriesNoticeCollector): Promise<null> {
  const own = notices ? null : seriesNoticeCollector();
  try { await reconcileOne_(ctx, calendarEventId, notices ?? own!); } finally { if (own) await own.flush(ctx); }
  return null;
}
async function reconcileOne_(ctx: ActionCtx, calendarEventId: string, notices: SeriesNoticeCollector): Promise<null> {
  if (!await boundCalendar(ctx)) return null;
  const expectedRevision = await ctx.runQuery(internal.eventCalendar.observationRevision, { calendarEventId });
  if (expectedRevision === null) return null;
  const response = await googleFetch(eventUrl(calendarEventId), { headers: { authorization: `Bearer ${await token(false)}` } });
  if (response.status === 404) {
    notices.add(await ctx.runMutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: calendarEventId, title: "", location: "", allDay: false, recurring: false, cancelled: true, authoritativeGone: true, expectedRevision, description: "" }));
    return null;
  }
  if (!response.ok) throw new Error(calendarError(response.status));
  const raw: unknown = await response.json();
  if (outsideCalendarYears(raw)) return null;
  const detail = googleDetails(raw);
  notices.add(await ctx.runMutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: calendarEventId, title: detail.title, location: detail.location, start: detail.startsAt ?? undefined, end: detail.endsAt ?? undefined, allDay: detail.allDay, allDayStartDate: detail.startDate ?? undefined, allDayEndDate: detail.endDate ?? undefined, recurring: detail.recurring, cancelled: detail.cancelled, etag: detail.etag, providerUpdatedAt: detail.updatedAt, authoritativeGone: detail.cancelled && detail.updatedAt === undefined, expectedRevision, description: detail.description }));
  return null;
}
export const reconcileOne = internalAction({ args: { calendarEventId: v.string() }, returns: v.null(), handler: (ctx, args) => reconcileOneNow(ctx, args.calendarEventId) });

/** Full-token resets can miss old linked events; fetch every claimed event directly, except entries the refresh couldn't read. */
export async function reconcileLinkedNow(ctx: ActionCtx, notices?: SeriesNoticeCollector, unreadable?: ReadonlySet<string>): Promise<null> {
  const own = notices ? null : seriesNoticeCollector();
  try { return await reconcileLinked_(ctx, notices ?? own!, unreadable); } finally { if (own) await own.flush(ctx); }
}
async function reconcileLinked_(ctx: ActionCtx, notices: SeriesNoticeCollector, unreadable?: ReadonlySet<string>): Promise<null> {
  if (!configured()) return null;
  if (!await boundCalendar(ctx)) throw new Error("Shared Calendar source changed before linked event reconciliation.");
  const auth = `Bearer ${await token(false)}`;
  let cursor: string | null = null;
  // 50 events per page; the cap only guards a stuck cursor (one season's synced events stay far below 5,000).
  for (let page = 0; page < 100; page++) {
    const batch: { ids: string[]; cursor: string | null; done: boolean } = await ctx.runQuery(internal.eventCalendar.linkedPage, { cursor });
    for (const id of batch.ids) {
      if (!validCalendarEventId(id) || unreadable?.has(id)) continue;
      const expectedRevision = await ctx.runQuery(internal.eventCalendar.observationRevision, { calendarEventId: id });
      if (expectedRevision === null) continue;
      const response = await googleFetch(eventUrl(id), { headers: { authorization: auth } });
      if (response.status === 404) {
        notices.add(await ctx.runMutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: id, title: "", location: "", allDay: false, recurring: false, cancelled: true, authoritativeGone: true, expectedRevision, description: "" }));
        continue;
      }
      if (!response.ok) throw new Error(calendarError(response.status));
      const raw: unknown = await response.json();
      if (outsideCalendarYears(raw)) continue;
      const detail = googleDetails(raw);
      notices.add(await ctx.runMutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: id, title: detail.title, location: detail.location, start: detail.startsAt ?? undefined, end: detail.endsAt ?? undefined, allDay: detail.allDay, allDayStartDate: detail.startDate ?? undefined, allDayEndDate: detail.endDate ?? undefined, recurring: detail.recurring, cancelled: detail.cancelled, etag: detail.etag, providerUpdatedAt: detail.updatedAt, authoritativeGone: detail.cancelled && detail.updatedAt === undefined, expectedRevision, description: detail.description }));
    }
    if (batch.done) return null;
    if (!batch.cursor) throw new Error("Calendar linked event pagination failed.");
    cursor = batch.cursor;
  }
  throw new Error("Calendar linked event reconciliation exceeded its page limit.");
}
export const reconcileLinked = internalAction({ args: {}, returns: v.null(), handler: ctx => reconcileLinkedNow(ctx) });

export const applyObserved = internalMutation({ args: observedArgs, returns: v.union(v.null(), deferredNotice), handler: async (ctx, args) => {
  const claim = await ctx.db.query("eventCalendarClaims").withIndex("by_calendarEventId", q => q.eq("calendarEventId", args.eventId)).unique();
  const event = claim ? await ctx.db.get(claim.eventId) : null;
  if (!event || !event.calendarChoice || event.calendarSyncState !== "synced") return null;
  if (args.expectedRevision !== undefined && event.calendarRevision !== args.expectedRevision) return null;
  if (event.calendarProviderUpdatedAt !== undefined && !args.authoritativeGone && (args.providerUpdatedAt === undefined || args.providerUpdatedAt < event.calendarProviderUpdatedAt)) return null;
  if (event.calendarEtag && args.etag === event.calendarEtag) return null;
  if (!args.cancelled && (args.start === undefined || args.end === undefined || args.end <= args.start || args.allDay && (!args.allDayStartDate || !args.allDayEndDate))) {
    await ctx.db.patch(event._id, { calendarSyncState: "conflict", calendarSyncError: "This entry was changed in Team Calendar to a repeating, all-day or invalid time that Venom Status can't use. Fix it in Team Calendar." });
    return null;
  }
  const title = args.cancelled ? event.name : args.title;
  // On-site events keep their school location even if the Calendar entry lists another place.
  const location = args.cancelled || event.onsite ? event.destination : args.location;
  const material = title !== event.name || location !== event.destination || (!args.cancelled && (args.start !== event.startsAt || args.end !== event.endsAt)) || args.cancelled !== (event.cancelled ?? false);
  if (material) await invalidatePermissionCoverage(ctx, event, event.calendarActorId!);
  // A deleted entry has no etag, and without one the link no longer shows whose meeting it was (timeclockReads.connecting).
  if (!args.etag) for (const row of await eventOccurrences(ctx, event)) if (row.eventId !== event._id) await ctx.db.patch(row._id, { eventId: event._id });
  await ctx.db.patch(event._id, { name: title, destination: location, startsAt: args.start ?? event.startsAt, endsAt: args.end ?? event.endsAt, ...safeDeadlines(event, args.start ?? event.startsAt), cancelled: args.cancelled, mediaSupportRequested: args.cancelled ? event.mediaSupportRequested : args.description.split(/\r?\n/).some(line => line.trim() === mediaMarker), calendarAllDayStartDate: args.cancelled ? event.calendarAllDayStartDate : args.allDayStartDate, calendarAllDayEndDate: args.cancelled ? event.calendarAllDayEndDate : args.allDayEndDate, calendarRecurring: args.cancelled ? event.calendarRecurring : args.recurring, ...(event.seriesId && material ? { seriesDetached: true } : {}), calendarEtag: args.etag, calendarProviderUpdatedAt: args.providerUpdatedAt ?? event.calendarProviderUpdatedAt, calendarRevision: (event.calendarRevision ?? 0) + 1, calendarSyncError: undefined });
  if (args.end !== undefined && args.end !== event.endsAt) await scheduleEventArchive(ctx, event._id);
  await alignEventOccurrence(ctx, event._id, { from: "google" });
  if (args.cancelled && !event.cancelled) await ctx.runMutation(internal.eventEnrollment.stopCancelledEnrollment, { eventId: event._id });
  if (args.suppressNotice) return null;
  if (args.deferSeriesNotice && event.seriesId) {
    const after = await ctx.db.get(event._id);
    const changed = !!after && scheduleDiffers(event, after);
    return changed ? { seriesId: event.seriesId, eventId: event._id, key: event.seriesOccurrenceKey ?? "", name: event.name, destination: event.destination, startsAt: event.startsAt, endsAt: event.endsAt, cancelled: event.cancelled ?? false, foundAt: Date.now() } : null;
  }
  await noticeGoogleChanges(ctx, event.seriesId ?? event._id, [event]);
  return null;
} });

/** One notice per series for the meetings a main Calendar sync changed (see noticeGoogleChanges). */
export const sendDeferredSeriesNotices = internalMutation({ args: { items: v.array(deferredNotice) }, returns: v.null(), handler: async (ctx, args) => {
  const bySeries = new Map<Id<"eventSeries">, Doc<"events">[]>();
  for (const item of args.items) {
    const current = await ctx.db.get(item.eventId);
    if (!current || current.seriesId !== item.seriesId) continue;
    // The meeting as it was before the sync, so notifyEventScheduleChange compares it with the saved row.
    const before: Doc<"events"> = { ...current, name: item.name, destination: item.destination, startsAt: item.startsAt, endsAt: item.endsAt, cancelled: item.cancelled, seriesOccurrenceKey: item.key || current.seriesOccurrenceKey };
    const group = bySeries.get(item.seriesId) ?? [];
    // The same meeting changed twice in one sync keeps its earliest before-state.
    if (!group.some(row => row._id === before._id)) group.push(before);
    bySeries.set(item.seriesId, group);
  }
  for (const [seriesId, befores] of bySeries) await noticeGoogleChanges(ctx, seriesId, befores, Math.min(...args.items.filter(item => item.seriesId === seriesId).map(item => item.foundAt ?? Date.now())));
  return null;
} });
