import { requireSeasonFinanceReady } from "./lib/seasonFinance";
import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import type { SignupAvailability } from "../src/features/student-home/contract";
import { activeSeason, audit, ownStudent, viewer, isCoachOrTravelLead } from "./lib/access";
import { activeApprovedWithdrawal, withdrawalHistory } from "./lib/withdrawalState";
import { addCharge } from "./lib/money";
import { enrollmentPending, requireEnrollmentComplete } from "./lib/eventEnrollmentState";
import { activeQuestions, answerInput, checkAnswers, checkListSizes, checkShifts, clearShifts, replaceShifts, saveAnswers } from "./lib/eventSignupExtras";
import { studentCanAccessEvent } from "./lib/eventAudience";
import { resolveAudience } from "./lib/eventAudienceRules";
import { notifyEventAssigned, queueMentorMeetingActivityDigest, queueSignupPendingDigest } from "./lib/notificationTriggers";

async function reserved(ctx: MutationCtx, eventId: Id<"events">) {
  const rows = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", eventId)).take(501);
  if (rows.length > 500) throw new ConvexError("This event has too many signups to check open places. Contact a Coach.");
  return rows.filter(x => x.status === "confirmed" || x.status === "pending").length;
}

/**
 * answers: the event's signup questions (every active required one must be answered). shiftIds: required when the event uses shifts,
 * within its min/max, open places and non-overlapping times. Everything is checked before any write. A signup that lands
 * on the waitlist keeps its answers but holds no shift places; the student chooses shifts with eventShifts.setMyShifts after promotion.
 */
export const signUp = mutation({
  args: { eventId: v.id("events"), answers: v.optional(v.array(answerInput)), shiftIds: v.optional(v.array(v.id("eventShifts"))) }, returns: v.union(v.literal("pending"), v.literal("confirmed"), v.literal("waitlist")),
  handler: async (ctx, args) => {
    checkListSizes({ answers: args.answers, shiftIds: args.shiftIds });
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    const user = await viewer(ctx); const student = await ownStudent(ctx, user);
    const event = await ctx.db.get(args.eventId); const season = await activeSeason(ctx);
    if (!event || event.seasonId !== season._id || student.seasonId !== season._id || event.archived || event.cancelled || event.signupMode === "assigned") throw new ConvexError("You can't sign up for this event. It may be canceled, past, or assigned by a Coach.");
    if (!await studentCanAccessEvent(ctx, event, student)) throw new ConvexError("You can't sign up for this event. It isn't open to your group.");
    if (event.signupClosesAt !== undefined && Date.now() > event.signupClosesAt) throw new ConvexError("Signup for this event has closed. Ask a Coach or Travel Lead if you still need to go.");
    const prior = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).unique();
    if (prior && prior.status !== "withdrawn") return prior.status;
    // A decline only counts while it is newer than the row's last (re)add: staff re-adding a student resets createdAt.
    if (prior?.declinedAt !== undefined && prior.declinedAt >= prior.createdAt) throw new ConvexError("Your signup for this event was declined. Ask a Coach or Travel Lead if you think this is a mistake.");
    const withdrawal = await withdrawalHistory(ctx, event._id, student._id);
    if (activeApprovedWithdrawal(withdrawal)) throw new ConvexError("You withdrew from this event. Ask a Coach to sign you up again.");
    const waiting = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(501);
    if (waiting.length > 500) throw new ConvexError("This event has too many signups to update here. Contact a Coach.");
    const full = waiting.some(p => p.status === "waitlist") || event.capacity !== undefined && waiting.filter(p => p.status === "confirmed" || p.status === "pending").length >= event.capacity;
    const status = full ? "waitlist" : event.signupMode === "approval" ? "pending" : "confirmed";
    const answers = await checkAnswers(ctx, event._id, args.answers ?? []);
    const shifts = status === "waitlist" ? [] : await checkShifts(ctx, event, student._id, args.shiftIds ?? []);
    const now = Date.now();
    if (prior) await ctx.db.patch(prior._id, { status, createdAt: now, updatedAt: now });
    else await ctx.db.insert("participants", { eventId: event._id, studentId: student._id, status, createdAt: now, updatedAt: now });
    if (status === "confirmed" && event.feeCents > 0) await addCharge(ctx, user, student._id, event.name, event.feeCents, event.startsAt, `eventFee:${event._id}:${student._id}`, event._id);
    await saveAnswers(ctx, event._id, student._id, answers, user._id);
    if (shifts.length) await replaceShifts(ctx, event._id, student._id, shifts);
    else if (status === "waitlist" && prior) await clearShifts(ctx, event._id, student._id);
    await audit(ctx, user, "participants", `${event._id}:${student._id}`, "signup", prior?.status ?? null, status);
    if (status === "pending") await queueSignupPendingDigest(ctx, { eventId: event._id });
    // M5 to the Mentor who created the meeting (no-op for other events). Waitlisted signups are not reported.
    if (status === "confirmed") await queueMentorMeetingActivityDigest(ctx, { eventId: event._id, activity: "studentJoined" });
    else if (status === "pending") await queueMentorMeetingActivityDigest(ctx, { eventId: event._id, activity: "signupPending" });
    return status;
  },
});

const availabilityResult = v.object({
  eventId: v.id("events"), name: v.string(), startsAt: v.number(), endsAt: v.number(), feeCents: v.number(),
  signupMode: v.union(v.literal("open"), v.literal("approval"), v.literal("assigned")),
  signupClosesAt: v.union(v.number(), v.null()),
  capacity: v.union(v.number(), v.null()),
  spotsLeft: v.union(v.number(), v.null()),
  outcome: v.union(v.literal("signedUp"), v.literal("waitlisted"), v.literal("waitingForApproval"), v.literal("closed")),
  hasQuestions: v.boolean(),
  shiftsEnabled: v.boolean(),
  declined: v.optional(v.boolean()),
});
// Compile-time guard: the return validator and the shared screen contract must stay identical.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type AvailabilityMatchesContract = Assert<Same<Infer<typeof availabilityResult>, SignupAvailability>>;

/**
 * What pressing Sign up would do right now, with signUp's rules except the close time (the browser checks that). Counts only, never names.
 * An event this season that was archived, canceled or switched to Coach-assigned after Home loaded reports "closed" so the sheet can say so.
 */
export const signupAvailability = query({
  args: { eventId: v.id("events") }, returns: availabilityResult,
  handler: async (ctx, args): Promise<SignupAvailability> => {
    const user = await viewer(ctx); const student = await ownStudent(ctx, user);
    const event = await ctx.db.get(args.eventId);
    if (!event || event.seasonId !== student.seasonId || !await studentCanAccessEvent(ctx, event, student)) throw new ConvexError("This event is no longer available. Reload to see current events.");
    const prior = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).unique();
    const signedUp = !!prior && prior.status !== "withdrawn";
    const declined = prior?.status === "withdrawn" && prior.declinedAt !== undefined && prior.declinedAt >= prior.createdAt;
    const withdrew = !signedUp && !!activeApprovedWithdrawal(await withdrawalHistory(ctx, event._id, student._id));
    const rows = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(501);
    const counted = rows.length <= 500;
    const reserved = rows.filter(p => p.status === "confirmed" || p.status === "pending").length;
    const full = rows.some(p => p.status === "waitlist") || event.capacity !== undefined && reserved >= event.capacity;
    const outcome = event.archived || event.cancelled || event.signupMode === "assigned" || enrollmentPending(event) || signedUp || withdrew || declined || !counted ? "closed" as const : full ? "waitlisted" as const : event.signupMode === "approval" ? "waitingForApproval" as const : "signedUp" as const;
    return { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, feeCents: event.feeCents, signupMode: event.signupMode, signupClosesAt: event.signupClosesAt ?? null, capacity: event.capacity ?? null, spotsLeft: event.capacity === undefined || !counted ? null : Math.max(0, event.capacity - reserved), outcome, hasQuestions: (await activeQuestions(ctx, event._id)).length > 0, shiftsEnabled: event.shiftsEnabled ?? false, ...(declined ? { declined: true } : {}) };
  },
});

export const withdraw = mutation({
  args: { eventId: v.id("events") }, returns: v.null(),
  handler: async () => {
    throw new ConvexError("Send a withdrawal request instead. A Coach or Travel Lead will review it.");
  },
});

export const setParticipation = mutation({
  args: { eventId: v.id("events"), studentId: v.id("students"), status: v.union(v.literal("pending"), v.literal("confirmed"), v.literal("waitlist"), v.literal("withdrawn")), reason: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    const user = await viewer(ctx);
    if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can change signups.");
    const event = await ctx.db.get(args.eventId); const student = await ctx.db.get(args.studentId); const season = await activeSeason(ctx);
    if (!event || event.archived || event.cancelled || !student || !student.active || event.seasonId !== season._id || student.seasonId !== season._id) throw new ConvexError("This student or event is no longer active in the current season. Reload to see the latest.");
    requireEnrollmentComplete(event);
    // Mentor-only events have no student audience; staff may still add students outside an optional audience (an intended override).
    if (resolveAudience(event).kind === "mentorsOnly") throw new ConvexError("This event is for Mentors only, so students can't be added to it.");
    if (event.signupMode === "assigned" && user.role !== "coach") throw new ConvexError("Only a Coach can change signups for a required event.");
    if (event.signupMode === "assigned" && (args.status === "pending" || args.status === "waitlist")) throw new ConvexError("Students on a required event can't be Waiting for approval or Waitlisted. Choose Signed up instead.");
    const prior = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).unique();
    if (args.status === "withdrawn") throw new ConvexError("To take a student off this event, use Withdrawal requests.");
    if (prior?.status === args.status) return null;
    if (args.status === "confirmed" || args.status === "pending" || args.status === "waitlist") {
      const withdrawals = await withdrawalHistory(ctx, event._id, student._id);
      if (activeApprovedWithdrawal(withdrawals)) throw new ConvexError("This student withdrew from this event. Use Put back on event on the event's signups.");
    }
    if (prior?.status === "confirmed" && (args.status === "pending" || args.status === "waitlist")) throw new ConvexError("A student who is Signed up can't be moved back to Waiting for approval or Waitlisted.");
    if (prior?.status === "waitlist" && args.status !== "waitlist") throw new ConvexError("This student is Waitlisted. Use Promote on the event's signups to move them up.");
    if (event.signupMode !== "assigned" && args.status !== "waitlist" && prior?.status !== "confirmed" && prior?.status !== "pending") {
      const queue = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(501);
      if (queue.length > 500) throw new ConvexError("This event has too many signups to update here. Contact a Coach.");
      if (queue.some(p => p.status === "waitlist")) throw new ConvexError("Students are Waitlisted for this event. Promote them before adding another student.");
    }
    const takesSeat = args.status === "confirmed" || args.status === "pending";
    const alreadyReserved = prior?.status === "confirmed" || prior?.status === "pending";
    if (takesSeat && !alreadyReserved && event.capacity !== undefined && await reserved(ctx, event._id) >= event.capacity) throw new ConvexError("This event is full. A Coach can raise its capacity in event settings.");
    const now = Date.now();
    if (prior) await ctx.db.patch(prior._id, { status: args.status, createdAt: prior.status === "withdrawn" ? now : prior.createdAt, declinedAt: undefined, declinedBy: undefined, updatedAt: now });
    else {
      if (event.assignmentScope === "wholeTeam") {
        const count = event.wholeTeamParticipantCount;
        if (count === undefined || !Number.isSafeInteger(count) || count < 0) throw new ConvexError("The signup count for this Whole Team event needs review. Contact a Coach.");
        if (count >= 500) throw new ConvexError("This Whole Team event has too many students to add more. Contact a Coach.");
        await ctx.db.patch(event._id, { wholeTeamParticipantCount: count + 1 });
      }
      await ctx.db.insert("participants", { eventId: event._id, studentId: student._id, status: args.status, createdAt: now, updatedAt: now });
    }
    if (args.status === "confirmed" && event.feeCents > 0) await addCharge(ctx, user, student._id, event.name, event.feeCents, event.startsAt, `eventFee:${event._id}:${student._id}`, event._id);
    // A waitlisted student holds no shift places; they choose again with eventShifts.setMyShifts once promoted.
    if (args.status === "waitlist") await clearShifts(ctx, event._id, student._id);
    await audit(ctx, user, "participants", `${event._id}:${student._id}`, "setStatus", prior?.status ?? null, args.status, args.reason);
    // Newly on the event (the no-op return above skips repeats); pending and waitlist changes are not an assignment.
    if (args.status === "confirmed") await notifyEventAssigned(ctx, { eventId: event._id, studentIds: [student._id] });
    return null;
  },
});

/** Whole Team membership sync (lib/wholeTeam.ts): one assignment notice per newly joined event; the per-event dedupe key keeps one per person. */
export const notifyWholeTeamAssigned = internalMutation({
  args: { studentId: v.id("students"), eventIds: v.array(v.id("events")) }, returns: v.null(),
  handler: async (ctx, args) => {
    if (args.eventIds.length > 100) throw new Error("Whole Team notice batch exceeds the event limit.");
    for (const eventId of new Set(args.eventIds)) await notifyEventAssigned(ctx, { eventId, studentIds: [args.studentId] });
    return null;
  },
});

export const recordRequirement = mutation({
  args: { eventId: v.id("events"), studentId: v.id("students"), key: v.string(), complete: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => await recordRequirementFor(ctx, await viewer(ctx), args),
});

/** Checks a requirement off (or back on) for one student as this actor (the signed-in viewer, or an assistant key's Coach). */
export async function recordRequirementFor(ctx: MutationCtx, user: Doc<"appUsers">, args: { eventId: Id<"events">; studentId: Id<"students">; key: string; complete: boolean }): Promise<null> {
  {
    if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can update requirements.");
    const event = await ctx.db.get(args.eventId); const student = await ctx.db.get(args.studentId);
    const season = await activeSeason(ctx);
    if (!event || !student || !student.active || event.seasonId !== season._id || student.seasonId !== season._id || ["pay", "perm", "room"].includes(args.key)) throw new ConvexError("This requirement can't be updated here. Fees, permission forms and rooms update on their own pages. Reload and try again.");
    if (event.type === "Competition" && args.key === "first") throw new ConvexError("For competitions, a Coach verifies FIRST registration on the student record.");
    requireEnrollmentComplete(event);
    if (args.key !== "first") {
      const requirement = await ctx.db.query("requirements").withIndex("by_eventId_and_key", q => q.eq("eventId", event._id).eq("key", args.key)).unique();
      if (!requirement) throw new ConvexError("This requirement was removed. Reload to see the event's current requirements.");
      if (requirement.kind === "info") throw new ConvexError("This requirement is something to know, so there is nothing to check off. Reload to see the event's current requirements.");
    }
    const prior = await ctx.db.query("requirementCompletions").withIndex("by_eventId_and_studentId_and_key", q => q.eq("eventId", event._id).eq("studentId", student._id).eq("key", args.key)).unique();
    if (args.complete && !prior) await ctx.db.insert("requirementCompletions", { eventId: event._id, studentId: student._id, key: args.key, completedAt: Date.now(), completedBy: user._id });
    if (!args.complete && prior) await ctx.db.delete(prior._id);
    await audit(ctx, user, "requirements", `${event._id}:${student._id}:${args.key}`, "setCompletion", !!prior, args.complete);
    return null;
  }
}
