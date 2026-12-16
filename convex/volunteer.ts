import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { audit, viewer } from "./lib/access";
import { staffJobUrl } from "./lib/volunteerNotices";
import {
  byStart, currentStudentsOfParent, deleteSignup, eventIsForParent, eventLoader, eventOpenForVolunteers, insertSignup, isCurrentParent, labelFor, liveSlots, notifyJobStaff, parentSlotView, requireVolunteerParent, slotTimes, volunteerNow,
} from "./lib/volunteerData";
import { cancelDeadline, canCancel, MAX_SLOTS_PER_SIGNUP } from "./lib/volunteerSlots";

/**
 * Parent side of volunteering. Only a linked Parent of an active student on this season's roster (a Parent with staff access
 * included) can use it. Parents see counts and their own signups, never other volunteers' names. Identity comes from the
 * session. Screens pass `asOf` (the current time, rounded to the minute) to the queries; mutations read the server clock.
 */
const MAX_OPEN_LISTS = 50;
/** The newest live event jobs of the season that openJobs reads (see openJobs). */
const MAX_EVENT_JOBS = 300;
const MAX_MY_SIGNUPS = 100;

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
 * Bounds: at most 50 lists and the newest 300 live event jobs of the season are read (a season has a few dozen), each with at most
 * 200 slots, plus one read per distinct event. Event jobs come from the jobs index, not from a scan of events, so jobs on later
 * events are not crowded out by events that have no jobs.
 */
export const openJobs = query({
  args: { asOf: v.number() },
  returns: v.object({ lists: v.array(jobView), events: v.array(v.object({ event: eventView, jobs: v.array(jobView) })) }),
  handler: async (ctx, args) => {
    const { user, season } = await requireVolunteerParent(ctx);
    const now = volunteerNow(args.asOf, season, user);
    const mine = new Map<Id<"volunteerSlots">, Doc<"volunteerSignups">>();
    for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", user._id)).order("desc").take(200)) mine.set(signup.slotId, signup);
    const loadEvent = eventLoader(ctx);

    async function jobWithSlots(job: Doc<"volunteerJobs">) {
      const slots = [];
      for (const slot of await liveSlots(ctx, job._id)) {
        const times = slotTimes(slot, await loadEvent(slot.eventId));
        if (times && times.startsAt > now) slots.push({ times, view: parentSlotView(slot, times, mine.get(slot._id), now) });
      }
      if (!slots.length) return null;
      slots.sort((a, b) => byStart(a.times, b.times));
      return { jobId: job._id, title: job.title, note: job.note ?? null, place: job.place ?? null, slots: slots.map(s => s.view) };
    }

    const lists = [];
    const listJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "list").eq("removedAt", undefined)).order("desc").take(MAX_OPEN_LISTS);
    for (const job of listJobs) { const view = await jobWithSlots(job); if (view) lists.push({ view, first: view.slots[0].startsAt }); }
    lists.sort((a, b) => a.first - b.first);

    const students = await currentStudentsOfParent(ctx, user._id, season);
    const byEvent = new Map<Id<"events">, { event: Doc<"events">; jobs: NonNullable<Awaited<ReturnType<typeof jobWithSlots>>>[] }>();
    const forParent = new Map<Id<"events">, boolean>();
    const eventJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "eventJob").eq("removedAt", undefined)).order("desc").take(MAX_EVENT_JOBS);
    for (const job of eventJobs) {
      const event = await loadEvent(job.eventId);
      if (!eventOpenForVolunteers(event, season, now)) continue;
      if (!forParent.has(event._id)) forParent.set(event._id, await eventIsForParent(ctx, event, students));
      if (!forParent.get(event._id)) continue;
      const view = await jobWithSlots(job);
      if (!view) continue;
      const group = byEvent.get(event._id) ?? { event, jobs: [] };
      group.jobs.push(view);
      byEvent.set(event._id, group);
    }
    const events = [...byEvent.values()].map(({ event, jobs }) => ({ event: { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination }, jobs }));
    events.sort((a, b) => a.event.startsAt - b.event.startsAt);
    return { lists: lists.map(l => l.view), events };
  },
});

const mySignupView = v.object({
  signupId: v.id("volunteerSignups"), slotId: v.id("volunteerSlots"), jobId: v.id("volunteerJobs"), jobKind: v.union(v.literal("list"), v.literal("eventJob")),
  title: v.string(), note: v.union(v.string(), v.null()), place: v.union(v.string(), v.null()), event: v.union(eventView, v.null()),
  slotKind: v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event")), startsAt: v.number(), endsAt: v.number(), allDay: v.boolean(),
  canCancel: v.boolean(), cancelBy: v.number(), eventCanceled: v.boolean(), addedByStaff: v.boolean(),
});

/** The viewer's own signups that have not ended, soonest first. Nobody else's. */
export const mySignups = query({
  args: { asOf: v.number() }, returns: v.array(mySignupView),
  handler: async (ctx, args) => {
    const { user, season } = await requireVolunteerParent(ctx);
    const now = volunteerNow(args.asOf, season, user);
    const loadEvent = eventLoader(ctx);
    const rows = [];
    for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", user._id)).order("desc").take(MAX_MY_SIGNUPS)) {
      const slot = await ctx.db.get(signup.slotId), job = await ctx.db.get(signup.jobId);
      if (!slot || slot.removedAt !== undefined || !job || job.removedAt !== undefined || job.seasonId !== season._id) continue;
      const event = await loadEvent(slot.eventId);
      const times = slotTimes(slot, event);
      if (!times || times.endsAt <= now) continue;
      rows.push({
        signupId: signup._id, slotId: slot._id, jobId: job._id, jobKind: job.kind, title: job.title, note: job.note ?? null, place: job.place ?? null,
        event: event ? { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination } : null,
        slotKind: slot.kind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay,
        canCancel: canCancel(times.startsAt, now), cancelBy: cancelDeadline(times.startsAt), eventCanceled: event?.cancelled === true, addedByStaff: signup.addedBy !== undefined,
      });
    }
    return rows.sort(byStart);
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
