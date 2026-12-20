import { makeFunctionReference } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { MAX_DIGEST_USERS, queueDigestItem } from "./digest";
import { zonedWallTimeToUtc } from "../../shared/chicago-time";
import { chicagoParts, formatChicagoDay, formatChicagoTime } from "./reminderSchedule";
import { currentStudentsOfParent, eventIsForParent } from "./volunteerAudience";
import { MAX_JOBS_PER_EVENT, SIGNUPS_PER_SLOT_READ } from "./volunteerSlots";

/**
 * Volunteering notices. They use the Parent-only "volunteer" category: an inbox row right away, one push in the 5 PM summary,
 * never urgent. Text follows the PII rule in lib/notify.ts: job titles, dates and places only, never a person's name.
 */
export type VolunteerKind = "volunteerNew" | "volunteerReminder" | "volunteerChange";

/** Where every Parent-facing volunteer notice links: Parent Home, scrolled to the volunteer section (id="volunteer"). */
export const PARENT_VOLUNTEER_URL = "/#volunteer";

/** Where the staff-category notice about a job links: a list's own page, or the event for an event job. */
export const staffJobUrl = (job: { _id: Id<"volunteerJobs">; eventId?: Id<"events"> }) => job.eventId ? `/events/${job.eventId}` : `/volunteer-lists/${job._id}`;

export async function noticeVolunteers(ctx: MutationCtx, args: { userIds: Id<"appUsers">[]; kind: VolunteerKind; title: string; body: string; dedupeKey?: string; coalesce?: boolean }): Promise<void> {
  const userIds = [...new Set(args.userIds)];
  for (let i = 0; i < userIds.length; i += MAX_DIGEST_USERS) {
    await queueDigestItem(ctx, { userIds: userIds.slice(i, i + MAX_DIGEST_USERS), category: "volunteer", kind: args.kind, url: PARENT_VOLUNTEER_URL, inboxTitle: args.title, inboxBody: args.body, dedupeKey: args.dedupeKey, coalesce: args.coalesce });
  }
}

/** A student has a handful of links; removed ones stay as rows, so read well past that before filtering to the active ones. */
const MAX_LINKS_PER_STUDENT_READ = 100;
const recheckParentRef = makeFunctionReference<"mutation", { userId: Id<"appUsers">; cursor: string | null }, null>("volunteerNotices:recheckParent");
const recheckEventRef = makeFunctionReference<"mutation", { eventId: Id<"events">; cursor: string | null }, null>("volunteerNotices:recheckEvent");

/**
 * Called by a writer right after a Parent may have stopped qualifying (a family link removed, a student made inactive or moved to
 * another subteam). Schedules a check of only that Parent's own sign-ups; the daily sweep is the backstop. Safe to call twice.
 */
export async function scheduleVolunteerRecheckForParents(ctx: MutationCtx, userIds: Id<"appUsers">[]): Promise<void> {
  for (const userId of new Set(userIds)) await ctx.scheduler.runAfter(0, recheckParentRef, { userId, cursor: null });
}

/** The same for every Parent linked to a student (the student became inactive or changed subteam). */
export async function scheduleVolunteerRecheckForStudent(ctx: MutationCtx, studentId: Id<"students">): Promise<void> {
  // No index filters to active links, so read a generous page of the student's links and keep the active ones (removed links stay as rows).
  const links = await ctx.db.query("familyLinks").withIndex("by_studentId", q => q.eq("studentId", studentId)).take(MAX_LINKS_PER_STUDENT_READ);
  await scheduleVolunteerRecheckForParents(ctx, links.filter(link => link.active).map(link => link.parentUserId));
}

/** Called after an event's audience changed: checks only that event's volunteer sign-ups (not the whole season). */
export async function scheduleVolunteerRecheckForEvents(ctx: MutationCtx, eventIds: Id<"events">[]): Promise<void> {
  for (const eventId of new Set(eventIds)) await ctx.scheduler.runAfter(0, recheckEventRef, { eventId, cursor: null });
}

const liveJobsOf = (ctx: MutationCtx, eventId: Id<"events">) => ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", eventId).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT);
const liveSlotsOf = (ctx: MutationCtx, jobId: Id<"volunteerJobs">) => ctx.db.query("volunteerSlots").withIndex("by_jobId_and_removedAt", q => q.eq("jobId", jobId).eq("removedAt", undefined)).take(200);
const signupsOf = (ctx: MutationCtx, slotId: Id<"volunteerSlots">) => ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slotId)).take(SIGNUPS_PER_SLOT_READ);

/** Everyone signed up to any live job on an event. */
export async function eventVolunteerIds(ctx: MutationCtx, eventId: Id<"events">): Promise<Id<"appUsers">[]> {
  const ids = new Set<Id<"appUsers">>();
  for (const job of await liveJobsOf(ctx, eventId)) {
    for (const slot of await liveSlotsOf(ctx, job._id)) for (const signup of await signupsOf(ctx, slot._id)) ids.add(signup.userId);
  }
  return [...ids];
}

const ended = (event: Doc<"events">, now: number) => event.archived || event.endsAt < now;

/** The volunteers on an event's jobs who still qualify for it (a Parent who no longer does loses the spot at the next sweep, so is not told about a restore or a change). */
async function eligibleVolunteerIds(ctx: MutationCtx, event: Doc<"events">): Promise<Id<"appUsers">[]> {
  const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
  if (!season) return [];
  const eligible: Id<"appUsers">[] = [];
  for (const userId of await eventVolunteerIds(ctx, event._id)) {
    if (await eventIsForParent(ctx, event, await currentStudentsOfParent(ctx, userId, season))) eligible.push(userId);
  }
  return eligible;
}

/** A moment as if Chicago's clock were UTC: differences of these are differences in local wall-clock time, whatever the DST changes between. */
function localWallClock(ms: number): number {
  const p = chicagoParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}

/**
 * An event that carries volunteer jobs was canceled: everyone signed up to any of its jobs hears. Their signups stay, in case the
 * event comes back. The key carries the event's revision, so canceling again after a restore tells them again.
 */
export async function notifyEventVolunteersCancelled(ctx: MutationCtx, event: Doc<"events">): Promise<void> {
  if (ended(event, Date.now())) return;
  const userIds = await eventVolunteerIds(ctx, event._id);
  if (!userIds.length) return;
  await noticeVolunteers(ctx, { userIds, kind: "volunteerChange", dedupeKey: `vol-event-cancelled:${event._id}:${event.calendarRevision ?? 0}`, title: `Canceled: ${event.name}`, body: `${event.name} on ${formatChicagoDay(event.startsAt)} is canceled, so your volunteer spot is not needed. See Your volunteer spots on Home.` });
}

/** A canceled event is back on: its volunteers are told they are still signed up. */
export async function notifyEventVolunteersRestored(ctx: MutationCtx, event: Doc<"events">): Promise<void> {
  if (event.cancelled || ended(event, Date.now())) return;
  const userIds = await eligibleVolunteerIds(ctx, event);
  if (!userIds.length) return;
  await noticeVolunteers(ctx, { userIds, kind: "volunteerChange", dedupeKey: `vol-event-restored:${event._id}:${event.calendarRevision ?? 0}`, title: `Back on: ${event.name}`, body: `${event.name} is back on for ${formatChicagoDay(event.startsAt)} at ${formatChicagoTime(event.startsAt)}, and you are still signed up. See Your volunteer spots on Home.` });
}

/**
 * The event was edited (the one hook every edit path reaches through notifyEventScheduleChange). When its start moved, every
 * fixed time slot on its jobs moves by the same amount, keeping its length, and the day-before reminders are armed again for the
 * new times. When the start, end or place changed on an event that has not ended and is not canceled, every volunteer on its jobs
 * (following the event or on time slots) is told. The key carries the event's revision, so each separate change is told.
 */
export async function volunteerEventChanged(ctx: MutationCtx, before: Doc<"events">, after: Doc<"events">): Promise<void> {
  const startMoved = after.startsAt !== before.startsAt;
  const timeMoved = startMoved || after.endsAt !== before.endsAt;
  const placeMoved = after.destination.trim() !== before.destination.trim();
  if (!timeMoved && !placeMoved) return;
  const jobs = await liveJobsOf(ctx, after._id);
  if (!jobs.length) return;
  if (startMoved) {
    // Move by the change in local (Chicago) wall-clock time, so 11:00 stays 11:00 on the same relative day even when a DST change falls between. The length stays the same.
    const localDelta = localWallClock(after.startsAt) - localWallClock(before.startsAt);
    for (const job of jobs) {
      for (const slot of await liveSlotsOf(ctx, job._id)) {
        if (slot.kind === "time" && slot.startsAt !== undefined && slot.endsAt !== undefined) {
          const moved = new Date(localWallClock(slot.startsAt) + localDelta).toISOString();
          const startsAt = zonedWallTimeToUtc(moved.slice(0, 10), moved.slice(11, 16)) + (slot.startsAt % 60_000 + 60_000) % 60_000;
          await ctx.db.patch(slot._id, { startsAt, endsAt: startsAt + (slot.endsAt - slot.startsAt) });
        }
        for (const signup of await signupsOf(ctx, slot._id)) if (signup.reminderSentAt !== undefined) await ctx.db.patch(signup._id, { reminderSentAt: undefined });
      }
    }
  }
  if (before.cancelled || after.cancelled || ended(after, Date.now())) return;
  const userIds = await eligibleVolunteerIds(ctx, after);
  if (!userIds.length) return;
  const place = after.destination.trim();
  const when = `${formatChicagoDay(after.startsAt)} at ${formatChicagoTime(after.startsAt)}`;
  await noticeVolunteers(ctx, {
    userIds, kind: "volunteerChange", dedupeKey: `vol-event-changed:${after._id}:${after.calendarRevision ?? 0}:${after.startsAt}:${after.endsAt}`,
    title: timeMoved ? `Time changed: ${after.name}` : `Place changed: ${after.name}`,
    body: timeMoved ? `${after.name} is now ${when}${place ? ` at ${place}` : ""}. Your volunteer spots move with it. See Your volunteer spots on Home.` : `${after.name} is now at ${place || "a new place"}. See Your volunteer spots on Home.`,
  });
}
