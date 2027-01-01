import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ConvexError, v, type Infer } from "convex/values";
import { activeSeason, audit, requireRole, timeclockOperator, viewer, type AppUser } from "./lib/access";
import { addDaysToDateKey, assertIdempotencyKey, assertNoOverlap, assertProfileId, chicagoDateKey, chicagoDayBounds, chicagoMonthBoundsAt, classifiedTime, HALF_HOUR_MS, HOUR_MS, MAX_ALL_DAY_SPAN_DAYS, MAX_CARRY_IN_MS, MAX_CLOCK_INS_PER_STUDENT, MAX_CORRECTIONS_PER_STUDENT, MAX_EVENT_MS, MAX_EXTENSION_MS, MAX_GROUP_SIZE, MAX_SESSIONS_FOR_UNSCHEDULED, MAX_SESSIONS_PER_MONTH, MAX_UNSCHEDULED_PER_DAY, tooShortForSubteams, wasAtSubteamMeeting } from "./lib/timeclock";
import { verifyTimeclockPin } from "./lib/timeclockPin";
import { requireTimeclockSeasonWritable, timeclockTransitionLocked } from "./lib/timeclockTransition";
import { invalidateAttendanceSession, invalidateAttendanceSessionAfterTap, buildDayForSession, outreachForSession, outreachFromTitle } from "./lib/attendanceReports";
import { assistantJobFields as assistantRun, remarkAssistantJob } from "./lib/assistantAudit";
import { assistantJobFields } from "./lib/assistantKeyValidators";
import { oneLine } from "./lib/assistantOpKit";
import { createTabletEvent, titleShownInApp } from "./lib/createEventCore";
import { effectiveIntervals } from "./lib/effectiveIntervals";
import { addedEntryId, claimingEvent, eventCalendarIds, eventForOccurrence, eventOccurrences } from "./lib/timeclockReads";
import { openingMarks, requiredRefusal } from "./lib/requiredChoice";
import { notifyMeetingStillRunning } from "./lib/notificationTriggers";
import { chosenGroups, eventGroups, isSubteamMeeting, subteamRosterNow } from "./lib/subteamAttendance";

const occurrenceId = v.id("timeclockOccurrences");
const sessionId = v.id("timeclockSessions");
const studentId = v.id("students");
const commandResult = v.object({
  ok: v.boolean(), code: v.optional(v.string()), sessionId: v.optional(sessionId), occurrenceId: v.optional(occurrenceId), existing: v.optional(v.boolean()), revision: v.optional(v.number()), selectedSessionId: v.optional(v.union(sessionId, v.null())), studentId: v.optional(studentId), limit: v.optional(v.number()), at: v.optional(v.number()), count: v.optional(v.number()), effectiveEnd: v.optional(v.number()), extensionMs: v.optional(v.number()), correctionId: v.optional(v.id("timeclockCorrections")),
});
type Result = Infer<typeof commandResult>;
type ResultDetails = Omit<Result, "ok" | "code">;
const fail = (code: string, extra: ResultDetails = {}): Result => ({ ok: false, code, ...extra });
const good = (extra: ResultDetails = {}): Result => ({ ok: true, ...extra });

// Coaches, Mentors and Travel Leads (Google or email sign-in), resolved on the server; see timeclockOperatorActor.
async function operator(ctx: QueryCtx | MutationCtx) {
  return await timeclockOperator(ctx);
}

const pinFailure = (reason: "invalid" | "rate_limited" | "unconfigured") => fail(reason === "unconfigured" ? "PIN_UNCONFIGURED" : reason === "rate_limited" ? "PIN_RATE_LIMITED" : "PIN_INVALID");

/** Every Group unlock row for a session fits in one bounded delete; unlockGroupClock refuses more. */
export const MAX_GROUP_UNLOCKS_PER_SESSION = 100;

/**
 * A Group clock-in unlock counts only for the operator who entered the PIN, on the console profile where it was
 * entered, for the session that console still selects, while that session is open and before its effective end
 * (`asOf`: mutation time, or the caller-supplied time in a query). A grant older than the console's current
 * selection (console.updatedAt) never counts, so a row missed by cleanup cannot revive when the console returns to
 * an earlier meeting.
 */
async function groupUnlocked(ctx: QueryCtx | MutationCtx, actor: AppUser, session: Doc<"timeclockSessions">, profileId: string, asOf: number) {
  if (session.state !== "open" || !(asOf < session.effectiveEnd)) return false;
  const grant = await ctx.db.query("timeclockGroupUnlocks").withIndex("by_actorId_and_sessionId_and_profileId", q => q.eq("actorId", actor._id).eq("sessionId", session._id).eq("profileId", profileId)).unique();
  if (!grant) return false;
  const console = await ctx.db.query("timeclockConsoles").withIndex("by_profileId", q => q.eq("profileId", profileId)).unique();
  return console?.selectedSessionId === session._id && grant.grantedAt >= console.updatedAt;
}

// unlockGroupClock keeps every session at or below MAX_GROUP_UNLOCKS_PER_SESSION rows, and a console's rows all
// belong to its selected session, so each bounded delete below is complete. Should a row ever survive, it stays
// inert: its session is closed for good (session cleanup) or its grant predates the console selection (above).
async function dropSessionUnlocks(ctx: MutationCtx, id: Id<"timeclockSessions">) {
  for (const row of await ctx.db.query("timeclockGroupUnlocks").withIndex("by_sessionId", q => q.eq("sessionId", id)).take(MAX_GROUP_UNLOCKS_PER_SESSION)) await ctx.db.delete(row._id);
}

async function dropConsoleUnlocks(ctx: MutationCtx, profileId: string) {
  for (const row of await ctx.db.query("timeclockGroupUnlocks").withIndex("by_profileId", q => q.eq("profileId", profileId)).take(MAX_GROUP_UNLOCKS_PER_SESSION)) await ctx.db.delete(row._id);
}

/** Whether a student can be clocked: active in the session's season with reviewed structured names (the roster rule). */
async function reviewedStudent(ctx: MutationCtx, id: Id<"students">, seasonId: Id<"seasons">) {
  const student = await ctx.db.get(id);
  return !!student && student.active && student.seasonId === seasonId && !!student.structuredNameReviewed && !!student.firstName?.trim() && !!student.lastName?.trim();
}

async function command(ctx: MutationCtx, actor: AppUser, key: string, fingerprint: string, run: () => Promise<Result>): Promise<Result> {
  assertIdempotencyKey(key);
  const old = await ctx.db.query("timeclockCommands").withIndex("by_actorId_and_key", q => q.eq("actorId", actor._id).eq("key", key)).unique();
  if (old) {
    if (old.fingerprint !== fingerprint) return fail("KEY_REUSED");
    const result = JSON.parse(old.resultJson) as Result;
    const request = JSON.parse(fingerprint) as unknown[];
    const sessionRef = result.sessionId ?? (["group", "extend", "outAll", "end", "correct"].includes(String(request[0])) ? request[1] as Id<"timeclockSessions"> : undefined);
    const occurrenceRef = result.occurrenceId ?? (request[0] === "open" ? request[1] as Id<"timeclockOccurrences"> : undefined);
    const record = sessionRef ? await ctx.db.get(sessionRef) : occurrenceRef ? await ctx.db.get(occurrenceRef) : null;
    if ((sessionRef || occurrenceRef) && (!record || record.seasonId !== (await activeSeason(ctx))._id)) return fail("FINISHED");
    return result;
  }
  const result = await run();
  await ctx.db.insert("timeclockCommands", { actorId: actor._id, key, fingerprint, resultJson: JSON.stringify(result), at: Date.now() });
  return result;
}

async function lockFor(ctx: MutationCtx, id: Id<"students">) {
  return await ctx.db.query("timeclockStudentLocks").withIndex("by_studentId", q => q.eq("studentId", id)).unique();
}

async function putLock(ctx: MutationCtx, id: Id<"students">, session: Id<"timeclockSessions"> | undefined, interval: Id<"timeclockIntervals"> | undefined) {
  const old = await lockFor(ctx, id);
  if (old) await ctx.db.patch(old._id, { sessionId: session, intervalId: interval });
  else await ctx.db.insert("timeclockStudentLocks", { studentId: id, sessionId: session, intervalId: interval });
}

async function closeInterval(ctx: MutationCtx, interval: Doc<"timeclockIntervals">, at: number, reason: string, actor?: Id<"appUsers">) {
  if (interval.outAt !== undefined) return;
  await ctx.db.patch(interval._id, { outAt: Math.max(at, interval.inAt), closeReason: reason, closedBy: actor });
  await putLock(ctx, interval.studentId, undefined, undefined);
}

/**
 * Closes the session's open intervals at `at` in bounded batches. A session with more open intervals than one
 * batch stays "open" (so liveSession keeps refusing clock-ins past its effective end) while continueClose runs the
 * next batch with the same `at`; it is marked closed only in the batch that leaves no open interval. `actor` is
 * recorded on the intervals closed here when a person closed the session; it covers the first batch only.
 * Nothing cancels a running session any more (Calendar changes leave it open): `cancelled` only lets a large close that an
 * earlier version had already scheduled finish as it started.
 */
async function closeSession(ctx: MutationCtx, session: Doc<"timeclockSessions">, at: number, reason: string, cancelled = false, actor?: Id<"appUsers">) {
  if (session.state !== "open") return;
  const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(MAX_GROUP_SIZE + 1);
  for (const interval of open.slice(0, MAX_GROUP_SIZE)) await closeInterval(ctx, interval, at, reason, actor);
  if (open.length > MAX_GROUP_SIZE) {
    await ctx.scheduler.runAfter(0, internal.timeclock.continueClose, { sessionId: session._id, expectedRevision: session.revision, at, reason, cancelled });
    return;
  }
  await ctx.db.patch(session._id, { state: cancelled ? "cancelled" : "closed", closedAt: at, closeReason: reason, revision: session.revision + 1, needsReview: session.needsReview || reason === "calendar_end_moved_into_past" || cancelled });
  await dropSessionUnlocks(ctx, session._id);
  await invalidateAttendanceSession(ctx, session._id);
}

async function liveSession(ctx: MutationCtx, id: Id<"timeclockSessions">, now: number) {
  const session = await ctx.db.get(id);
  if (!session) return { session: null, expired: false };
  const season = await activeSeason(ctx);
  if (session.seasonId !== season._id) return { session: null, expired: false };
  if (session.state === "open" && now >= session.effectiveEnd) {
    await closeSession(ctx, session, session.effectiveEnd, "effective_end");
    return { session: null, expired: true };
  }
  return { session: session.state === "open" ? session : null, expired: false };
}

async function scheduleClose(ctx: MutationCtx, session: Doc<"timeclockSessions">, at: number, revision: number) {
  await ctx.scheduler.runAt(at, internal.timeclock.scheduledClose, { sessionId: session._id, expectedRevision: revision, expectedEnd: at });
}

export const scheduledClose = internalMutation({
  args: { sessionId, expectedRevision: v.number(), expectedEnd: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (session?.state === "open" && session.revision === args.expectedRevision && session.effectiveEnd === args.expectedEnd) await closeSession(ctx, session, session.effectiveEnd, "effective_end");
    return null;
  },
});

/** Next batch of a large close (see closeSession). Idempotent: does nothing once the session is closed or changed. */
export const continueClose = internalMutation({
  args: { sessionId, expectedRevision: v.number(), at: v.number(), reason: v.string(), cancelled: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (session?.state === "open" && session.revision === args.expectedRevision && (args.reason !== "effective_end" || session.effectiveEnd === args.at)) await closeSession(ctx, session, args.at, args.reason, args.cancelled);
    return null;
  },
});

/**
 * Whether a Calendar session was opened from an all-day entry, so its operator chose its end: only that opening saves the
 * moment it opened as its start. The entry can't tell, because it may have been given a time since.
 */
function openedFromAllDay(session: Doc<"timeclockSessions">) {
  return session.scheduledStart === session.openedAt;
}

/**
 * Whether a running session takes on its Calendar entry's later end: only within the longest event allowed, counted from the
 * session's own start (which never changes), and when the entry starts by now or keeps the start of a session opened early.
 * Anything else leaves the clocks alone.
 */
function followsLaterEnd(session: Doc<"timeclockSessions">, start: number, end: number, now: number) {
  return !openedFromAllDay(session) && end > session.scheduledEnd && end - session.scheduledStart <= MAX_EVENT_MS && (start <= now || start === session.scheduledStart);
}

type OccurrenceDetails = Pick<Doc<"timeclockOccurrences">, "title" | "allDay" | "scheduledStart" | "scheduledEnd" | "allDayStartDate" | "allDayEndDate" | "cancelled">;

const sessionOf = (ctx: MutationCtx, id: Id<"timeclockOccurrences">) => ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", id)).unique();

/**
 * Gives a row new details, found on Team Calendar or saved in Venom Status, with one rule for both: a running meeting never ends
 * early and never changes its start, a later end applies (followsLaterEnd), and Coaches hear of anything else, once per kind.
 */
async function changeOccurrence(ctx: MutationCtx, existing: Doc<"timeclockOccurrences">, next: OccurrenceDetails, from: "google" | "app", stamp: Partial<Doc<"timeclockOccurrences">> & { observedAt: number }) {
  const now = Date.now();
  const session = await sessionOf(ctx, existing._id);
  if (session?.state === "open" && now >= session.effectiveEnd) await closeSession(ctx, session, session.effectiveEnd, "effective_end");
  const changed = existing.scheduledStart !== next.scheduledStart || existing.scheduledEnd !== next.scheduledEnd || existing.cancelled !== next.cancelled || existing.allDay !== next.allDay || existing.allDayStartDate !== next.allDayStartDate || existing.allDayEndDate !== next.allDayEndDate;
  const revision = existing.revision + (changed ? 1 : 0);
  await ctx.db.patch(existing._id, { ...next, ...stamp, revision, ...(existing.source === "manual" && next.title !== existing.title ? { renamedInApp: true as const } : {}) });
  if (changed) await ctx.db.insert("timeclockScheduleRevisions", { occurrenceId: existing._id, sessionId: session?._id, revision, observedAt: stamp.observedAt, previousStart: existing.scheduledStart, previousEnd: existing.scheduledEnd, newStart: next.scheduledStart, newEnd: next.scheduledEnd, cause: next.cancelled ? "cancellation" : "calendar" });
  // A Coach's Required mark stands when a rename alone would make the meeting Outreach, which is never Required.
  if (session?.requiredOverride && session.outreachOverride === undefined && !outreachFromTitle(existing.title) && outreachFromTitle(next.title)) await ctx.db.patch(session._id, { outreachOverride: false });
  const running = changed && session?.state === "open" && now < session.effectiveEnd ? session : null;
  const { scheduledStart: start, scheduledEnd: end } = next;
  if (running && !next.cancelled && !next.allDay && start !== undefined && end !== undefined && followsLaterEnd(running, start, end, now)) {
    const effectiveEnd = end + running.extensionMs, nextRevision = running.revision + 1;
    await ctx.db.patch(running._id, { scheduledEnd: end, effectiveEnd, revision: nextRevision });
    await invalidateAttendanceSession(ctx, running._id);
    await scheduleClose(ctx, running, effectiveEnd, nextRevision);
    if (start !== running.scheduledStart) await notifyMeetingStillRunning(ctx, { session: { ...running, effectiveEnd }, title: next.title, change: "changed", from });
    return;
  }
  if (session && next.title !== existing.title) await invalidateAttendanceSession(ctx, session._id);
  if (!running) return;
  // The change never ends or shortens a running meeting: its session closes at its planned end, as any other does.
  const today = chicagoDateKey(now);
  const agrees = existing.allDay && next.allDay
    ? today >= (next.allDayStartDate ?? "") && today < (next.allDayEndDate ?? "")
    : !next.allDay && start === running.scheduledStart && end === running.scheduledEnd;
  if (next.cancelled || !agrees) await notifyMeetingStillRunning(ctx, { session: running, title: next.title, change: next.cancelled ? "removed" : "changed", from });
}

/**
 * Gives a finished meeting started on VenomTime the new name of its event, so a Coach can take back a name typed at the tablet.
 * It keeps counting as it did: when the new name alone would make it Outreach or Build, or no longer, the session says how it counted.
 */
async function renameFinished(ctx: MutationCtx, row: Doc<"timeclockOccurrences">, session: Doc<"timeclockSessions">, title: string) {
  if (row.title === title) return;
  const outreachOverride = outreachForSession(session, row.title), buildOverride = buildDayForSession(session, row.title) !== null;
  await ctx.db.patch(session._id, {
    ...(outreachForSession(session, title) !== outreachOverride ? { outreachOverride } : {}),
    ...((buildDayForSession(session, title) !== null) !== buildOverride ? { buildOverride } : {}),
  });
  await ctx.db.patch(row._id, { title, renamedInApp: true });
  await invalidateAttendanceSession(ctx, session._id);
}

/**
 * The event of this season a Team Calendar entry belongs to, or null: the one that claimed it, or the one Venom Status is still
 * adding there under this id (see eventCalendarIds). An id can't be turned back into its event, so the few still being added are compared.
 */
async function calendarEntryOwner(ctx: MutationCtx, sourceKey: string, seasonId: Id<"seasons">) {
  const claimed = await claimingEvent(ctx, sourceKey);
  if (claimed !== undefined) return claimed?.seasonId === seasonId ? claimed : null;
  if (!/^ss[0-9a-f]{40}$/.test(sourceKey)) return null;
  for (const state of ["pending", "failed", "conflict"] as const) {
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", q => q.eq("seasonId", seasonId).eq("calendarSyncState", state).eq("archived", false)).take(100);
    for (const event of events) if (event.calendarChoice === "create" && !event.calendarEventId && await addedEntryId(event._id) === sourceKey) return event;
  }
  return null;
}

/** Deletes a row nobody opened, with its schedule history. */
async function removeOccurrence(ctx: MutationCtx, id: Id<"timeclockOccurrences">) {
  for (const row of await ctx.db.query("timeclockScheduleRevisions").withIndex("by_occurrenceId_and_revision", q => q.eq("occurrenceId", id)).take(200)) await ctx.db.delete(row._id);
  await ctx.db.delete(id);
}

/**
 * Makes an event's own row and its Team Calendar entry's row (null when there is none yet) one, and returns it. The one that was
 * opened stays, with its session and attendance. When both were, neither changes and both stay listed.
 */
async function joinOccurrences(ctx: MutationCtx, event: Doc<"events">, own: Doc<"timeclockOccurrences">, entry: Doc<"timeclockOccurrences"> | null, sourceKey: string) {
  if (entry) {
    const opened = await sessionOf(ctx, own._id);
    if (opened && await sessionOf(ctx, entry._id)) {
      console.warn(`Event ${event._id} was opened twice in VenomTime (${own._id} and ${entry._id}); both are kept.`);
      return entry;
    }
    if (!opened) { await removeOccurrence(ctx, own._id); return entry; }
    await removeOccurrence(ctx, entry._id);
  }
  // Only whose row it is changes here; the caller applies the details.
  await ctx.db.patch(own._id, { source: "calendar", sourceKey, eventId: event._id, recurringEventId: entry?.recurringEventId, originalStartTime: entry?.originalStartTime, providerVersion: entry?.providerVersion, lastSeenGeneration: entry?.lastSeenGeneration });
  return (await ctx.db.get(own._id))!;
}

/**
 * A meeting opened before VenomTime knew its event takes the choice saved on the event, as it would have when opening. Only a
 * saved choice, and only while nobody marked the meeting itself; Required only when the meeting wasn't
 * corrected to certain subteams. Clock times and the session's revision stay as they are.
 */
export async function applySavedChoice(ctx: MutationCtx, event: Doc<"events">, row: Doc<"timeclockOccurrences">) {
  const { countsRequired } = event;
  if (countsRequired === undefined || countsRequired && requiredRefusal(event, row.title)) return;
  const session = await sessionOf(ctx, row._id);
  if (!session || session.state === "cancelled" || session.requiredOverride !== undefined || countsRequired && isSubteamMeeting(session) || await timeclockTransitionLocked(ctx, session.seasonId)) return;
  const { outreachOverride } = openingMarks(event, row);
  await ctx.db.patch(session._id, { requiredOverride: countsRequired, ...(session.outreachOverride === undefined && outreachOverride !== undefined ? { outreachOverride } : {}) });
  await invalidateAttendanceSession(ctx, session._id);
}

const calendarArgs = {
  sourceKey: v.string(), title: v.string(), allDay: v.boolean(), scheduledStart: v.optional(v.number()), scheduledEnd: v.optional(v.number()), allDayStartDate: v.optional(v.string()), allDayEndDate: v.optional(v.string()), recurringEventId: v.optional(v.string()), originalStartTime: v.optional(v.string()), providerVersion: v.optional(v.string()), providerUpdatedAt: v.optional(v.number()), cancelled: v.boolean(), observedAt: v.number(), generation: v.number(),
};
export const applyCalendarOccurrence = internalMutation({
  args: calendarArgs, returns: occurrenceId,
  handler: async (ctx, args) => {
    if (!args.sourceKey || args.sourceKey.length > 512 || !args.title.trim()) throw new Error("Invalid calendar occurrence.");
    if (!args.allDay && !args.cancelled && (!(args.scheduledStart! < args.scheduledEnd!) || !Number.isFinite(args.scheduledStart) || !Number.isFinite(args.scheduledEnd))) throw new Error("Invalid calendar window.");
    const sync = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    if (!sync || sync.generation !== args.generation) throw new Error("Calendar refresh was superseded.");
    const season = await activeSeason(ctx);
    await requireTimeclockSeasonWritable(ctx, season._id);
    let existing = await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "calendar").eq("sourceKey", args.sourceKey)).unique();
    if (existing && existing.seasonId !== season._id) return existing._id;
    // An entry of an event Venom Status knows: the event's own row becomes this entry's, so the meeting stays one.
    const owner = await calendarEntryOwner(ctx, args.sourceKey, season._id);
    const own = owner ? (await ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", owner._id)).take(10)).find(row => row.source === "app" && row.seasonId === season._id) : undefined;
    if (owner && own) existing = await joinOccurrences(ctx, owner, own, existing, args.sourceKey);
    if (existing?.providerUpdatedAt !== undefined && args.providerUpdatedAt !== undefined && args.providerUpdatedAt < existing.providerUpdatedAt) {
      // Still seen: otherwise a full sync's reconcileCalendarGeneration would treat the entry as gone.
      await ctx.db.patch(existing._id, { lastSeenGeneration: args.generation });
      return existing._id;
    }
    if (!existing) return await ctx.db.insert("timeclockOccurrences", { seasonId: season._id, source: "calendar", sourceKey: args.sourceKey, ...(owner ? { eventId: owner._id } : {}), title: args.title.trim(), allDay: args.allDay, scheduledStart: args.scheduledStart, scheduledEnd: args.scheduledEnd, allDayStartDate: args.allDayStartDate, allDayEndDate: args.allDayEndDate, recurringEventId: args.recurringEventId, originalStartTime: args.originalStartTime, providerVersion: args.providerVersion, providerUpdatedAt: args.providerUpdatedAt, cancelled: args.cancelled, observedAt: args.observedAt, revision: 1, needsReview: false, lastSeenGeneration: args.generation });
    // Google cancellation tombstones may omit the original title and time window.
    const bare = args.cancelled && args.scheduledStart === undefined;
    await changeOccurrence(ctx, existing, {
      title: bare ? existing.title : args.title.trim(), allDay: bare ? existing.allDay : args.allDay, scheduledStart: bare ? existing.scheduledStart : args.scheduledStart,
      scheduledEnd: args.cancelled && args.scheduledEnd === undefined ? existing.scheduledEnd : args.scheduledEnd,
      allDayStartDate: args.allDayStartDate ?? existing.allDayStartDate, allDayEndDate: args.allDayEndDate ?? existing.allDayEndDate, cancelled: args.cancelled,
    }, "google", {
      recurringEventId: args.recurringEventId ?? existing.recurringEventId, originalStartTime: args.originalStartTime ?? existing.originalStartTime, providerVersion: args.providerVersion, providerUpdatedAt: args.providerUpdatedAt,
      observedAt: args.observedAt, lastSeenGeneration: args.generation, ...(owner ? { eventId: owner._id } : {}),
    });
    if (owner && existing.eventId !== owner._id) await applySavedChoice(ctx, owner, (await ctx.db.get(existing._id))!);
    return existing._id;
  },
});

/**
 * An entry the refresh could not read is still on Team Calendar, so a full refresh must not take its occurrence for missing.
 * Nothing else about the occurrence changes.
 */
export const keepUnreadableOccurrence = internalMutation({
  args: { sourceKey: v.string(), generation: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const sync = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    if (!sync || sync.generation !== args.generation) throw new Error("Calendar refresh was superseded.");
    const existing = await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "calendar").eq("sourceKey", args.sourceKey)).unique();
    if (existing) await ctx.db.patch(existing._id, { lastSeenGeneration: args.generation });
    return null;
  },
});

/** The details an event gives its row. */
const detailsMatch = (row: Doc<"timeclockOccurrences">, event: Doc<"events">) => row.title === event.name.trim() && row.scheduledStart === event.startsAt && row.scheduledEnd === event.endsAt;

/**
 * Brings VenomTime's row for an event into line with the event as saved, so its meeting is on the tablet at once and only once.
 * Every write of an event's name, time, canceled state, season or Team Calendar connection calls it in the same transaction;
 * calling it again writes nothing. It adds the row of a timed event of the active season that lasts at most MAX_EVENT_MS and has
 * not ended; longer and all-day events are listed only through Team Calendar. A finished meeting's row is never changed.
 * - `from`: "google" when the change was found on Team Calendar (it words the notice for a running meeting).
 * - `known`: the event's rows read before its Team Calendar claim was removed. One that lost its entry is the event's own again.
 * - `repair` (alignUpcomingEvents): leaves opened meetings, and the details Team Calendar's own rows have, as they are.
 * The row of a meeting started on VenomTime ("manual") is always opened, so it follows the event only while the meeting runs;
 * after that only a new name reaches it (renameFinished).
 */
export async function alignEventOccurrence(ctx: MutationCtx, eventId: Id<"events">, { from = "app", known = [], repair = false }: { from?: "app" | "google"; known?: Doc<"timeclockOccurrences">[]; repair?: boolean } = {}) {
  const event = await ctx.db.get(eventId);
  if (!event || (await ctx.db.get(event.seasonId))?.status !== "active" || await timeclockTransitionLocked(ctx, event.seasonId)) return;
  const now = Date.now(), cancelled = event.cancelled ?? false;
  const entries = await eventCalendarIds(ctx, event);
  const rows = await eventOccurrences(ctx, event, entries);
  for (const { _id } of known) {
    const row = rows.some(other => other._id === _id) ? null : await ctx.db.get(_id);
    if (row) rows.push(row);
  }
  const current = rows.filter(row => row.seasonId === event.seasonId);
  const isEntry = (row: Doc<"timeclockOccurrences">) => row.source === "calendar" && entries.has(row.sourceKey);
  const kept = current.filter(isEntry);
  for (const row of kept) if (row.eventId !== eventId) {
    await ctx.db.patch(row._id, { eventId });
    await applySavedChoice(ctx, event, row);
  }
  for (const own of current.filter(row => !isEntry(row))) {
    const entry = kept.find(isEntry);
    if (entry) {
      const joined = await joinOccurrences(ctx, event, own, entry, entry.sourceKey);
      if (joined._id === own._id) kept[kept.indexOf(entry)] = joined;
      else if (await ctx.db.get(own._id)) kept.push(own);
    } else if (own.source === "calendar" && !cancelled) {
      // Its Team Calendar entry is no longer this event's, and the event goes on.
      await ctx.db.patch(own._id, { source: "app", sourceKey: eventId, eventId, recurringEventId: undefined, originalStartTime: undefined, providerVersion: undefined, lastSeenGeneration: undefined });
      kept.push((await ctx.db.get(own._id))!);
    } else kept.push(own);
  }
  const allDay = event.calendarAllDayStartDate !== undefined;
  const listed = !allDay && event.endsAt - event.startsAt <= MAX_EVENT_MS && !(event.archived && event.endsAt > now);
  if (!kept.length) {
    if (!cancelled && listed && event.endsAt > now) await ctx.db.insert("timeclockOccurrences", { seasonId: event.seasonId, source: "app", sourceKey: eventId, eventId, title: event.name.trim(), allDay: false, scheduledStart: event.startsAt, scheduledEnd: event.endsAt, cancelled: false, observedAt: now, revision: 1, needsReview: false });
    return;
  }
  for (const row of kept) {
    const own = row.source === "app";
    if (repair && !own) continue;
    const session = await sessionOf(ctx, row._id);
    if (session && !repair && row.source === "manual" && (session.state !== "open" || now >= session.effectiveEnd)) {
      if (session.state === "open") await closeSession(ctx, session, session.effectiveEnd, "effective_end");
      await renameFinished(ctx, row, (await ctx.db.get(session._id))!, event.name.trim());
      continue;
    }
    if (session && (repair || session.state !== "open")) continue;
    const off = cancelled || (own && !session && !listed);
    if (off ? row.cancelled : !row.cancelled && detailsMatch(row, event)) continue;
    if (!off && (row.allDay || (!own && allDay))) continue;
    // providerUpdatedAt: what was saved here wins over any older Google version (someone's earlier edit there, or a push that
    // failed), which a refresh would otherwise bring back. A later Google edit still applies.
    await changeOccurrence(ctx, row, off ? { title: row.title, allDay: row.allDay, scheduledStart: row.scheduledStart, scheduledEnd: row.scheduledEnd, allDayStartDate: row.allDayStartDate, allDayEndDate: row.allDayEndDate, cancelled: true }
      : { title: event.name.trim(), allDay: false, scheduledStart: event.startsAt, scheduledEnd: event.endsAt, allDayStartDate: row.allDayStartDate, allDayEndDate: row.allDayEndDate, cancelled: false },
    from, { observedAt: now, providerUpdatedAt: from === "app" ? now : event.calendarProviderUpdatedAt ?? row.providerUpdatedAt });
  }
}

/** How far ahead alignUpcomingEvents looks, and the events each transaction reads. */
const UPCOMING_MS = 14 * 24 * HOUR_MS, UPCOMING_BATCH = 50;

/**
 * Safety net, run with every Team Calendar check (calendar.ts) whether or not Google answers: each event of the active season that
 * ends within the next two weeks has its row, also one saved before rows were made at once. Writes nothing when all is right.
 */
export const alignUpcomingEvents = internalMutation({
  args: { from: v.number(), cursor: v.union(v.string(), v.null()) }, returns: v.object({ cursor: v.string(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const season = await activeSeason(ctx);
    if (await timeclockTransitionLocked(ctx, season._id)) return { cursor: "", isDone: true };
    const page = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false).gt("endsAt", args.from).lt("endsAt", args.from + UPCOMING_MS)).paginate({ cursor: args.cursor, numItems: UPCOMING_BATCH });
    for (const event of page.page) {
      // One read for an event that is right.
      const rows = await ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(2);
      if (rows.length === 1 && (rows[0].source === "calendar" || (rows[0].cancelled === (event.cancelled ?? false) && detailsMatch(rows[0], event)))) continue;
      await alignEventOccurrence(ctx, event._id, { repair: true });
    }
    return { cursor: page.continueCursor, isDone: page.isDone };
  },
});

const CALENDAR_RECONCILE_BATCH = 100;
export const reconcileCalendarGeneration = internalMutation({
  // seasonId: the season the first batch reconciled; later batches pass it back and stop if the active season changed.
  args: { generation: v.number(), cursor: v.union(v.string(), v.null()), windowStart: v.number(), seasonId: v.optional(v.id("seasons")) },
  returns: v.object({ continueCursor: v.union(v.string(), v.null()), isDone: v.boolean(), seasonId: v.id("seasons") }),
  handler: async (ctx, args) => {
    const sync = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    if (!sync || sync.generation !== args.generation) throw new Error("Calendar refresh was superseded.");
    const currentSeason = await activeSeason(ctx);
    if (args.seasonId !== undefined && args.seasonId !== currentSeason._id) throw new Error("Calendar refresh was superseded.");
    await requireTimeclockSeasonWritable(ctx, currentSeason._id);
    // Only the active season's not-yet-cancelled rows can be cancelled here, so older seasons are never read.
    // Rows cancelled below leave this index range; the cursor still continues after the last row read.
    const page = await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_seasonId_and_cancelled", q => q.eq("source", "calendar").eq("seasonId", currentSeason._id).eq("cancelled", false)).paginate({ cursor: args.cursor, numItems: CALENDAR_RECONCILE_BATCH });
    const now = Date.now();
    const startDate = chicagoDateKey(args.windowStart);
    for (const occurrence of page.page) {
      if (occurrence.seasonId !== currentSeason._id || occurrence.lastSeenGeneration === args.generation || occurrence.cancelled) continue;
      if ((occurrence.scheduledEnd ?? -Infinity) < args.windowStart && (occurrence.allDayEndDate ?? "") < startDate) continue;
      await ctx.db.patch(occurrence._id, { cancelled: true, observedAt: now, revision: occurrence.revision + 1, needsReview: true });
      const session = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", occurrence._id)).unique();
      await ctx.db.insert("timeclockScheduleRevisions", { occurrenceId: occurrence._id, sessionId: session?._id, revision: occurrence.revision + 1, observedAt: now, previousStart: occurrence.scheduledStart, previousEnd: occurrence.scheduledEnd, newStart: occurrence.scheduledStart, newEnd: occurrence.scheduledEnd, cause: "cancellation" });
      if (session?.state === "open") {
        if (now >= session.effectiveEnd) await closeSession(ctx, session, session.effectiveEnd, "effective_end");
        else await notifyMeetingStillRunning(ctx, { session, title: occurrence.title, change: "removed", from: "google" });
      }
    }
    return { continueCursor: page.continueCursor, isDone: page.isDone, seasonId: currentSeason._id };
  },
});

export const openOccurrence = mutation({
  args: { occurrenceId, allDayEnd: v.optional(v.number()), key: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); const now = Date.now();
    if (await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return fail("SEASON_TRANSITION");
    return await command(ctx, actor, args.key, JSON.stringify(["open", args.occurrenceId, args.allDayEnd]), async () => {
      const occurrence = await ctx.db.get(args.occurrenceId);
      const season = await activeSeason(ctx);
      if (!occurrence || occurrence.seasonId !== season._id) return fail("UNAVAILABLE");
      const existing = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", occurrence._id)).unique();
      if (existing) {
        const checked = await liveSession(ctx, existing._id, now);
        // A running meeting can be joined even after its entry left Team Calendar.
        if (checked.session) return good({ sessionId: existing._id, existing: true });
        return fail(occurrence.cancelled ? "UNAVAILABLE" : "FINISHED");
      }
      if (occurrence.cancelled) return fail("UNAVAILABLE");
      if (occurrence.allDay) {
        const today = chicagoDateKey(now);
        if (!occurrence.allDayStartDate || !occurrence.allDayEndDate || today < occurrence.allDayStartDate || today >= occurrence.allDayEndDate) return fail("FINISHED");
      }
      const start = occurrence.allDay ? now : occurrence.scheduledStart;
      const end = occurrence.allDay ? args.allDayEnd : occurrence.scheduledEnd;
      if (start === undefined || end === undefined || !Number.isFinite(end) || end <= now || end <= start) return fail("INVALID_WINDOW");
      if (occurrence.allDay && end - now > MAX_EVENT_MS) return fail("EVENT_TOO_LONG", { limit: MAX_EVENT_MS / HOUR_MS });
      // What a Coach chose on the linked event (Outreach, Required) is copied to the session.
      const linkedEvent = await eventForOccurrence(ctx, occurrence);
      const id = await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence._id, seasonId: season._id, state: "open", scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: now, openedBy: actor._id, needsReview: false, ...openingMarks(linkedEvent, occurrence), subteams: eventGroups(linkedEvent), subteamRosterId: await subteamRosterNow(ctx, season._id) });
      await invalidateAttendanceSession(ctx, id);
      await ctx.scheduler.runAt(end, internal.timeclock.scheduledClose, { sessionId: id, expectedRevision: 1, expectedEnd: end });
      return good({ sessionId: id, existing: false });
    });
  },
});

/**
 * Why this operator cannot create another unscheduled event now, or null. One bounded read of the month serves both limits.
 * Meetings made in Venom Status don't count, up to the most sessions the monthly attendance page can show.
 */
async function unscheduledLimit(ctx: MutationCtx, actor: AppUser, seasonId: Id<"seasons">, now: number): Promise<Result | null> {
  const month = chicagoMonthBoundsAt(now);
  const sessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", seasonId).gte("scheduledStart", month.start).lt("scheduledStart", month.end)).take(MAX_SESSIONS_PER_MONTH);
  if (sessions.length >= MAX_SESSIONS_FOR_UNSCHEDULED) {
    const sources = await Promise.all(sessions.map(async session => (await ctx.db.get(session.occurrenceId))?.source));
    if (sessions.length >= MAX_SESSIONS_PER_MONTH || sources.filter(source => source !== "app").length >= MAX_SESSIONS_FOR_UNSCHEDULED) return fail("UNSCHEDULED_MONTH_LIMIT", { limit: MAX_SESSIONS_FOR_UNSCHEDULED });
  }
  // An unscheduled session's scheduledStart is the time it was created.
  const day = chicagoDayBounds(now);
  const mine = sessions.filter(session => session.openedBy === actor._id && session.scheduledStart >= day.start && session.scheduledStart < day.end);
  const occurrences = await Promise.all(mine.map(session => ctx.db.get(session.occurrenceId)));
  return occurrences.filter(occurrence => occurrence?.source === "manual").length >= MAX_UNSCHEDULED_PER_DAY ? fail("UNSCHEDULED_DAY_LIMIT", { limit: MAX_UNSCHEDULED_PER_DAY }) : null;
}

/** Adds the Venom Status event of a meeting createUnscheduledFor just started, to the row the meeting has. */
export const showMeetingInApp = internalMutation({
  args: { occurrenceId, actorId: v.id("appUsers"), subteams: v.array(v.string()), ...assistantJobFields }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    remarkAssistantJob(ctx, args);
    const row = await ctx.db.get(args.occurrenceId), actor = await ctx.db.get(args.actorId), season = row && await ctx.db.get(row.seasonId);
    if (!actor || !season || row.source !== "manual" || row.eventId) throw new Error("This meeting can't be shown in Venom Status.");
    await createTabletEvent(ctx, actor, season, row, args.subteams);
    return null;
  },
});

/**
 * createUnscheduled for an operator already resolved on the server. The event starts now; nobody is clocked in or out. The
 * `showInApp`: the meeting also becomes an event in Venom Status (createTabletEvent), unless its name has a web address; it starts
 * whatever happens there. The caller has said that families will see the name.
 * `subteams`: the groups it is for; missing or empty means the whole team, with the same fingerprint as a copy that never sends it.
 */
export async function createUnscheduledFor(ctx: MutationCtx, actor: AppUser, args: { title: string; durationMs: number; subteams?: string[]; key: string; showInApp?: boolean }): Promise<Result> {
  const now = Date.now();
  if (await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return fail("SEASON_TRANSITION");
  const subteams = chosenGroups(args.subteams ?? []);
  if (!subteams) return fail("UNKNOWN_SUBTEAM");
  return await command(ctx, actor, args.key, JSON.stringify(["manual", args.title, args.durationMs, ...(subteams.length ? [subteams] : [])]), async () => {
    // Without the characters nobody sees, which could disguise the name.
    const title = oneLine(args.title);
    // Idempotent without its receipt (receipts are purged after 7 days): the event made with this key is returned, never a second one.
    const priors = await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "manual").eq("sourceKey", args.key)).take(2);
    if (priors.length > 1) return fail("KEY_REUSED");
    const prior = priors[0];
    if (prior) {
      const priorSession = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", prior._id)).unique();
      if (!priorSession || priorSession.openedBy !== actor._id || prior.title !== title || (prior.scheduledEnd ?? 0) - (prior.scheduledStart ?? 0) !== args.durationMs) return fail("KEY_REUSED");
      if (prior.seasonId !== (await activeSeason(ctx))._id) return fail("FINISHED");
      return good({ occurrenceId: prior._id, sessionId: priorSession._id });
    }
    if (!title || title.length > 160 || !Number.isFinite(args.durationMs) || args.durationMs <= 0 || !Number.isSafeInteger(now + args.durationMs)) return fail("INVALID_WINDOW");
    if (args.durationMs > MAX_EVENT_MS) return fail("EVENT_TOO_LONG", { limit: MAX_EVENT_MS / HOUR_MS });
    const season = await activeSeason(ctx);
    const limited = await unscheduledLimit(ctx, actor, season._id, now);
    if (limited) return limited;
    const end = now + args.durationMs;
    const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: season._id, source: "manual", sourceKey: args.key, title, allDay: false, scheduledStart: now, scheduledEnd: end, cancelled: false, observedAt: now, revision: 1, needsReview: false });
    // Not required whatever the weekday (owner, December 28, 2026). A Coach can mark it Required (attendanceOperations.setRequired).
    const session = await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: season._id, state: "open", scheduledStart: now, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: now, openedBy: actor._id, needsReview: false, requiredOverride: false, subteams: subteams.length ? subteams : undefined, subteamRosterId: await subteamRosterNow(ctx, season._id) });
    await invalidateAttendanceSession(ctx, session);
    await ctx.scheduler.runAt(end, internal.timeclock.scheduledClose, { sessionId: session, expectedRevision: 1, expectedEnd: end });
    if (args.showInApp && titleShownInApp(title)) {
      // A transaction of its own: whatever goes wrong there undoes only the event. Clocking people in matters more than showing the meeting.
      try { await ctx.runMutation(internal.timeclock.showMeetingInApp, { occurrenceId: occurrence, actorId: actor._id, subteams, ...assistantRun(ctx) }); } catch (error) {
        console.error(`Meeting ${occurrence} started on VenomTime without its Venom Status event.`, error instanceof Error ? error.message : "unknown error");
      }
    }
    return good({ occurrenceId: occurrence, sessionId: session });
  });
}

/**
 * `showInApp`: also make the meeting an event in Venom Status. That publishes the typed name to families, so it takes the operator
 * PIN, checked before anything else. A page from before this sends neither: its meeting starts without a PIN and without an event,
 * because that page never said who sees the name. Starting again with the same key and the right PIN returns the first meeting.
 */
export const createUnscheduled = mutation({
  args: { title: v.string(), durationMs: v.number(), subteams: v.optional(v.array(v.string())), key: v.string(), showInApp: v.optional(v.boolean()), pin: v.optional(v.string()) }, returns: commandResult,
  handler: async (ctx, { pin, ...args }): Promise<Result> => {
    const actor = await operator(ctx);
    if (args.showInApp) {
      if (!pin) return fail("PIN_REQUIRED");
      const verified = await verifyTimeclockPin(ctx, actor, pin);
      if (!verified.ok) return pinFailure(verified.reason);
    }
    return await createUnscheduledFor(ctx, actor, args);
  },
});

export const selectConsole = mutation({
  args: { profileId: v.string(), expectedRevision: v.number(), selectedSessionId: v.optional(sessionId), pin: v.optional(v.string()) }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); assertProfileId(args.profileId);
    const old = await ctx.db.query("timeclockConsoles").withIndex("by_profileId", q => q.eq("profileId", args.profileId)).unique();
    const revision = old?.revision ?? 0;
    if (revision !== args.expectedRevision) return fail("STALE_CONSOLE", { revision, selectedSessionId: old?.selectedSessionId ?? null });
    if (old?.selectedSessionId && old.selectedSessionId !== args.selectedSessionId) {
      const current = await ctx.db.get(old.selectedSessionId);
      if (current?.state === "open") {
        if (!args.pin) return fail("PIN_REQUIRED");
        const verified = await verifyTimeclockPin(ctx, actor, args.pin);
        if (!verified.ok) return pinFailure(verified.reason);
      }
    }
    if (args.selectedSessionId) {
      const selected = await liveSession(ctx, args.selectedSessionId, Date.now());
      if (!selected.session) return fail(selected.expired ? "EXPIRED" : "FINISHED");
    }
    const next = revision + 1;
    // Changing the console's selected meeting ends every Group clock-in unlock on this console. updatedAt marks
    // when the current selection began (groupUnlocked ignores older grants), so re-selecting the same meeting keeps it.
    const changed = (old?.selectedSessionId ?? null) !== (args.selectedSessionId ?? null);
    if (changed) await dropConsoleUnlocks(ctx, args.profileId);
    if (old) await ctx.db.patch(old._id, { selectedSessionId: args.selectedSessionId, revision: next, ...(changed ? { updatedAt: Date.now() } : {}) });
    else await ctx.db.insert("timeclockConsoles", { profileId: args.profileId, selectedSessionId: args.selectedSessionId, revision: next, updatedAt: Date.now() });
    return good({ revision: next, selectedSessionId: args.selectedSessionId ?? null });
  },
});

const consoleStatusResult = v.object({ revision: v.number(), selectedSessionId: v.union(sessionId, v.null()), session: v.union(v.null(), v.object({ state: v.literal("open"), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), revision: v.number(), openedAt: v.optional(v.number()), title: v.optional(v.string()), forSubteams: v.optional(v.literal(true)) })), activityStatus: v.optional(v.literal(true)), canEndEvent: v.optional(v.literal(true)), startsShowInApp: v.optional(v.literal(true)) });
/**
 * The console's selected open session. `session.title` (the occurrence title) was added so an active kiosk does not
 * subscribe to todayEvents just for the heading; it is optional in the validator so the return stays a superset of
 * the earlier shape. `session.forSubteams` is present only for a meeting for certain subteams, whose attendance has its own rule.
 *
 * `activityStatus: true` must stay: VenomTime copies already open read it to choose `timeclockRoster.clockActivity`,
 * and without it they would call a status function that no longer exists. Current VenomTime does not read it.
 *
 * `canEndEvent: true` tells the kiosk this backend has `timeclock.endEvent`: it is present only for a Coach with an
 * open selected session, so the End event button never appears before the backend can answer it. The mutation checks
 * the role itself.
 *
 * `startsShowInApp: true` tells the kiosk that this backend takes `showInApp` and `pin` on createUnscheduled, so it can say who
 * will see the name before anyone types it. An earlier backend does not send it, and refuses those two arguments.
 */
export const consoleStatus = query({
  args: { profileId: v.string() }, returns: consoleStatusResult,
  handler: async (ctx, args): Promise<Infer<typeof consoleStatusResult>> => {
    const actor = await operator(ctx); assertProfileId(args.profileId);
    const console = await ctx.db.query("timeclockConsoles").withIndex("by_profileId", q => q.eq("profileId", args.profileId)).unique();
    const session = console?.selectedSessionId ? await ctx.db.get(console.selectedSessionId) : null;
    if (session?.state !== "open") return { revision: console?.revision ?? 0, selectedSessionId: null, session: null, activityStatus: true as const, startsShowInApp: true as const };
    const occurrence = await ctx.db.get(session.occurrenceId);
    return { revision: console?.revision ?? 0, selectedSessionId: session._id, session: { state: session.state, scheduledStart: session.scheduledStart, scheduledEnd: session.scheduledEnd, effectiveEnd: session.effectiveEnd, revision: session.revision, openedAt: session.openedAt, ...(occurrence ? { title: occurrence.title } : {}), ...(isSubteamMeeting(session) ? { forSubteams: true as const } : {}) }, activityStatus: true as const, startsShowInApp: true as const, ...(actor.role === "coach" ? { canEndEvent: true as const } : {}) };
  },
});

/** Read caps for the today view: a cap logs a warning and the view shows what was read; it never throws. */
const TODAY_READ_LIMIT = 500;
const TODAY_OPEN_SESSION_LIMIT = 100;

/** The events of the Chicago day that contains `asOf`, for a caller whose access is already checked. */
export async function todayEventsFor(ctx: QueryCtx, asOf: number) {
  const season = await activeSeason(ctx);
  const day = chicagoDayBounds(asOf);
  const dateKey = chicagoDateKey(asOf);
  // Every read is a bounded window around today, so the cost does not grow with the season. Index order puts a
  // missing field before any number or string, so the lower bounds below also skip rows without that field.
  // Timed events that start today.
  const startingToday = await ctx.db.query("timeclockOccurrences").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id).gte("scheduledStart", day.start).lt("scheduledStart", day.end)).take(TODAY_READ_LIMIT + 1);
  // Timed events that started earlier and run into today; newest first so a cap keeps the likeliest ones.
  const carriedIn = await ctx.db.query("timeclockOccurrences").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id).gte("scheduledStart", day.start - MAX_CARRY_IN_MS).lt("scheduledStart", day.start)).order("desc").take(TODAY_READ_LIMIT + 1);
  // All-day events that start today or within the all-day window before it; newest first.
  const allDay = await ctx.db.query("timeclockOccurrences").withIndex("by_seasonId_and_allDayStartDate", q => q.eq("seasonId", season._id).gte("allDayStartDate", addDaysToDateKey(dateKey, -MAX_ALL_DAY_SPAN_DAYS)).lte("allDayStartDate", dateKey)).order("desc").take(TODAY_READ_LIMIT + 1);
  const openSessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", season._id).eq("state", "open")).take(TODAY_OPEN_SESSION_LIMIT + 1);
  // Meetings held today, whatever day their Calendar entry has since moved to.
  const heldToday = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id).gte("scheduledStart", day.start - MAX_CARRY_IN_MS).lt("scheduledStart", day.end)).order("desc").take(TODAY_READ_LIMIT + 1);
  if (startingToday.length > TODAY_READ_LIMIT || carriedIn.length > TODAY_READ_LIMIT || allDay.length > TODAY_READ_LIMIT || heldToday.length > TODAY_READ_LIMIT || openSessions.length > TODAY_OPEN_SESSION_LIMIT) {
    console.warn(`todayEvents read cap reached: startingToday=${startingToday.length} carriedIn=${carriedIn.length} allDay=${allDay.length} heldToday=${heldToday.length} openSessions=${openSessions.length}`);
  }
  const byId = new Map<Id<"timeclockOccurrences">, Doc<"timeclockOccurrences">>();
  for (const occurrence of [...startingToday.slice(0, TODAY_READ_LIMIT), ...carriedIn.slice(0, TODAY_READ_LIMIT)]) if (!occurrence.allDay && (occurrence.scheduledEnd ?? Number.NEGATIVE_INFINITY) > day.start && (occurrence.scheduledStart ?? Number.POSITIVE_INFINITY) < day.end) byId.set(occurrence._id, occurrence);
  for (const occurrence of allDay.slice(0, TODAY_READ_LIMIT)) if (occurrence.allDay && (occurrence.allDayEndDate ?? "") > dateKey) byId.set(occurrence._id, occurrence);
  for (const session of [...openSessions.slice(0, TODAY_OPEN_SESSION_LIMIT), ...heldToday.slice(0, TODAY_READ_LIMIT).filter(session => session.scheduledEnd > day.start)]) {
    if (byId.has(session.occurrenceId)) continue;
    const occurrence = await ctx.db.get(session.occurrenceId);
    if (occurrence) byId.set(occurrence._id, occurrence);
  }
  const rows = [];
  for (const occurrence of byId.values()) {
    const session = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", occurrence._id)).unique();
    // Held on another day, before its Calendar entry moved here: it is listed on the day it was held. One opened from an all-day
    // entry stays on each of that entry's days.
    if (session && session.state !== "open" && !(occurrence.allDay && openedFromAllDay(session)) && (session.scheduledStart >= day.end || session.effectiveEnd <= day.start)) continue;
    const state: "open" | "closed" | "cancelled" | "unopened" = session?.state ?? (occurrence.cancelled ? "cancelled" : "unopened");
    rows.push({ occurrenceId: occurrence._id, title: occurrence.title, allDay: occurrence.allDay, scheduledStart: session?.scheduledStart ?? occurrence.scheduledStart ?? null, scheduledEnd: session?.scheduledEnd ?? occurrence.scheduledEnd ?? null, effectiveEnd: session?.effectiveEnd ?? null, sessionId: session?._id ?? null, state, available: session?.state === "open" ? asOf < session.effectiveEnd : !occurrence.cancelled && !session && (occurrence.allDay || (occurrence.scheduledEnd ?? 0) > asOf), revision: session?.revision ?? occurrence.revision, needsReview: session?.needsReview ?? occurrence.needsReview, shownInApp: occurrence.eventId !== undefined });
  }
  return rows.sort((a, b) => (a.scheduledStart ?? 0) - (b.scheduledStart ?? 0) || a.title.localeCompare(b.title));
}

export const todayEvents = query({
  args: { asOf: v.number() }, returns: v.array(v.object({ occurrenceId, title: v.string(), allDay: v.boolean(), scheduledStart: v.union(v.number(), v.null()), scheduledEnd: v.union(v.number(), v.null()), effectiveEnd: v.union(v.number(), v.null()), sessionId: v.union(sessionId, v.null()), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled"), v.literal("unopened")), available: v.boolean(), revision: v.number(), needsReview: v.boolean(),
    /** Whether the meeting is an event in Venom Status. */
    shownInApp: v.boolean() })),
  handler: async (ctx, args) => {
    await operator(ctx);
    return await todayEventsFor(ctx, args.asOf);
  },
});

/** Unlock the Group clock-in view for this operator, console and meeting. A wrong PIN counts toward the PIN rate limit. */
export const unlockGroupClock = mutation({
  args: { profileId: v.string(), sessionId, pin: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); assertProfileId(args.profileId);
    const console = await ctx.db.query("timeclockConsoles").withIndex("by_profileId", q => q.eq("profileId", args.profileId)).unique();
    if (console?.selectedSessionId !== args.sessionId) return fail("STALE_CONSOLE", { revision: console?.revision ?? 0, selectedSessionId: console?.selectedSessionId ?? null });
    const checked = await liveSession(ctx, args.sessionId, Date.now());
    if (!checked.session) return fail(checked.expired ? "EXPIRED" : "FINISHED");
    if (!args.pin) return fail("PIN_REQUIRED");
    const existing = await ctx.db.query("timeclockGroupUnlocks").withIndex("by_actorId_and_sessionId_and_profileId", q => q.eq("actorId", actor._id).eq("sessionId", args.sessionId).eq("profileId", args.profileId)).unique();
    // Keep each session's unlock rows within one bounded cleanup (dropSessionUnlocks).
    if (!existing && (await ctx.db.query("timeclockGroupUnlocks").withIndex("by_sessionId", q => q.eq("sessionId", args.sessionId)).take(MAX_GROUP_UNLOCKS_PER_SESSION)).length >= MAX_GROUP_UNLOCKS_PER_SESSION) return fail("GROUP_UNLOCK_LIMIT", { limit: MAX_GROUP_UNLOCKS_PER_SESSION });
    const verified = await verifyTimeclockPin(ctx, actor, args.pin);
    if (!verified.ok) return pinFailure(verified.reason);
    if (existing) await ctx.db.patch(existing._id, { grantedAt: Date.now() });
    else await ctx.db.insert("timeclockGroupUnlocks", { actorId: actor._id, sessionId: args.sessionId, profileId: args.profileId, grantedAt: Date.now() });
    return good({ sessionId: args.sessionId });
  },
});

/** `asOf` is the caller's current time (queries do not read the clock); at or past the effective end the view is locked. */
export const groupClockStatus = query({
  args: { profileId: v.string(), sessionId, asOf: v.number() }, returns: v.object({ unlocked: v.boolean() }),
  handler: async (ctx, args) => {
    const actor = await operator(ctx); assertProfileId(args.profileId);
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.seasonId !== (await activeSeason(ctx))._id) return { unlocked: false };
    return { unlocked: await groupUnlocked(ctx, actor, session, args.profileId, args.asOf) };
  },
});

const expected = v.object({ studentId, intervalId: v.optional(v.union(v.id("timeclockIntervals"), v.null())), sessionId: v.optional(v.union(sessionId, v.null())) });
export const previewGroup = query({
  args: { sessionId, studentIds: v.array(studentId) }, returns: v.union(v.object({ ok: v.literal(false), code: v.string() }), v.object({ ok: v.literal(true), sessionRevision: v.number(), expected: v.array(v.object({ studentId, intervalId: v.union(v.id("timeclockIntervals"), v.null()), sessionId: v.union(sessionId, v.null()) })), conflicts: v.array(v.object({ studentId, sessionId, intervalId: v.optional(v.id("timeclockIntervals")) })) })),
  handler: async (ctx, args) => {
    await operator(ctx);
    if (args.studentIds.length > MAX_GROUP_SIZE || new Set(args.studentIds).size !== args.studentIds.length) throw new ConvexError("Invalid group size or duplicate student.");
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.state !== "open" || session.seasonId !== (await activeSeason(ctx))._id) return { ok: false as const, code: "FINISHED" };
    const locks = await Promise.all(args.studentIds.map(id => ctx.db.query("timeclockStudentLocks").withIndex("by_studentId", q => q.eq("studentId", id)).unique()));
    return { ok: true as const, sessionRevision: session.revision, expected: locks.map((lock, i) => ({ studentId: args.studentIds[i], intervalId: lock?.intervalId ?? null, sessionId: lock?.sessionId ?? null })), conflicts: locks.flatMap((lock, i) => lock?.sessionId && lock.sessionId !== args.sessionId ? [{ studentId: args.studentIds[i], sessionId: lock.sessionId, intervalId: lock.intervalId }] : []) };
  },
});

export const clockGroup = mutation({
  args: { sessionId, mode: v.union(v.literal("in"), v.literal("out"), v.literal("transfer")), expectedRevision: v.number(), expected: v.array(expected), pin: v.optional(v.string()), profileId: v.optional(v.string()), key: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); const now = Date.now();
    if (args.profileId !== undefined) assertProfileId(args.profileId);
    if (args.mode !== "out" && await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return fail("SEASON_TRANSITION");
    if (args.expected.length < 1 || args.expected.length > MAX_GROUP_SIZE || new Set(args.expected.map(x => x.studentId)).size !== args.expected.length) return fail("INVALID_GROUP");
    const fingerprint = JSON.stringify(["group", args.sessionId, args.mode, args.expectedRevision, args.expected]);
    return await command(ctx, actor, args.key, fingerprint, async () => {
      const checked = await liveSession(ctx, args.sessionId, now);
      if (!checked.session) return fail(checked.expired ? "EXPIRED" : "FINISHED");
      const session = checked.session;
      if (session.revision !== args.expectedRevision) return fail("STALE_SESSION", { revision: session.revision });
      // A transfer confirmation may outlive its source session. Settle that source
      // first, commit the close, and force the console to preview the new state.
      for (const item of args.expected) {
        const lock = await lockFor(ctx, item.studentId);
        if (lock?.sessionId && lock.sessionId !== session._id) {
          const source = await ctx.db.get(lock.sessionId);
          if (source?.state === "open" && now >= source.effectiveEnd) {
            await closeSession(ctx, source, source.effectiveEnd, "effective_end");
            return fail("STALE_STUDENT", { studentId: item.studentId });
          }
        }
      }
      const locks = await Promise.all(args.expected.map(x => lockFor(ctx, x.studentId)));
      for (let i = 0; i < args.expected.length; i++) {
        const expectedInterval = args.expected[i].intervalId;
        if ((locks[i]?.intervalId ?? null) !== (expectedInterval ?? null) || args.expected[i].sessionId !== undefined && (locks[i]?.sessionId ?? null) !== args.expected[i].sessionId) return fail("STALE_STUDENT", { studentId: args.expected[i].studentId });
        // A student removed from the roster (or whose name needs review) since the kiosk loaded it: a result, not a
        // throw, so the kiosk can say so instead of offering a retry that can never succeed.
        if (!await reviewedStudent(ctx, args.expected[i].studentId, session.seasonId)) return fail("STUDENT_UNAVAILABLE", { studentId: args.expected[i].studentId });
        if (args.mode === "in" && locks[i]?.intervalId) return fail(locks[i]?.sessionId === session._id ? "ALREADY_IN" : "TRANSFER_REQUIRED", { studentId: args.expected[i].studentId });
        if (args.mode === "out" && locks[i]?.sessionId !== session._id) return fail("NOT_IN_EVENT", { studentId: args.expected[i].studentId });
        if (args.mode === "transfer" && locks[i]?.sessionId === session._id) return fail("TRANSFER_CONFLICT", { studentId: args.expected[i].studentId });
      }
      // Transfers need the operator PIN on every request. Group clock-ins (more than one
      // student) need a PIN on the request or this operator's Group unlock for this console
      // and meeting (unlockGroupClock). A one-student clock-in is the individual tap and
      // stays PIN-free. A supplied PIN is always verified, so a wrong PIN is rejected even
      // when an unlock exists.
      const groupIn = args.mode === "in" && args.expected.length > 1;
      if (args.mode === "transfer" || args.pin !== undefined) {
        if (!args.pin) return fail("PIN_REQUIRED");
        const verified = await verifyTimeclockPin(ctx, actor, args.pin);
        if (!verified.ok) return pinFailure(verified.reason);
      } else if (groupIn && (args.profileId === undefined || !await groupUnlocked(ctx, actor, session, args.profileId, now))) return fail("PIN_REQUIRED");
      if (args.mode !== "out") {
        const alreadyOpen = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(MAX_GROUP_SIZE + 1);
        if (alreadyOpen.length + args.expected.length > MAX_GROUP_SIZE) return fail("EVENT_CAPACITY", { limit: MAX_GROUP_SIZE });
        // Checked for the whole request before any write, so a refusal changes nobody and a transfer keeps its source open.
        for (const { studentId: student } of args.expected) {
          const clockIns = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", session._id).eq("studentId", student)).take(MAX_CLOCK_INS_PER_STUDENT);
          if (clockIns.length >= MAX_CLOCK_INS_PER_STUDENT) return fail("CLOCK_IN_LIMIT", { studentId: student, limit: MAX_CLOCK_INS_PER_STUDENT });
        }
      }
      const changedSessions = new Set<Id<"timeclockSessions">>();
      for (let i = 0; i < args.expected.length; i++) {
        const student = args.expected[i].studentId; const lock = locks[i];
        if (lock?.intervalId) {
          const interval = await ctx.db.get(lock.intervalId);
          if (!interval || interval.outAt !== undefined) throw new ConvexError("Active interval pointer is inconsistent.");
          await closeInterval(ctx, interval, now, args.mode === "transfer" ? "transfer" : "operator", actor._id);
          changedSessions.add(interval.sessionId);
        }
        if (args.mode !== "out") {
          const interval = await ctx.db.insert("timeclockIntervals", { sessionId: session._id, studentId: student, inAt: now, openedBy: actor._id, openCommandKey: args.key, scheduleRevision: session.revision });
          await putLock(ctx, student, session._id, interval);
          changedSessions.add(session._id);
        }
      }
      // D-6: taps on an open session leave its report state alone; closeSession invalidates it.
      for (const changedSession of changedSessions) await invalidateAttendanceSessionAfterTap(ctx, changedSession);
      return good({ at: now, count: args.expected.length });
    });
  },
});

export const clockOutAll = mutation({
  args: { sessionId, expectedRevision: v.number(), key: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); const now = Date.now();
    return await command(ctx, actor, args.key, JSON.stringify(["outAll", args.sessionId, args.expectedRevision]), async () => {
      const checked = await liveSession(ctx, args.sessionId, now);
      if (!checked.session) return fail(checked.expired ? "EXPIRED" : "FINISHED");
      if (checked.session.revision !== args.expectedRevision) return fail("STALE_SESSION", { revision: checked.session.revision });
      const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", args.sessionId).eq("outAt", undefined)).take(MAX_GROUP_SIZE + 1);
      if (open.length > MAX_GROUP_SIZE) return fail("GROUP_TOO_LARGE", { limit: MAX_GROUP_SIZE });
      for (const interval of open) await closeInterval(ctx, interval, now, "operator_all", actor._id);
      if (open.length) await invalidateAttendanceSessionAfterTap(ctx, args.sessionId);
      return good({ at: now, count: open.length });
    });
  },
});

export const extend = mutation({
  args: { sessionId, halfHours: v.number(), expectedRevision: v.number(), pin: v.string(), key: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); const now = Date.now();
    if (await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return fail("SEASON_TRANSITION");
    return await command(ctx, actor, args.key, JSON.stringify(["extend", args.sessionId, args.halfHours, args.expectedRevision]), async () => {
      const checked = await liveSession(ctx, args.sessionId, now);
      if (!checked.session) return fail(checked.expired ? "EXPIRED" : "FINISHED");
      const session = checked.session;
      if (session.revision !== args.expectedRevision) return fail("STALE_SESSION", { revision: session.revision });
      const addedMs = args.halfHours * HALF_HOUR_MS;
      if (!Number.isInteger(args.halfHours) || args.halfHours < 1 || session.extensionMs + addedMs > MAX_EXTENSION_MS) return fail("EXTENSION_LIMIT");
      const verified = await verifyTimeclockPin(ctx, actor, args.pin);
      if (!verified.ok) return pinFailure(verified.reason);
      const end = session.effectiveEnd + addedMs; const revision = session.revision + 1;
      await ctx.db.patch(session._id, { extensionMs: session.extensionMs + addedMs, effectiveEnd: end, revision });
      await invalidateAttendanceSession(ctx, session._id);
      await ctx.db.insert("timeclockExtensions", { sessionId: session._id, actorId: actor._id, at: now, addedMs, previousEnd: session.effectiveEnd, newEnd: end, commandKey: args.key });
      await scheduleClose(ctx, session, end, revision);
      return good({ effectiveEnd: end, extensionMs: session.extensionMs + addedMs, revision });
    });
  },
});

/**
 * Coach only, with the operator PIN: ends the event now, for good. Everyone still clocked in is clocked out at the same
 * moment. scheduledEnd and effectiveEnd stay as they were, so a Coach can still correct times up to the original end.
 */
export const endEvent = mutation({
  args: { sessionId, expectedRevision: v.number(), pin: v.string(), key: v.string() }, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await operator(ctx); const now = Date.now();
    if (actor.role !== "coach") return fail("COACH_ONLY");
    // No season-change check: like clocking out, ending an event stays available then, because the change can finish
    // only once every event has closed.
    return await command(ctx, actor, args.key, JSON.stringify(["end", args.sessionId, args.expectedRevision]), async () => {
      const checked = await liveSession(ctx, args.sessionId, now);
      if (!checked.session) return fail(checked.expired ? "EXPIRED" : "FINISHED");
      const session = checked.session;
      if (session.revision !== args.expectedRevision) return fail("STALE_SESSION", { revision: session.revision });
      // A Team Calendar event can be opened before it starts. Ending is final, so it is available only from the start.
      if (now < session.scheduledStart) return fail("NOT_STARTED");
      const verified = await verifyTimeclockPin(ctx, actor, args.pin);
      if (!verified.ok) return pinFailure(verified.reason);
      // clockGroup keeps an event at or below MAX_GROUP_SIZE people clocked in, so this closes in one transaction and
      // nobody can clock in partway. Above that size it is refused, as clockOutAll does, instead of ending in batches.
      const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(MAX_GROUP_SIZE + 1);
      if (open.length > MAX_GROUP_SIZE) return fail("GROUP_TOO_LARGE", { limit: MAX_GROUP_SIZE });
      await closeSession(ctx, session, now, "coach_ended", false, actor._id);
      // Keeps who ended the event after the command receipt is deleted, also when nobody was clocked in.
      await audit(ctx, actor, "timeclockSession", session._id, "eventEnded", { revision: session.revision, effectiveEnd: session.effectiveEnd }, { closedAt: now, clockedOut: open.length });
      return good({ at: now, count: open.length, sessionId: session._id });
    });
  },
});

/** One student's time at one meeting. `subteamRule` is present only for a meeting for certain subteams, where `qualifies` (the whole team's rule) doesn't decide. */
export const summary = query({
  args: { sessionId, studentId, asOf: v.number() }, returns: v.union(v.null(), v.object({ sessionId, studentId, state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), totalMs: v.number(), earlyMs: v.number(), scheduledMs: v.number(), extendedMs: v.number(), longestScheduledMs: v.number(), qualifies: v.boolean(), intervalCount: v.number(), needsReview: v.boolean(), subteamRule: v.optional(v.object({ there: v.boolean(), short: v.boolean() })) })),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const intervals = await effectiveIntervals(ctx, session, args.studentId, args.asOf);
    const capped = intervals.map(x => ({ inAt: x.inAt, outAt: Math.min(x.outAt, args.asOf) })).filter(x => x.outAt > x.inAt);
    return { sessionId: session._id, studentId: args.studentId, state: session.state, ...classifiedTime(capped, session.scheduledStart, session.scheduledEnd, session.effectiveEnd), intervalCount: capped.length, needsReview: session.needsReview, ...(isSubteamMeeting(session) ? { subteamRule: { there: wasAtSubteamMeeting(capped, session), short: tooShortForSubteams(session) } } : {}) };
  },
});

export const correctionEvidence = query({
  args: { sessionId, studentId },
  returns: v.object({ intervals: v.array(v.object({ intervalId: v.id("timeclockIntervals"), inAt: v.number(), outAt: v.union(v.number(), v.null()), openedBy: v.id("appUsers"), closedBy: v.union(v.id("appUsers"), v.null()), closeReason: v.union(v.string(), v.null()) })), corrections: v.array(v.object({ correctionId: v.id("timeclockCorrections"), originalIntervalId: v.union(v.id("timeclockIntervals"), v.null()), targetCorrectionId: v.union(v.id("timeclockCorrections"), v.null()), kind: v.union(v.literal("add"), v.literal("replace"), v.literal("void")), inAt: v.union(v.number(), v.null()), outAt: v.union(v.number(), v.null()), reason: v.string(), actorId: v.id("appUsers"), at: v.number() })) }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    const session = await ctx.db.get(args.sessionId);
    if (!session) throw new ConvexError("Event session not found.");
    const originals = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", args.sessionId).eq("studentId", args.studentId)).take(501);
    const corrections = await ctx.db.query("timeclockCorrections").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", args.sessionId).eq("studentId", args.studentId)).take(501);
    if (originals.length > 500 || corrections.length > 500) throw new ConvexError("Attendance history exceeds the review limit.");
    return { intervals: originals.map(x => ({ intervalId: x._id, inAt: x.inAt, outAt: x.outAt ?? null, openedBy: x.openedBy, closedBy: x.closedBy ?? null, closeReason: x.closeReason ?? null })), corrections: corrections.map(x => ({ correctionId: x._id, originalIntervalId: x.originalIntervalId ?? null, targetCorrectionId: x.targetCorrectionId ?? null, kind: x.kind, inAt: x.inAt ?? null, outAt: x.outAt ?? null, reason: x.reason, actorId: x.actorId, at: x.at })) };
  },
});

export const intervalCorrectionArgs = { sessionId, studentId, originalIntervalId: v.optional(v.id("timeclockIntervals")), targetCorrectionId: v.optional(v.id("timeclockCorrections")), kind: v.union(v.literal("add"), v.literal("replace"), v.literal("void")), inAt: v.optional(v.number()), outAt: v.optional(v.number()), reason: v.string(), key: v.string() };

export async function applyIntervalCorrection(ctx: MutationCtx, actor: AppUser, args: Infer<typeof _intervalCorrectionValidator>): Promise<Result> {
      const session = await ctx.db.get(args.sessionId);
      if (!session || session.state === "open") return fail("SESSION_OPEN");
      const reason = args.reason.trim(); if (reason.length < 5 || reason.length > 1000) return fail("REASON_REQUIRED");
      if (args.kind === "add" && (args.originalIntervalId || args.targetCorrectionId) || args.kind !== "add" && Number(Boolean(args.originalIntervalId)) + Number(Boolean(args.targetCorrectionId)) !== 1) return fail("INVALID_CORRECTION");
      // A Coach can end an event early, so its effective end may still be ahead: a clock-out must also have happened already.
      if (args.kind !== "void" && (!Number.isFinite(args.inAt) || !Number.isFinite(args.outAt) || args.inAt! < 0 || args.outAt! > Math.min(session.effectiveEnd, Date.now()) || args.outAt! <= args.inAt!)) return fail("INVALID_TIME");
      const student = await ctx.db.get(args.studentId);
      if (!student || student.seasonId !== session.seasonId) return fail("INVALID_STUDENT");
      if (args.originalIntervalId) {
        const original = await ctx.db.get(args.originalIntervalId);
        if (!original || original.sessionId !== session._id || original.studentId !== args.studentId) return fail("INVALID_INTERVAL");
      }
      if (args.targetCorrectionId) {
        const target = await ctx.db.get(args.targetCorrectionId);
        if (!target || target.kind !== "add" || target.sessionId !== session._id || target.studentId !== args.studentId) return fail("INVALID_CORRECTION_TARGET");
      }
      const proposed = await effectiveIntervals(ctx, session, args.studentId, Date.now(), args);
      try { assertNoOverlap(proposed); } catch { return fail("OVERLAP"); }
      // Cross-event overlap validation includes active intervals and corrected history.
      const otherOriginals = await ctx.db.query("timeclockIntervals").withIndex("by_studentId_and_inAt", q => q.eq("studentId", args.studentId)).take(501);
      const otherCorrections = await ctx.db.query("timeclockCorrections").withIndex("by_studentId_and_at", q => q.eq("studentId", args.studentId)).take(501);
      if (otherOriginals.length > 500 || otherCorrections.length > 500) return fail("HISTORY_LIMIT");
      // The scan above is complete here, so this counts every correction saved for this meeting.
      if (otherCorrections.filter(x => x.sessionId === session._id).length >= MAX_CORRECTIONS_PER_STUDENT) return fail("HISTORY_LIMIT");
      const otherSessionIds = new Set<Id<"timeclockSessions">>([...otherOriginals.map(x => x.sessionId), ...otherCorrections.map(x => x.sessionId)]);
      otherSessionIds.delete(session._id);
      for (const otherSessionId of otherSessionIds) {
        const otherSession = await ctx.db.get(otherSessionId);
        if (!otherSession) continue;
        const effective = await effectiveIntervals(ctx, otherSession, args.studentId, Date.now());
        for (const next of proposed) for (const previous of effective) if (next.inAt < previous.outAt && previous.inAt < next.outAt) return fail("CROSS_EVENT_OVERLAP");
      }
      const id = await ctx.db.insert("timeclockCorrections", { sessionId: session._id, studentId: args.studentId, originalIntervalId: args.originalIntervalId, targetCorrectionId: args.targetCorrectionId, kind: args.kind, inAt: args.inAt, outAt: args.outAt, reason, actorId: actor._id, at: Date.now(), commandKey: args.key });
      await invalidateAttendanceSession(ctx, session._id);
      return good({ correctionId: id });
}
const _intervalCorrectionValidator = v.object(intervalCorrectionArgs);

export const correctInterval = mutation({
  args: intervalCorrectionArgs, returns: commandResult,
  handler: async (ctx, args): Promise<Result> => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    // Check before command replay so an archived season cannot return a prior
    // success as if a correction were still accepted.
    const season = await activeSeason(ctx);
    if (await timeclockTransitionLocked(ctx, season._id)) return fail("SEASON_TRANSITION");
    const currentSession = await ctx.db.get(args.sessionId);
    if (!currentSession || currentSession.seasonId !== season._id) return fail("INVALID_SESSION");
    return await command(ctx, actor, args.key, JSON.stringify(["correct", args.sessionId, args.studentId, args.originalIntervalId, args.targetCorrectionId, args.kind, args.inAt, args.outAt, args.reason]), async () => {
      // Idempotent without its receipt (receipts are purged after 7 days): a correction saved with this key is returned, never saved twice.
      const saved = (await ctx.db.query("timeclockCorrections").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", args.sessionId).eq("studentId", args.studentId)).take(501)).find(row => row.commandKey === args.key && row.actorId === actor._id);
      if (saved) {
        const same = saved.kind === args.kind && saved.originalIntervalId === args.originalIntervalId && saved.targetCorrectionId === args.targetCorrectionId && saved.inAt === args.inAt && saved.outAt === args.outAt && saved.reason === args.reason.trim();
        return same ? good({ correctionId: saved._id }) : fail("KEY_REUSED");
      }
      return applyIntervalCorrection(ctx, actor, args);
    });
  },
});

/** D-10: command receipts are kept at least 7 days. */
export const COMMAND_RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const COMMAND_RECEIPT_PURGE_BATCH = 100;
// Kinds whose retry is safe without a receipt: "open" finds the existing session, "manual" and "correct" find what their
// key made, and "historicalAttendance" is refused by the session revision check.
const RECEIPT_KINDS_SAFE_WITHOUT_RECEIPT = new Set(["open", "manual", "correct", "historicalAttendance"]);
// Kinds that act on an open session: a retry against a closed (or missing) session is refused before any write.
const RECEIPT_KINDS_NEEDING_OPEN_SESSION = new Set(["group", "outAll", "extend", "end"]);

async function receiptCanBeDeleted(ctx: MutationCtx, receipt: Doc<"timeclockCommands">) {
  let request: unknown;
  try { request = JSON.parse(receipt.fingerprint); } catch { return false; }
  if (!Array.isArray(request)) return false;
  const kind = String(request[0]);
  if (RECEIPT_KINDS_SAFE_WITHOUT_RECEIPT.has(kind)) return true;
  if (!RECEIPT_KINDS_NEEDING_OPEN_SESSION.has(kind)) return false; // unknown kind: keep
  const id = typeof request[1] === "string" ? ctx.db.normalizeId("timeclockSessions", request[1]) : null;
  const session = id ? await ctx.db.get(id) : null;
  return session?.state !== "open";
}

/**
 * Daily (crons.ts): deletes receipts older than 7 days whose command can no longer apply twice (see the kind sets
 * above); receipts of a session that is still open stay until it closes. Pages by creation time and continues
 * itself; with nothing old it reads no receipt.
 */
export const purgeCommandReceipts = internalMutation({
  args: { cutoff: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const cutoff = args.cutoff ?? Date.now() - COMMAND_RECEIPT_RETENTION_MS;
    const page = await ctx.db.query("timeclockCommands").withIndex("by_at", q => q.lt("at", cutoff)).paginate({ numItems: COMMAND_RECEIPT_PURGE_BATCH, cursor: args.cursor ?? null });
    for (const receipt of page.page) if (await receiptCanBeDeleted(ctx, receipt)) await ctx.db.delete(receipt._id);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.timeclock.purgeCommandReceipts, { cutoff, cursor: page.continueCursor });
    return null;
  },
});
