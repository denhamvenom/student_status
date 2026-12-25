import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { tokenHash } from "./invitationIdentity";
import { MAX_GROUP_SIZE } from "./timeclock";

/** Bounded VenomTime reads for look-ups outside the console. Read only. */

/** Open sessions and open clock-ins read, as Coach Home's "Who's here now" (coachHome.whoIsHere). */
const MAX_OPEN_SESSIONS = 20;
const MAX_OPEN_INTERVALS = 500;

/**
 * Active students of the season who are clocked in now, each with the session and time of the earliest open clock-in. A session
 * at or past its effective end counts as closed. `truncated` is true when a read cap was reached, so some may be missing.
 */
export async function clockedInNow(ctx: QueryCtx, seasonId: Id<"seasons">, now: number) {
  let truncated = false;
  const sessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", seasonId).eq("state", "open")).take(MAX_OPEN_SESSIONS + 1);
  if (sessions.length > MAX_OPEN_SESSIONS) truncated = true;
  const visits = new Map<Id<"students">, { session: Doc<"timeclockSessions">; inAt: number }>();
  let read = 0;
  for (const session of sessions.slice(0, MAX_OPEN_SESSIONS)) {
    if (now >= session.effectiveEnd) continue;
    const budget = Math.min(MAX_GROUP_SIZE * 2, MAX_OPEN_INTERVALS - read);
    if (budget <= 0) { truncated = true; break; }
    const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(budget + 1);
    if (open.length > budget) truncated = true;
    const counted = open.slice(0, budget);
    read += counted.length;
    for (const interval of counted) {
      const earlier = visits.get(interval.studentId);
      if (!earlier || interval.inAt < earlier.inAt) visits.set(interval.studentId, { session, inAt: interval.inAt });
    }
  }
  const rows: { student: Doc<"students">; session: Doc<"timeclockSessions">; inAt: number }[] = [];
  for (const [studentId, visit] of visits) {
    const student = await ctx.db.get(studentId);
    if (student?.active && student.seasonId === seasonId) rows.push({ student, ...visit });
  }
  return { rows, truncated };
}

/**
 * VenomTime's own entries for this event's Team Calendar entry. The Calendar entry is the one on the event, any it has claimed
 * (the other way round from timeclock.openOccurrence), or, for an event Venom Status is still adding to Team Calendar, the id
 * the push gives it (eventCalendar.push), in case the entry exists there before the event has recorded it.
 */
export async function eventOccurrences(ctx: QueryCtx, event: Doc<"events">) {
  const entries = new Set<string>(event.calendarEventId ? [event.calendarEventId] : []);
  for (const claim of await ctx.db.query("eventCalendarClaims").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(5)) entries.add(claim.calendarEventId);
  if (event.calendarChoice === "create" && !event.calendarEventId) entries.add(`ss${(await tokenHash(event._id)).slice(0, 40)}`);
  const occurrences: Doc<"timeclockOccurrences">[] = [];
  for (const entry of entries) {
    const occurrence = await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "calendar").eq("sourceKey", entry)).unique();
    if (occurrence) occurrences.push(occurrence);
  }
  return occurrences;
}

/** The session VenomTime has open for this event's Team Calendar entry, or null. */
export async function openSessionForEvent(ctx: QueryCtx, event: Doc<"events">) {
  for (const occurrence of await eventOccurrences(ctx, event)) {
    const session = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", occurrence._id)).unique();
    if (session?.state === "open") return session;
  }
  return null;
}

/**
 * Up to `limit` students with a clock-in or a Coach correction in this session, in studentId order after `after`, each marked
 * `corrected` when a correction is saved. A skip scan (as timeclockRoster.clockActivity): one document per student from each
 * table however many visits they have, so a big event is never read whole.
 */
export async function sessionStudentsPage(ctx: QueryCtx, sessionId: Id<"timeclockSessions">, after: Id<"students"> | null, limit: number) {
  const students: { studentId: Id<"students">; corrected: boolean }[] = [];
  let last = after;
  // One student past the page shows whether another page follows.
  while (students.length <= limit) {
    const bound: Id<"students"> | null = last;
    const visit: Doc<"timeclockIntervals"> | null = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => bound === null ? q.eq("sessionId", sessionId) : q.eq("sessionId", sessionId).gt("studentId", bound)).first();
    const correction: Doc<"timeclockCorrections"> | null = await ctx.db.query("timeclockCorrections").withIndex("by_sessionId_and_studentId", q => bound === null ? q.eq("sessionId", sessionId) : q.eq("sessionId", sessionId).gt("studentId", bound)).first();
    // The lower of the two ids comes next; a student added by a correction alone has no clock-in.
    const next: Id<"students"> | undefined = visit && (!correction || visit.studentId < correction.studentId) ? visit.studentId : correction?.studentId;
    if (!next) break;
    students.push({ studentId: next, corrected: correction?.studentId === next });
    last = next;
  }
  return { students: students.slice(0, limit), isDone: students.length <= limit };
}
