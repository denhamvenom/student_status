import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { MAX_DIGEST_USERS, queueDigestItem } from "./digest";
import { MAX_JOBS_PER_EVENT, SIGNUPS_PER_SLOT_READ } from "./volunteerSlots";
import { formatChicagoDay, formatChicagoTime } from "./reminderSchedule";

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
  const userIds = await eventVolunteerIds(ctx, event._id);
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
    const delta = after.startsAt - before.startsAt;
    for (const job of jobs) {
      for (const slot of await liveSlotsOf(ctx, job._id)) {
        if (slot.kind === "time" && slot.startsAt !== undefined && slot.endsAt !== undefined) await ctx.db.patch(slot._id, { startsAt: slot.startsAt + delta, endsAt: slot.endsAt + delta });
        for (const signup of await signupsOf(ctx, slot._id)) if (signup.reminderSentAt !== undefined) await ctx.db.patch(signup._id, { reminderSentAt: undefined });
      }
    }
  }
  if (before.cancelled || after.cancelled || ended(after, Date.now())) return;
  const userIds = await eventVolunteerIds(ctx, after._id);
  if (!userIds.length) return;
  const place = after.destination.trim();
  const when = `${formatChicagoDay(after.startsAt)} at ${formatChicagoTime(after.startsAt)}`;
  await noticeVolunteers(ctx, {
    userIds, kind: "volunteerChange", dedupeKey: `vol-event-changed:${after._id}:${after.calendarRevision ?? 0}:${after.startsAt}:${after.endsAt}`,
    title: timeMoved ? `Time changed: ${after.name}` : `Place changed: ${after.name}`,
    body: timeMoved ? `${after.name} is now ${when}${place ? ` at ${place}` : ""}. Your volunteer spots move with it. See Your volunteer spots on Home.` : `${after.name} is now at ${place || "a new place"}. See Your volunteer spots on Home.`,
  });
}
