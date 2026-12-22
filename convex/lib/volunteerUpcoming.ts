import { chicagoDateString, chicagoMidnight } from "../../shared/chicago-time";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_JOBS_PER_EVENT } from "./volunteerSlots";

/**
 * Reads for the Parent volunteer card that look only at what is still ahead (efficiency plan P2-3). Past events, past slots
 * and old sign-ups are never read, so the cost follows what is coming up, not the length of the season.
 *
 * Nothing here is stored: the end of an event can move (Calendar edits, Coach edits) and "event" slots follow it, so every
 * answer is read from the rows themselves through indexes that put the not-yet-ended rows in a range.
 */

type Season = Doc<"seasons">;
const MINUTE_MS = 60_000;

/**
 * How many not-yet-ended slots with times of their own, and how many not-yet-ended events, one read looks at. The range is cut soonest
 * first (the indexes are in end-time order), so a cut drops only the farthest-future rows and never the next ones. Sized well above
 * a real season: production has about 50 students and about 22 events in a season; a busy season might have 200 events and a few
 * weekly lists of up to 60 slots each (a few hundred slots). 600 slots and 400 events leave room for double that, and keep the
 * work per row (job get, sign-up probe per slot, jobs probe and audience check per event) far under Convex's per-transaction limits
 * (see the read counts at the cap in volunteerUpcoming.test.ts).
 */
export const MAX_UPCOMING_SLOTS = 600;
export const MAX_UPCOMING_EVENTS = 400;

export type Window<T> = { rows: T[]; truncated: boolean };

/**
 * Slots with times of their own ("week", "day" and "time") that have not ended and are not removed, in this season, soonest end first,
 * at most MAX_UPCOMING_SLOTS (`truncated` says more were left out). Slots of kind "event" have no end of their own and are not in this
 * index (see upcomingEvents).
 */
export async function upcomingTimedSlots(ctx: QueryCtx, season: Season, now: number): Promise<Window<Doc<"volunteerSlots">>> {
  const rows = await ctx.db.query("volunteerSlots").withIndex("by_seasonId_and_removedAt_and_endsAt", q => q.eq("seasonId", season._id).eq("removedAt", undefined).gt("endsAt", now)).take(MAX_UPCOMING_SLOTS + 1);
  return cut(rows, MAX_UPCOMING_SLOTS);
}

/**
 * This season's events that have not ended (`endsAt > now`), soonest end first, at most MAX_UPCOMING_EVENTS (`truncated` says more were
 * left out). `archived` picks the flag: the server archives an event once it has ended, so `false` is the normal case; `true` with a future
 * end is the short window before the hourly sweep puts a moved-later event right (mySignups still lists a Parent's spot there, as it always has).
 */
export async function upcomingEvents(ctx: QueryCtx, season: Season, now: number, archived: boolean): Promise<Window<Doc<"events">>> {
  const rows = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", archived).gt("endsAt", now)).take(MAX_UPCOMING_EVENTS + 1);
  return cut(rows, MAX_UPCOMING_EVENTS);
}

function cut<T>(rows: T[], max: number): Window<T> {
  return rows.length > max ? { rows: rows.slice(0, max), truncated: true } : { rows, truncated: false };
}

/** An event's live volunteer jobs, newest first (a job is added with at most MAX_JOBS_PER_EVENT per event). */
export async function liveJobsOfEvent(ctx: QueryCtx, eventId: Id<"events">): Promise<Doc<"volunteerJobs">[]> {
  const jobs = await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", eventId).eq("removedAt", undefined)).order("desc").take(MAX_JOBS_PER_EVENT);
  return jobs.filter(job => job.kind === "eventJob");
}

/** The viewer's own sign-up for one slot, if any. One index probe; reads a row only when the viewer holds the slot. */
export async function signupOf(ctx: QueryCtx, slotId: Id<"volunteerSlots">, userId: Id<"appUsers">): Promise<Doc<"volunteerSignups"> | null> {
  return await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slotId).eq("userId", userId)).first();
}

/** The first moment after `now` that starts a new Chicago calendar day. */
export function nextChicagoMidnight(now: number): number {
  const today = chicagoDateString(now);
  return chicagoMidnight(chicagoDateString(Date.parse(`${today}T12:00:00Z`) + 24 * 3_600_000));
}

/**
 * When the answer can next change on its own: the earliest of `boundaries` that is after `now` (the moment a slot starts, an
 * event ends, or the cancel cutoff passes), rounded up to the minute because the queries take the time to the minute, and never
 * later than the next Chicago midnight. A screen that moves `asOf` only when this time passes reads no more often than that.
 */
export function nextChangeAt(now: number, boundaries: readonly number[]): number {
  let next = nextChicagoMidnight(now);
  for (const boundary of boundaries) {
    if (!Number.isFinite(boundary) || boundary <= now) continue;
    const rounded = Math.ceil(boundary / MINUTE_MS) * MINUTE_MS;
    if (rounded < next) next = rounded;
  }
  return next;
}
