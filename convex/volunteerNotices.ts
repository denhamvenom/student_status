import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { parentUserIdsForStudents } from "./lib/notify";
import { chicagoDayWindow, chicagoParts } from "./lib/reminderSchedule";
import { currentStudentsOfParent, deleteSignup, eventIsForParent, eventOpenForVolunteers, labelFor, liveSlots, notifyJobStaff, slotTimes } from "./lib/volunteerData";
import { noticeVolunteers, staffJobUrl } from "./lib/volunteerNotices";
import { MAX_JOBS_PER_EVENT, SIGNUPS_PER_SLOT_READ } from "./lib/volunteerSlots";

/**
 * Background Volunteering work: the "new spots" fan-out, the hourly eligibility sweep, and the day-before reminder.
 * Notices use the Parent-only "volunteer" category (inbox row now, one push in the 5 PM summary; never urgent).
 */
const STUDENTS_PER_PAGE = 50;
const SLOTS_PER_PAGE = 25;
const JOBS_PER_SWEEP_PAGE = 5;
const SIGNUPS_PER_RECHECK_PAGE = 25;
const EVENTS_PER_RUN = 50;
/** The reminder is queued in the hour before the 5 PM digest flush, so it is in that day's summary. */
const REMINDER_HOUR = 16;

type JobKind = "list" | "eventJob";
const announceRef = makeFunctionReference<"mutation", { jobId: Id<"volunteerJobs">; cursor: string | null }, null>("volunteerNotices:announceNew");
const remindSlotsRef = makeFunctionReference<"mutation", { now: number; cursor: string | null }, null>("volunteerNotices:remindSlots");
const sweepRef = makeFunctionReference<"mutation", { now: number; kind: JobKind; cursor: string | null; remind: boolean }, null>("volunteerNotices:sweepEligibility");
type Seen = { studentsOf: Map<Id<"appUsers">, Doc<"students">[]>; forParent: Map<string, boolean> };
const newSeen = (): Seen => ({ studentsOf: new Map(), forParent: new Map() });
const recheckEventRef = makeFunctionReference<"mutation", { eventId: Id<"events">; cursor: string | null }, null>("volunteerNotices:recheckEvent");
const recheckParentRef = makeFunctionReference<"mutation", { userId: Id<"appUsers">; cursor: string | null }, null>("volunteerNotices:recheckParent");
const remindRunRef = makeFunctionReference<"mutation", { now: number }, null>("volunteerNotices:remindRun");

async function activeSeasonOrNull(ctx: MutationCtx) {
  return await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
}

/**
 * New spots were posted: tell the linked Parents of current students, one page of students at a time. For an event job only
 * Parents whose student the event is for hear about it (the family audience rule). Repeats coalesce until the next 5 PM summary.
 */
export const announceNew = internalMutation({
  args: { jobId: v.id("volunteerJobs"), cursor: v.union(v.string(), v.null()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.removedAt !== undefined) return null;
    const event = job.eventId ? await ctx.db.get(job.eventId) : null;
    if (job.eventId && (!event || event.cancelled || event.archived || event.audienceKind === "mentorsOnly")) return null;
    const page = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", job.seasonId).eq("active", true)).paginate({ numItems: STUDENTS_PER_PAGE, cursor: args.cursor });
    const students = event ? [] as Doc<"students">[] : page.page;
    if (event) for (const student of page.page) if (await eventIsForParent(ctx, event, [student])) students.push(student);
    const userIds = await parentUserIdsForStudents(ctx, students.map(student => student._id));
    if (userIds.length) {
      // No count in the text: new spots from several jobs coalesce into one summary line.
      await noticeVolunteers(ctx, {
        userIds, kind: "volunteerNew", coalesce: true, dedupeKey: `vol-new:${job._id}`,
        title: event ? `Help needed: ${event.name}` : "New volunteer spots", body: `Families can sign up to help: ${job.title}. Open Help needed to sign up.`,
      });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, announceRef, { jobId: job._id, cursor: page.continueCursor });
    return null;
  },
});

/** How long after the 4 PM start the reminders run on their own if the sweep has not reached them (still well before the 5 PM summary). */
const REMINDER_FALLBACK_MS = 20 * 60_000;

/**
 * Hourly cron, but it acts only in the 4 PM Chicago hour (DST-safe): it starts the eligibility sweep, which ends by queuing
 * tomorrow's reminders, so reminders normally never go to a Parent who no longer qualifies. In every other hour it does nothing (no
 * reads). Between sweeps the writers that can make a Parent stop qualifying (a family link removed, a student made inactive or moved to
 * another subteam, an event's student list changed) schedule a check of just the affected sign-ups: `recheckParent`, `recheckEvent`.
 * A reminder run is also scheduled on its own 20 minutes after 4 PM: if a sweep page failed, the chain stops, and without this that
 * day's reminders would be lost. Reminders are idempotent (`reminderSentAt`), so the two runs never send twice.
 */
export const hourly = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    const now = Date.now();
    if (chicagoParts(now).hour !== REMINDER_HOUR) return null;
    await ctx.scheduler.runAfter(0, sweepRef, { now, kind: "list", cursor: null, remind: true });
    await ctx.scheduler.runAfter(REMINDER_FALLBACK_MS, remindRunRef, { now });
    return null;
  },
});

/** Queues tomorrow's reminders (the sweep's last step, or the fallback after it). Safe to run twice. */
export const remindRun = internalMutation({
  args: { now: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    await queueReminders(ctx, args.now);
    return null;
  },
});

async function queueReminders(ctx: MutationCtx, now: number): Promise<void> {
  await ctx.scheduler.runAfter(0, remindSlotsRef, { now, cursor: null });
  await remindEventSlots(ctx, now);
}

/**
 * The event of a job that can still have spots to free: `null` for a job with no event (a list), the event for an event job, and
 * `"skip"` when the event is gone, canceled, archived or over (nothing to free, and no slot is read).
 */
async function openEventOf(ctx: MutationCtx, job: Doc<"volunteerJobs">, now: number): Promise<Doc<"events"> | null | "skip"> {
  if (!job.eventId) return null;
  const event = await ctx.db.get(job.eventId);
  return !event || event.cancelled || event.archived || event.endsAt <= now ? "skip" : event;
}

/**
 * Frees one signup when its Parent no longer qualifies (not a current Parent, or the event is no longer for their students). The slot's
 * filled count stays right. A Parent who is still a current Parent is told; one who lost Parent eligibility is not. Returns whether it freed.
 */
async function freeIfIneligible(ctx: MutationCtx, p: { season: Doc<"seasons">; job: Doc<"volunteerJobs">; event: Doc<"events"> | null; slot: Doc<"volunteerSlots">; times: { startsAt: number; endsAt: number }; signup: Doc<"volunteerSignups">; seen: Seen }): Promise<boolean> {
  const { season, job, event, slot, times, signup, seen } = p;
  const { studentsOf, forParent } = seen;
  if (!studentsOf.has(signup.userId)) studentsOf.set(signup.userId, await currentStudentsOfParent(ctx, signup.userId, season));
  const students = studentsOf.get(signup.userId)!;
  const stillParent = students.length > 0;
  if (stillParent && event) {
    // One verdict per Parent and event within a run: a Parent on several slots of the same event is judged once.
    const key = `${event._id}:${signup.userId}`;
    if (!forParent.has(key)) forParent.set(key, await eventIsForParent(ctx, event, students));
    if (forParent.get(key)) return false;
  } else if (stillParent) return false;
  await deleteSignup(ctx, signup);
  if (stillParent) {
    await noticeVolunteers(ctx, { userIds: [signup.userId], kind: "volunteerChange", dedupeKey: `vol-freed:${signup._id}`, title: "Volunteer spot removed", body: `Your volunteer spot for ${job.title} on ${labelFor(slot, times)} was removed because this event is no longer open to your student. See Your volunteer spots on Home.` });
  }
  return true;
}

/** `subject` keeps two runs that free spots of the same job in the same millisecond from sharing a notice key: "sweep", "event" or the Parent's id. */
async function noticeFreed(ctx: MutationCtx, job: Doc<"volunteerJobs">, freed: number, now: number, subject: string): Promise<void> {
  if (!freed) return;
  await notifyJobStaff(ctx, job, {
    title: `Volunteer spots freed: ${job.title}`, url: staffJobUrl(job), dedupeKey: `vol-freed-job:${job._id}:${subject}:${now}`,
    body: `${freed} ${freed === 1 ? "volunteer was" : "volunteers were"} taken off ${job.title} because they no longer qualify for it. Open the job to see who is still signed up.`,
  });
}

/** Checks every future signup of one job (spots that already started are left alone). Returns how many it freed. */
async function sweepJob(ctx: MutationCtx, season: Doc<"seasons">, job: Doc<"volunteerJobs">, event: Doc<"events"> | null, now: number, seen: Seen): Promise<number> {
  let freed = 0;
  for (const slot of await liveSlots(ctx, job._id)) {
    const times = slotTimes(slot, event);
    if (!times || times.startsAt <= now) continue;
    for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slot._id)).take(SIGNUPS_PER_SLOT_READ)) {
      if (await freeIfIneligible(ctx, { season, job, event, slot, times, signup, seen })) freed++;
    }
  }
  return freed;
}

/**
 * Frees future spots held by a Parent who no longer qualifies: no longer a linked Parent of an active current-season student
 * (the Parent is not told), or the event no longer includes their student or became Mentors-only (the Parent is told). The slot's
 * filled count stays right, and the job's creator (or the Coaches and Travel Leads) is told how many spots were freed. Reads the
 * season's live jobs a few at a time (lists first, then event jobs) and continues itself; spots that already started are left alone,
 * and a job of an event that is over is skipped before any of its slots is read. Runs once a day in the 4 PM hour (see `hourly`),
 * ending by queuing tomorrow's reminders when `remind` is set; changes in between are handled at once by `recheckParent` and `recheckEvent`.
 */
export const sweepEligibility = internalMutation({
  args: { now: v.number(), kind: v.union(v.literal("list"), v.literal("eventJob")), cursor: v.union(v.string(), v.null()), remind: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const season = await activeSeasonOrNull(ctx);
    if (!season) return null;
    const page = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", args.kind).eq("removedAt", undefined)).paginate({ numItems: JOBS_PER_SWEEP_PAGE, cursor: args.cursor });
    const seen = newSeen();
    for (const job of page.page) {
      const event = await openEventOf(ctx, job, args.now);
      if (event === "skip") continue;
      await noticeFreed(ctx, job, await sweepJob(ctx, season, job, event, args.now, seen), args.now, "sweep");
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, sweepRef, { ...args, cursor: page.continueCursor });
    else if (args.kind === "list") await ctx.scheduler.runAfter(0, sweepRef, { ...args, kind: "eventJob", cursor: null });
    else if (args.remind) await queueReminders(ctx, args.now);
    return null;
  },
});

/**
 * Right after a Parent's link to a student was removed, or the student was made inactive or moved subteam: checks only this Parent's
 * own sign-ups, a page at a time, with the same rules and the same notices as the daily sweep.
 */
export const recheckParent = internalMutation({
  args: { userId: v.id("appUsers"), cursor: v.union(v.string(), v.null()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const season = await activeSeasonOrNull(ctx);
    if (!season) return null;
    const now = Date.now();
    const page = await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", args.userId)).paginate({ numItems: SIGNUPS_PER_RECHECK_PAGE, cursor: args.cursor });
    const seen = newSeen();
    const freedByJob = new Map<Id<"volunteerJobs">, { job: Doc<"volunteerJobs">; freed: number }>();
    for (const signup of page.page) {
      const slot = await ctx.db.get(signup.slotId);
      const job = slot && slot.removedAt === undefined ? await ctx.db.get(slot.jobId) : null;
      if (!slot || !job || job.removedAt !== undefined || job.seasonId !== season._id) continue;
      const event = await openEventOf(ctx, job, now);
      if (event === "skip") continue;
      const times = slotTimes(slot, event);
      if (!times || times.startsAt <= now) continue;
      if (!await freeIfIneligible(ctx, { season, job, event, slot, times, signup, seen })) continue;
      const entry = freedByJob.get(job._id) ?? { job, freed: 0 };
      entry.freed++;
      freedByJob.set(job._id, entry);
    }
    for (const { job, freed } of freedByJob.values()) await noticeFreed(ctx, job, freed, now, args.userId);
    if (!page.isDone) await ctx.scheduler.runAfter(0, recheckParentRef, { userId: args.userId, cursor: page.continueCursor });
    return null;
  },
});

/**
 * Right after an event's student list changed: checks only that event's jobs, with the same rules and notices as the daily sweep.
 * Like the sweep it reads a few jobs at a time and continues itself, so a busy event never runs in one transaction.
 */
export const recheckEvent = internalMutation({
  args: { eventId: v.id("events"), cursor: v.union(v.string(), v.null()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const season = await activeSeasonOrNull(ctx);
    if (!season) return null;
    const now = Date.now();
    const seen = newSeen();
    const page = await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", args.eventId).eq("removedAt", undefined)).paginate({ numItems: JOBS_PER_SWEEP_PAGE, cursor: args.cursor });
    for (const job of page.page) {
      if (job.seasonId !== season._id) continue;
      const event = await openEventOf(ctx, job, now);
      if (event === "skip") continue;
      await noticeFreed(ctx, job, await sweepJob(ctx, season, job, event, now, seen), now, "event");
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, recheckEventRef, { eventId: args.eventId, cursor: page.continueCursor });
    return null;
  },
});

/** Queues one reminder for every volunteer on a slot, once per start time: `reminderSentAt` marks it, so a re-run sends nothing new. */
async function remindSlot(ctx: MutationCtx, slot: Doc<"volunteerSlots">, job: Doc<"volunteerJobs">, event: Doc<"events"> | null, now: number): Promise<void> {
  const times = slotTimes(slot, event);
  if (!times || times.startsAt <= now) return;
  const signups = (await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slot._id)).take(SIGNUPS_PER_SLOT_READ)).filter(signup => signup.reminderSentAt === undefined);
  if (!signups.length) return;
  const place = (job.place ?? event?.destination ?? "").trim();
  await noticeVolunteers(ctx, {
    userIds: signups.map(signup => signup.userId), kind: "volunteerReminder", dedupeKey: `vol-remind:${slot._id}:${times.startsAt}`,
    title: `Volunteering tomorrow: ${job.title}`, body: `${labelFor(slot, times)}${place ? ` at ${place}` : ""}. See Your volunteer spots on Home.`,
  });
  for (const signup of signups) await ctx.db.patch(signup._id, { reminderSentAt: now });
}

/** Lists and event time slots that start tomorrow (Chicago), one page at a time. Current season only; canceled, archived and Mentors-only events are skipped. */
export const remindSlots = internalMutation({
  args: { now: v.number(), cursor: v.union(v.string(), v.null()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const season = await activeSeasonOrNull(ctx);
    if (!season) return null;
    const tomorrow = chicagoDayWindow(args.now, 1);
    const page = await ctx.db.query("volunteerSlots").withIndex("by_removedAt_and_startsAt", q => q.eq("removedAt", undefined).gte("startsAt", tomorrow.start).lt("startsAt", tomorrow.end)).paginate({ numItems: SLOTS_PER_PAGE, cursor: args.cursor });
    for (const slot of page.page) {
      if (slot.seasonId !== season._id) continue;
      const job = await ctx.db.get(slot.jobId);
      if (!job || job.removedAt !== undefined) continue;
      const event = slot.eventId ? await ctx.db.get(slot.eventId) : null;
      if (slot.eventId && !eventOpenForVolunteers(event, season, args.now)) continue;
      await remindSlot(ctx, slot, job, event, args.now);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, remindSlotsRef, { now: args.now, cursor: page.continueCursor });
    return null;
  },
});

/**
 * Jobs without their own times follow the event, so they have no start of their own to index: find them through the events that
 * start tomorrow (at most 50 in a run; a day with more events than that would leave the rest without a reminder).
 */
async function remindEventSlots(ctx: MutationCtx, now: number): Promise<void> {
  const tomorrow = chicagoDayWindow(now, 1);
  const season = await activeSeasonOrNull(ctx);
  if (!season) return;
  const events = await ctx.db.query("events").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", season._id).gte("startsAt", tomorrow.start).lt("startsAt", tomorrow.end)).take(EVENTS_PER_RUN);
  for (const event of events) {
    if (!eventOpenForVolunteers(event, season, now)) continue;
    for (const job of await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT)) {
      for (const slot of await liveSlots(ctx, job._id)) {
        if (slot.kind === "event") await remindSlot(ctx, slot, job, event, now);
      }
    }
  }
}
