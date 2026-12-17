import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { activeSeason } from "./access";
import { assistantError, nameOf, oneLine, plural, type Args } from "./assistantOpKit";
import { offsetOf, searchTerms, studentMatches } from "./assistantListOps";
import { currentStudentsOfParent, eventLoader, liveSlots, parentNames, slotTimes, type Job, type Slot } from "./volunteerData";
import { SIGNUPS_PER_SLOT_READ } from "./volunteerSlots";
import type { RegistryPart } from "./assistantOperations";

/**
 * Volunteering for assistants (owner decision, December 17, 2026), see only: which volunteer spots are open, who signed up for a
 * job, and what one family signed up for. Every result is built field by field: Parent names, student names, jobs, places, times and
 * counts. Never a phone number, email or address, and never health or money data. Volunteer text (a job's title, an event's name) is
 * typed by staff; the assistant is told to treat it as information (ASSISTANT_UNTRUSTED_NOTICE) and it is flattened to one line here.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_DAYS = 14;
const MAX_RANGE_DAYS = 92;
const PAGE_MAX = 50;
const FAMILY_PAGE_DEFAULT = 5;
const FAMILY_PAGE_MAX = 10;
/** Spots and events read for one date range, so a call stays bounded; a note says when the range had more. */
const SLOT_SCAN = 400;
const EVENT_SCAN = 200;
const JOB_SCAN = 300;
const JOBS_PER_SEARCH = 10;
const PARENT_SCAN = 1000;
const STUDENT_SCAN = 1000;
const FAMILY_SPOTS_MAX = 100;
const SIGNUPS_PER_PARENT_READ = 200;

const pageSize = (args: Args, fallback = 25, max = PAGE_MAX) => typeof args.limit === "number" ? Math.min(args.limit, max) : fallback;

type Spot = { slot: Slot; job: Job; event: Doc<"events"> | null; startsAt: number; endsAt: number };
type Loaders = { season: Doc<"seasons">; job: (id: Id<"volunteerJobs">) => Promise<Job | null>; event: ReturnType<typeof eventLoader> };

function loaders(ctx: QueryCtx, season: Doc<"seasons">): Loaders {
  const jobs = new Map<Id<"volunteerJobs">, Job | null>();
  return {
    season, event: eventLoader(ctx),
    job: async id => {
      if (!jobs.has(id)) jobs.set(id, await ctx.db.get(id));
      return jobs.get(id) ?? null;
    },
  };
}

/**
 * A slot as a Parent would see it this season, or null: removed spots, removed jobs, other seasons, canceled events and Mentors-only
 * events are left out. With `now`, the spot must also not have started and its event must still be current (not archived or over).
 */
async function resolveSpot(load: Loaders, slot: Slot, now: number | null): Promise<Spot | null> {
  if (slot.removedAt !== undefined || slot.seasonId !== load.season._id) return null;
  const job = await load.job(slot.jobId);
  if (!job || job.removedAt !== undefined || job.seasonId !== load.season._id) return null;
  let event: Doc<"events"> | null = null;
  if (job.kind === "eventJob" || slot.eventId !== undefined) {
    event = await load.event(slot.eventId ?? job.eventId);
    if (!event || event.seasonId !== load.season._id || event.cancelled || event.audienceKind === "mentorsOnly") return null;
    if (now !== null && (event.archived || event.endsAt <= now)) return null;
  }
  const times = slotTimes(slot, event);
  if (!times || (now !== null && times.startsAt <= now)) return null;
  return { slot, job, event, ...times };
}

const byStart = (a: Spot, b: Spot) => a.startsAt - b.startsAt || a.job.title.localeCompare(b.job.title) || a.slot._id.localeCompare(b.slot._id);

/** One spot as an assistant sees it: when, which job, where, and filled of needed. */
function spotFields({ slot, job, event, startsAt, endsAt }: Spot) {
  return {
    slotId: slot._id, jobId: job._id, jobKind: job.kind, jobTitle: oneLine(job.title), place: job.place ? oneLine(job.place) : event?.destination ? oneLine(event.destination) : null,
    eventId: event?._id ?? null, eventName: event ? oneLine(event.name) : null, slotKind: slot.kind, startsAt, endsAt, allDay: slot.allDay,
    filled: slot.filled, capacity: slot.capacity, spotsLeft: Math.max(0, slot.capacity - slot.filled),
  };
}

/** The dates a call covers: from (default now) for 14 days (at most 92). `open` never looks before now, because a started spot is not open. */
function dateRange(args: Args, now: number, open: boolean) {
  const asked = typeof args.from === "number" ? args.from : now;
  const to = typeof args.to === "number" ? args.to : asked + DEFAULT_RANGE_DAYS * DAY_MS;
  if (to < asked) throw assistantError("bad_request", "args.to is before args.from.", "Send a to time after the from time, or leave both out for the next 14 days.");
  if (to - asked > MAX_RANGE_DAYS * DAY_MS) throw assistantError("bad_request", `The dates cover more than ${MAX_RANGE_DAYS} days.`, `Ask for ${MAX_RANGE_DAYS} days or fewer at a time, then ask again for the next dates.`);
  return { from: open ? Math.max(asked, now) : asked, to };
}

/** The spots that start in the dates, from this season: timed spots by their own time, and whole-event spots by their event's time. */
async function spotsInRange(ctx: QueryCtx, load: Loaders, from: number, to: number, now: number | null) {
  const spots: Spot[] = [];
  const timed = await ctx.db.query("volunteerSlots").withIndex("by_removedAt_and_startsAt", q => q.eq("removedAt", undefined).gte("startsAt", from).lte("startsAt", to)).take(SLOT_SCAN + 1);
  for (const slot of timed.slice(0, SLOT_SCAN)) {
    const spot = await resolveSpot(load, slot, now);
    if (spot) spots.push(spot);
  }
  // A whole-event spot has no time of its own (it follows its event), so it is found through the events in the dates.
  const events = await ctx.db.query("events").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", load.season._id).gte("startsAt", from).lte("startsAt", to)).take(EVENT_SCAN + 1);
  for (const event of events.slice(0, EVENT_SCAN)) {
    for (const job of await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(20)) {
      for (const slot of await liveSlots(ctx, job._id)) {
        if (slot.kind !== "event") continue;
        const spot = await resolveSpot(load, slot, now);
        if (spot) spots.push(spot);
      }
    }
  }
  const truncated = timed.length > SLOT_SCAN || events.length > EVENT_SCAN;
  return { spots: spots.sort(byStart), truncated };
}

const TRUNCATED_NOTE = "This range has more spots than one call looks at, so later ones may be missing. Ask again with from set to the last time shown, or a shorter range.";

/** A student's name as the app shows it (legal name, else preferred), one line. */
const studentNames = (students: Doc<"students">[]) => students.map(student => nameOf(student)).sort((a, b) => a.localeCompare(b));

export const VOLUNTEER_OPERATIONS: RegistryPart<"volunteering.openSpots" | "volunteering.signups" | "volunteering.family"> = {
  "volunteering.openSpots": {
    run: async ({ ctx, args, now }) => {
      const season = await activeSeason(ctx);
      const { from, to } = dateRange(args, now, true);
      if (to < from) return { items: [], nextCursor: null, rangeStart: from, rangeEnd: to, note: "These dates are already over, and a spot that has started is not open." };
      const limit = pageSize(args), offset = offsetOf(args.cursor);
      const { spots, truncated } = await spotsInRange(ctx, loaders(ctx, season), from, to, now);
      const open = spots.filter(spot => spot.slot.filled < spot.slot.capacity);
      const items = open.slice(offset, offset + limit).map(spotFields);
      return { items, nextCursor: open.length > offset + limit ? `o:${offset + limit}` : null, rangeStart: from, rangeEnd: to, ...(truncated ? { note: TRUNCATED_NOTE } : {}) };
    },
  },
  "volunteering.signups": {
    run: async ({ ctx, args, now }) => {
      const season = await activeSeason(ctx);
      const { from, to } = dateRange(args, now, false);
      const terms = searchTerms(args.search);
      if (args.jobId !== undefined && terms) throw assistantError("bad_request", "Send jobId or search, not both.", "Use jobId when you know the job, or search with part of its name.");
      if (args.jobId === undefined && !terms) throw assistantError("bad_request", "Say which job: send jobId or search.", "Use volunteering.openSpots to find a job's id, or search with part of its name (for example snacks).");
      const load = loaders(ctx, season);
      const notes: string[] = [];
      let jobs: Job[];
      if (args.jobId !== undefined) {
        const job = await load.job(args.jobId as Id<"volunteerJobs">);
        if (!job || job.removedAt !== undefined || job.seasonId !== season._id) throw assistantError("not_found", "That volunteer job or list isn't current this season.", "Use volunteering.openSpots to find a job's id, or search by name.");
        jobs = [job];
      } else {
        const matches: Job[] = [];
        for (const kind of ["list", "eventJob"] as const) {
          for (const job of await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", kind).eq("removedAt", undefined)).take(JOB_SCAN)) {
            const event = job.eventId ? await load.event(job.eventId) : null;
            const names = `${job.title} ${event?.name ?? ""}`.toLocaleLowerCase("en-US");
            if (terms!.every(term => names.includes(term))) matches.push(job);
          }
        }
        if (!matches.length) return { items: [], nextCursor: null, rangeStart: from, rangeEnd: to, note: "No volunteer job or list this season has that in its name." };
        jobs = matches.sort((a, b) => a.title.localeCompare(b.title)).slice(0, JOBS_PER_SEARCH);
        if (matches.length > JOBS_PER_SEARCH) notes.push(`${plural(matches.length, "job")} match, and only ${JOBS_PER_SEARCH} are shown. Search with more of the name, or use jobId.`);
      }
      const spots: Spot[] = [];
      for (const job of jobs) {
        for (const slot of await liveSlots(ctx, job._id)) {
          const spot = await resolveSpot(load, slot, null);
          if (spot && spot.startsAt >= from && spot.startsAt <= to) spots.push(spot);
        }
      }
      spots.sort(byStart);
      if (!spots.length) notes.push("No spots for this job in these dates. Try other dates with from and to.");
      const limit = pageSize(args), offset = offsetOf(args.cursor);
      const students = new Map<Id<"appUsers">, string[]>();
      const items = [];
      for (const spot of spots.slice(offset, offset + limit)) {
        const signups = await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", spot.slot._id)).take(SIGNUPS_PER_SLOT_READ);
        signups.sort((a, b) => a.createdAt - b.createdAt);
        const names = await parentNames(ctx, signups.map(signup => signup.userId));
        const volunteers = [];
        for (const signup of signups) {
          if (!students.has(signup.userId)) students.set(signup.userId, studentNames(await currentStudentsOfParent(ctx, signup.userId, season)));
          volunteers.push({ parentName: oneLine(names.get(signup.userId) ?? "Parent"), students: students.get(signup.userId) ?? [] });
        }
        items.push({ ...spotFields(spot), volunteers });
      }
      return { items, nextCursor: spots.length > offset + limit ? `o:${offset + limit}` : null, rangeStart: from, rangeEnd: to, ...(notes.length ? { note: notes.join(" ") } : {}) };
    },
  },
  "volunteering.family": {
    run: async ({ ctx, args, now }) => {
      const season = await activeSeason(ctx);
      const terms = searchTerms(args.search);
      if (!terms) throw assistantError("bad_request", "Send args.search with part of a Parent's or student's name.", "For example search: \"Rivera\".");
      const notes: string[] = [];
      const parentIds = new Set<Id<"appUsers">>();
      // By the Parent's own name.
      const parents = await ctx.db.query("appUsers").withIndex("by_role", q => q.eq("role", "parent")).take(PARENT_SCAN + 1);
      if (parents.length > PARENT_SCAN) notes.push("There are more Parent accounts than one call looks through, so a Parent may be missing. Search with more of the name.");
      for (const parent of parents.slice(0, PARENT_SCAN)) {
        if (parent.active && terms.every(term => parent.name.toLocaleLowerCase("en-US").includes(term))) parentIds.add(parent._id);
      }
      // By a student's name: the Parents linked to this season's matching students.
      const roster = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).take(STUDENT_SCAN + 1);
      if (roster.length > STUDENT_SCAN) notes.push("There are more students than one call looks through, so a student may be missing. Search with more of the name.");
      for (const student of roster.slice(0, STUDENT_SCAN)) {
        if (!studentMatches(student, terms)) continue;
        for (const link of await ctx.db.query("familyLinks").withIndex("by_studentId", q => q.eq("studentId", student._id)).take(20)) {
          if (link.active && (link.seasonId === undefined || link.seasonId === season._id)) parentIds.add(link.parentUserId);
        }
      }
      // Only current Parents (an active account linked to a current student), with the students' names.
      const families: { id: Id<"appUsers">; name: string; students: string[] }[] = [];
      for (const id of parentIds) {
        const students = await currentStudentsOfParent(ctx, id, season);
        if (!students.length) continue;
        families.push({ id, name: oneLine((await ctx.db.get(id))?.name ?? "Parent"), students: studentNames(students) });
      }
      families.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      if (!families.length) return { items: [], nextCursor: null, note: "No Parent or student this season has that in their name." };
      const limit = pageSize(args, FAMILY_PAGE_DEFAULT, FAMILY_PAGE_MAX), offset = offsetOf(args.cursor);
      const load = loaders(ctx, season);
      const items = [];
      for (const family of families.slice(offset, offset + limit)) {
        const spots: Spot[] = [];
        for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", family.id)).order("desc").take(SIGNUPS_PER_PARENT_READ)) {
          const slot = await ctx.db.get(signup.slotId);
          const spot = slot ? await resolveSpot(load, slot, null) : null;
          if (spot) spots.push(spot);
        }
        // Spots still ahead first, soonest first; then the ones already started, newest first.
        const ahead = spots.filter(spot => spot.startsAt > now).sort(byStart), past = spots.filter(spot => spot.startsAt <= now).sort((a, b) => byStart(b, a));
        const ordered = [...ahead, ...past];
        items.push({
          parentName: family.name, students: family.students,
          spots: ordered.slice(0, FAMILY_SPOTS_MAX).map(spot => ({ ...spotFields(spot), started: spot.startsAt <= now })),
          ...(ordered.length > FAMILY_SPOTS_MAX ? { moreSpots: true } : {}),
        });
      }
      return { items, nextCursor: families.length > offset + limit ? `o:${offset + limit}` : null, ...(notes.length ? { note: notes.join(" ") } : {}) };
    },
  },
};
