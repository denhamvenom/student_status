import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { activeSeason, audit, isCoachOrTravelLead, viewer } from "./lib/access";
import { MAX_AUDIENCE_STUDENTS } from "./lib/createEventCore";
import { enrollmentPending } from "./lib/eventEnrollmentState";
import { clearShifts } from "./lib/eventSignupExtras";
import { addCharge } from "./lib/money";
import { notifyEventAssigned, notifyEventOpenForSignup, queueMentorMeetingActivityDigest } from "./lib/notificationTriggers";
import { formatChicagoDay } from "./lib/reminderSchedule";
import { requireSeasonFinanceReady } from "./lib/seasonFinance";
import { rowsFrom } from "./lib/seriesGenerate";
import { scheduleVolunteerRecheckForEvents } from "./lib/volunteerNotices";
import { withdrawalHistory } from "./lib/withdrawalState";
import { financialAccount, verifyAppliedSources } from "./lib/financialSources";
import { removeRoomState, startEditStudentsRemoval } from "./withdrawals";

/**
 * Changing the students of a "Specific students" event after it was created (owner decisions, November 30, 2026).
 *
 * - Who: a Coach on any such event; a Travel Lead only when the event is optional (the putBackOnEvent rule). Never on a
 *   canceled or Past event, a Mentors-only event, or any other audience.
 * - Adding: the student joins the event's list (only active students of the current season). On a required event they are
 *   also signed up, exactly as at creation (confirmed, plus the event fee when there is one); on an optional event they can
 *   now sign up. Added students and their Parents get the same notice creation sends, once per change. A student who left
 *   through a withdrawal is listed again but stays withdrawn: Put back on event is the way back, so the withdrawal record is
 *   kept and marked.
 * - Removing: any listed student, active or not, leaves the list. A signup with no fee, payment, permission form or
 *   withdrawal on the event is withdrawn too (rooms and shifts released, like a declined signup). Anything with money, a
 *   form or a withdrawal is refused with a message that says which. No charge is ever created or changed by a removal.
 * - Repeating meetings: "this" changes the chosen meeting; "thisAndFuture" changes it and every later meeting of its series
 *   that is not canceled or past, plus the series' list so meetings created later use it. Earlier meetings never change.
 *   It does not split the series: only the student list changes, never the schedule or Team Calendar.
 */

/** Student-meeting changes in one call (list rows, signups, rooms and shifts): well inside Convex's per-mutation limits. */
const MAX_CHANGES = 1000;
/**
 * Fee signups in one call. Each one runs the full fee path (charge, ledger, allocation pages, finance refresh), the heaviest
 * work here; admin.createEvent already accepts up to 100 students signed up with a fee in one call, so this matches it.
 */
const MAX_FEE_SIGNUPS = 100;
const NOT_AVAILABLE = "This event is no longer available. Reload to see current events.";
const STAFF_ONLY = "Only a Coach or Travel Lead can change who an event is for.";
const NOT_STUDENTS = "You can only change students on an event set to Specific students.";
const REQUIRED_EVENT_COACH_ONLY = "Only a Coach can change the students on a required event. Ask a Coach to make this change.";
const FEE_CAP_MESSAGE = "You can change up to 100 students at a time on an event with a fee. Choose fewer students, then change the rest after.";
const TOO_MANY_FOR_SERIES = "That's too many students to change across this series at once. Choose fewer students, or choose This meeting only.";

type Ctx = QueryCtx | MutationCtx;
type Event = Doc<"events">;
type Student = Doc<"students">;
type AppUser = Doc<"appUsers">;

async function requireStaff(ctx: Ctx): Promise<AppUser> {
  return requireStaffActor(await viewer(ctx));
}
function requireStaffActor(user: AppUser): AppUser {
  if (!isCoachOrTravelLead(user)) throw new ConvexError(STAFF_ONLY);
  return user;
}

/** Why this person can't change the students on this event, or null. */
function changeBlocker(user: AppUser, event: Event): string | null {
  if (event.archived || event.cancelled) return "This event is canceled or over, so its students can't be changed.";
  if (event.audienceKind === "mentorsOnly") return "This event is for Mentors only, so students can't be added to it.";
  if (event.audienceKind !== "students") return NOT_STUDENTS;
  if (event.signupMode === "assigned" && user.role !== "coach") return REQUIRED_EVENT_COACH_ONLY;
  if (enrollmentPending(event)) return "Signups for this event are still updating. Wait a minute, then try again.";
  return null;
}

const studentName = (student: Student | null) => student?.legalName || student?.preferredName || "Student";

async function listedRows(ctx: Ctx, eventId: Id<"events">) {
  const rows = await ctx.db.query("eventAudienceStudents").withIndex("by_eventId", q => q.eq("eventId", eventId)).take(MAX_AUDIENCE_STUDENTS * 2 + 1);
  if (rows.length > MAX_AUDIENCE_STUDENTS * 2) throw new ConvexError("This event's student list is too long to change at once. Remove a few students at a time, then try again.");
  return rows;
}

async function participantRow(ctx: Ctx, eventId: Id<"events">, studentId: Id<"students">) {
  return await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).first();
}

type Hold = "payment" | "fee" | "form" | "withdrawal";
const HOLD_WORDS: Record<Hold, string> = { payment: "a payment", fee: "a fee", form: "a permission form", withdrawal: "a withdrawal request" };

/**
 * What keeps the student on this event: a fee (a payment when any of it is paid), a submitted permission form, or a
 * withdrawal request. Payments are always tied to a fee on the event, so the fee rows show them. Empty when none.
 */
async function eventHolds(ctx: Ctx, eventId: Id<"events">, studentId: Id<"students">): Promise<Hold[]> {
  const holds: Hold[] = [];
  const charges = await ctx.db.query("charges").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).take(101);
  if (charges.some(charge => charge.appliedCents > 0)) holds.push("payment");
  else if (charges.length) holds.push("fee");
  const coverage = await ctx.db.query("permissionCoverage").withIndex("by_studentId_and_eventId", q => q.eq("studentId", studentId).eq("eventId", eventId)).take(10);
  if (coverage.some(row => row.latestSubmissionId !== undefined || row.state !== "required")) holds.push("form");
  if ((await withdrawalHistory(ctx, eventId, studentId)).length > 0) holds.push("withdrawal");
  return holds;
}

const joinWords = (words: string[]) => words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;

/**
 * The plain reason a student can't be removed and where staff handle it. A Coach or Travel Lead can't start a withdrawal
 * for a student: the student chooses Withdraw from this event (only when the event allows withdrawals), and staff decide
 * it on the Withdrawal requests page.
 */
function keepMessage(name: string, holds: Hold[], event: Event, date: string | null): string {
  const reason = `${name} has ${joinWords(holds.map(hold => HOLD_WORDS[hold]))} for this event${date ? ` on ${date}` : ""}, so they can't be removed here.`;
  if (holds.includes("withdrawal")) return `${reason} Their withdrawal request is on the Withdrawal requests page.`;
  if (event.allowWithdrawal) return `${reason} To take them off, the student chooses Withdraw from this event, then a Coach or Travel Lead decides it on the Withdrawal requests page.`;
  return `${reason} This event doesn't take withdrawal requests, so they stay on the list.`;
}

/**
 * How a listed student would come off a meeting:
 * - "plain": nothing keeps them (or, for a Coach on a required event, only a permission form, which stays on record): the
 *   list row goes and any signup is withdrawn now.
 * - "money": a Coach on a required event, and the student has a fee or payment and a signup (owner decision 2026-12-01):
 *   a Coach-started full withdrawal cancels the fee, returns paid money and ends the signup when its money job finishes.
 * - "blocked": anything else with a fee, payment, form or withdrawal on record (keepMessage says which and what to do).
 */
type RemovalPlan = { kind: "plain" | "money" | "blocked"; holds: Hold[]; participant: Doc<"participants"> | null; inactive?: boolean };
async function removalPlan(ctx: Ctx, user: AppUser, meeting: Event, studentId: Id<"students">): Promise<RemovalPlan> {
  const holds = await eventHolds(ctx, meeting._id, studentId);
  const participant = await participantRow(ctx, meeting._id, studentId);
  if (!holds.length) return { kind: "plain", holds, participant };
  const coachOnRequired = user.role === "coach" && meeting.signupMode === "assigned";
  if (!coachOnRequired || holds.includes("withdrawal")) return { kind: "blocked", holds, participant };
  const money = holds.includes("fee") || holds.includes("payment");
  if (!money) return { kind: "plain", holds, participant };
  if (!participant || participant.status === "withdrawn") return { kind: "blocked", holds, participant };
  // The money job only runs for an active student of the current season (financialOperationsWorker), so say so up front.
  const student = await ctx.db.get(studentId);
  if (!student || !student.active || student.seasonId !== meeting.seasonId) return { kind: "blocked", holds, participant, inactive: true };
  return { kind: "money", holds, participant };
}

/** Why a blocked student stays: the roster message for a student no longer on the team, otherwise keepMessage. */
function planMessage(name: string, plan: RemovalPlan, meeting: Event, date: string | null): string {
  if (plan.inactive) return `${name} is no longer active on the team roster, so their fee for this event${date ? ` on ${date}` : ""} can't be canceled here, and they stay on the list. Make them active on the roster first, then try again.`;
  return keepMessage(name, plan.holds, meeting, date);
}

/**
 * A withdrawal on this meeting that isn't finished: a Coach's removal still running, one whose money job stopped (a Coach
 * tries it again on Withdrawal requests), or a request waiting for review. Null when none.
 */
async function openWithdrawal(ctx: Ctx, eventId: Id<"events">, studentId: Id<"students">) {
  const request = (await withdrawalHistory(ctx, eventId, studentId)).find(row => row.status === "pending" || row.status === "processing");
  if (!request) return null;
  const job = request.jobId ? await ctx.db.get(request.jobId) : null;
  return { request, stopped: job?.state === "failed" };
}

function openWithdrawalMessage(name: string, open: NonNullable<Awaited<ReturnType<typeof openWithdrawal>>>, on: string): string {
  if (open.stopped) return `${name}'s removal from this event${on} stopped before the fee was canceled. A Coach can try it again on the Withdrawal requests page.`;
  if (open.request.source === "editStudents") return `${name} is still being removed from this event${on}. Try again in a minute.`;
  return `${name} has a withdrawal request for this event${on} waiting on the Withdrawal requests page. Decide it there first.`;
}

type RemovalNote = { studentId: Id<"students">; name: string; date: string | null; removal: "money" | "form"; fee: "fee" | "payment" | null; form: boolean };
type MeetingRemovals = { plain: Id<"students">[]; money: Doc<"participants">[] };

/**
 * Every removal check for the affected meetings, without writing: which removals are plain and which cancel a fee, the
 * warnings to show (fee, payment or form, with the meeting date for a series), and the first reason the change can't be
 * made, or null. A fee removal starts a money job on the student's account, which runs one at a time, so a student with
 * fees on two meetings, or whose money is still updating, is refused here (owner decision 2026-12-01).
 */
async function analyzeRemovals(ctx: Ctx, user: AppUser, meetings: Event[], removeIds: Id<"students">[], names: Map<Id<"students">, string>, chosenListed: Set<Id<"students">>, chosenId: Id<"events">) {
  const perMeeting = new Map<Id<"events">, MeetingRemovals>();
  const notes: RemovalNote[] = [];
  const moneyMeetings = new Map<Id<"students">, number>();
  for (const meeting of meetings) {
    const listed = meeting._id === chosenId ? chosenListed : new Set((await listedRows(ctx, meeting._id)).map(row => row.studentId));
    const date = meetings.length > 1 ? meetingDate(meeting) : null;
    const plan: MeetingRemovals = { plain: [], money: [] };
    for (const id of removeIds.filter(id => listed.has(id))) {
      const removal = await removalPlan(ctx, user, meeting, id);
      const name = names.get(id)!;
      if (removal.kind === "blocked") return { perMeeting, notes, refusal: planMessage(name, removal, meeting, meetingDate(meeting)) };
      const fee = removal.holds.includes("payment") ? "payment" as const : removal.holds.includes("fee") ? "fee" as const : null;
      if (removal.kind === "money") {
        plan.money.push(removal.participant!);
        moneyMeetings.set(id, (moneyMeetings.get(id) ?? 0) + 1);
        notes.push({ studentId: id, name, date, removal: "money", fee, form: removal.holds.includes("form") });
      } else {
        plan.plain.push(id);
        if (removal.holds.includes("form")) notes.push({ studentId: id, name, date, removal: "form", fee: null, form: true });
      }
    }
    perMeeting.set(meeting._id, plan);
  }
  for (const [id, count] of moneyMeetings) {
    const name = names.get(id)!;
    if (count > 1) return { perMeeting, notes, refusal: `${name} has fees on more than one of these meetings. Choose This meeting only, then remove them from each later meeting after the first one finishes.` };
    const account = await financialAccount(ctx, id);
    if (account && (account.state === "posting" || account.state === "allocating" || account.state === "rebuilding" || account.operationJobId || account.allocationJobId || account.fundraiserJobId)) return { perMeeting, notes, refusal: `${name}'s money is still being updated, so they can't be removed right now. Try again in a minute.` };
    const recordsNeedWork = `${name}'s money records need a Coach to finish updating them on Money before they can be removed. Check their account on Money, then try again.`;
    if (!account || account.state !== "ready") return { perMeeting, notes, refusal: recordsNeedWork };
    try { verifyAppliedSources(account); } catch { return { perMeeting, notes, refusal: recordsNeedWork }; }
  }
  const moneyCount = [...moneyMeetings.values()].reduce((n, count) => n + count, 0);
  return { perMeeting, notes, refusal: null as string | null, moneyCount };
}

const meetingDate = (event: Event) => event.seriesId && event.seriesOccurrenceKey ? formatChicagoDay(event.startsAt) : null;

const signupStatus = v.union(v.literal("confirmed"), v.literal("pending"), v.literal("waitlist"), v.literal("withdrawn"), v.null());

/**
 * Coach / Travel Lead: the event's listed students (name, subteam, signup, and why removing them isn't possible here, or
 * null), the active roster to choose from, and whether this person may change the list (with the reason when not).
 * Only for "Specific students" events in the active season.
 */
export const details = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    blocker: v.union(v.string(), v.null()), required: v.boolean(), repeating: v.boolean(),
    /** Repeating meeting: how many meetings "This and all future meetings" changes (this one and later current ones), or null. */
    futureMeetings: v.union(v.number(), v.null()),
    listed: v.array(v.object({
      studentId: v.id("students"), name: v.string(), subteam: v.string(), signup: signupStatus,
      /** Why this student can't be removed here (the server's text), or null. */
      keep: v.union(v.string(), v.null()),
      /** What removing them would do: "plain", "money" (fee canceled, paid money returned), "form" (form stays on record) or "blocked". */
      removal: v.union(v.literal("plain"), v.literal("money"), v.literal("form"), v.literal("blocked")),
      /** "payment" when part of the fee is paid, "fee" when none is; null without a fee. */
      fee: v.union(v.literal("fee"), v.literal("payment"), v.null()), form: v.boolean(),
      /** A Coach removed them and the fee is still being canceled: they leave the list when that finishes. */
      removing: v.boolean(),
      /** That removal's money job stopped; a Coach tries it again on Withdrawal requests. */
      stopped: v.boolean(),
    })),
    students: v.array(v.object({ studentId: v.id("students"), name: v.string(), subteam: v.string() })),
  }),
  handler: async (ctx, args) => {
    const user = await requireStaff(ctx);
    const season = await activeSeason(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event || event.seasonId !== season._id || event.audienceKind !== "students") throw new ConvexError(NOT_AVAILABLE);
    const blocker = changeBlocker(user, event);
    const date = meetingDate(event);
    const listed = [];
    const seen = new Set<Id<"students">>();
    for (const row of await listedRows(ctx, event._id)) {
      if (seen.has(row.studentId)) continue;
      seen.add(row.studentId);
      const student = await ctx.db.get(row.studentId);
      if (!student) continue;
      const plan: RemovalPlan = blocker === null ? await removalPlan(ctx, user, event, student._id) : { kind: "plain", holds: [], participant: await participantRow(ctx, event._id, student._id) };
      const fee = plan.holds.includes("payment") ? "payment" as const : plan.holds.includes("fee") ? "fee" as const : null;
      const removal = plan.kind === "plain" && plan.holds.includes("form") ? "form" as const : plan.kind;
      listed.push({ studentId: student._id, name: studentName(student), subteam: student.subteam, signup: plan.participant?.status ?? null, keep: plan.kind === "blocked" ? planMessage(studentName(student), plan, event, date) : null, removal, fee, form: plan.holds.includes("form"), removing: false, stopped: false });
    }
    // Students a Coach removed whose fee is still being canceled: off the list already, shown as being removed until the money job ends.
    const requests = await ctx.db.query("withdrawalRequests").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id)).take(201);
    for (const request of requests) {
      if (seen.has(request.studentId) || request.source !== "editStudents" || (request.status !== "pending" && request.status !== "processing")) continue;
      seen.add(request.studentId);
      const student = await ctx.db.get(request.studentId);
      if (!student) continue;
      const participant = await participantRow(ctx, event._id, student._id);
      const job = request.jobId ? await ctx.db.get(request.jobId) : null;
      listed.push({ studentId: student._id, name: studentName(student), subteam: student.subteam, signup: participant?.status ?? null, keep: null, removal: "blocked" as const, fee: null, form: false, removing: true, stopped: job?.state === "failed" });
    }
    listed.sort((a, b) => a.name.localeCompare(b.name));
    const roster = blocker ? [] : await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).take(501);
    const students = roster.slice(0, 500).map(student => ({ studentId: student._id, name: studentName(student), subteam: student.subteam })).sort((a, b) => a.name.localeCompare(b.name));
    let futureMeetings: number | null = null;
    if (event.seriesId && event.seriesOccurrenceKey) {
      try { futureMeetings = (await rowsFrom(ctx, event.seriesId, event.seriesOccurrenceKey)).filter(row => row._id === event._id || (!row.archived && !row.cancelled && row.seasonId === event.seasonId && row.audienceKind === "students")).length; }
      catch { futureMeetings = null; }
    }
    return { blocker, required: event.signupMode === "assigned", futureMeetings, repeating: !!event.seriesId && !!event.seriesOccurrenceKey, listed, students };
  },
});

/** Meetings the change applies to: the chosen one, or it and every later current meeting of its series (in date order). */
async function targetMeetings(ctx: Ctx, user: AppUser, event: Event, scope: "this" | "thisAndFuture") {
  if (scope === "this") return { meetings: [event], series: null };
  if (!event.seriesId || !event.seriesOccurrenceKey) throw new ConvexError("This event isn't part of a repeating series. Reload to see the latest.");
  const series = await ctx.db.get(event.seriesId);
  if (!series || series.seasonId !== event.seasonId) throw new ConvexError("This series is no longer available. Reload to see the latest.");
  if (series.template.audienceKind !== "students") throw new ConvexError(NOT_STUDENTS);
  if (series.template.mandatory && user.role !== "coach") throw new ConvexError(REQUIRED_EVENT_COACH_ONLY);
  if (series.status !== "active") throw new ConvexError("This series has ended or needs review, so later meetings can't be changed. Choose This meeting only instead.");
  let rows: Event[];
  try { rows = await rowsFrom(ctx, series._id, event.seriesOccurrenceKey); }
  catch { throw new ConvexError("This series has too many upcoming meetings to change at once. Choose This meeting only instead."); }
  const meetings = rows.filter(row => row._id === event._id || (!row.archived && !row.cancelled && row.seasonId === event.seasonId && row.audienceKind === "students"));
  for (const row of meetings) {
    const blocker = changeBlocker(user, row);
    if (blocker) throw new ConvexError(row._id === event._id ? blocker : `${formatChicagoDay(row.startsAt)}: ${blocker}`);
  }
  return { meetings, series };
}

const scopeArg = v.optional(v.union(v.literal("this"), v.literal("thisAndFuture")));
const errorText = (error: unknown) => error instanceof ConvexError && typeof error.data === "string" ? error.data : null;

/**
 * Coach / Travel Lead, for the Edit students review step: what removing these students would do on every affected
 * meeting (`scope` as in change): fee, payment and form warnings with the meeting date for a series, and the reason the
 * change (these adds and removals) can't be saved, or null. It runs change's own checks (checkChange); nothing is written.
 */
export const removalPreview = query({
  args: { eventId: v.id("events"), add: v.optional(v.array(v.id("students"))), remove: v.array(v.id("students")), scope: scopeArg },
  returns: v.object({
    notes: v.array(v.object({ studentId: v.id("students"), name: v.string(), date: v.union(v.string(), v.null()), removal: v.union(v.literal("money"), v.literal("form")), fee: v.union(v.literal("fee"), v.literal("payment"), v.null()), form: v.boolean() })),
    refusal: v.union(v.string(), v.null()), meetings: v.number(),
  }),
  handler: async (ctx, args) => await audienceRemovalPreviewFor(ctx, await requireStaff(ctx), { eventId: args.eventId, add: args.add ?? [], remove: args.remove, scope: args.scope }),
});

/** Edit students' review step as this actor: removal notes, the refusal (or null) and how many meetings change. Writes nothing. */
export async function audienceRemovalPreviewFor(ctx: Ctx, actor: AppUser, args: ChangeArgs) {
  const user = requireStaffActor(actor);
  const sink = { notes: [] as RemovalNote[], meetings: 0 };
  try {
    const checked = await checkChange(ctx, user, args, sink);
    return { notes: sink.notes, refusal: null, meetings: checked.meetings.length };
  } catch (error) {
    const text = errorText(error);
    if (text === null) throw error;
    return { notes: sink.notes, refusal: text, meetings: sink.meetings };
  }
}

export type ChangeArgs = { eventId: Id<"events">; add: Id<"students">[]; remove: Id<"students">[]; scope?: "this" | "thisAndFuture" };

/**
 * Every check change makes, in order, without writing: throws the first refusal (a ConvexError with the message people
 * see), or returns what to change. removalPreview runs it too, so Save is offered only when change would accept; `sink`
 * receives the removal warnings as soon as they are known.
 */
async function checkChange(ctx: Ctx, user: AppUser, args: ChangeArgs, sink?: { notes: RemovalNote[]; meetings: number }) {
  if (args.add.length + args.remove.length > MAX_AUDIENCE_STUDENTS) throw new ConvexError("You can add or remove up to 200 students at a time.");
  const addIds = [...new Set(args.add)], removeIds = [...new Set(args.remove)];
  if (!addIds.length && !removeIds.length) throw new ConvexError("Choose students to add or remove, then try again.");
  if (addIds.some(id => removeIds.includes(id))) throw new ConvexError("A student can't be added and removed at the same time. Reload and choose again.");
  const season = await activeSeason(ctx);
  await requireSeasonFinanceReady(ctx, season._id);
  const event = await ctx.db.get(args.eventId);
  if (!event || event.seasonId !== season._id) throw new ConvexError(NOT_AVAILABLE);
  const blocker = changeBlocker(user, event);
  if (blocker) throw new ConvexError(blocker);
  const { meetings, series } = await targetMeetings(ctx, user, event, args.scope ?? "this");
  if ((addIds.length + removeIds.length) * meetings.length > MAX_CHANGES) throw new ConvexError(TOO_MANY_FOR_SERIES);
  const feeMeetings = meetings.filter(meeting => meeting.signupMode === "assigned" && meeting.feeCents > 0).length;
  if (addIds.length * feeMeetings > MAX_FEE_SIGNUPS) throw new ConvexError(meetings.length > 1 ? TOO_MANY_FOR_SERIES : FEE_CAP_MESSAGE);

  // Added students must be active in the current season; removed ones only need to be on the list (inactive ones too).
  const added = new Map<Id<"students">, Student>();
  for (const id of addIds) {
    const student = await ctx.db.get(id);
    if (!student || !student.active || student.seasonId !== season._id) throw new ConvexError("A chosen student is no longer on the current roster. Reload and choose again.");
    added.set(id, student);
  }
  const chosenListed = new Set((await listedRows(ctx, event._id)).map(row => row.studentId));
  const names = new Map<Id<"students">, string>();
  for (const id of removeIds) {
    const name = studentName(await ctx.db.get(id));
    names.set(id, name);
    if (!chosenListed.has(id)) throw new ConvexError(`${name} is no longer on this event's list. Reload to see the latest.`);
  }

  // Checks for every meeting before any write.
  const analysis = await analyzeRemovals(ctx, user, meetings, removeIds, names, chosenListed, event._id);
  if (sink) { sink.notes = analysis.notes; sink.meetings = meetings.length; }
  if (analysis.refusal !== null) throw new ConvexError(analysis.refusal);
  // Fee removals run the same money work as fee signups, so they share the per-change cap.
  if (addIds.length * feeMeetings + (analysis.moneyCount ?? 0) > MAX_FEE_SIGNUPS) throw new ConvexError(meetings.length > 1 ? TOO_MANY_FOR_SERIES : FEE_CAP_MESSAGE);
  const plan: MeetingChange[] = [];
  for (const meeting of meetings) {
    const removals = analysis.perMeeting.get(meeting._id) ?? { plain: [], money: [] };
    const listed = meeting._id === event._id ? chosenListed : new Set((await listedRows(ctx, meeting._id)).map(row => row.studentId));
    const add = [...added.values()];
    const on = meetings.length > 1 && meetingDate(meeting) ? ` on ${meetingDate(meeting)}` : "";
    for (const student of add) {
      const open = await openWithdrawal(ctx, meeting._id, student._id);
      if (open) throw new ConvexError(openWithdrawalMessage(studentName(student), open, on));
    }
    const finalCount = new Set([...[...listed].filter(id => !removeIds.includes(id)), ...addIds]).size;
    if (finalCount > MAX_AUDIENCE_STUDENTS) throw new ConvexError("An event can be for up to 200 chosen students. Remove some students first.");
    if (meeting.signupMode === "assigned" && meeting.capacity !== undefined && add.length) {
      const rows = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", meeting._id)).take(501);
      if (rows.length > 500) throw new ConvexError("This event has more signups than Venom Status can update at once, so its students can't be changed here.");
      // Only plain removals free a place now; a student whose fee is being canceled stays signed up until that finishes.
      const removing = new Set<Id<"students">>(removals.plain);
      const reserved = new Set(rows.filter(row => (row.status === "confirmed" || row.status === "pending") && !removing.has(row.studentId)).map(row => row.studentId));
      let joining = 0;
      // A student who withdrew earlier is only listed again (Put back on event signs them up), so they take no place now.
      for (const student of add) if (!reserved.has(student._id) && await wouldSignUp(ctx, meeting, student._id)) joining++;
      if (reserved.size + joining > meeting.capacity) throw new ConvexError(`This event has room for ${meeting.capacity} ${meeting.capacity === 1 ? "student" : "students"}${on}, so this change would put too many on it. Choose fewer students.`);
    }
    plan.push({ event: meeting, add, remove: removals.plain, money: removals.money });
  }
  let seriesList: Id<"students">[] | null = null;
  if (series) {
    seriesList = [...new Set([...(series.audienceStudentIds ?? []).filter(id => !removeIds.includes(id)), ...addIds])];
    if (seriesList.length > MAX_AUDIENCE_STUDENTS) throw new ConvexError("A series can be for up to 200 chosen students. Remove some students first.");
    if (series.template.mandatory && series.template.capacity !== undefined && seriesList.length > series.template.capacity) throw new ConvexError(`Each meeting in this series has room for ${series.template.capacity} ${series.template.capacity === 1 ? "student" : "students"}, so this change would put too many on them. Choose fewer students.`);
  }
  return { event, meetings, series, seriesList, plan, names };
}

/** Whether adding this student to a required meeting would sign them up (and so take a place). */
async function wouldSignUp(ctx: Ctx, event: Event, studentId: Id<"students">): Promise<boolean> {
  const participant = await participantRow(ctx, event._id, studentId);
  if (!participant) return true;
  if (participant.status !== "withdrawn") return false;
  return (await withdrawalHistory(ctx, event._id, studentId)).length === 0;
}

async function removeFromMeeting(ctx: MutationCtx, user: AppUser, event: Event, studentId: Id<"students">) {
  const rows = await ctx.db.query("eventAudienceStudents").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", studentId)).take(10);
  for (const row of rows) await ctx.db.delete(row._id);
  const participant = await participantRow(ctx, event._id, studentId);
  if (!participant || participant.status === "withdrawn") return { listed: rows.length > 0, signupRemoved: null };
  // Same release as a declined signup or an automatic withdrawal: rooms and shifts go, the signup row is kept as withdrawn.
  await removeRoomState(ctx, event._id, studentId, user);
  const shiftSignupsCleared = await clearShifts(ctx, event._id, studentId);
  await ctx.db.patch(participant._id, { status: "withdrawn", updatedAt: Date.now() });
  await audit(ctx, user, "participants", participant._id, "removeFromEventList", { status: participant.status }, { status: "withdrawn", shiftSignupsCleared, chargesChanged: false });
  return { listed: rows.length > 0, signupRemoved: participant.status };
}

/**
 * A student who left a required event through a withdrawal: adding them lists them again but doesn't sign them up; only
 * Put back on event does. Read-only, so Edit students' review (and an assistant's question) can say so first.
 */
export async function needsPutBack(ctx: Ctx, event: Event, studentId: Id<"students">, participant?: Doc<"participants"> | null) {
  if (event.signupMode !== "assigned") return false;
  const row = participant === undefined ? await participantRow(ctx, event._id, studentId) : participant;
  return row?.status === "withdrawn" && (await withdrawalHistory(ctx, event._id, studentId)).length > 0;
}

/** Adds the student to the list and, on a required event, signs them up as creation does. Returns what happened. */
async function addToMeeting(ctx: MutationCtx, user: AppUser, event: Event, student: Student): Promise<"signedUp" | "listed" | "needsPutBack" | "already"> {
  const listed = await ctx.db.query("eventAudienceStudents").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).first();
  if (!listed) await ctx.db.insert("eventAudienceStudents", { eventId: event._id, studentId: student._id });
  if (event.signupMode !== "assigned") return listed ? "already" : "listed";
  const participant = await participantRow(ctx, event._id, student._id);
  if (participant && participant.status !== "withdrawn") return listed ? "already" : "listed";
  // A withdrawal on record (the student asked to leave, or a Coach decided it) is undone only with Put back on event.
  if (participant && await needsPutBack(ctx, event, student._id, participant)) return "needsPutBack";
  const now = Date.now();
  if (participant) {
    await ctx.db.patch(participant._id, { status: "confirmed", createdAt: now, updatedAt: now });
    await audit(ctx, user, "participants", participant._id, "addToEventList", { status: participant.status }, { status: "confirmed" });
  } else {
    const id = await ctx.db.insert("participants", { eventId: event._id, studentId: student._id, status: "confirmed", createdAt: now, updatedAt: now });
    await audit(ctx, user, "participants", id, "addToEventList", null, { status: "confirmed" });
  }
  if (event.feeCents > 0) await addCharge(ctx, user, student._id, event.name, event.feeCents, event.startsAt, `eventFee:${event._id}:${student._id}`, event._id);
  return "signedUp";
}

const changeResult = v.object({
  meetings: v.number(), added: v.number(), signedUp: v.number(), removed: v.number(), signupsRemoved: v.number(),
  /** Removed students whose fee is being canceled in the background (a Coach's removal with a fee or payment). */
  feesCanceling: v.number(),
  /** Names of added students who withdrew earlier (from any changed meeting): listed again, but Put back on event signs them up. */
  needPutBack: v.array(v.string()),
});

type MeetingChange = { event: Event; add: Student[]; remove: Id<"students">[]; money: Doc<"participants">[] };

/**
 * Adds and removes students on a "Specific students" event (see the module note). `scope` applies to a repeating meeting:
 * "this" (default) or "thisAndFuture". All checks run before anything is written, so a refused change writes nothing.
 */
export const change = mutation({
  args: { eventId: v.id("events"), add: v.array(v.id("students")), remove: v.array(v.id("students")), scope: scopeArg },
  returns: changeResult,
  handler: async (ctx, args) => await changeAudienceStudentsFor(ctx, await requireStaff(ctx), args),
});

/** Edit students as this actor (the signed-in viewer, or an assistant key's Coach). All checks run before anything is written. */
export async function changeAudienceStudentsFor(ctx: MutationCtx, actor: AppUser, args: ChangeArgs) {
  {
    const user = requireStaffActor(actor);
    const { event, series, seriesList, plan, names } = await checkChange(ctx, user, args);

    const result = { meetings: plan.length, added: 0, signedUp: 0, removed: 0, signupsRemoved: 0, feesCanceling: 0, needPutBack: [] as string[] };
    // One notice per student per change, for the first changed meeting where they were signed up or listed (meetings are in date order).
    const firstNotice = new Map<Id<"students">, { meeting: Event; signedUp: boolean }>();
    const putBack = new Set<string>();
    let joined = false, left = false;
    for (const { event: meeting, add, remove, money } of plan) {
      const chosen = meeting._id === event._id;
      const addedHere: Id<"students">[] = [], removedHere: Id<"students">[] = [], signedUpHere: Id<"students">[] = [];
      const feeRemovals: { studentId: Id<"students">; requestId: Id<"withdrawalRequests">; paidCents: number }[] = [];
      for (const participant of money) {
        // Off the list now; the money job cancels the fee, returns paid money and ends the signup (finalizeWithdrawal).
        const rows = await ctx.db.query("eventAudienceStudents").withIndex("by_eventId_and_studentId", q => q.eq("eventId", meeting._id).eq("studentId", participant.studentId)).take(10);
        for (const row of rows) await ctx.db.delete(row._id);
        let started: Awaited<ReturnType<typeof startEditStudentsRemoval>>;
        try { started = await startEditStudentsRemoval(ctx, user, participant); }
        catch (error) {
          // The checks above cover the known causes; anything else still rolls back the whole change, with a plain message.
          if (errorText(error) !== null) throw error;
          throw new ConvexError(`${names.get(participant.studentId) ?? "A student"}'s fee couldn't be canceled, so nothing was changed. Check their account on Money, then try again.`);
        }
        feeRemovals.push({ studentId: participant.studentId, ...started });
        removedHere.push(participant.studentId);
      }
      result.feesCanceling += feeRemovals.length;
      for (const id of remove) {
        const outcome = await removeFromMeeting(ctx, user, meeting, id);
        if (outcome.listed) removedHere.push(id);
        if (outcome.signupRemoved) { result.signupsRemoved++; if (chosen && outcome.signupRemoved === "confirmed") left = true; }
      }
      for (const student of add) {
        const outcome = await addToMeeting(ctx, user, meeting, student);
        if (outcome === "already") continue;
        addedHere.push(student._id);
        if (outcome === "needsPutBack") { putBack.add(studentName(student)); continue; }
        if (outcome === "signedUp") { signedUpHere.push(student._id); if (chosen) joined = true; }
        if (!firstNotice.has(student._id) && (outcome === "signedUp" || meeting.signupMode !== "assigned")) firstNotice.set(student._id, { meeting, signedUp: outcome === "signedUp" });
      }
      result.added += addedHere.length; result.removed += removedHere.length; result.signedUp += signedUpHere.length;
      // Students left the list: check only this meeting's volunteer sign-ups for Parents it is no longer for.
      if (removedHere.length) await scheduleVolunteerRecheckForEvents(ctx, [meeting._id]);
      if (addedHere.length || removedHere.length) await audit(ctx, user, "events", meeting._id, "changeAudienceStudents", { removed: removedHere }, { added: addedHere, signedUp: signedUpHere, scope: args.scope ?? "this", feeRemovals, chargesChanged: feeRemovals.length > 0 });
    }
    result.needPutBack = [...putBack].sort((a, b) => a.localeCompare(b));
    if (series && seriesList) {
      await ctx.db.patch(series._id, { audienceStudentIds: seriesList });
      await audit(ctx, user, "eventSeries", series._id, "changeAudienceStudents", { audienceStudentIds: series.audienceStudentIds ?? [] }, { audienceStudentIds: seriesList, fromEventId: event._id });
    }
    // Creation's notices, grouped by meeting. The change-specific key lets a student removed earlier hear about being added
    // again; only students whose signup or listing changed are passed, so an unchanged student gets nothing.
    const changeKey = `edit:${Date.now()}`;
    const groups = new Map<Id<"events">, { meeting: Event; signedUp: Id<"students">[]; listed: Id<"students">[] }>();
    for (const [studentId, { meeting, signedUp }] of firstNotice) {
      const group = groups.get(meeting._id) ?? { meeting, signedUp: [], listed: [] };
      (signedUp ? group.signedUp : group.listed).push(studentId);
      groups.set(meeting._id, group);
    }
    for (const { meeting, signedUp, listed } of groups.values()) {
      if (signedUp.length) await notifyEventAssigned(ctx, { eventId: meeting._id, studentIds: signedUp, change: changeKey });
      if (listed.length) await notifyEventOpenForSignup(ctx, { eventId: meeting._id, studentIds: listed, change: changeKey });
    }
    if (joined) await queueMentorMeetingActivityDigest(ctx, { eventId: event._id, activity: "studentJoined" });
    if (left) await queueMentorMeetingActivityDigest(ctx, { eventId: event._id, activity: "studentLeft" });
    return result;
  }
}
