import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { activeSeason, audit, isCoachOrTravelLead, viewer } from "./lib/access";
import {
  currentStudentsOfParent, deleteSignup, eventIsForParent, eventLoader, eventOpenForVolunteers, insertSignup, jobsBlockedReason, labelFor, liveSlots, removeSlotAndSignups, requireVolunteerStaff, slotTimes, staffSlotView,
  volunteerNow, type Job, type Slot,
} from "./lib/volunteerData";
import { noticeVolunteers } from "./lib/volunteerNotices";
import { collectOpenSpots, EVENT_COUNTS_MAX_EVENTS, eventVolunteerCounts, OPEN_SPOTS_LIMIT, OPEN_SPOTS_SUMMARY_LIMIT, openPlaces } from "./lib/volunteerOverview";
import {
  checkCapacity, checkTimeWindow, chosenDaySlots, cleanNote, cleanText, effectiveSeasonEndDate, MAX_JOBS_PER_EVENT, MAX_SLOTS_PER_JOB, todayKeyAt, weeklySlots, type GeneratedSlot,
} from "./lib/volunteerSlots";

/**
 * Staff side of volunteering. Only a Coach or a Travel Lead (the session-resolved viewer; the canonical rule) can create, edit
 * or remove lists and jobs and add or remove volunteers. Staff see volunteers' names (names only, no contact data). Mentors,
 * Parents and Students are refused on every function here.
 */
const MAX_LISTS = 100;
const MAX_PARENT_SEARCH = 25;
const MAX_STUDENTS_FOR_SEARCH = 500;

const slotKind = v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event"));
const staffSlot = v.object({
  slotId: v.id("volunteerSlots"), kind: slotKind, startsAt: v.union(v.number(), v.null()), endsAt: v.union(v.number(), v.null()), allDay: v.boolean(),
  filled: v.number(), capacity: v.number(), spotsLeft: v.number(), full: v.boolean(),
  volunteers: v.array(v.object({ signupId: v.id("volunteerSignups"), userId: v.id("appUsers"), name: v.string(), addedByStaff: v.boolean() })),
});
const repeatValidator = v.union(v.literal("weekly"), v.literal("chosenDays"));
const blockedReason = v.union(v.null(), v.literal("series"), v.literal("mentorsOnly"), v.literal("ended"), v.literal("canceled"), v.literal("archived"));
const eventSummary = v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number(), endsAt: v.number(), place: v.string(), canceled: v.boolean(), jobsBlockedReason: blockedReason });

async function liveJob(ctx: QueryCtx | MutationCtx, jobId: Id<"volunteerJobs">, season: Doc<"seasons">, kind?: Job["kind"]): Promise<Job> {
  const job = await ctx.db.get(jobId);
  if (!job || job.removedAt !== undefined || job.seasonId !== season._id) throw new ConvexError("This job was already removed. Reload to see what is current.");
  if (kind && job.kind !== kind) throw new ConvexError(kind === "list" ? "This is an event job, not a Volunteer list. Open it from the event." : "This is a Volunteer list, not an event job. Open it from Volunteer lists.");
  return job;
}

async function liveSlot(ctx: MutationCtx, slotId: Id<"volunteerSlots">, season: Doc<"seasons">): Promise<{ slot: Slot; job: Job }> {
  const slot = await ctx.db.get(slotId);
  if (!slot || slot.removedAt !== undefined || slot.seasonId !== season._id) throw new ConvexError("This spot was already removed. Reload to see what is current.");
  return { slot, job: await liveJob(ctx, slot.jobId, season) };
}

/**
 * An event staff can attach jobs to: this season, upcoming, not canceled or archived, not a Mentors-only event, and (with
 * `newJob`) not a meeting that belongs to a repeating series.
 */
async function openEvent(ctx: QueryCtx | MutationCtx, eventId: Id<"events">, season: Doc<"seasons">, now: number, newJob = false): Promise<Doc<"events">> {
  const event = await ctx.db.get(eventId);
  if (!event || event.seasonId !== season._id) throw new ConvexError("This event was not found in the current season. Reload and choose an upcoming event.");
  if (event.audienceKind === "mentorsOnly") throw new ConvexError("This event is for Mentors only, so Parents can’t see it. Choose another event.");
  if (!eventOpenForVolunteers(event, season, now)) throw new ConvexError("This event is canceled, archived or over, so it can’t take volunteer jobs. Choose an upcoming event.");
  if (newJob && event.seriesId !== undefined) throw new ConvexError("This meeting repeats. For help at every meeting, make a Volunteer list.");
  return event;
}

/** The slots that have not started yet: the only ones a capacity change checks and changes. */
async function slotsAhead(slots: Slot[], now: number, loadEvent: ReturnType<typeof eventLoader>) {
  const ahead: { slot: Slot; times: { startsAt: number; endsAt: number } }[] = [];
  for (const slot of slots) {
    const times = slotTimes(slot, await loadEvent(slot.eventId));
    if (times && times.startsAt > now) ahead.push({ slot, times });
  }
  return ahead;
}

/** Spots per slot can't drop below the most families already signed up for one slot that has not started. */
function checkCapacityAgainstSignups(ahead: { slot: Slot; times: { startsAt: number; endsAt: number } }[], capacity: number) {
  for (const { slot, times } of ahead) {
    if (slot.filled > capacity) throw new ConvexError(`${slot.filled} ${slot.filled === 1 ? "family is" : "families are"} already signed up for ${labelFor(slot, times)}. Choose ${slot.filled} or more, or remove a volunteer first.`);
  }
}

/** Removes every live slot of a job (and their signups), then the job. Returns the Parents who lost a spot, and those whose spot had not started (only they are told). */
async function removeJobAndSignups(ctx: MutationCtx, job: Job, by: Id<"appUsers">, now: number): Promise<{ userIds: Id<"appUsers">[]; toTell: Id<"appUsers">[] }> {
  const userIds: Id<"appUsers">[] = [], toTell: Id<"appUsers">[] = [];
  const loadEvent = eventLoader(ctx);
  for (const slot of await liveSlots(ctx, job._id)) {
    const removed = await removeSlotAndSignups(ctx, slot, by, now, loadEvent);
    userIds.push(...removed.userIds);
    if (removed.ahead) toTell.push(...removed.userIds);
  }
  await ctx.db.patch(job._id, { removedAt: now, removedBy: by });
  return { userIds: [...new Set(userIds)], toTell: [...new Set(toTell)] };
}

const removedNotice = (title: string) => ({ title: "Volunteer spot removed", body: `Your volunteer spot for ${title} was removed by a Coach or Travel Lead. See Your volunteer spots on Home.` });

// ---------- Volunteer lists ----------

/** Creates a Volunteer list: one slot per week ("weekly") or one per chosen weekday ("chosenDays", optional time window) between the dates, in America/Chicago. */
export const createList = mutation({
  args: {
    title: v.string(), place: v.optional(v.string()), note: v.optional(v.string()), startDate: v.string(), endDate: v.string(), repeat: repeatValidator,
    weekdays: v.optional(v.array(v.number())), startTime: v.optional(v.string()), endTime: v.optional(v.string()), familiesPerSlot: v.number(),
  },
  returns: v.object({ jobId: v.id("volunteerJobs"), slotCount: v.number() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const now = Date.now();
    const title = cleanText(args.title, "title", true)!, place = cleanText(args.place, "place"), note = cleanNote(args.note);
    const capacity = checkCapacity(args.familiesPerSlot);
    const todayKey = todayKeyAt(now);
    const seasonEndDate = effectiveSeasonEndDate(season.endsAt, todayKey);
    const slots: GeneratedSlot[] = args.repeat === "weekly"
      ? weeklySlots({ startDate: args.startDate, endDate: args.endDate, todayKey, now, seasonEndDate })
      : chosenDaySlots({ startDate: args.startDate, endDate: args.endDate, weekdays: args.weekdays ?? [], startTime: args.startTime, endTime: args.endTime, todayKey, now, seasonEndDate });
    const weekdays = args.repeat === "chosenDays" ? [...new Set(args.weekdays)].sort((a, b) => a - b) : undefined;
    const jobId = await ctx.db.insert("volunteerJobs", {
      seasonId: season._id, kind: "list", title, capacity, repeat: args.repeat, startDate: args.startDate, endDate: args.endDate, createdBy: user._id, createdAt: now,
      ...(place ? { place } : {}), ...(note ? { note } : {}), ...(weekdays ? { weekdays } : {}),
      ...(args.repeat === "chosenDays" && args.startTime && args.endTime ? { startTime: args.startTime, endTime: args.endTime } : {}),
    });
    for (const slot of slots) await ctx.db.insert("volunteerSlots", { jobId, seasonId: season._id, kind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay, capacity, filled: 0 });
    await audit(ctx, user, "volunteerJobs", jobId, "createList", null, { title, repeat: args.repeat, startDate: args.startDate, endDate: args.endDate, slotCount: slots.length, capacity });
    await ctx.scheduler.runAfter(0, internal.volunteerNotices.announceNew, { jobId, cursor: null });
    return { jobId, slotCount: slots.length };
  },
});

/** Edits a list's title, place, note or families per slot (an empty string clears place or note). Families per slot can't go below the signups a slot already has. Dates and days are fixed; remove a slot or the list instead. */
export const updateList = mutation({
  args: { jobId: v.id("volunteerJobs"), title: v.optional(v.string()), place: v.optional(v.string()), note: v.optional(v.string()), familiesPerSlot: v.optional(v.number()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const job = await liveJob(ctx, args.jobId, season, "list");
    return await editJob(ctx, user, job, { title: args.title, place: args.place, note: args.note, capacity: args.familiesPerSlot });
  },
});

async function editJob(ctx: MutationCtx, user: Doc<"appUsers">, job: Job, args: { title?: string; place?: string; note?: string; capacity?: number }): Promise<null> {
  const patch: Partial<Job> = { updatedAt: Date.now() };
  if (args.title !== undefined) patch.title = cleanText(args.title, "title", true)!;
  if (args.place !== undefined) patch.place = cleanText(args.place, "place") ?? undefined;
  if (args.note !== undefined) patch.note = cleanNote(args.note) ?? undefined;
  if (args.capacity !== undefined) {
    const capacity = checkCapacity(args.capacity, job.kind === "list" ? "Families per slot" : "People needed");
    // Only spots that have not started are checked and changed: a week or day that is over keeps the number it had.
    const ahead = await slotsAhead(await liveSlots(ctx, job._id), Date.now(), eventLoader(ctx));
    checkCapacityAgainstSignups(ahead, capacity);
    patch.capacity = capacity;
    for (const { slot } of ahead) await ctx.db.patch(slot._id, { capacity });
  }
  await ctx.db.patch(job._id, patch);
  await audit(ctx, user, "volunteerJobs", job._id, "update", { title: job.title, place: job.place, note: job.note, capacity: job.capacity }, patch);
  return null;
}

/** Removes a whole list. Its volunteers get a notice. */
export const removeList = mutation({
  args: { jobId: v.id("volunteerJobs") }, returns: v.object({ removedVolunteers: v.number() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const job = await liveJob(ctx, args.jobId, season, "list");
    return await removeWholeJob(ctx, user, job);
  },
});

async function removeWholeJob(ctx: MutationCtx, user: Doc<"appUsers">, job: Job): Promise<{ removedVolunteers: number }> {
  const { userIds, toTell } = await removeJobAndSignups(ctx, job, user._id, Date.now());
  await audit(ctx, user, "volunteerJobs", job._id, job.kind === "list" ? "removeList" : "removeEventJob", { title: job.title }, { volunteerUserIds: userIds });
  if (toTell.length) {
    const text = job.kind === "list"
      ? { title: "Volunteer list removed", body: `The volunteer list ${job.title} was removed, so your spots are canceled. See Your volunteer spots on Home.` }
      : { title: "Volunteer job removed", body: `The volunteer job ${job.title} was removed, so your spot is canceled. See Your volunteer spots on Home.` };
    await noticeVolunteers(ctx, { userIds: toTell, kind: "volunteerChange", dedupeKey: `vol-job-removed:${job._id}`, ...text });
  }
  return { removedVolunteers: userIds.length };
}

/** Removes one slot of a list or event job (for example a week of spring break). Its volunteers get a notice. The last slot of a job can't be removed this way; remove the list or job. */
export const removeSlot = mutation({
  args: { slotId: v.id("volunteerSlots") }, returns: v.object({ removedVolunteers: v.number() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const { slot, job } = await liveSlot(ctx, args.slotId, season);
    if (slot.kind === "event") throw new ConvexError("This job follows the event’s own times and has no separate spots. Remove the job instead.");
    if ((await liveSlots(ctx, job._id)).length <= 1) throw new ConvexError(`This is the last spot of ${job.title}. Remove the ${job.kind === "list" ? "list" : "job"} instead.`);
    const times = slotTimes(slot, null);
    const { userIds, ahead } = await removeSlotAndSignups(ctx, slot, user._id, Date.now(), eventLoader(ctx));
    await audit(ctx, user, "volunteerSlots", slot._id, "removeSlot", { jobId: job._id, startsAt: slot.startsAt, endsAt: slot.endsAt }, { volunteerUserIds: userIds });
    if (userIds.length && times && ahead) {
      await noticeVolunteers(ctx, { userIds, kind: "volunteerChange", dedupeKey: `vol-slot-removed:${slot._id}`, title: "Volunteer spot removed", body: `Your volunteer spot for ${job.title} on ${labelFor(slot, times)} was removed. See Your volunteer spots on Home.` });
    }
    return { removedVolunteers: userIds.length };
  },
});

const listSummary = v.object({
  jobId: v.id("volunteerJobs"), title: v.string(), place: v.union(v.string(), v.null()), note: v.union(v.string(), v.null()),
  repeat: v.union(repeatValidator, v.null()), weekdays: v.array(v.number()), startDate: v.union(v.string(), v.null()), endDate: v.union(v.string(), v.null()), startTime: v.union(v.string(), v.null()), endTime: v.union(v.string(), v.null()),
  familiesPerSlot: v.number(), slotCount: v.number(), upcomingSlotCount: v.number(), upcomingFilled: v.number(), upcomingCapacity: v.number(), nextSlotStartsAt: v.union(v.number(), v.null()), lastSlotEndsAt: v.union(v.number(), v.null()),
  createdByName: v.string(), createdAt: v.number(),
  /** The last day a list may run to ("YYYY-MM-DD"): the season's end, or the next May 31 when the season has none. */
  seasonEndDate: v.union(v.string(), v.null()),
});

/** Every Volunteer list this season with fill counts, newest first. `upcoming` counts slots that have not started as of `asOf`. */
export const listLists = query({
  args: { asOf: v.number() }, returns: v.array(listSummary),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const now = volunteerNow(args.asOf, season, user);
    const seasonEndDate = effectiveSeasonEndDate(season.endsAt, todayKeyAt(now));
    const jobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "list").eq("removedAt", undefined)).order("desc").take(MAX_LISTS);
    const rows = [];
    for (const job of jobs) {
      const slots = (await liveSlots(ctx, job._id)).filter(slot => slot.startsAt !== undefined).sort((a, b) => a.startsAt! - b.startsAt!);
      const upcoming = slots.filter(slot => slot.startsAt! > now);
      const creator = await ctx.db.get(job.createdBy);
      rows.push({
        jobId: job._id, title: job.title, place: job.place ?? null, note: job.note ?? null, repeat: job.repeat ?? null, weekdays: job.weekdays ?? [], startDate: job.startDate ?? null, endDate: job.endDate ?? null, startTime: job.startTime ?? null, endTime: job.endTime ?? null,
        familiesPerSlot: job.capacity, slotCount: slots.length, upcomingSlotCount: upcoming.length, upcomingFilled: upcoming.reduce((n, s) => n + s.filled, 0), upcomingCapacity: upcoming.reduce((n, s) => n + s.capacity, 0),
        nextSlotStartsAt: upcoming[0]?.startsAt ?? null, lastSlotEndsAt: slots.length ? Math.max(...slots.map(s => s.endsAt!)) : null, createdByName: creator?.name?.trim() || "A staff member", createdAt: job.createdAt, seasonEndDate,
      });
    }
    return rows;
  },
});

/** The last day a new list may run to, for the wizard when there are no lists to read it from. `seasonEndDate` is "YYYY-MM-DD". */
export const seasonEnd = query({
  args: { asOf: v.number() }, returns: v.object({ seasonEndDate: v.string() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    return { seasonEndDate: effectiveSeasonEndDate(season.endsAt, todayKeyAt(volunteerNow(args.asOf, season, user))) };
  },
});

/** One list with every slot and the volunteers' names. */
export const getList = query({
  args: { jobId: v.id("volunteerJobs") },
  returns: v.object({ list: listSummary.omit("slotCount", "upcomingSlotCount", "upcomingFilled", "upcomingCapacity", "nextSlotStartsAt", "lastSlotEndsAt"), slots: v.array(staffSlot) }),
  handler: async (ctx, args) => {
    await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const job = await liveJob(ctx, args.jobId, season, "list");
    const creator = await ctx.db.get(job.createdBy);
    const slots = (await liveSlots(ctx, job._id)).sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0));
    const views = [];
    for (const slot of slots) views.push(await staffSlotView(ctx, slot, slotTimes(slot, null)));
    return {
      list: { jobId: job._id, title: job.title, place: job.place ?? null, note: job.note ?? null, repeat: job.repeat ?? null, weekdays: job.weekdays ?? [], startDate: job.startDate ?? null, endDate: job.endDate ?? null, startTime: job.startTime ?? null, endTime: job.endTime ?? null, familiesPerSlot: job.capacity, createdByName: creator?.name?.trim() || "A staff member", createdAt: job.createdAt, seasonEndDate: effectiveSeasonEndDate(season.endsAt, todayKeyAt(Date.now())) },
      slots: views,
    };
  },
});

// ---------- Open spots overview ----------

const openSpot = v.object({
  slotId: v.id("volunteerSlots"), jobId: v.id("volunteerJobs"), jobKind: v.union(v.literal("list"), v.literal("eventJob")), jobTitle: v.string(), place: v.union(v.string(), v.null()),
  eventId: v.union(v.id("events"), v.null()), eventName: v.union(v.string(), v.null()), slotKind, startsAt: v.union(v.number(), v.null()), endsAt: v.union(v.number(), v.null()), allDay: v.boolean(),
  filled: v.number(), capacity: v.number(),
});

/** The current season for a Coach or Travel Lead; null for anyone else, no season or no sign-in (for screens that just hide the piece). */
async function staffSeasonOrNull(ctx: QueryCtx): Promise<{ user: Doc<"appUsers">; season: Doc<"seasons"> } | null> {
  let user: Doc<"appUsers">;
  try { user = await viewer(ctx); } catch (error) { if (error instanceof ConvexError) return null; throw error; }
  if (!isCoachOrTravelLead(user)) return null;
  const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
  return season ? { user, season } : null;
}

/**
 * Every unfilled spot of this season across Volunteer lists and event jobs, soonest first: not started as of `asOf`, not removed,
 * its event not canceled, archived, over or Mentors-only. `window` "twoWeeks" keeps spots starting within 14 days of `asOf`;
 * "upcoming" has no end. At most 100 spots (`more` is true when others were left out); `openCount` is the open places in the
 * spots returned. A spot that follows its event uses the event's times. Names only; no volunteers are listed.
 */
export const openSpots = query({
  args: { asOf: v.number(), window: v.union(v.literal("twoWeeks"), v.literal("upcoming")) },
  returns: v.object({ spots: v.array(openSpot), openCount: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const { spots, more } = await collectOpenSpots(ctx, season, volunteerNow(args.asOf, season, user), args.window, OPEN_SPOTS_LIMIT);
    return { spots, openCount: openPlaces(spots), more };
  },
});

/** The open places and spots starting in the next 14 days, for the Coach and Travel Lead Home card. null (not an error) for anyone else. */
export const openSpotsSummary = query({
  args: { asOf: v.number() }, returns: v.union(v.null(), v.object({ openCount: v.number(), spotCount: v.number() })),
  handler: async (ctx, args) => {
    const staff = await staffSeasonOrNull(ctx);
    if (!staff) return null;
    const { spots } = await collectOpenSpots(ctx, staff.season, volunteerNow(args.asOf, staff.season, staff.user), "twoWeeks", OPEN_SPOTS_SUMMARY_LIMIT);
    return { openCount: openPlaces(spots), spotCount: spots.length };
  },
});

/** Volunteers filled and needed (all live spots of the event's live jobs) for up to 100 events, only those with a job. [] for anyone but a Coach or Travel Lead. */
export const eventCounts = query({
  args: { eventIds: v.array(v.id("events")) }, returns: v.array(v.object({ eventId: v.id("events"), filled: v.number(), capacity: v.number() })),
  handler: async (ctx, args) => {
    const staff = await staffSeasonOrNull(ctx);
    if (!staff) return [];
    if (args.eventIds.length > EVENT_COUNTS_MAX_EVENTS) throw new ConvexError(`Ask for at most ${EVENT_COUNTS_MAX_EVENTS} events at a time.`);
    return await eventVolunteerCounts(ctx, staff.season, args.eventIds);
  },
});

// ---------- Event jobs ----------

const timeSlotArg = v.object({ startsAt: v.number(), endsAt: v.number() });

/**
 * Adds a job to an upcoming event: a title, an optional note and how many people are needed. Without `timeSlots` the job has one
 * slot that follows the event's own start and end (read from the event when needed, so event time changes flow through). With
 * `timeSlots` each window is its own slot with the same number of people.
 */
export const addEventJob = mutation({
  args: { eventId: v.id("events"), title: v.string(), note: v.optional(v.string()), peopleNeeded: v.number(), timeSlots: v.optional(v.array(timeSlotArg)) }, returns: v.object({ jobId: v.id("volunteerJobs") }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const now = Date.now();
    const event = await openEvent(ctx, args.eventId, season, now, true);
    const title = cleanText(args.title, "title", true)!, note = cleanNote(args.note);
    const capacity = checkCapacity(args.peopleNeeded, "People needed");
    const timeSlots = args.timeSlots ?? [];
    if (timeSlots.length > MAX_SLOTS_PER_JOB) throw new ConvexError(`A job can have at most ${MAX_SLOTS_PER_JOB} time slots. Remove some, or add a second job.`);
    for (const slot of timeSlots) checkTimeWindow(slot.startsAt, slot.endsAt, now);
    const existing = await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT + 1);
    if (existing.length >= MAX_JOBS_PER_EVENT) throw new ConvexError(`This event already has ${MAX_JOBS_PER_EVENT} volunteer jobs. Remove one before adding another.`);
    const jobId = await ctx.db.insert("volunteerJobs", { seasonId: season._id, kind: "eventJob", eventId: event._id, title, capacity, createdBy: user._id, createdAt: now, ...(note ? { note } : {}) });
    if (timeSlots.length) for (const slot of timeSlots) await ctx.db.insert("volunteerSlots", { jobId, seasonId: season._id, eventId: event._id, kind: "time", startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: false, capacity, filled: 0 });
    else await ctx.db.insert("volunteerSlots", { jobId, seasonId: season._id, eventId: event._id, kind: "event", allDay: false, capacity, filled: 0 });
    await audit(ctx, user, "volunteerJobs", jobId, "addEventJob", null, { eventId: event._id, title, capacity, timeSlots: timeSlots.length });
    await ctx.scheduler.runAfter(0, internal.volunteerNotices.announceNew, { jobId, cursor: null });
    return { jobId };
  },
});

/** Edits an event job's title, note (empty string clears) or people needed. People needed can't go below the signups a slot already has. */
export const updateEventJob = mutation({
  args: { jobId: v.id("volunteerJobs"), title: v.optional(v.string()), note: v.optional(v.string()), peopleNeeded: v.optional(v.number()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const job = await liveJob(ctx, args.jobId, season, "eventJob");
    return await editJob(ctx, user, job, { title: args.title, note: args.note, capacity: args.peopleNeeded });
  },
});

/** Removes an event job and all its slots. Its volunteers get a notice. */
export const removeEventJob = mutation({
  args: { jobId: v.id("volunteerJobs") }, returns: v.object({ removedVolunteers: v.number() }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const job = await liveJob(ctx, args.jobId, season, "eventJob");
    return await removeWholeJob(ctx, user, job);
  },
});

/** Adds one time window to an event job. A job that followed the event's own times switches to time slots, unless volunteers already signed up for the whole event. */
export const addJobTimeSlot = mutation({
  args: { jobId: v.id("volunteerJobs"), startsAt: v.number(), endsAt: v.number() }, returns: v.object({ slotId: v.id("volunteerSlots") }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const now = Date.now();
    const job = await liveJob(ctx, args.jobId, season, "eventJob");
    await openEvent(ctx, job.eventId!, season, now, true);
    checkTimeWindow(args.startsAt, args.endsAt, now);
    const slots = await liveSlots(ctx, job._id);
    const following = slots.find(slot => slot.kind === "event");
    if (following) {
      if (following.filled > 0) throw new ConvexError("Volunteers already signed up for the whole event. Remove them first, or add a separate job for these times.");
      await ctx.db.patch(following._id, { removedAt: now, removedBy: user._id });
    } else if (slots.length >= MAX_SLOTS_PER_JOB) throw new ConvexError(`A job can have at most ${MAX_SLOTS_PER_JOB} time slots. Remove one before adding another.`);
    const slotId = await ctx.db.insert("volunteerSlots", { jobId: job._id, seasonId: season._id, eventId: job.eventId, kind: "time", startsAt: args.startsAt, endsAt: args.endsAt, allDay: false, capacity: job.capacity, filled: 0 });
    await audit(ctx, user, "volunteerSlots", slotId, "addJobTimeSlot", null, { jobId: job._id, startsAt: args.startsAt, endsAt: args.endsAt });
    return { slotId };
  },
});

/**
 * An event's volunteer jobs, with each slot's volunteers' names. `event.jobsBlockedReason` says why new jobs can't be added
 * (null when they can): "series" (a meeting of a repeating series), "mentorsOnly", "ended", "canceled" or "archived". Existing jobs
 * are always returned so staff can still see and remove volunteers. `asOf` is optional; without it the server clock decides "ended".
 */
export const eventJobs = query({
  args: { eventId: v.id("events"), asOf: v.optional(v.number()) },
  returns: v.object({
    event: eventSummary,
    jobs: v.array(v.object({ jobId: v.id("volunteerJobs"), title: v.string(), note: v.union(v.string(), v.null()), peopleNeeded: v.number(), followsEvent: v.boolean(), slots: v.array(staffSlot) })),
  }),
  handler: async (ctx, args) => {
    await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event || event.seasonId !== season._id) throw new ConvexError("This event was not found in the current season. Reload and choose an event.");
    const jobs = [];
    for (const job of await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT)) {
      const slots = await liveSlots(ctx, job._id);
      const views = [];
      for (const slot of slots) views.push(await staffSlotView(ctx, slot, slotTimes(slot, event)));
      views.sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0));
      jobs.push({ jobId: job._id, title: job.title, note: job.note ?? null, peopleNeeded: job.capacity, followsEvent: slots.some(slot => slot.kind === "event"), slots: views });
    }
    return { event: { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination, canceled: event.cancelled === true, jobsBlockedReason: jobsBlockedReason(event, args.asOf ?? Date.now()) }, jobs };
  },
});

// ---------- Volunteers ----------

/**
 * Linked Parents of current-season students, to add by hand: each with their name and the names of their linked active students
 * (names only). `search` matches part of the Parent's name or of a student's name, case-insensitive; with none it lists the first
 * names alphabetically. Reads at most 500 students; returns at most 25 Parents.
 */
export const searchParents = query({
  args: { search: v.optional(v.string()) }, returns: v.array(v.object({ userId: v.id("appUsers"), name: v.string(), studentNames: v.array(v.string()) })),
  handler: async (ctx, args) => {
    await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const needle = (args.search ?? "").trim().toLowerCase().slice(0, 80);
    const students = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).take(MAX_STUDENTS_FOR_SEARCH);
    const found = new Map<Id<"appUsers">, { name: string; studentNames: string[] }>();
    const skipped = new Set<Id<"appUsers">>();
    for (const student of students) {
      const studentName = student.legalName.trim() || student.preferredName.trim() || "Student";
      for (const link of await ctx.db.query("familyLinks").withIndex("by_studentId", q => q.eq("studentId", student._id)).take(20)) {
        if (!link.active || link.seasonId !== undefined && link.seasonId !== season._id || skipped.has(link.parentUserId)) continue;
        let row = found.get(link.parentUserId);
        if (!row) {
          const parent = await ctx.db.get(link.parentUserId);
          if (!parent?.active || parent.role !== "parent") { skipped.add(link.parentUserId); continue; }
          row = { name: parent.name.trim() || "Parent", studentNames: [] };
          found.set(parent._id, row);
        }
        if (!row.studentNames.includes(studentName)) row.studentNames.push(studentName);
      }
    }
    return [...found].filter(([, row]) => !needle || row.name.toLowerCase().includes(needle) || row.studentNames.some(name => name.toLowerCase().includes(needle)))
      .map(([userId, row]) => ({ userId, name: row.name, studentNames: row.studentNames.sort((a, b) => a.localeCompare(b)) })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_PARENT_SEARCH);
  },
});

/** Adds a linked Parent of a current student to a slot by hand. Refused when the slot is full (raise families per slot first), the Parent already holds it, or it has ended. The Parent is told. */
export const addVolunteer = mutation({
  args: { slotId: v.id("volunteerSlots"), userId: v.id("appUsers") }, returns: v.object({ signupId: v.id("volunteerSignups") }),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const season = await activeSeason(ctx);
    const now = Date.now();
    const { slot, job } = await liveSlot(ctx, args.slotId, season);
    const students = await currentStudentsOfParent(ctx, args.userId, season);
    if (!students.length) throw new ConvexError("That person is not a linked Parent of a current student, so they can’t volunteer. Choose a Parent from the list.");
    const event = slot.eventId ? await openEvent(ctx, slot.eventId, season, now) : null;
    if (event && !await eventIsForParent(ctx, event, students)) throw new ConvexError("This event isn’t open to that Parent’s student, so they can’t volunteer for it. Choose another Parent.");
    const times = slotTimes(slot, event);
    if (!times || times.endsAt <= now) throw new ConvexError("This spot has already ended. Choose a later one.");
    const label = `${job.title} (${labelFor(slot, times)})`;
    const signupId = await insertSignup(ctx, slot, args.userId, label, user._id);
    await audit(ctx, user, "volunteerSignups", signupId, "addVolunteer", null, { slotId: slot._id, userId: args.userId });
    await noticeVolunteers(ctx, { userIds: [args.userId], kind: "volunteerChange", dedupeKey: `vol-added:${signupId}`, title: "You were added to a volunteer spot", body: `A Coach or Travel Lead added you to ${job.title} on ${labelFor(slot, times)}. See Your volunteer spots on Home.` });
    return { signupId };
  },
});

/** Removes any volunteer from a slot, at any time. The Parent is told. */
export const removeVolunteer = mutation({
  args: { signupId: v.id("volunteerSignups") }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireVolunteerStaff(ctx);
    const signup = await ctx.db.get(args.signupId);
    if (!signup) throw new ConvexError("This volunteer was already removed. Reload to see who is signed up.");
    const slot = await ctx.db.get(signup.slotId), job = await ctx.db.get(signup.jobId);
    const times = slot && slotTimes(slot, slot.eventId ? await ctx.db.get(slot.eventId) : null);
    await deleteSignup(ctx, signup);
    await audit(ctx, user, "volunteerSignups", signup._id, "removeVolunteer", { slotId: signup.slotId, userId: signup.userId }, null);
    // A Parent is told only about a spot that had not started.
    if (slot && job && times && times.startsAt > Date.now()) {
      const text = removedNotice(`${job.title} on ${labelFor(slot, times)}`);
      await noticeVolunteers(ctx, { userIds: [signup.userId], kind: "volunteerChange", dedupeKey: `vol-removed:${signup._id}`, ...text });
    }
    return null;
  },
});
