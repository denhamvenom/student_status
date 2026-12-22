import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { audit, viewer } from "./lib/access";
import { staffJobUrl } from "./lib/volunteerNotices";
import {
  byStart, currentStudentsOfParent, deleteSignup, eventIsForParent, eventLoader, eventOpenForVolunteers, insertSignup, isCurrentParent, labelFor, liveSlots, notifyJobStaff, parentSlotView, requireVolunteerParent, slotTimes, volunteerNow,
} from "./lib/volunteerData";
import { cancelDeadline, canCancel, MAX_SLOTS_PER_SIGNUP } from "./lib/volunteerSlots";
import { liveJobsOfEvent, nextChangeAt, signupOf, upcomingEvents, upcomingTimedSlots } from "./lib/volunteerUpcoming";

/**
 * Parent side of volunteering. Only a linked Parent of an active student on this season's roster (a Parent with staff access
 * included) can use it. Parents see counts and their own signups, never other volunteers' names. Identity comes from the
 * session. Screens pass `asOf` (the current time, rounded to the minute) to the queries; mutations read the server clock.
 */

const slotView = v.object({
  slotId: v.id("volunteerSlots"), kind: v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event")),
  startsAt: v.number(), endsAt: v.number(), allDay: v.boolean(),
  filled: v.number(), capacity: v.number(), spotsLeft: v.number(), full: v.boolean(),
  mine: v.boolean(), canCancel: v.boolean(), cancelBy: v.union(v.number(), v.null()),
});
const jobView = v.object({ jobId: v.id("volunteerJobs"), title: v.string(), note: v.union(v.string(), v.null()), place: v.union(v.string(), v.null()), slots: v.array(slotView) });
const eventView = v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number(), endsAt: v.number(), place: v.string() });

/** Whether the signed-in account may use volunteering, so a screen can decide to show Help needed at all. Never throws. */
export const access = query({
  args: {}, returns: v.object({ canSignUp: v.boolean() }),
  handler: async ctx => {
    let session: Doc<"appUsers"> | null = null;
    try { session = await viewer(ctx); } catch (error) { if (!(error instanceof ConvexError)) throw error; }
    if (!session) return { canSignUp: false };
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
    return { canSignUp: !!season && await isCurrentParent(ctx, session._id, season) };
  },
});

/**
 * What a Parent can sign up for: Volunteer lists (for every current Parent), and jobs on upcoming events the Parent's student is
 * in the audience of (whole-team events reach everyone; see eventIsForParent). Only slots that have not started are listed,
 * with counts ("1 of 2 filled") and whether the viewer already holds the slot. An event job shows only the event's name,
 * start, end and place. A job without its own time slots has one slot that follows the event's times.
 *
 * Reads only what is still ahead (efficiency plan P2-3), so the cost does not grow as the season goes on: slots that have not
 * ended come from an index on their end time (lists), events that have not ended come from the events index and their jobs from
 * the jobs-by-event index (event jobs), and the viewer's own sign-up is looked up per listed slot. Past events, past slots and the
 * viewer's old sign-ups are never read. Instead of the old "newest 50 lists and 300 event jobs" caps, it looks at the soonest
 * MAX_UPCOMING_SLOTS slots and MAX_UPCOMING_EVENTS events still ahead (see lib/volunteerUpcoming.ts); if a season ever has more than that,
 * the farthest-future ones are left out and `truncated` is true. The card has no place to say so yet, so it only shows what is soonest.
 *
 * `truncated` and `nextChangeAt` (both new, optional so an older screen still validates) is the next moment the answer changes on its own: a slot starts,
 * an event ends or a cancel cutoff passes, rounded up to the minute and no later than the next Chicago midnight. A screen that moves
 * `asOf` only when that time passes does not re-run this query on a timer. A `asOf` that follows the clock still works.
 */
export const openJobs = query({
  args: { asOf: v.number() },
  returns: v.object({ lists: v.array(jobView), events: v.array(v.object({ event: eventView, jobs: v.array(jobView) })), nextChangeAt: v.optional(v.number()), truncated: v.optional(v.literal(true)) }),
  handler: async (ctx, args) => {
    const { user, season } = await requireVolunteerParent(ctx);
    const now = volunteerNow(args.asOf, season, user);
    const loadEvent = eventLoader(ctx);
    // The moments the listed answer changes by itself, for nextChangeAt.
    const boundaries: number[] = [];

    async function jobWithSlots(job: Doc<"volunteerJobs">, candidates: Doc<"volunteerSlots">[], eventOf: typeof loadEvent) {
      const slots = [];
      for (const slot of candidates) {
        const times = slotTimes(slot, await eventOf(slot.eventId));
        if (!times || times.startsAt <= now) continue;
        const mine = await signupOf(ctx, slot._id, user._id);
        const view = parentSlotView(slot, times, mine ?? undefined, now);
        slots.push({ times, view });
        boundaries.push(times.startsAt);
        if (mine) boundaries.push(cancelDeadline(times.startsAt) + 1);
      }
      if (!slots.length) return null;
      slots.sort((a, b) => byStart(a.times, b.times));
      return { jobId: job._id, title: job.title, note: job.note ?? null, place: job.place ?? null, slots: slots.map(s => s.view) };
    }

    // Lists: the season's slots that have not ended, grouped by job. Newest list first, as before, so lists that start together keep their order.
    const slotsByJob = new Map<Id<"volunteerJobs">, Doc<"volunteerSlots">[]>();
    const timed = await upcomingTimedSlots(ctx, season, now);
    for (const slot of timed.rows) slotsByJob.set(slot.jobId, [...slotsByJob.get(slot.jobId) ?? [], slot]);
    const listJobs = [];
    for (const [jobId, slots] of slotsByJob) {
      const job = await ctx.db.get(jobId);
      if (job && job.kind === "list" && job.removedAt === undefined && job.seasonId === season._id) listJobs.push({ job, slots: slots.sort((a, b) => a._creationTime - b._creationTime) });
    }
    listJobs.sort((a, b) => b.job._creationTime - a.job._creationTime);
    const lists = [];
    for (const { job, slots } of listJobs) { const view = await jobWithSlots(job, slots, loadEvent); if (view) lists.push({ view, first: view.slots[0].startsAt }); }
    lists.sort((a, b) => a.first - b.first);

    // Event jobs: events that have not ended, then the jobs of those that Parents can see.
    let students: Doc<"students">[] | undefined;
    const groups: { event: Doc<"events">; jobs: NonNullable<Awaited<ReturnType<typeof jobWithSlots>>>[]; newest: number }[] = [];
    const upcoming = await upcomingEvents(ctx, season, now, false);
    for (const event of upcoming.rows) {
      if (!eventOpenForVolunteers(event, season, now)) continue;
      const jobs = await liveJobsOfEvent(ctx, event._id);
      if (!jobs.length) continue;
      students ??= await currentStudentsOfParent(ctx, user._id, season);
      if (!await eventIsForParent(ctx, event, students)) continue;
      const known: typeof loadEvent = async id => id === event._id ? event : await loadEvent(id);
      const views = [];
      let newest: number | undefined;
      for (const job of jobs) {
        const view = await jobWithSlots(job, await liveSlots(ctx, job._id), known);
        if (view) { views.push(view); newest ??= job._creationTime; }
      }
      if (!views.length) continue;
      boundaries.push(event.endsAt);
      groups.push({ event, jobs: views, newest: newest ?? 0 });
    }
    // Soonest first; events that start together keep the order of their newest job, as before.
    groups.sort((a, b) => a.event.startsAt - b.event.startsAt || b.newest - a.newest);
    const events = groups.map(({ event, jobs }) => ({ event: { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination }, jobs }));
    // When a window was cut, the farthest rows join it as the soonest ones end, so the first end in the window is a change too (rows are in end order).
    if (timed.truncated) boundaries.push(timed.rows[0].endsAt!);
    if (upcoming.truncated) boundaries.push(upcoming.rows[0].endsAt);
    return { lists: lists.map(l => l.view), events, nextChangeAt: nextChangeAt(now, boundaries), ...(timed.truncated || upcoming.truncated ? { truncated: true as const } : {}) };
  },
});

const mySignupView = v.object({
  signupId: v.id("volunteerSignups"), slotId: v.id("volunteerSlots"), jobId: v.id("volunteerJobs"), jobKind: v.union(v.literal("list"), v.literal("eventJob")),
  title: v.string(), note: v.union(v.string(), v.null()), place: v.union(v.string(), v.null()), event: v.union(eventView, v.null()),
  slotKind: v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event")), startsAt: v.number(), endsAt: v.number(), allDay: v.boolean(),
  canCancel: v.boolean(), cancelBy: v.number(), eventCanceled: v.boolean(), addedByStaff: v.boolean(),
});

/**
 * The viewer's own signups that have not ended, soonest first. Nobody else's.
 *
 * Like openJobs it reads only what is still ahead: slots that have not ended (with times of their own, from the end-time index, or
 * following an event that has not ended) are probed for the viewer's sign-up, so the viewer's sign-ups from earlier seasons and from
 * past events are never read. The result is a plain list (kept as it was so an open copy of the app still reads it), so it carries
 * no `nextChangeAt`: each row has `endsAt` and `cancelBy`, which is all the screen needs to know when the list changes by itself.
 * It looks at the same windows as openJobs (the soonest MAX_UPCOMING_SLOTS slots and MAX_UPCOMING_EVENTS events still ahead). A sign-up
 * beyond them (far-future, in a season with more than that) is left out until it comes inside; a bare list has nowhere to say so. When
 * a window is cut, openJobs' `nextChangeAt` already includes the moment it slides, and the screen waits for the earlier of the two.
 */
export const mySignups = query({
  args: { asOf: v.number() }, returns: v.array(mySignupView),
  handler: async (ctx, args) => {
    const { user, season } = await requireVolunteerParent(ctx);
    const now = volunteerNow(args.asOf, season, user);
    const loadEvent = eventLoader(ctx);
    const held: { signup: Doc<"volunteerSignups">; slot: Doc<"volunteerSlots">; event?: Doc<"events">; job?: Doc<"volunteerJobs"> }[] = [];
    for (const slot of (await upcomingTimedSlots(ctx, season, now)).rows) {
      const signup = await signupOf(ctx, slot._id, user._id);
      if (signup) held.push({ signup, slot });
    }
    // Slots that follow their event. The archived flag is read both ways: a moved-later event is archived for a moment until the sweep repairs it, and its spots still count.
    for (const archived of [false, true]) {
      for (const event of (await upcomingEvents(ctx, season, now, archived)).rows) {
        for (const job of await liveJobsOfEvent(ctx, event._id)) {
          for (const slot of await liveSlots(ctx, job._id)) {
            if (slot.kind !== "event") continue;
            const signup = await signupOf(ctx, slot._id, user._id);
            if (signup) held.push({ signup, slot, event, job });
          }
        }
      }
    }
    const rows = [];
    for (const { signup, slot, event: known, job: knownJob } of held) {
      const job = knownJob ?? await ctx.db.get(signup.jobId);
      if (!job || job.removedAt !== undefined || job.seasonId !== season._id) continue;
      const event = known ?? await loadEvent(slot.eventId);
      const times = slotTimes(slot, event);
      if (!times || times.endsAt <= now) continue;
      rows.push({
        order: { createdAt: signup.createdAt, creation: signup._creationTime },
        row: {
          signupId: signup._id, slotId: slot._id, jobId: job._id, jobKind: job.kind, title: job.title, note: job.note ?? null, place: job.place ?? null,
          event: event ? { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination } : null,
          slotKind: slot.kind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay,
          canCancel: canCancel(times.startsAt, now), cancelBy: cancelDeadline(times.startsAt), eventCanceled: event?.cancelled === true, addedByStaff: signup.addedBy !== undefined,
        },
      });
    }
    // Soonest first; spots that start together keep the order they were signed up in, newest first, as before.
    return rows.sort((a, b) => byStart(a.row, b.row) || b.order.createdAt - a.order.createdAt || b.order.creation - a.order.creation).map(r => r.row);
  },
});

/**
 * Signs the viewer up for one or more slots, all or none. Each slot must be open, in the future and on a live job and event;
 * the viewer must not already hold it, and a spot must be left. The capacity check runs inside this mutation, so the last spot
 * cannot be taken twice.
 */
export const signUp = mutation({
  args: { slotIds: v.array(v.id("volunteerSlots")) }, returns: v.object({ signupIds: v.array(v.id("volunteerSignups")) }),
  handler: async (ctx, args) => {
    const { user, season } = await requireVolunteerParent(ctx);
    const slotIds = [...new Set(args.slotIds)];
    if (!slotIds.length) throw new ConvexError("Choose at least one spot to sign up for.");
    if (slotIds.length > MAX_SLOTS_PER_SIGNUP) throw new ConvexError(`Choose up to ${MAX_SLOTS_PER_SIGNUP} spots at a time, then sign up again for the rest.`);
    const now = Date.now();
    const loadEvent = eventLoader(ctx);
    const students = await currentStudentsOfParent(ctx, user._id, season);
    const chosen = [];
    for (const slotId of slotIds) {
      const slot = await ctx.db.get(slotId);
      if (!slot || slot.removedAt !== undefined || slot.seasonId !== season._id) throw new ConvexError("One of these spots was removed. Go back and choose another one.");
      const job = await ctx.db.get(slot.jobId);
      if (!job || job.removedAt !== undefined) throw new ConvexError("This job was removed. Go back and choose another one.");
      const event = await loadEvent(slot.eventId);
      if (slot.eventId) {
        if (!eventOpenForVolunteers(event, season, now)) throw new ConvexError("This event is canceled or over, so it no longer needs volunteers. Go back and choose another one.");
        if (!await eventIsForParent(ctx, event, students)) throw new ConvexError("This event isn’t open to your student, so you can’t sign up for it. Go back and choose another one.");
      }
      const times = slotTimes(slot, event);
      if (!times) throw new ConvexError("This spot is no longer available. Go back and choose another one.");
      const label = `${job.title} (${labelFor(slot, times)})`;
      if (times.startsAt <= now) throw new ConvexError(`${label} has already started. Go back and choose a later one.`);
      chosen.push({ slot, label });
    }
    const signupIds: Id<"volunteerSignups">[] = [];
    for (const { slot, label } of chosen) signupIds.push(await insertSignup(ctx, slot, user._id, label));
    await audit(ctx, user, "volunteerSignups", signupIds.join(","), "signUp", null, { slotIds });
    return { signupIds };
  },
});

/**
 * Cancels the viewer's own signup until 48 hours before the slot starts. After that a Coach or Travel Lead must remove them. Only the
 * owner and the cutoff are checked, so a Parent who no longer qualifies can still cancel a spot they hold. The job's creator is told
 * (or every Coach and Travel Lead, when the creator no longer is one).
 */
export const cancelMySignup = mutation({
  args: { signupId: v.id("volunteerSignups") }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await viewer(ctx);
    const signup = await ctx.db.get(args.signupId);
    if (!signup || signup.userId !== user._id) throw new ConvexError("This spot was not found. It may already be canceled. Go back to Your volunteer spots to see what is current.");
    const slot = await ctx.db.get(signup.slotId), job = await ctx.db.get(signup.jobId);
    const times = slot && slotTimes(slot, slot.eventId ? await ctx.db.get(slot.eventId) : null);
    if (!slot || !job || !times) { await deleteSignup(ctx, signup); return null; }
    if (!canCancel(times.startsAt, Date.now())) throw new ConvexError("This spot is less than 48 hours away. To cancel, ask a Coach or Travel Lead.");
    await deleteSignup(ctx, signup);
    await audit(ctx, user, "volunteerSignups", signup._id, "cancelOwn", { slotId: slot._id, jobId: job._id }, null);
    // Staff hear about it in the Staff category; no name, as with other notices.
    await notifyJobStaff(ctx, job, { url: staffJobUrl(job), dedupeKey: `vol-cancel:${signup._id}`, title: `A Parent canceled: ${job.title}`, body: `A family canceled a volunteer spot for ${labelFor(slot, times)}. Open the job to see who is still signed up.` });
    return null;
  },
});
