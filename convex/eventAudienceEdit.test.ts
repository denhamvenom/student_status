/// <reference types="vite/client" />
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createTest } from "../testUtils";
import { makeFunctionReference } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { startFinancialRebuild } from "./financialSources";
import { effectiveChargeCents } from "./lib/chargeObligation";
import { formatChicagoDay } from "./lib/reminderSchedule";
import { EDIT_STUDENTS_REMOVAL_REASON } from "./withdrawals";
import { financialAccount } from "./lib/financialSources";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const hour = 3_600_000;
const day = 24 * hour;

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    async function account(name: string, role: "coach" | "mentor" | "student" | "parent", travelLead = false) {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid` });
      const id = await ctx.db.insert("appUsers", { authUserId: auth, name, email: `${name}@example.invalid`, role, travelLead, financialEdit: false, active: true });
      return { auth, id };
    }
    const coach = await account("ae-coach", "coach"), lead = await account("ae-lead", "mentor", true), mentor = await account("ae-mentor", "mentor"), parent = await account("ae-parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, startsAt: Date.parse("2026-08-01T05:00:00Z"), status: "active", permissionVersion: "DRAFT", createdBy: coach.id });
    const oldSeason = await ctx.db.insert("seasons", { name: "Synthetic 2025–26", year: 2026, startsAt: Date.parse("2025-08-01T05:00:00Z"), status: "archived", permissionVersion: "DRAFT", createdBy: coach.id });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    async function student(name: string) {
      const user = await account(name, "student");
      const id = await ctx.db.insert("students", { seasonId: season, userId: user.id, legalName: name, preferredName: name, email: `${name}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
      return { ...user, studentId: id };
    }
    const ann = await student("ae-ann"), ben = await student("ae-ben"), cal = await student("ae-cal");
    await ctx.db.insert("familyLinks", { parentUserId: parent.id, studentId: ben.studentId, seasonId: season, active: true, createdBy: coach.id });
    return { season, oldSeason, coach, lead, mentor, parent, ann, ben, cal };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|session` });
  const coach = as(ids.coach);
  return {
    t, ids, coach, lead: as(ids.lead), mentor: as(ids.mentor), parent: as(ids.parent), ann: as(ids.ann), ben: as(ids.ben),
    /** A "Specific students" event listing Ann; required when `mandatory`. */
    event: (extra: Record<string, unknown> = {}) => coach.mutation(api.admin.createEvent, { ...base, audienceKind: "students", audienceStudentIds: [ids.ann.studentId], mandatory: false, ...extra }),
    participant: (eventId: Id<"events">, studentId: Id<"students">) => t.run(ctx => ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).first()),
    listed: (eventId: Id<"events">) => t.run(async ctx => (await ctx.db.query("eventAudienceStudents").withIndex("by_eventId", q => q.eq("eventId", eventId)).take(50)).map(row => row.studentId).sort()),
    notices: (userId: Id<"appUsers">) => t.run(async ctx => (await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", userId)).take(20)).map(row => ({ title: row.title, url: row.url }))),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const startsAt = Date.now() + 48 * hour;
const base = { name: "Synthetic visit", type: "Outreach" as const, startsAt, endsAt: startsAt + 2 * hour, destination: "Library", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open" as const, allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [] };
const sorted = (...list: Id<"students">[]) => [...list].sort();
const titles = async (f: Fixture, userId: Id<"appUsers">) => (await f.notices(userId)).map(notice => notice.title);

/** A student who withdrew from the event (an approved withdrawal on record) and is not on its list. */
async function withdrawnOffList(f: Fixture, eventId: Id<"events">, studentId: Id<"students">, userId: Id<"appUsers">) {
  await f.t.run(async ctx => {
    const participantId = await ctx.db.insert("participants", { eventId, studentId, status: "withdrawn", createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("withdrawalRequests", { eventId, studentId, participantId, status: "approved", requestedBy: userId, requestedAt: 1, decidedBy: userId, decidedAt: 1, decision: "full", returnCents: 0, retainedCents: 0, cancelUnpaidMain: false, idempotencyKey: `synthetic-${studentId}` });
  });
}

/** A repeating series of "Specific students" meetings listing Ann, with rows for three Tuesdays; returns them in date order. */
async function series(f: Fixture, template: { mandatory: boolean }) {
  const seriesId = await f.t.run(ctx => ctx.db.insert("eventSeries", {
    seasonId: f.ids.season, createdBy: f.ids.coach.id, createdAt: 1, name: "Weekly visit", status: "active", origin: "created",
    template: { type: "Outreach", destination: "Library", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: template.mandatory ? "assigned" : "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, audienceKind: "students", mandatory: template.mandatory },
    localStartTime: "18:00", durationMinutes: 120, weekdays: [2], intervalWeeks: 1, startDate: "2030-01-01", timeZone: "America/Chicago", templateRevision: 1, audienceStudentIds: [f.ids.ann.studentId],
  }));
  const meetings: Id<"events">[] = [];
  for (const [i, key] of ["2030-01-01", "2030-01-08", "2030-01-15"].entries()) {
    const eventId = await f.event({ mandatory: template.mandatory, startsAt: startsAt + i * 7 * day, endsAt: startsAt + i * 7 * day + 2 * hour });
    await f.t.run(ctx => ctx.db.patch(eventId, { seriesId, seriesOccurrenceKey: key }));
    meetings.push(eventId);
  }
  return { seriesId, meetings };
}

describe("adding students to a Specific students event", () => {
  it("signs added students up on a required event with the fee, and notifies them and their Parents", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true, feeCents: 2500 });
    const result = await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] });
    expect(result).toMatchObject({ meetings: 1, added: 1, signedUp: 1, removed: 0, signupsRemoved: 0, needPutBack: [] });
    expect(await f.listed(eventId)).toEqual(sorted(f.ids.ann.studentId, f.ids.ben.studentId));
    expect(await f.participant(eventId, f.ids.ben.studentId)).toMatchObject({ status: "confirmed" });
    const charges = await f.t.run(ctx => ctx.db.query("charges").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", f.ids.ben.studentId)).take(5));
    expect(charges.map(charge => charge.amountCents)).toEqual([2500]);
    expect(await titles(f, f.ids.ben.id)).toEqual(["You're assigned to Synthetic visit"]);
    expect(await titles(f, f.ids.parent.id)).toEqual(["New event for your student: Synthetic visit"]);
    // Adding the same student again changes nothing and sends nothing more.
    expect(await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).toMatchObject({ added: 0, signedUp: 0 });
    expect(await f.notices(f.ids.ben.id)).toHaveLength(1);
  });

  it("lets added students sign up for an optional event without signing them up, and notifies them again after a re-add", async () => {
    const f = await fixture();
    const eventId = await f.event();
    await expect(f.ben.mutation(api.participation.signUp, { eventId })).rejects.toThrow("isn't open to your group");
    expect(await f.lead.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).toMatchObject({ added: 1, signedUp: 0 });
    expect(await f.participant(eventId, f.ids.ben.studentId)).toBeNull();
    expect(await titles(f, f.ids.ben.id)).toEqual([expect.stringContaining("New event: Synthetic visit")]);
    await f.lead.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [f.ids.ben.studentId] });
    await f.lead.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] });
    expect(await f.notices(f.ids.ben.id)).toHaveLength(2);
    expect(await f.ben.mutation(api.participation.signUp, { eventId })).toBe("confirmed");
  });

  it("keeps a required event within its capacity", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true, capacity: 1 });
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).rejects.toThrow("room for 1 student");
    expect(await f.listed(eventId)).toEqual([f.ids.ann.studentId]);
  });

  it("lists a student who withdrew earlier without signing them up or using a place, and names them for Put back", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true, capacity: 1 });
    await withdrawnOffList(f, eventId, f.ids.ben.studentId, f.ids.ben.id);
    const result = await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] });
    expect(result).toMatchObject({ added: 1, signedUp: 0, needPutBack: ["ae-ben"] });
    expect(await f.participant(eventId, f.ids.ben.studentId)).toMatchObject({ status: "withdrawn" });
    expect(await f.notices(f.ids.ben.id)).toEqual([]);
  });
});

describe("who can change the students", () => {
  const people = ["mentor", "parent", "ben"] as const;
  it.each(people)("refuses to show or change the list for %s", async who => {
    const f = await fixture();
    const eventId = await f.event();
    await expect(f[who].query(api.eventAudienceEdit.details, { eventId })).rejects.toThrow("Only a Coach or Travel Lead");
    await expect(f[who].mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).rejects.toThrow("Only a Coach or Travel Lead");
    expect(await f.listed(eventId)).toEqual([f.ids.ann.studentId]);
  });

  it("refuses a Travel Lead on a required event", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true });
    await expect(f.lead.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).rejects.toThrow("Only a Coach can change the students on a required event");
    expect((await f.lead.query(api.eventAudienceEdit.details, { eventId })).blocker).toContain("Ask a Coach");
  });

  const closed: [string, Record<string, unknown>, string][] = [
    ["canceled", { cancelled: true }, "canceled or over"],
    ["in Past events", { archived: true }, "canceled or over"],
    ["for another audience", { audienceKind: "everyone" }, "Specific students"],
    ["for Mentors only", { audienceKind: "mentorsOnly" }, "Mentors only"],
    ["from an earlier season", { seasonId: "old" }, "no longer available"],
  ];
  it.each(closed)("refuses an event that is %s", async (_label, patch, message) => {
    const f = await fixture();
    const eventId = await f.event();
    await f.t.run(ctx => ctx.db.patch(eventId, patch.seasonId === "old" ? { seasonId: f.ids.oldSeason } : patch));
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [] })).rejects.toThrow(message);
    expect(await f.listed(eventId)).toEqual([f.ids.ann.studentId]);
  });
});

describe("removing students", () => {
  it("drops a plain signup with the student; they stay under Withdrawn but can't be put back until added again", async () => {
    const f = await fixture();
    const eventId = await f.event();
    expect(await f.ann.mutation(api.participation.signUp, { eventId })).toBe("confirmed");
    expect(await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [f.ids.ann.studentId] })).toMatchObject({ removed: 1, signupsRemoved: 1 });
    expect(await f.listed(eventId)).toEqual([]);
    expect(await f.participant(eventId, f.ids.ann.studentId)).toMatchObject({ status: "withdrawn" });
    const audits = await f.t.run(async ctx => (await ctx.db.query("audit").take(200)).filter(row => row.action === "removeFromEventList").length);
    expect(audits).toBe(1);
    await expect(f.ann.mutation(api.participation.signUp, { eventId })).rejects.toThrow("isn't open to your group");
    expect((await f.coach.query(api.eventOperations.workspace, { eventId })).withdrawn).toEqual([expect.objectContaining({ studentId: f.ids.ann.studentId, offList: true, removedByCoach: null })]);
    await expect(f.coach.mutation(api.withdrawals.putBackOnEvent, { eventId, studentId: f.ids.ann.studentId })).rejects.toThrow("Edit students");
  });

  it("removes a student who is no longer active", async () => {
    const f = await fixture();
    const eventId = await f.event();
    await f.t.run(ctx => ctx.db.patch(f.ids.ann.studentId, { active: false }));
    expect(await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [f.ids.ann.studentId] })).toMatchObject({ removed: 1 });
    expect(await f.listed(eventId)).toEqual([]);
  });

  /** A fee row for Ann on the event (paid `appliedCents`), without the money records a real payment would have. */
  const feeRow = (appliedCents: number) => (f: Fixture, eventId: Id<"events">) => f.t.run(ctx => ctx.db.insert("charges", { studentId: f.ids.ann.studentId, eventId, label: "Synthetic visit", category: "main", amountCents: 1000, appliedCents, priority: 1, createdBy: f.ids.coach.id, createdAt: 1 }));
  const blocked: [string, "coach" | "lead", Record<string, unknown>, (f: Fixture, eventId: Id<"events">) => Promise<unknown>, string][] = [
    ["a Coach: a withdrawal request waiting on a required event", "coach", { mandatory: true }, (f, eventId) => f.t.run(async ctx => {
      const participant = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", f.ids.ann.studentId)).first();
      await ctx.db.insert("withdrawalRequests", { eventId, studentId: f.ids.ann.studentId, participantId: participant!._id, status: "pending", requestedBy: f.ids.ann.id, requestedAt: 1, idempotencyKey: "synthetic-withdrawal" });
    }), "Withdrawal requests page"],
    ["a Coach: a fee on an optional event", "coach", {}, feeRow(0), "has a fee for this event, so they can't be removed here. To take them off, the student chooses Withdraw from this event"],
    ["a Travel Lead: a payment on an optional event", "lead", {}, feeRow(500), "has a payment for this event"],
    ["a Travel Lead: a permission form on an optional event", "lead", {}, (f, eventId) => f.t.run(ctx => ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId: f.ids.ann.studentId, eventId, state: "accepted", revision: 1, updatedAt: 1, updatedBy: f.ids.coach.id })), "has a permission form for this event"],
  ];
  it.each(blocked)("keeps the student for %s, says why and writes nothing", async (_label, who, extra, seed, message) => {
    const f = await fixture();
    const eventId = await f.event(extra);
    await seed(f, eventId);
    const before = await f.participant(eventId, f.ids.ann.studentId);
    await expect(f[who].mutation(api.eventAudienceEdit.change, { eventId, add: [f.ids.ben.studentId], remove: [f.ids.ann.studentId] })).rejects.toThrow(message);
    expect(await f.listed(eventId)).toEqual([f.ids.ann.studentId]);
    expect(await f.participant(eventId, f.ids.ann.studentId)).toEqual(before);
    expect(await f.participant(eventId, f.ids.ben.studentId)).toBeNull();
    expect((await f[who].query(api.eventAudienceEdit.details, { eventId })).listed).toEqual([expect.objectContaining({ studentId: f.ids.ann.studentId, keep: expect.stringContaining(message) })]);
  });

  it("lets a Coach remove a student with only a permission form on a required event; the form stays", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true });
    const formId = await f.t.run(ctx => ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId: f.ids.ann.studentId, eventId, state: "accepted", revision: 1, updatedAt: 1, updatedBy: f.ids.coach.id }));
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId })).listed).toEqual([expect.objectContaining({ removal: "form", keep: null })]);
    expect(await f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [f.ids.ann.studentId] })).toMatchObject({ removed: 1, signupsRemoved: 1, feesCanceling: 0 });
    expect(await f.participant(eventId, f.ids.ann.studentId)).toMatchObject({ status: "withdrawn" });
    expect(await f.t.run(ctx => ctx.db.get(formId))).toMatchObject({ state: "accepted" });
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
  });
});

/** Runs the student's money jobs (withdrawal, then allocation) to the end, as the scheduler would. */
async function finishMoney(f: Fixture, studentId: Id<"students">) {
  for (let i = 0; i < 120; i++) {
    const account = await f.t.run(ctx => financialAccount(ctx, studentId));
    if (!account) throw new Error("Missing financial account");
    if (account.operationJobId) {
      const job = await f.t.run(ctx => ctx.db.get(account.operationJobId!));
      await f.t.mutation(makeFunctionReference<"mutation">("financialOperationsWorker:processPage"), { jobId: job!._id, step: job!.step });
    } else if (account.allocationJobId) {
      const job = await f.t.run(ctx => ctx.db.get(account.allocationJobId!));
      await f.t.mutation(makeFunctionReference<"mutation">("financialAllocation:processPage"), { jobId: job!._id, step: job!.step });
    } else return account;
  }
  throw new Error("Money jobs did not finish");
}

/**
 * Ann on a required event with a $100 fee, `paidCents` of it paid by her own payment, and a separate $50 open fee; her money
 * account rebuilt from those records, the way the withdrawal tests prepare one.
 */
async function feeFixture(paidCents: number, extraFee = false) {
  const f = await fixture();
  const eventId = await f.event({ mandatory: true });
  const ids = await f.t.run(async ctx => {
    const ann = f.ids.ann.studentId, coach = f.ids.coach.id;
    await ctx.db.patch(eventId, { feeCents: 10000 });
    await ctx.db.insert("familyLinks", { parentUserId: f.ids.parent.id, studentId: ann, seasonId: f.ids.season, active: true, createdBy: coach });
    const fee = await ctx.db.insert("charges", { studentId: ann, eventId, label: "Synthetic visit", category: "main", amountCents: 10000, appliedCents: paidCents, priority: 1, createdBy: coach, createdAt: 1 });
    const other = await ctx.db.insert("charges", { studentId: ann, label: "Other balance", amountCents: 5000, appliedCents: 0, priority: 2, createdBy: coach, createdAt: 2 });
    if (extraFee) await ctx.db.insert("charges", { studentId: ann, eventId, label: "Synthetic lunch", category: "extra", amountCents: 1500, appliedCents: 0, priority: 3, createdBy: coach, createdAt: 5 });
    if (paidCents) {
      const payment = await ctx.db.insert("ledgerEntries", { studentId: ann, kind: "payment", amountCents: paidCents, previousCents: 0, newCents: paidCents, recordedBy: coach, recordedAt: 3, idempotencyKey: "synthetic-payment" });
      await ctx.db.insert("ledgerEntries", { studentId: ann, chargeId: fee, eventId, kind: "allocation", amountCents: paidCents, previousCents: 0, newCents: paidCents, sourceEntryId: payment, sourceKind: "payment", recordedBy: coach, recordedAt: 4, idempotencyKey: "synthetic-allocation" });
    }
    return { fee, other };
  });
  await rebuild(f, f.ids.ann.studentId);
  return { ...f, eventId, ...ids };
}

/** Rebuilds the student's money account from the records the test inserted directly. */
async function rebuild(f: Fixture, studentId: Id<"students">) {
  await f.t.run(ctx => startFinancialRebuild(ctx, studentId, f.ids.coach.id));
  for (let i = 0; i < 120; i++) {
    const account = await f.t.run(ctx => financialAccount(ctx, studentId));
    if (!account || account.state !== "rebuilding") return;
    await f.t.mutation(makeFunctionReference<"mutation">("financialSources:processPage"), { accountId: account._id, generation: account.generation, phase: account.phase, cursor: account.cursor });
  }
  throw new Error("Rebuild did not finish");
}

describe("a Coach removing a student with a fee from a required event (owner decision 2026-12-01)", () => {
  const cases: [string, number, number, number][] = [
    // label, paid toward the event fee, then applied to the other open fee and left in the account
    ["an unpaid fee is canceled and nothing is owed for the event", 0, 0, 0],
    ["a partly paid fee: the paid money pays the other open fee", 4000, 4000, 0],
    ["a fully paid fee: the other open fee is paid and the rest stays in the account", 10000, 5000, 5000],
  ];
  it.each(cases)("%s", async (_label, paid, otherApplied, available) => {
    const f = await feeFixture(paid);
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId: f.eventId })).listed).toEqual([expect.objectContaining({ removal: "money", fee: paid ? "payment" : "fee", keep: null })]);
    const result = await f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [], remove: [f.ids.ann.studentId] });
    expect(result).toMatchObject({ removed: 1, feesCanceling: 1 });
    expect(await f.listed(f.eventId)).toEqual([]);
    const account = await finishMoney(f, f.ids.ann.studentId);
    const fee = await f.t.run(ctx => ctx.db.get(f.fee));
    expect(effectiveChargeCents(fee!)).toBe(0);
    expect(fee).toMatchObject({ appliedCents: 0, amountCents: 10000 });
    expect((await f.t.run(ctx => ctx.db.get(f.other)))?.appliedCents).toBe(otherApplied);
    expect(account.personalAvailableCents + account.fundraisingAvailableCents).toBe(available);
    expect(await f.participant(f.eventId, f.ids.ann.studentId)).toMatchObject({ status: "withdrawn" });
    // Under Withdrawn this reads as a Coach removal with the fee canceled, not a family withdrawal.
    expect((await f.coach.query(api.eventOperations.workspace, { eventId: f.eventId })).withdrawn).toEqual([expect.objectContaining({ studentId: f.ids.ann.studentId, removedByCoach: { feeCancel: "canceled" } })]);
    const requests = await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5));
    expect(requests).toEqual([expect.objectContaining({ status: "approved", decision: "full", cancelUnpaidMain: true, requestedBy: f.ids.coach.id, returnCents: paid })]);
    for (const userId of [f.ids.ann.id, f.ids.parent.id]) {
      const seen = await titles(f, userId);
      expect(seen).toContain("Removed from Synthetic visit");
      // The events list: the student can no longer open the event itself.
      expect((await f.notices(userId)).find(notice => notice.title === "Removed from Synthetic visit")?.url).toBe("/events");
      expect(seen.filter(title => title.startsWith("Withdrawal"))).toEqual([]);
    }
    const audits = await f.t.run(async ctx => (await ctx.db.query("audit").take(500)).map(row => row.action));
    expect(audits).toEqual(expect.arrayContaining(["editStudentsRemoval", "startDisposition", "approve", "changeAudienceStudents"]));
  });

  it("shows the student as being removed until the money finishes, and won't add them back meanwhile", async () => {
    // A second fee on the event: the money job handles one fee per step, so it is still running after the save.
    const f = await feeFixture(4000, true);
    await f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [], remove: [f.ids.ann.studentId] });
    const account = await f.t.run(ctx => financialAccount(ctx, f.ids.ann.studentId));
    // The first page runs with the save; the job continues in the background (here: finishMoney).
    expect(account?.operationJobId).toBeDefined();
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId: f.eventId })).listed).toEqual([expect.objectContaining({ studentId: f.ids.ann.studentId, removing: true, signup: "confirmed" })]);
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [f.ids.ann.studentId], remove: [] })).rejects.toThrow("still being removed");
    await finishMoney(f, f.ids.ann.studentId);
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId: f.eventId })).listed).toEqual([]);
  });

  it("says when a removal stopped, shows it on the list and points to Withdrawal requests", async () => {
    const f = await feeFixture(4000, true);
    await f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [], remove: [f.ids.ann.studentId] });
    const request = (await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(2)))[0];
    expect(request).toMatchObject({ source: "editStudents", status: "processing" });
    await f.t.run(ctx => ctx.db.patch(request.jobId!, { state: "failed" }));
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId: f.eventId })).listed).toEqual([expect.objectContaining({ studentId: f.ids.ann.studentId, removing: true, stopped: true })]);
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [f.ids.ann.studentId], remove: [] })).rejects.toThrow("stopped before the fee was canceled. A Coach can try it again on the Withdrawal requests page");
  });

  it("keeps a student whose fee is being canceled in the capacity count until that finishes", async () => {
    const f = await feeFixture(0, true);
    await f.t.run(ctx => ctx.db.patch(f.eventId, { capacity: 1 }));
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [f.ids.ben.studentId], remove: [f.ids.ann.studentId] })).rejects.toThrow("room for 1 student");
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
  });

  it("keeps, writing nothing, a student with a fee who is no longer on the team roster", async () => {
    const f = await feeFixture(4000);
    await f.t.run(ctx => ctx.db.patch(f.ids.ann.studentId, { active: false }));
    const message = "is no longer active on the team roster, so their fee for this event can't be canceled here";
    expect((await f.coach.query(api.eventAudienceEdit.details, { eventId: f.eventId })).listed).toEqual([expect.objectContaining({ removal: "blocked", keep: expect.stringContaining(message) })]);
    expect(await f.coach.query(api.eventAudienceEdit.removalPreview, { eventId: f.eventId, remove: [f.ids.ann.studentId] })).toMatchObject({ refusal: expect.stringContaining(message) });
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [], remove: [f.ids.ann.studentId] })).rejects.toThrow(message);
    expect(await f.listed(f.eventId)).toEqual([f.ids.ann.studentId]);
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
    expect((await f.t.run(ctx => ctx.db.get(f.fee)))?.appliedCents).toBe(4000);
  });

  it("sends Withdrawal approved, not the removal notice, for a staff decision that uses the same reason text", async () => {
    const f = await feeFixture(0);
    const requestId = await f.t.run(async ctx => {
      const participant = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", f.eventId).eq("studentId", f.ids.ann.studentId)).first();
      return await ctx.db.insert("withdrawalRequests", { eventId: f.eventId, studentId: f.ids.ann.studentId, participantId: participant!._id, status: "pending", requestedBy: f.ids.ann.id, requestedAt: 1, idempotencyKey: "synthetic-request" });
    });
    const { revision } = await f.coach.query(api.withdrawals.withdrawalPreview, { eventId: f.eventId, studentId: f.ids.ann.studentId });
    await f.coach.mutation(api.withdrawals.reviewWithdrawal, { requestId, decision: "full", cancelUnpaidMain: true, reason: EDIT_STUDENTS_REMOVAL_REASON, expectedRevision: revision });
    await finishMoney(f, f.ids.ann.studentId);
    const decided = await f.t.run(ctx => ctx.db.get(requestId));
    expect(decided).toMatchObject({ status: "approved" });
    expect(decided).not.toHaveProperty("source");
    const seen = await titles(f, f.ids.ann.id);
    expect(seen).toContain("Withdrawal approved: Synthetic visit");
    expect(seen).not.toContain("Removed from Synthetic visit");
  });

  it("refuses in the preview, with change's message, 60 fee signups plus 50 fee removals", async () => {
    const f = await fixture();
    const eventId = await f.event({ mandatory: true });
    const { adds, removes } = await f.t.run(async ctx => {
      await ctx.db.patch(eventId, { feeCents: 1000 });
      const make = async (prefix: string, count: number) => {
        const out: Id<"students">[] = [];
        for (let i = 0; i < count; i++) out.push(await ctx.db.insert("students", { seasonId: f.ids.season, legalName: `${prefix}-${i}`, preferredName: `${prefix}-${i}`, email: `${prefix}-${i}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } }));
        return out;
      };
      const adds = await make("ae-add", 60), removes = await make("ae-fee", 50);
      for (const studentId of removes) {
        await ctx.db.insert("eventAudienceStudents", { eventId, studentId });
        await ctx.db.insert("participants", { eventId, studentId, status: "confirmed", createdAt: 1, updatedAt: 1 });
        await ctx.db.insert("charges", { studentId, eventId, label: "Synthetic visit", category: "main", amountCents: 1000, appliedCents: 0, priority: 1, createdBy: f.ids.coach.id, createdAt: 1 });
      }
      return { adds, removes };
    });
    for (const studentId of removes) await rebuild(f, studentId);
    const message = "You can change up to 100 students at a time on an event with a fee.";
    expect(await f.coach.query(api.eventAudienceEdit.removalPreview, { eventId, add: adds, remove: removes })).toMatchObject({ refusal: expect.stringContaining(message) });
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId, add: adds, remove: removes })).rejects.toThrow(message);
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
    expect(await f.participant(eventId, adds[0])).toBeNull();
  });

  it("refuses, writing nothing, while the student's money is still being updated", async () => {
    const f = await feeFixture(4000);
    await f.t.run(async ctx => { const account = await financialAccount(ctx, f.ids.ann.studentId); await ctx.db.patch(account!._id, { state: "allocating" }); });
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: f.eventId, add: [f.ids.ben.studentId], remove: [f.ids.ann.studentId] })).rejects.toThrow("money is still being updated");
    expect(await f.listed(f.eventId)).toEqual([f.ids.ann.studentId]);
    expect(await f.participant(f.eventId, f.ids.ben.studentId)).toBeNull();
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
    expect((await f.t.run(ctx => ctx.db.get(f.fee)))?.appliedCents).toBe(4000);
  });
});

describe("repeating meetings", () => {
  it("changes this and later meetings and the series list, never earlier meetings, with one notice per student", async () => {
    // A fixed clock: the repeating meetings below are dated January 2030 and must still be ahead.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T18:00:00Z"));
    onTestFinished(() => { vi.useRealTimers(); });
    const f = await fixture();
    const { seriesId, meetings: [earlier, chosen, later] } = await series(f, { mandatory: true });
    // Ben is already on the chosen meeting only, so the series change signs him up for the later one and tells him about it.
    await f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [] });
    expect(await f.notices(f.ids.ben.id)).toEqual([expect.objectContaining({ url: `/events/${chosen}` })]);
    const result = await f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId, f.ids.cal.studentId], remove: [], scope: "thisAndFuture" });
    expect(result).toMatchObject({ meetings: 2, signedUp: 3 });
    expect(await f.listed(earlier)).toEqual([f.ids.ann.studentId]);
    expect(await f.participant(earlier, f.ids.cal.studentId)).toBeNull();
    for (const eventId of [chosen, later]) {
      expect(await f.listed(eventId)).toEqual(sorted(f.ids.ann.studentId, f.ids.ben.studentId, f.ids.cal.studentId));
      expect(await f.participant(eventId, f.ids.cal.studentId)).toMatchObject({ status: "confirmed" });
    }
    expect((await f.t.run(ctx => ctx.db.get(seriesId)))?.audienceStudentIds).toEqual([f.ids.ann.studentId, f.ids.ben.studentId, f.ids.cal.studentId]);
    expect(await f.notices(f.ids.cal.id)).toEqual([expect.objectContaining({ url: `/events/${chosen}` })]);
    expect((await f.notices(f.ids.ben.id)).map(notice => notice.url)).toEqual([`/events/${chosen}`, `/events/${later}`]);
    // Meetings created later use the series' new list.
    await f.t.mutation(internal.eventSeries.generate, { seriesId, toKey: "2030-01-23" });
    const generated = await f.t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId).eq("seriesOccurrenceKey", "2030-01-22")).first());
    expect(await f.listed(generated!._id)).toEqual(sorted(f.ids.ann.studentId, f.ids.ben.studentId, f.ids.cal.studentId));
    expect(await f.participant(generated!._id, f.ids.cal.studentId)).toMatchObject({ status: "confirmed" });
    // "This meeting only" leaves the series list alone.
    await f.coach.mutation(api.eventAudienceEdit.change, { eventId: later, add: [], remove: [f.ids.cal.studentId], scope: "this" });
    expect(await f.listed(later)).toEqual(sorted(f.ids.ann.studentId, f.ids.ben.studentId));
    expect((await f.t.run(ctx => ctx.db.get(seriesId)))?.audienceStudentIds).toContain(f.ids.cal.studentId);
  });

  it("names students to put back from any changed meeting", async () => {
    const f = await fixture();
    const { meetings: [, chosen, later] } = await series(f, { mandatory: true });
    await withdrawnOffList(f, later, f.ids.ben.studentId, f.ids.ben.id);
    const result = await f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [], scope: "thisAndFuture" });
    expect(result.needPutBack).toEqual(["ae-ben"]);
    expect(await f.participant(chosen, f.ids.ben.studentId)).toMatchObject({ status: "confirmed" });
    expect(await f.participant(later, f.ids.ben.studentId)).toMatchObject({ status: "withdrawn" });
  });

  it("refuses, writing nothing, when a removed student has fees on more than one of the meetings", async () => {
    const f = await fixture();
    const { meetings: [, chosen, later] } = await series(f, { mandatory: true });
    await f.t.run(async ctx => {
      for (const eventId of [chosen, later]) await ctx.db.insert("charges", { studentId: f.ids.ann.studentId, eventId, label: "Weekly visit", category: "main", amountCents: 1000, appliedCents: 0, priority: 1, createdBy: f.ids.coach.id, createdAt: 1 });
    });
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [f.ids.ann.studentId], scope: "thisAndFuture" })).rejects.toThrow("ae-ann has fees on more than one of these meetings. Choose This meeting only");
    for (const eventId of [chosen, later]) {
      expect(await f.listed(eventId)).toEqual([f.ids.ann.studentId]);
      expect(await f.participant(eventId, f.ids.ann.studentId)).toMatchObject({ status: "confirmed" });
    }
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([]);
  });

  it("warns about, and cancels, a fee on exactly one later meeting when this meeting has none", async () => {
    const f = await fixture();
    const { meetings: [, chosen, later] } = await series(f, { mandatory: true });
    const fee = await f.t.run(ctx => ctx.db.insert("charges", { studentId: f.ids.ann.studentId, eventId: later, label: "Weekly visit", category: "main", amountCents: 1000, appliedCents: 0, priority: 1, createdBy: f.ids.coach.id, createdAt: 1 }));
    await rebuild(f, f.ids.ann.studentId);
    const laterDay = (await f.t.run(ctx => ctx.db.get(later)))!.startsAt;
    expect(await f.coach.query(api.eventAudienceEdit.details, { eventId: chosen })).toMatchObject({ repeating: true, futureMeetings: 2 });
    // "This meeting only" has nothing to warn about; "This and all future meetings" names the later meeting's date.
    expect(await f.coach.query(api.eventAudienceEdit.removalPreview, { eventId: chosen, remove: [f.ids.ann.studentId], scope: "this" })).toEqual({ notes: [], refusal: null, meetings: 1 });
    const preview = await f.coach.query(api.eventAudienceEdit.removalPreview, { eventId: chosen, remove: [f.ids.ann.studentId], scope: "thisAndFuture" });
    expect(preview).toMatchObject({ refusal: null, meetings: 2, notes: [{ studentId: f.ids.ann.studentId, removal: "money", fee: "fee", date: formatChicagoDay(laterDay) }] });
    expect(await f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [], remove: [f.ids.ann.studentId], scope: "thisAndFuture" })).toMatchObject({ meetings: 2, removed: 2, signupsRemoved: 1, feesCanceling: 1 });
    await finishMoney(f, f.ids.ann.studentId);
    expect(await f.participant(chosen, f.ids.ann.studentId)).toMatchObject({ status: "withdrawn" });
    expect(await f.participant(later, f.ids.ann.studentId)).toMatchObject({ status: "withdrawn" });
    expect(effectiveChargeCents((await f.t.run(ctx => ctx.db.get(fee)))!)).toBe(0);
    expect(await f.t.run(ctx => ctx.db.query("withdrawalRequests").take(5))).toEqual([expect.objectContaining({ eventId: later, source: "editStudents", status: "approved" })]);
  });

  it("refuses a Travel Lead changing a required series for later meetings, and a series that has ended", async () => {
    const f = await fixture();
    const { seriesId, meetings: [, chosen] } = await series(f, { mandatory: true });
    // The meetings themselves are optional, so only the series' required template stops the Travel Lead.
    for (const eventId of (await f.t.run(ctx => ctx.db.query("events").take(10))).map(row => row._id)) await f.t.run(ctx => ctx.db.patch(eventId, { signupMode: "open", mandatory: false }));
    await expect(f.lead.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [], scope: "thisAndFuture" })).rejects.toThrow("required event");
    await f.t.run(ctx => ctx.db.patch(seriesId, { status: "ended" }));
    await expect(f.coach.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [], scope: "thisAndFuture" })).rejects.toThrow("Choose This meeting only");
    expect(await f.listed(chosen)).toEqual([f.ids.ann.studentId]);
    expect((await f.lead.mutation(api.eventAudienceEdit.change, { eventId: chosen, add: [f.ids.ben.studentId], remove: [], scope: "this" })).added).toBe(1);
  });
});
