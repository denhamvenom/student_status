import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { activeSeason, isCoachOrTravelLead, viewer, type AppUser } from "./access";
import { eventVisibleToStudents } from "./eventAudience";
import { plausibleAsOf } from "./mentorMeetings";
import { coachAndTravelLeadUserIds, notifyUsers } from "./notify";
import { cancelDeadline, canCancel, SIGNUPS_PER_SLOT_READ, slotCounts, slotLabel, type SlotKind } from "./volunteerSlots";

type Ctx = QueryCtx | MutationCtx;
export type Job = Doc<"volunteerJobs">;
export type Slot = Doc<"volunteerSlots">;
export type Signup = Doc<"volunteerSignups">;
export type Season = Doc<"seasons">;

const NOT_STAFF = "Only a Coach or Travel Lead can do this. Ask a Coach or Travel Lead for help.";
const NOT_PARENT = "Only a Parent of a current student can sign up to help. If you are a Parent, ask a Coach or Travel Lead to check that your account is linked to your student.";

/** The signed-in Coach or Travel Lead (the session-resolved viewer, so a Parent acts as a Travel Lead only in a session where that role is selected). */
export async function requireVolunteerStaff(ctx: Ctx): Promise<AppUser> {
  const user = await viewer(ctx);
  if (!isCoachOrTravelLead(user)) throw new ConvexError(NOT_STAFF);
  return user;
}

/** True when `userId` is an active Parent account with an active link to an active student on this season's roster. */
export async function isCurrentParent(ctx: Ctx, userId: Id<"appUsers">, season: Season): Promise<boolean> {
  const stored = await ctx.db.get(userId);
  if (!stored?.active || stored.role !== "parent") return false;
  const links = await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", userId)).take(100);
  for (const link of links) {
    // TODO(family-link migration): drop the `seasonId === undefined` allowance once every familyLinks row carries a seasonId (same rule as notify.parentUserIdsForStudents).
    if (!link.active || link.seasonId !== undefined && link.seasonId !== season._id) continue;
    const student = await ctx.db.get(link.studentId);
    if (student?.active && student.seasonId === season._id) return true;
  }
  return false;
}

/** The active students on this season's roster that an active Parent is linked to (empty when the account is not an active Parent). */
export async function currentStudentsOfParent(ctx: Ctx, userId: Id<"appUsers">, season: Season): Promise<Doc<"students">[]> {
  const stored = await ctx.db.get(userId);
  if (!stored?.active || stored.role !== "parent") return [];
  const students: Doc<"students">[] = [];
  for (const link of await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", userId)).take(100)) {
    if (!link.active || link.seasonId !== undefined && link.seasonId !== season._id) continue;
    const student = await ctx.db.get(link.studentId);
    if (student?.active && student.seasonId === season._id && !students.some(row => row._id === student._id)) students.push(student);
  }
  return students;
}

/**
 * Whether an event's volunteer jobs are for this Parent: the event is not Mentors-only and its audience includes one of the
 * Parent's students (the same family audience rule as the event lists: eventVisibleToStudents). Whole-team events reach every current Parent.
 */
export async function eventIsForParent(ctx: Ctx, event: Doc<"events">, students: Doc<"students">[]): Promise<boolean> {
  if (event.audienceKind === "mentorsOnly" || !students.length) return false;
  return await eventVisibleToStudents(ctx, event, students, new Set());
}

/**
 * The signed-in Parent allowed to volunteer. Judged on the stored account, never the session's selected role, so a Parent with
 * staff access still counts as a Parent. Students, Mentors, Coaches and Parents of students not on this season's roster are refused.
 */
export async function requireVolunteerParent(ctx: Ctx): Promise<{ user: AppUser; season: Season }> {
  const session = await viewer(ctx);
  const stored = await ctx.db.get(session._id);
  const season = await activeSeason(ctx);
  if (!stored || !await isCurrentParent(ctx, stored._id, season)) throw new ConvexError(NOT_PARENT);
  return { user: stored, season };
}

/** The `asOf` a screen passes, floored to the minute and never before the account and season existed. */
export function volunteerNow(asOf: number, season: Season, user: AppUser): number {
  const now = plausibleAsOf(asOf, [season._creationTime, user._creationTime]);
  if (now === null) throw new ConvexError("This page could not load. Reload the page and try again.");
  return now;
}

/** An event Parents can volunteer for: this season, not canceled, not archived, not over, and not a Mentors-only event. */
export function eventOpenForVolunteers(event: Doc<"events"> | null, season: Season, now: number): event is Doc<"events"> {
  return !!event && event.seasonId === season._id && !event.cancelled && !event.archived && event.endsAt > now && event.audienceKind !== "mentorsOnly";
}

export type JobsBlockedReason = "series" | "mentorsOnly" | "ended" | "canceled" | "archived";

/** Why new volunteer jobs can't go on this event (null when they can). Existing jobs stay visible to staff so volunteers can still be removed. */
export function jobsBlockedReason(event: Doc<"events">, now: number): JobsBlockedReason | null {
  if (event.archived) return "archived";
  if (event.cancelled) return "canceled";
  if (event.endsAt <= now) return "ended";
  if (event.audienceKind === "mentorsOnly") return "mentorsOnly";
  if (event.seriesId !== undefined) return "series";
  return null;
}

export type SlotTimes = { startsAt: number; endsAt: number };

/** A slot's window. An "event" slot follows the event, read now, never copied; null when its event is gone. */
export function slotTimes(slot: Slot, event: Doc<"events"> | null): SlotTimes | null {
  if (slot.kind === "event") return event ? { startsAt: event.startsAt, endsAt: event.endsAt } : null;
  return slot.startsAt === undefined || slot.endsAt === undefined ? null : { startsAt: slot.startsAt, endsAt: slot.endsAt };
}

export function labelFor(slot: Slot, times: SlotTimes): string {
  return slotLabel({ kind: slot.kind as SlotKind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay });
}

/** Small per-request cache so a list of slots does not read the same event twice. */
export function eventLoader(ctx: Ctx) {
  const cache = new Map<Id<"events">, Doc<"events"> | null>();
  return async (eventId: Id<"events"> | undefined): Promise<Doc<"events"> | null> => {
    if (!eventId) return null;
    if (!cache.has(eventId)) cache.set(eventId, await ctx.db.get(eventId));
    return cache.get(eventId) ?? null;
  };
}

export async function liveSlots(ctx: Ctx, jobId: Id<"volunteerJobs">): Promise<Slot[]> {
  return await ctx.db.query("volunteerSlots").withIndex("by_jobId_and_removedAt", q => q.eq("jobId", jobId).eq("removedAt", undefined)).take(200);
}

export const byStart = (a: { startsAt: number }, b: { startsAt: number }) => a.startsAt - b.startsAt;

/** The counts-only view of a slot that a Parent may see. `mine` and the cancel fields describe the viewer's own signup only. */
export function parentSlotView(slot: Slot, times: SlotTimes, mine: Signup | undefined, now: number) {
  return {
    slotId: slot._id, kind: slot.kind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay, ...slotCounts(slot.capacity, slot.filled),
    mine: !!mine, canCancel: mine ? canCancel(times.startsAt, now) : false, cancelBy: mine ? cancelDeadline(times.startsAt) : null,
  };
}

/** Adds one Parent to one slot inside the caller's mutation: capacity and duplicates are checked against the rows read here, so the last spot cannot be taken twice. */
export async function insertSignup(ctx: MutationCtx, slot: Slot, userId: Id<"appUsers">, label: string, addedBy?: Id<"appUsers">): Promise<Id<"volunteerSignups">> {
  const fresh = await ctx.db.get(slot._id);
  if (!fresh || fresh.removedAt !== undefined) throw new ConvexError(`${label} was removed. Go back and choose another one.`);
  if (await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slot._id).eq("userId", userId)).first()) {
    throw new ConvexError(addedBy ? `That Parent is already signed up for ${label}.` : `You are already signed up for ${label}.`);
  }
  if (fresh.filled >= fresh.capacity) throw new ConvexError(`${label} is full. Go back and choose another one, or ask a Coach or Travel Lead if you can still help.`);
  await ctx.db.patch(slot._id, { filled: fresh.filled + 1 });
  return await ctx.db.insert("volunteerSignups", { slotId: slot._id, jobId: slot.jobId, userId, createdAt: Date.now(), ...(addedBy ? { addedBy } : {}) });
}

/** Deletes one signup and keeps the slot's filled count in step. */
export async function deleteSignup(ctx: MutationCtx, signup: Signup): Promise<void> {
  const slot = await ctx.db.get(signup.slotId);
  if (slot && slot.removedAt === undefined) await ctx.db.patch(slot._id, { filled: Math.max(0, slot.filled - 1) });
  await ctx.db.delete(signup._id);
}

/**
 * Marks a slot removed and deletes its signups. Returns the Parents who lost a spot, and whether the spot was still ahead (a Parent
 * is told only about a spot that had not started).
 */
export async function removeSlotAndSignups(ctx: MutationCtx, slot: Slot, by: Id<"appUsers">, now: number, loadEvent: ReturnType<typeof eventLoader>): Promise<{ userIds: Id<"appUsers">[]; ahead: boolean }> {
  const times = slotTimes(slot, await loadEvent(slot.eventId));
  const signups = await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slot._id)).take(SIGNUPS_PER_SLOT_READ);
  for (const signup of signups) await ctx.db.delete(signup._id);
  await ctx.db.patch(slot._id, { removedAt: now, removedBy: by, filled: 0 });
  return { userIds: signups.map(signup => signup.userId), ahead: !!times && times.startsAt > now };
}

/** An account that can still act as a Coach or Travel Lead today (its stored role or current staff grant, not a session choice). */
function stillStaff(user: Doc<"appUsers"> | null): boolean {
  return !!user?.active && (user.role === "coach" || user.role === "mentor" && user.travelLead || user.role === "parent" && user.parentStaffAccess === "travelLead");
}

/**
 * Tells the staff about a job in the Staff category: the job's creator while they are still a Coach or Travel Lead, otherwise every
 * Coach and Travel Lead. Generic text only (no Parent's name).
 */
export async function notifyJobStaff(ctx: MutationCtx, job: Job, args: { title: string; body: string; dedupeKey: string; url: string }): Promise<void> {
  const creator = await ctx.db.get(job.createdBy);
  const userIds = stillStaff(creator) ? [job.createdBy] : await coachAndTravelLeadUserIds(ctx);
  if (!userIds.length) return;
  await notifyUsers(ctx, { userIds, category: "staff", urgent: false, ...args });
}

/** Parent display names for staff views: names only, never contact data. */
export async function parentNames(ctx: Ctx, userIds: Id<"appUsers">[]): Promise<Map<Id<"appUsers">, string>> {
  const names = new Map<Id<"appUsers">, string>();
  for (const id of new Set(userIds)) {
    const user = await ctx.db.get(id);
    names.set(id, user?.name?.trim() || "Parent");
  }
  return names;
}

/** Staff view of one slot, with the volunteers' names. */
export async function staffSlotView(ctx: Ctx, slot: Slot, times: SlotTimes | null) {
  const signups = await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slot._id)).take(SIGNUPS_PER_SLOT_READ);
  const names = await parentNames(ctx, signups.map(s => s.userId));
  return {
    slotId: slot._id, kind: slot.kind, startsAt: times?.startsAt ?? null, endsAt: times?.endsAt ?? null, allDay: slot.allDay, ...slotCounts(slot.capacity, slot.filled),
    volunteers: signups.sort((a, b) => a.createdAt - b.createdAt).map(s => ({ signupId: s._id, userId: s.userId, name: names.get(s.userId) ?? "Parent", addedByStaff: s.addedBy !== undefined })),
  };
}
