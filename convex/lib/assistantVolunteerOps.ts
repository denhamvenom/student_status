import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { activeSeason } from "./access";
import { assistantError, nameOf, oneLine, plural, type Args } from "./assistantOpKit";
import { offsetOf, searchTerms, studentMatches } from "./assistantListOps";
import { currentStudentsOfParent, eventLoader, liveSlots, slotTimes, type Job, type Slot } from "./volunteerData";
import { parentDisplayName, usableParentName } from "./parentDisplayName";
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
/** Families whose spots are checked in one family look-up; a broader search says so and asks for more of the name. */
const FAMILY_CANDIDATES_MAX = 300;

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

/** Spots are ordered by time, then id, so a position in the order is a (time, id) pair that stays put when other spots come and go. */
const byStart = (a: Spot, b: Spot) => a.startsAt - b.startsAt || a.slot._id.localeCompare(b.slot._id);

const badCursor = () => assistantError("bad_request", "That cursor isn't from this list.", "Start again without a cursor, then use the nextCursor each page returns.");

/**
 * The dates and the clock one list of spots is read with. The first page fixes them and every nextCursor carries them, with the last
 * spot shown, so page 2 reads the same dates and the same "now" as page 1 and a spot that starts in between never shifts the pages.
 */
type Window = { asOf: number; from: number; to: number; after: { startsAt: number; slotId: string } | null };
const NUMBER = "(\\d+(?:\\.\\d+)?)";
const CURSOR = new RegExp(`^s:${NUMBER}:${NUMBER}:${NUMBER}:${NUMBER}:([A-Za-z0-9]+)$`);

/** How long a cursor's clock stays good: a client has two days to ask for the next page; after that it starts again. */
const CURSOR_MAX_AGE_MS = 2 * DAY_MS;
/** Clock differences between servers and callers that are not a tampered cursor. */
const CURSOR_CLOCK_SLACK_MS = 60_000;

function readWindow(args: Args, now: number, open: boolean): Window {
  if (args.cursor === undefined || args.cursor === null) return { asOf: now, ...dateRange(args, now, open), after: null };
  const match = typeof args.cursor === "string" ? CURSOR.exec(args.cursor) : null;
  if (!match) throw badCursor();
  const window: Window = { asOf: Number(match[1]), from: Number(match[2]), to: Number(match[3]), after: { startsAt: Number(match[4]), slotId: match[5] } };
  // A cursor is data the caller sends back, so it gets the checks fresh dates get: the clock is recent and not in the future,
  // the range is in order and at most 92 days, an open-spots range does not start before its own clock, and the position is inside it.
  const sane = window.asOf <= now + CURSOR_CLOCK_SLACK_MS && now - window.asOf <= CURSOR_MAX_AGE_MS
    && window.to >= window.from && window.to - window.from <= MAX_RANGE_DAYS * DAY_MS
    && (!open || window.from >= window.asOf)
    && window.after!.startsAt >= window.from && window.after!.startsAt <= window.to;
  if (!sane) throw badCursor();
  return window;
}

/** The next page of sorted spots, and the cursor for the one after it (null on the last page). */
function pageOfSpots(spots: Spot[], window: Window, limit: number) {
  const after = window.after;
  const rest = after ? spots.filter(spot => (spot.startsAt - after.startsAt || spot.slot._id.localeCompare(after.slotId)) > 0) : spots;
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return { page, nextCursor: rest.length > limit && last ? `s:${window.asOf}:${window.from}:${window.to}:${last.startsAt}:${last.slot._id}` : null };
}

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

/**
 * The spots that start in the dates, from this season: timed spots by their own time, and whole-event spots by their event's time.
 * Each part is read in time order up to a limit. When a part was cut, the other part is cut at the same time too: nothing is shown
 * after the point where the cut part stops being complete, so a page never skips an earlier spot.
 */
async function spotsInRange(ctx: QueryCtx, load: Loaders, from: number, to: number, now: number | null) {
  const found: Spot[] = [];
  const timed = await ctx.db.query("volunteerSlots").withIndex("by_removedAt_and_startsAt", q => q.eq("removedAt", undefined).gte("startsAt", from).lte("startsAt", to)).take(SLOT_SCAN + 1);
  for (const slot of timed.slice(0, SLOT_SCAN)) {
    const spot = await resolveSpot(load, slot, now);
    if (spot) found.push(spot);
  }
  // A whole-event spot has no time of its own (it follows its event), so it is found through the events in the dates.
  const events = await ctx.db.query("events").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", load.season._id).gte("startsAt", from).lte("startsAt", to)).take(EVENT_SCAN + 1);
  for (const event of events.slice(0, EVENT_SCAN)) {
    for (const job of await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(20)) {
      for (const slot of await liveSlots(ctx, job._id)) {
        if (slot.kind !== "event") continue;
        const spot = await resolveSpot(load, slot, now);
        if (spot) found.push(spot);
      }
    }
  }
  const timedCutAt = timed.length > SLOT_SCAN ? timed[SLOT_SCAN - 1].startsAt ?? to : Infinity;
  const eventsCutAt = events.length > EVENT_SCAN ? events[EVENT_SCAN - 1].startsAt : Infinity;
  const completeUntil = Math.min(timedCutAt, eventsCutAt);
  const truncated = completeUntil !== Infinity;
  const spots = truncated ? found.filter(spot => spot.startsAt <= completeUntil) : found;
  return { spots: spots.sort(byStart), truncated };
}

const TRUNCATED_NOTE = "This range has more spots than one call looks at, so the list stops where it is complete and later spots are not shown. Ask again with from set to the last time shown, or a shorter range.";

/** Parents' names for a report: never an email address (a Parent who signed in by email code has their email saved as their name). */
async function parentNamesFor(ctx: QueryCtx, userIds: Id<"appUsers">[]) {
  const names = new Map<Id<"appUsers">, string>();
  for (const id of new Set(userIds)) {
    const user = await ctx.db.get(id);
    names.set(id, oneLine(parentDisplayName(user?.name, user?.email)));
  }
  return names;
}

/** A student's name as the app shows it (legal name, else preferred), one line. */
const studentNames = (students: Doc<"students">[]) => students.map(student => nameOf(student)).sort((a, b) => a.localeCompare(b));

export const VOLUNTEER_OPERATIONS: RegistryPart<"volunteering.openSpots" | "volunteering.signups" | "volunteering.family"> = {
  "volunteering.openSpots": {
    run: async ({ ctx, args, now }) => {
      const season = await activeSeason(ctx);
      const window = readWindow(args, now, true);
      const { asOf, from, to } = window;
      if (to < from) return { items: [], nextCursor: null, rangeStart: from, rangeEnd: to, note: "These dates are already over, and a spot that has started is not open." };
      // Every page reads the dates and the clock the first page used (they ride in the cursor).
      const { spots, truncated } = await spotsInRange(ctx, loaders(ctx, season), from, to, asOf);
      const { page, nextCursor } = pageOfSpots(spots.filter(spot => spot.slot.filled < spot.slot.capacity), window, pageSize(args));
      return { items: page.map(spotFields), nextCursor, rangeStart: from, rangeEnd: to, ...(truncated ? { note: TRUNCATED_NOTE } : {}) };
    },
  },
  "volunteering.signups": {
    run: async ({ ctx, args, now }) => {
      const season = await activeSeason(ctx);
      const window = readWindow(args, now, false);
      const { from, to } = window;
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
      const { page, nextCursor } = pageOfSpots(spots, window, pageSize(args));
      const students = new Map<Id<"appUsers">, string[]>();
      const items = [];
      for (const spot of page) {
        const signups = await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", spot.slot._id)).take(SIGNUPS_PER_SLOT_READ);
        signups.sort((a, b) => a.createdAt - b.createdAt);
        const names = await parentNamesFor(ctx, signups.map(signup => signup.userId));
        const volunteers = [];
        for (const signup of signups) {
          if (!students.has(signup.userId)) students.set(signup.userId, studentNames(await currentStudentsOfParent(ctx, signup.userId, season)));
          volunteers.push({ parentName: names.get(signup.userId) ?? "Parent", students: students.get(signup.userId) ?? [] });
        }
        items.push({ ...spotFields(spot), volunteers });
      }
      return { items, nextCursor, rangeStart: from, rangeEnd: to, ...(notes.length ? { note: notes.join(" ") } : {}) };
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
        // Only a real name can match: an email saved as a name is never searched (a search for "@" or "gmail" finds nothing).
        const shown = usableParentName(parent.name, parent.email)?.toLocaleLowerCase("en-US");
        if (parent.active && shown && terms.every(term => shown.includes(term))) parentIds.add(parent._id);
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
      // Only current Parents (an active account linked to a current student) who signed up for at least one spot this season.
      // The roster is not a directory here: a family that never signed up is not listed, whatever the search.
      if (parentIds.size > FAMILY_CANDIDATES_MAX) notes.push("That search matches a lot of families, so only some were checked. Search with more of the name.");
      const load = loaders(ctx, season);
      const families: { id: Id<"appUsers">; name: string; students: string[]; spots: Spot[] }[] = [];
      for (const id of [...parentIds].slice(0, FAMILY_CANDIDATES_MAX)) {
        const students = await currentStudentsOfParent(ctx, id, season);
        if (!students.length) continue;
        const spots: Spot[] = [];
        for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", id)).order("desc").take(SIGNUPS_PER_PARENT_READ)) {
          const slot = await ctx.db.get(signup.slotId);
          const spot = slot ? await resolveSpot(load, slot, null) : null;
          if (spot) spots.push(spot);
        }
        if (!spots.length) continue;
        const parent = await ctx.db.get(id);
        families.push({ id, name: oneLine(parentDisplayName(parent?.name, parent?.email)), students: studentNames(students), spots });
      }
      families.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      if (!families.length) return { items: [], nextCursor: null, note: ["No family with a Parent or student by that name has signed up for a volunteer spot this season.", ...notes].join(" ") };
      const limit = pageSize(args, FAMILY_PAGE_DEFAULT, FAMILY_PAGE_MAX), offset = offsetOf(args.cursor);
      const items = [];
      for (const family of families.slice(offset, offset + limit)) {
        // Spots still ahead first, soonest first; then the ones already started, newest first.
        const ahead = family.spots.filter(spot => spot.startsAt > now).sort(byStart), past = family.spots.filter(spot => spot.startsAt <= now).sort((a, b) => byStart(b, a));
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
