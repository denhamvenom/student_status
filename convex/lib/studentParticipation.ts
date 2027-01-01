import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/**
 * Reads of "which events is this student on" that never read the student's whole participation history.
 *
 * A student's `participants` rows grow by one per Whole Team meeting, and archived events keep their rows, so reading them
 * `by_studentId` and cutting the list (take(200)) silently hid current events once a season was long enough. Screens with few
 * events look each one up. A report over hundreds of events reads the student's rows in one query (`ownParticipations`, or
 * `confirmedForShownStudents`), and says it cannot answer rather than cut them.
 */

/** Current (not archived) events of one season; far above a real season (one season of meetings is about 100). */
export const CURRENT_EVENT_BOUND = 1000;
/** Confirmed sign-ups read per event before switching to per-student lookups; above any real roster. */
const CONFIRMED_PER_EVENT_BOUND = 600;
/** Most (event, student) point lookups `confirmedForShownStudents` makes; each reads at most one document. */
export const PAIR_LOOKUP_LIMIT = 2000;
export const SHOWN_STUDENTS_TOO_BIG = "This report has too many events and students to show at once. Ask a Coach for the full list.";

/**
 * A season's current (not archived) events, soonest-ending first. `complete` is false only above CURRENT_EVENT_BOUND; the list
 * then holds the soonest-ending events, a superset of `app.listEvents` (its first 400 in the same index order).
 */
export async function currentSeasonEvents(ctx: QueryCtx, seasonId: Id<"seasons">) {
  const rows = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", seasonId).eq("archived", false)).take(CURRENT_EVENT_BOUND + 1);
  return { events: rows.slice(0, CURRENT_EVENT_BOUND), complete: rows.length <= CURRENT_EVENT_BOUND };
}

/**
 * The student's participation row on each given event: one indexed point lookup per event, so reads follow the events, not the
 * history. `duplicates: "throw"` (the permission page) refuses a second row for one event as origin/main did there; the other
 * screens never refused one, so by default they take the first row.
 */
export async function participationByEvent(ctx: QueryCtx, studentId: Id<"students">, eventIds: readonly Id<"events">[], options: { duplicates: "throw" | "first" } = { duplicates: "first" }) {
  const rows = await Promise.all(eventIds.map(eventId => {
    const query = ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId));
    return options.duplicates === "throw" ? query.unique() : query.first();
  }));
  const byEvent = new Map<Id<"events">, Doc<"participants">>();
  for (const row of rows) if (row) byEvent.set(row.eventId, row);
  return byEvent;
}

/**
 * All of one student's participation rows by event (the first row when an event has two, as `participationByEvent`), in one
 * indexed read. A student record belongs to one season, so the rows number at most one per event of that season. Null when
 * there are more than `bound`: the caller must not answer from part of them.
 */
export async function ownParticipations(ctx: QueryCtx, studentId: Id<"students">, bound: number) {
  const rows = await ctx.db.query("participants").withIndex("by_studentId", q => q.eq("studentId", studentId)).take(bound + 1);
  if (rows.length > bound) return null;
  const byEvent = new Map<Id<"events">, Doc<"participants">>();
  for (const row of rows) if (!byEvent.has(row.eventId)) byEvent.set(row.eventId, row);
  return byEvent;
}

/**
 * For reports over many students: the confirmed students of each given event, read once per event (`by_eventId_and_status`)
 * instead of once per student. An event with more confirmed sign-ups than the bound falls back to a point lookup for each of
 * `students`, so the answer is exact for every student the caller asks about.
 */
export async function confirmedStudentsByEvent(ctx: QueryCtx, events: readonly Doc<"events">[], students: readonly Doc<"students">[]) {
  const byEvent = new Map<Id<"events">, Set<Id<"students">>>();
  await Promise.all(events.map(async event => {
    const rows = await ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "confirmed")).take(CONFIRMED_PER_EVENT_BOUND + 1);
    if (rows.length <= CONFIRMED_PER_EVENT_BOUND) { byEvent.set(event._id, new Set(rows.map(row => row.studentId))); return; }
    byEvent.set(event._id, await confirmedAmong(ctx, event._id, students));
  }));
  return byEvent;
}

/**
 * The confirmed students among `students` on each event, for a report that shows only a few students. The cost does not grow
 * with the roster: point lookups when events x students is at most PAIR_LOOKUP_LIMIT; otherwise each student's own rows, which
 * stops once `documentBudget` documents are used and refuses with a plain message instead of failing at Convex's
 * 32,000-document limit.
 */
export async function confirmedForShownStudents(ctx: QueryCtx, events: readonly Doc<"events">[], students: readonly Doc<"students">[], documentBudget: number) {
  const byEvent = new Map<Id<"events">, Set<Id<"students">>>();
  if (!students.length) return byEvent;
  if (events.length * students.length <= PAIR_LOOKUP_LIMIT) {
    await Promise.all(events.map(async event => byEvent.set(event._id, await confirmedAmong(ctx, event._id, students))));
    return byEvent;
  }
  for (const event of events) byEvent.set(event._id, new Set());
  let left = Math.max(0, Math.floor(documentBudget));
  for (const student of students) {
    const rows = await ctx.db.query("participants").withIndex("by_studentId", q => q.eq("studentId", student._id)).take(left + 1);
    if (rows.length > left) throw new ConvexError(SHOWN_STUDENTS_TOO_BIG);
    left -= rows.length;
    // The first row for an event decides, as the point lookups do.
    const seen = new Set<Id<"events">>();
    for (const row of rows) {
      if (seen.has(row.eventId)) continue;
      seen.add(row.eventId);
      if (row.status === "confirmed") byEvent.get(row.eventId)?.add(student._id);
    }
  }
  return byEvent;
}

async function confirmedAmong(ctx: QueryCtx, eventId: Id<"events">, students: readonly Doc<"students">[]) {
  // `.first()`: these reports never refused a duplicate row (origin/main used `participation.some(...)`).
  const rows = await Promise.all(students.map(student => ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", student._id)).first()));
  return new Set(rows.flatMap(row => row?.status === "confirmed" ? [row.studentId] : []));
}
