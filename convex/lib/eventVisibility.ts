import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { linkedStudents, type AppUser } from "./access";
import { eventVisibleToStudents, studentCanAccessEvent } from "./eventAudience";
import { resolveAudience, studentMatchesSubteams } from "./eventAudienceRules";
import { familyEvent, type FamilyEvent } from "./eventProjection";
import { currentSeasonLinkedStudentsPage } from "./seasonFamilyLinks";
import { participationByEvent } from "./studentParticipation";
import { eventForOccurrence } from "./timeclockReads";

/**
 * Which events a Student or Parent may see (event list, event detail, shifts, signup questions). One rule everywhere:
 *
 * - a legacy event (no audience saved) is visible;
 * - a Mentors-only event is never visible on a direct read;
 * - otherwise the event's audience must include one of the viewer's students, or one of them must be on it;
 * - while a Parent's season-scoped Family links can't load (backfill incomplete or a link needing review) the Parent sees a
 *   targeted event only when a linked student is actually on it (not withdrawn) — never on audience alone.
 */

export const EVENT_UNAVAILABLE = "This event is no longer available. It may have moved to Past events. Reload to see current events.";

/** The student's participation row on one event (point lookup, so no per-student scan cap can hide an event). */
export async function participationOn(ctx: QueryCtx, eventId: Id<"events">, studentId: Id<"students">) {
  return await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).first();
}

/**
 * A Parent's active-season, active linked students read from the per-student family links (bounded). Used only where the
 * season-scoped Family link pages can't load, and only to find events a student is actually on: studentAccess authorizes a
 * Parent with the same links.
 */
export async function parentLinkedStudentsFallback(ctx: QueryCtx, parentUserId: Id<"appUsers">, seasonId: Id<"seasons">) {
  const links = await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", parentUserId)).take(100);
  const students: Doc<"students">[] = [];
  for (const link of links) {
    if (!link.active) continue;
    const student = await ctx.db.get(link.studentId);
    if (student && student.active && student.seasonId === seasonId && !students.some(row => row._id === student._id)) students.push(student);
  }
  return students;
}

/** The Parent's season-scoped linked students, or null while Family links can't load (callers then fail closed). */
export async function parentLinkedStudentsOrNull(ctx: QueryCtx): Promise<Doc<"students">[] | null> {
  // One page of 50 linked students (a family never has more; Convex allows one paginated read per query).
  try { return (await currentSeasonLinkedStudentsPage(ctx, { cursor: null, numItems: 50 })).page; } catch { return null; }
}

/**
 * Audience or participation for these students. `anyStatus` counts withdrawn rows too (the event list's long-standing rule).
 */
export async function eventVisibleFor(ctx: QueryCtx, event: Doc<"events">, students: Doc<"students">[], anyStatus: boolean) {
  if (resolveAudience(event).legacy) return true;
  for (const student of students) if (await studentCanAccessEvent(ctx, event, student)) return true;
  return await onEventFor(ctx, event, students, anyStatus);
}

/** Whether one of the students has a participation row on the event (withdrawn rows count only with `anyStatus`). */
export async function onEventFor(ctx: QueryCtx, event: Doc<"events">, students: Doc<"students">[], anyStatus: boolean) {
  for (const student of students) {
    const row = await participationOn(ctx, event._id, student._id);
    if (row && (anyStatus || row.status !== "withdrawn")) return true;
  }
  return false;
}

/**
 * Whether a Student or Parent may read about a meeting VenomTime opened, by its event's audience. One started on VenomTime
 * without an event goes by the subteams it was for; any other without an event is the whole team's. One the student has clock
 * times in is always theirs to see. Coaches see every meeting.
 */
export async function familySeesMeeting(ctx: QueryCtx, user: AppUser, student: Doc<"students">, session: Doc<"timeclockSessions">, occurrence: Doc<"timeclockOccurrences"> | null) {
  if (user.role === "coach" || !occurrence) return true;
  const event = await eventForOccurrence(ctx, occurrence);
  if (event ? resolveAudience(event).kind !== "mentorsOnly" && await eventVisibleFor(ctx, event, [student], true)
    : occurrence.source !== "manual" || !session.subteams?.length || (student.active && studentMatchesSubteams(student, session.subteams))) return true;
  const visit = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", session._id).eq("studentId", student._id)).first();
  return visit !== null || await ctx.db.query("timeclockCorrections").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", session._id).eq("studentId", student._id)).first() !== null;
}

/**
 * Direct reads of one event by a Student or Parent (detail, shifts, signup questions). `student` is the student the caller
 * already authorized (studentAccess/ownStudent), or null to use all of the viewer's students. Staff are not checked here.
 */
export async function studentOrParentCanSeeEvent(ctx: QueryCtx, user: AppUser, event: Doc<"events">, student: Doc<"students"> | null): Promise<boolean> {
  if (user.role !== "student" && user.role !== "parent") return true;
  const audience = resolveAudience(event);
  if (audience.legacy) return true;
  if (audience.kind === "mentorsOnly") return false;
  if (user.role === "student") return await eventVisibleFor(ctx, event, student ? [student] : await linkedStudents(ctx, user), true);
  const linked = await parentLinkedStudentsOrNull(ctx);
  if (linked) return await eventVisibleFor(ctx, event, student ? [student] : linked, true);
  // Fail closed, exactly like app.listEvents: only an event a linked student is actually on.
  return await onEventFor(ctx, event, student ? [student] : await parentLinkedStudentsFallback(ctx, user._id, event.seasonId), false);
}

export async function requireStudentOrParentCanSeeEvent(ctx: QueryCtx, user: AppUser, event: Doc<"events">, student: Doc<"students"> | null) {
  if (!await studentOrParentCanSeeEvent(ctx, user, event, student)) throw new ConvexError(EVENT_UNAVAILABLE);
}

/*
 * Date-window reads for Student Home and the Student and Parent Events list (efficiency plan P1-5). They read only the events
 * that start inside the range they show, so a new or changed event later in the season does not re-run those screens, and a long
 * season of meetings never cuts the list silently: later events are one "Show more events" away.
 */

/** Home and the first page of the family Events list cover current events starting within this many days of the browser's day. */
export const EVENT_WINDOW_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Most events one window (or one fixed page) returns; a window that holds more says so (`complete: false`) and pages on. */
export const EVENT_WINDOW_LIMIT = 200;
/** Events per "Show more events" page after the window. */
export const EVENT_PAGE_LIMIT = 50;
/** Events that share the last start time of a full page are kept together, up to this many. */
const EVENT_TIE_LIMIT = 200;
/** A browser day more than this far from the season start is treated as the nearest plausible day. */
const PLAUSIBLE_SEASON_SPAN_MS = 2 * 366 * DAY_MS;

/** Noon UTC on the browser's America/Chicago calendar day ("2026-10-27"), or null when the day is not a real date. */
export function asOfFromChicagoDay(day: string): number | null {
  const at = Date.parse(`${day}T12:00:00.000Z`); // noon UTC is the same calendar day in Chicago
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== day) return null;
  return at;
}

/**
 * The window's start, from the browser's day clamped to a plausible range (like plausibleAsOf): not before the season starts
 * and not more than two years after it. A wrong client clock can only move the window within the season; it never changes
 * which events a viewer may see.
 */
export function plausibleWindowStart(asOf: number, season: Pick<Doc<"seasons">, "startsAt">) {
  return Math.min(Math.max(asOf, season.startsAt), season.startsAt + PLAUSIBLE_SEASON_SPAN_MS);
}

/** The last start time (inclusive) of the window that starts on `asOf`. */
export function eventWindowEnd(asOf: number) {
  return asOf + EVENT_WINDOW_DAYS * DAY_MS;
}

type EventRange = { after?: number; through?: number };

/** Current (not archived) events by start time. Not archived already means not ended (the archive sweep moves ended events). */
function currentEventsIn(ctx: QueryCtx, seasonId: Id<"seasons">, range: EventRange) {
  const { after, through } = range;
  return ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => {
    const current = q.eq("seasonId", seasonId).eq("archived", false);
    if (after !== undefined && through !== undefined) return current.gt("startsAt", after).lte("startsAt", through);
    if (after !== undefined) return current.gt("startsAt", after);
    if (through !== undefined) return current.lte("startsAt", through);
    return current;
  });
}

/**
 * A season's current (not archived) events starting after `after` (exclusive) and through `through` (inclusive), soonest
 * first, at most `limit` of them plus any that share the last start time. An event under way (started, not yet archived) is
 * in the first range. Nothing outside the range is read, except one event after `through` when `checkLater` asks whether a
 * later page exists.
 *
 * - `readThrough`: every current event starting at or before this time (and after `after`) is in `events`.
 * - `complete`: the whole range was read (false when `limit` cut it).
 * - `nextAfter`: where the next page starts (pass it as `after`), or null when no later event exists (or `checkLater` was off
 *   and the range was complete).
 * - `cut`: more than EVENT_TIE_LIMIT events share the page's last start time, so some of them are missing. Screens say so.
 *
 * Paging positions (`nextAfter`, `complete`) are worked out before the audience filter, so a Student or Parent can tell that
 * events they may not see exist and roughly when (a short page, or a page break at a start time none of their rows has). They
 * never get the hidden events' names, ids or signups. Accepted in efficiency plan P1-5 (docs/SENSITIVE_PATHS.md).
 */
export async function seasonEventRange(ctx: QueryCtx, seasonId: Id<"seasons">, options: EventRange & { limit: number; checkLater?: boolean }) {
  const { after, through, limit } = options;
  const rows = await currentEventsIn(ctx, seasonId, { after, through }).take(limit + 1);
  if (rows.length <= limit) {
    const readThrough = through ?? Number.POSITIVE_INFINITY;
    const later = options.checkLater && through !== undefined ? await currentEventsIn(ctx, seasonId, { after: through }).first() : null;
    return { events: rows, readThrough, complete: true, nextAfter: later ? through! : null, cut: false };
  }
  // A full page ends at the last kept start time; events that share it are read together, so the next page (after that time)
  // cannot skip any of them.
  const boundary = rows[limit - 1].startsAt;
  if (rows[limit].startsAt !== boundary) return { events: rows.slice(0, limit), readThrough: boundary, complete: false, nextAfter: boundary, cut: false };
  const ties = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => q.eq("seasonId", seasonId).eq("archived", false).eq("startsAt", boundary)).take(EVENT_TIE_LIMIT + 1);
  const events = [...rows.slice(0, limit).filter(event => event.startsAt < boundary), ...ties.slice(0, EVENT_TIE_LIMIT)];
  return { events, readThrough: boundary, complete: false, nextAfter: boundary, cut: ties.length > EVENT_TIE_LIMIT };
}

/** One student's view of some events: their participation row (any status) and whether the event is for them. */
export type StudentEventView = { event: Doc<"events">; participation: Doc<"participants"> | null; forStudent: boolean };

/**
 * The one visible-events pass for a student, shared by Student Home and the Events list: a point lookup of the student's row
 * on each event, then the unchanged audience rule (a legacy event, an event whose audience includes the student, or one the
 * student has a row on, withdrawn included).
 */
export async function studentEventViews(ctx: QueryCtx, student: Doc<"students">, events: readonly Doc<"events">[]): Promise<StudentEventView[]> {
  const participations = await participationByEvent(ctx, student._id, events.map(event => event._id));
  const onEvent = new Set(participations.keys());
  const views: StudentEventView[] = [];
  for (const event of events) views.push({ event, participation: participations.get(event._id) ?? null, forStudent: await eventVisibleToStudents(ctx, event, [student], onEvent) });
  return views;
}

export type FamilyEventRow = { event: FamilyEvent; participation: Doc<"participants">["status"] | null };

/**
 * A Student's event-list rows (app.listEvents' Student rule): events for them, except an assigned event they are not on (or
 * withdrew from). Rows keep the input order.
 */
export function studentListRows(views: readonly StudentEventView[]): FamilyEventRow[] {
  return views
    .filter(view => !view.event.archived && view.forStudent && !(view.event.signupMode === "assigned" && !(view.participation && view.participation.status !== "withdrawn")))
    .map(view => ({ event: familyEvent(view.event), participation: view.participation?.status ?? null }));
}

/**
 * A Parent's event-list rows (app.listEvents' Parent rule), participation null: events for any linked student. While the
 * Parent's Family links can't load, only legacy events and events a linked student is actually on (not withdrawn).
 */
export async function parentListRows(ctx: QueryCtx, parentUserId: Id<"appUsers">, seasonId: Id<"seasons">, events: readonly Doc<"events">[]): Promise<FamilyEventRow[]> {
  const visible: FamilyEventRow[] = [];
  const linked = await parentLinkedStudentsOrNull(ctx);
  if (!linked) {
    // Fail closed while Family links are being prepared or need review: only legacy events and events a linked student is
    // actually on. Targeted, subteam and Mentors-only events are never shown on audience alone.
    const fallback = await parentLinkedStudentsFallback(ctx, parentUserId, seasonId);
    for (const event of events) {
      if (event.archived) continue;
      if (resolveAudience(event).legacy || await onEventFor(ctx, event, fallback, false)) visible.push({ event: familyEvent(event), participation: null });
    }
    return visible;
  }
  for (const event of events) if (!event.archived && await eventVisibleFor(ctx, event, linked, true)) visible.push({ event: familyEvent(event), participation: null });
  return visible;
}
