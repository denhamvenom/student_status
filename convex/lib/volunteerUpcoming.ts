import { chicagoDateString, chicagoMidnight } from "../../shared/chicago-time";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_JOBS_PER_EVENT } from "./volunteerSlots";

/**
 * Reads for the Parent volunteer card that look only at what is still ahead (efficiency plan P2-3), plus the Parent's own sign-ups
 * of this season. Other people's sign-ups, past events and earlier seasons are not read, so the cost follows what is coming up and
 * the Parent's own sign-ups, not the length of the season.
 *
 * Nothing here is stored: the end of an event can move (Calendar edits, Coach edits) and "event" slots follow it, so every
 * answer is read from the rows themselves through indexes that put the not-yet-ended rows in a range.
 */

type Season = Doc<"seasons">;
const MINUTE_MS = 60_000;

/**
 * How many not-yet-ended slots with times of their own, and how many not-yet-ended events, one openJobs read looks at. The range is cut
 * soonest first (the indexes are in end-time order), so a cut drops only the farthest-future rows and never the next ones. Time slots of
 * event jobs share the slot window with list slots. Sized well above a real season: production has about 50 students and about 22 events
 * in a season; a busy season might have 200 events and a few weekly lists of up to 60 slots each.
 *
 * These caps bound how many slots and events are looked at, not the work for each one: an event can have MAX_JOBS_PER_EVENT jobs, each
 * with many time slots, so a full window of such events could still be too much for one transaction. With one job per event, the read
 * counts at the cap are in volunteerUpcoming.test.ts.
 */
export const MAX_UPCOMING_SLOTS = 600;
export const MAX_UPCOMING_EVENTS = 400;

/**
 * The newest sign-ups of one Parent in one season that a read looks at. Far above what one family takes (tens in a season). Past it the
 * oldest are not looked at: nothing throws, and a spot signed up for that long ago would not be listed or marked as theirs.
 */
export const MAX_OWN_SIGNUPS = 300;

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
 * This season's events that have not ended (`endsAt > now`) and are not archived, soonest end first, at most MAX_UPCOMING_EVENTS
 * (`truncated` says more were left out).
 */
export async function upcomingEvents(ctx: QueryCtx, season: Season, now: number): Promise<Window<Doc<"events">>> {
  const rows = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false).gt("endsAt", now)).take(MAX_UPCOMING_EVENTS + 1);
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

/**
 * The viewer's own sign-ups for this season, newest first, at most MAX_OWN_SIGNUPS. A job belongs to a season only after the season
 * exists, so every sign-up for this season's jobs was made after the season row: earlier seasons' sign-ups are outside the range.
 */
export async function ownSignups(ctx: QueryCtx, userId: Id<"appUsers">, season: Season): Promise<Doc<"volunteerSignups">[]> {
  return await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", userId).gte("createdAt", season._creationTime)).order("desc").take(MAX_OWN_SIGNUPS);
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
