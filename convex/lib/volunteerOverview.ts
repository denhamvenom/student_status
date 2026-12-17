import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { eventLoader, eventOpenForVolunteers, liveSlots, slotTimes, type Job, type Season, type Slot } from "./volunteerData";
import { DAY_MS, MAX_JOBS_PER_EVENT, type SlotKind } from "./volunteerSlots";

/**
 * Team-wide read of the volunteer spots that are still open (staff overview, Home count). Reads are bounded, never a collect:
 * timed slots come from the by_removedAt_and_startsAt index (soonest first, only slots that have not started), and slots that
 * follow their event's times (they have no startsAt of their own, so the index cannot order them) come from the season's event
 * jobs, the same bound the Parent sign-up screen uses.
 */
export type OverviewWindow = "twoWeeks" | "upcoming";

export type OpenSpot = {
  slotId: Id<"volunteerSlots">; jobId: Id<"volunteerJobs">; jobKind: "list" | "eventJob"; jobTitle: string; place: string | null;
  eventId: Id<"events"> | null; eventName: string | null; slotKind: SlotKind; startsAt: number | null; endsAt: number | null; allDay: boolean;
  filled: number; capacity: number;
};

/** The most spots the staff overview returns. */
export const OPEN_SPOTS_LIMIT = 100;
/** The most spots the Home count reads (so the count stays right when the overview is cut at 100). */
export const OPEN_SPOTS_SUMMARY_LIMIT = 400;
/** Timed slots read from the index in one query. */
export const TIMED_SLOT_SCAN = 500;
/** Event jobs read for slots that follow their event (the newest this many of the season). */
const EVENT_JOB_SCAN = 300;
/** The most events one eventCounts call takes. */
export const EVENT_COUNTS_MAX_EVENTS = 100;
/** eventCounts stops starting new events once it has read this many slots (Convex limits the documents one query may read). */
export const EVENT_COUNTS_SLOT_READ_LIMIT = 8000;
export const TWO_WEEKS_MS = 14 * DAY_MS;

/**
 * The open spots as of `now`, soonest first, at most `limit`. `more` is true when spots were left out: the list was cut at
 * `limit`, or a read bound was reached. Skips removed slots and jobs, other seasons, a job's event that is canceled, archived,
 * over or Mentors-only, spots that have started and spots that are full.
 */
export async function collectOpenSpots(ctx: QueryCtx, season: Season, now: number, window: OverviewWindow, limit: number): Promise<{ spots: OpenSpot[]; more: boolean }> {
  const horizon = window === "twoWeeks" ? now + TWO_WEEKS_MS : null;
  const loadEvent = eventLoader(ctx);
  const jobs = new Map<Id<"volunteerJobs">, Job | null>();
  const loadJob = async (jobId: Id<"volunteerJobs">) => {
    if (!jobs.has(jobId)) jobs.set(jobId, await ctx.db.get(jobId));
    return jobs.get(jobId) ?? null;
  };
  const found: { spot: OpenSpot; sortKey: number }[] = [];
  let bounded = false;

  const add = (slot: Slot, job: Job, event: Doc<"events"> | null) => {
    const times = slotTimes(slot, event);
    if (!times || times.startsAt <= now || horizon !== null && times.startsAt > horizon || slot.filled >= slot.capacity) return;
    found.push({
      sortKey: times.startsAt,
      spot: {
        slotId: slot._id, jobId: job._id, jobKind: job.kind, jobTitle: job.title, place: job.kind === "eventJob" ? event?.destination ?? null : job.place ?? null,
        eventId: event?._id ?? null, eventName: event?.name ?? null, slotKind: slot.kind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay,
        filled: slot.filled, capacity: slot.capacity,
      },
    });
  };

  // Slots with their own start: lists and timed event jobs.
  const timed = await ctx.db.query("volunteerSlots").withIndex("by_removedAt_and_startsAt", q => {
    const live = q.eq("removedAt", undefined);
    return horizon === null ? live.gt("startsAt", now) : live.gt("startsAt", now).lte("startsAt", horizon);
  }).take(TIMED_SLOT_SCAN);
  // When the timed read hit its limit, spots after its last slot may exist unread: nothing later than that is listed (an event spot
  // there would jump ahead of an unread timed one), so the list stays soonest first.
  const timedCutoff = timed.length === TIMED_SLOT_SCAN ? timed[timed.length - 1].startsAt ?? null : null;
  if (timedCutoff !== null) bounded = true;
  for (const slot of timed) {
    if (slot.seasonId !== season._id || slot.filled >= slot.capacity) continue;
    const job = await loadJob(slot.jobId);
    if (!job || job.removedAt !== undefined || job.seasonId !== season._id) continue;
    const event = slot.eventId ? await loadEvent(slot.eventId) : null;
    if (slot.eventId && !eventOpenForVolunteers(event, season, now)) continue;
    add(slot, job, event);
  }

  // Slots that follow their event's own times.
  const eventJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "eventJob").eq("removedAt", undefined)).order("desc").take(EVENT_JOB_SCAN);
  if (eventJobs.length === EVENT_JOB_SCAN) bounded = true;
  for (const job of eventJobs) {
    const event = await loadEvent(job.eventId);
    if (!eventOpenForVolunteers(event, season, now) || event.startsAt <= now || horizon !== null && event.startsAt > horizon) continue;
    for (const slot of await liveSlots(ctx, job._id)) if (slot.kind === "event") add(slot, job, event);
  }

  if (timedCutoff !== null) for (let i = found.length - 1; i >= 0; i--) if (found[i].sortKey > timedCutoff) found.splice(i, 1);
  found.sort((a, b) => a.sortKey - b.sortKey || a.spot.jobTitle.localeCompare(b.spot.jobTitle) || (a.spot.slotId < b.spot.slotId ? -1 : 1));
  return { spots: found.slice(0, limit).map(f => f.spot), more: bounded || found.length > limit };
}

/** The number of open places in these spots. */
export const openPlaces = (spots: OpenSpot[]): number => spots.reduce((n, spot) => n + (spot.capacity - spot.filled), 0);

/**
 * Filled and needed places across each event's live jobs, only for events of this season that have at least one live job. Once
 * `slotReadLimit` slots have been read, the remaining events are left out (no count), so the query stays under the read limit.
 */
export async function eventVolunteerCounts(ctx: QueryCtx, season: Season, eventIds: Id<"events">[], slotReadLimit = EVENT_COUNTS_SLOT_READ_LIMIT): Promise<{ eventId: Id<"events">; filled: number; capacity: number }[]> {
  const rows: { eventId: Id<"events">; filled: number; capacity: number }[] = [];
  let slotReads = 0;
  for (const eventId of new Set(eventIds)) {
    if (slotReads >= slotReadLimit) break;
    const event = await ctx.db.get(eventId);
    if (!event || event.seasonId !== season._id) continue;
    const eventJobs = await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", eventId).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT);
    if (!eventJobs.length) continue;
    let filled = 0, capacity = 0;
    for (const job of eventJobs) {
      const slots = await liveSlots(ctx, job._id);
      slotReads += slots.length;
      for (const slot of slots) { filled += slot.filled; capacity += slot.capacity; }
    }
    rows.push({ eventId, filled, capacity });
  }
  return rows;
}
