/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import type { Doc, Id } from "./_generated/dataModel";
import { ASSISTANT_OPERATIONS, emptyAssistantScopes, type AssistantCategory, type AssistantConfirmationMode, type AssistantScopes } from "../shared/assistant-keys";
import { ensureFinancialAccount, financialAccount } from "./lib/financialSources";
import { effectiveChargeCents } from "./lib/chargeObligation";
import { refreshStudentFinance } from "./lib/financeSummaries";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: "approved" | "failed" | "expired"; failureMessage: string | null }>("assistantKeys:approvePendingRequest");
const createFundraiser = makeFunctionReference<"mutation", { name: string; teamBps: number; studentBps: number; idempotencyKey: string }, Id<"fundraisers">>("fundraisers:create");
const createCharge = makeFunctionReference<"mutation", { studentId: Id<"students">; label: string; amountCents: number; idempotencyKey: string }, Id<"charges"> | null>("finance:createCharge");
const postingPage = makeFunctionReference<"mutation", { jobId: Id<"fundraiserPostingJobs">; cursor: string | null }, null>("fundraiserPosting:processPage");

const DAY = 24 * 60 * 60 * 1000;
/** Each test builds a team with money records; under the full suite's load that can pass the 5 s default (as in paymentAdministration.test.ts). */
const SLOW_FIXTURE_MS = 30_000;
const ALL_WRITE = Object.fromEntries(Object.keys(emptyAssistantScopes()).map(category => [category, category === "health" ? "read" : "write"])) as AssistantScopes;

/** Synthetic team: two Coaches, three students (one inactive), a "Specific students" event and a fundraiser. */
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const people: Record<string, { user: Id<"users">; app: Id<"appUsers"> }> = {};
    for (const key of ["coach", "coach2"]) {
      const email = `${key}@example.invalid`;
      const user = await ctx.db.insert("users", { email });
      people[key] = { user, app: await ctx.db.insert("appUsers", { authUserId: user, email, name: `Synthetic ${key}`, role: "coach", active: true, travelLead: false, financialEdit: false }) };
    }
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: people.coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: people.coach.app, updatedAt: 0 });
    const student = async (legalName: string, active = true) => {
      const id = await ctx.db.insert("students", { seasonId: season, legalName, preferredName: legalName.split(" ")[0], email: `${legalName.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
      if (active) { await ensureFinancialAccount(ctx, id); await refreshStudentFinance(ctx, id); }
      return id;
    };
    const ava = await student("Ava Synthetic"), ben = await student("Ben Synthetic"), gone = await student("Gone Synthetic", false);
    const event = await ctx.db.insert("events", { seasonId: season, name: "Synthetic Demo Night", type: "Outreach", startsAt: Date.now() + 10 * DAY, endsAt: Date.now() + 10 * DAY + 3 * 60 * 60 * 1000, destination: "Synthetic Library", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "students", mandatory: false });
    await ctx.db.insert("participants", { eventId: event, studentId: ava, status: "confirmed", createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("requirements", { eventId: event, key: "school-form", label: "Bring the signed school form", kind: "checkoff" });
    const everyone = await ctx.db.insert("events", { seasonId: season, name: "Synthetic Team Meeting", type: "Team", startsAt: Date.now() + 5 * DAY, endsAt: Date.now() + 5 * DAY + 60 * 60 * 1000, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "everyone", mandatory: false });
    return { people, season, ava, ben, gone, event, everyone };
  });
  const as = (key: string) => t.withIdentity({ subject: `${ids.people[key].user}|session` });
  const fundraiser = await as("coach").mutation(createFundraiser, { name: "Freezer Raffle", teamBps: 4000, studentBps: 6000, idempotencyKey: "synthetic-fundraiser" });
  const charge = (await as("coach").mutation(createCharge, { studentId: ids.ava, label: "Synthetic shirt fee", amountCents: 2500, idempotencyKey: "synthetic-shirt-fee" }))!;
  const newKey = async (scopes: Partial<AssistantScopes>, confirmationMode: AssistantConfirmationMode = "all") => (await as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode, expiry: "30d" })).token;
  const call = async (token: string, method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await t.fetch(`/assistant/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { error?: { code: string; message: string } } };
  };
  const runOp = (token: string, operation: string, args: Record<string, unknown>, dryRun = false) => call(token, "POST", "/run", { operation, args, dryRun });
  /** Rows in the tables a change could touch, to prove a preview or refusal wrote nothing. */
  const footprint = () => t.run(async ctx => Object.fromEntries(await Promise.all((["audit", "ledgerEntries", "charges", "events", "fundraisers", "fundraiserPostingJobs", "fundraiserStudentTotals", "assistantRequests", "notifications", "eventAudienceStudents", "requirementCompletions", "firstRegistrationStates"] as const).map(async table => [table, (await ctx.db.query(table).take(1000)).length]))));
  return { t, ids: { ...ids, fundraiser, charge }, as, newKey, call, runOp, footprint };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** One valid request per new write operation, with what its preview says and the real effect approval must have. */
type Case = {
  operation: string; args: (f: Fixture) => Record<string, unknown>;
  summary: RegExp; lines: (string | RegExp)[];
  effect: (f: Fixture) => Promise<void>;
  /** A change made after the request that must stop approval. */
  drift: (f: Fixture) => Promise<unknown>;
};

const student = (f: Fixture, id: Id<"students">) => f.t.run(ctx => ctx.db.get(id)) as Promise<Doc<"students">>;
const eventDoc = (f: Fixture, id: Id<"events">) => f.t.run(ctx => ctx.db.get(id)) as Promise<Doc<"events">>;

const CASES: Case[] = [
  {
    operation: "fundraisers.create", args: () => ({ name: "Synthetic Car Wash", studentBps: 5000, teamBps: 5000, requestKey: "car-wash-0001" }),
    summary: /^Create the fundraiser "Synthetic Car Wash" for this season\. Each gross amount splits 50% to the student as Fundraising credit and 50% to the team\.$/, lines: [],
    effect: async f => expect(await f.t.run(ctx => ctx.db.query("fundraisers").withIndex("by_seasonId_and_nameKey", q => q.eq("seasonId", f.ids.season).eq("nameKey", "synthetic car wash")).unique())).toMatchObject({ studentBps: 5000, teamBps: 5000, state: "draft" }),
    drift: f => f.as("coach").mutation(createFundraiser, { name: "Synthetic Car Wash", teamBps: 5000, studentBps: 5000, idempotencyKey: "car-wash-by-hand" }),
  },
  {
    operation: "fundraisers.postTotals", args: f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 12_550 }, { studentId: f.ids.ben, grossCents: 4_000 }], reason: "Freezer Raffle sheet, week 1", requestKey: "raffle-week-0001" }),
    summary: /^Post gross totals for 2 students to Freezer Raffle \(60% to students, 40% to the team\)\. These totals: gross \$165\.50, student credit \$99\.30, team share \$66\.20\.$/,
    lines: ["Ava Synthetic: gross $0.00 → $125.50, Fundraising credit $0.00 → $75.30, team share $50.20", "Ben Synthetic: gross $0.00 → $40.00, Fundraising credit $0.00 → $24.00, team share $16.00", "Reason: Freezer Raffle sheet, week 1"],
    effect: async f => {
      const job = await f.t.run(ctx => ctx.db.query("fundraiserPostingJobs").withIndex("by_fundraiserId", q => q.eq("fundraiserId", f.ids.fundraiser)).first());
      expect(job).toMatchObject({ state: "running", originalActorId: f.ids.people.coach.app });
      for (let i = 0; i < 4; i++) {
        const current = await f.t.run(ctx => ctx.db.get(job!._id));
        if (current?.state !== "running") break;
        await f.t.mutation(postingPage, { jobId: job!._id, cursor: current.cursor });
      }
      const totals = await f.t.run(ctx => ctx.db.query("fundraiserStudentTotals").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", f.ids.fundraiser)).take(10));
      expect(totals.map(row => [row.studentId, row.grossCents, row.travelCreditCents, row.teamCents])).toEqual(expect.arrayContaining([[f.ids.ava, 12_550, 7_530, 5_020], [f.ids.ben, 4_000, 2_400, 1_600]]));
      // Ben has no fees, so his credit stays available; Ava's credit pays her shirt fee first.
      expect(await f.t.run(ctx => financialAccount(ctx, f.ids.ben))).toMatchObject({ fundraisingAvailableCents: 2_400 });
      expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.appliedCents).toBe(2_500);
    },
    drift: f => f.t.run(async ctx => { const fundraiser = await ctx.db.get(f.ids.fundraiser); await ctx.db.patch(f.ids.fundraiser, { revision: fundraiser!.revision + 1 }); }),
  },
  {
    operation: "fees.addCharge", args: f => ({ studentIds: [f.ids.ava, f.ids.ben], label: "Synthetic travel fee", amountCents: 7_500, dueAt: Date.UTC(2027, 0, 15, 18), requestKey: "travel-fee-0001" }),
    summary: /^Add the fee "Synthetic travel fee" of \$75\.00 to 2 students, due Jan 15, 2027\. Available funds pay it at once in fee order\.$/,
    lines: ["Ava Synthetic: Balance due now $25.00", "Ben Synthetic: Balance due now $0.00"],
    effect: async f => {
      const charges = await f.t.run(ctx => ctx.db.query("charges").take(20));
      expect(charges.filter(charge => charge.label === "Synthetic travel fee").map(charge => [charge.studentId, charge.amountCents, charge.dueAt])).toEqual(expect.arrayContaining([[f.ids.ava, 7_500, Date.UTC(2027, 0, 15, 18)], [f.ids.ben, 7_500, Date.UTC(2027, 0, 15, 18)]]));
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { active: false })),
  },
  {
    operation: "fees.recordPayment", args: f => ({ studentId: f.ids.ava, amountCents: 2_000, method: "check", reference: "1042", receivedAt: Date.UTC(2026, 11, 1, 18), note: "Synthetic check", requestKey: "check-1042-ava" }),
    summary: /^Record a check payment of \$20\.00 for Ava Synthetic, received Dec 1, 2026\. It pays their fees in fee order\.$/,
    lines: ["Check number: 1042", "Note: Synthetic check", "Balance due now $25.00"],
    effect: async f => {
      const payments = await f.t.run(ctx => ctx.db.query("ledgerEntries").withIndex("by_studentId_and_recordedAt", q => q.eq("studentId", f.ids.ava)).take(20));
      expect(payments.filter(entry => entry.kind === "payment")).toMatchObject([{ amountCents: 2_000, method: "check", reference: "1042", recordedBy: f.ids.people.coach.app }]);
      expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.appliedCents).toBe(2_000);
    },
    drift: f => f.as("coach").mutation(createCharge, { studentId: f.ids.ava, label: "Synthetic extra fee", amountCents: 500, idempotencyKey: "synthetic-extra-fee" }),
  },
  {
    operation: "fees.correctCharge", args: f => ({ chargeId: f.ids.charge, kind: "cancellation", newAmountCents: 1_000, reason: "Shirt size changed to youth", requestKey: "shirt-fix-0001" }),
    summary: /^Cancel part of Ava Synthetic's fee "Synthetic shirt fee": \$25\.00 → \$10\.00\.$/,
    lines: ["Paid so far: $0.00", "Still owed on this fee afterwards: $10.00", "Reason: Shirt size changed to youth"],
    effect: async f => {
      const charge = await f.t.run(ctx => ctx.db.get(f.ids.charge));
      expect(charge && effectiveChargeCents(charge)).toBe(1_000);
      expect(charge).toMatchObject({ amountCents: 2_500 });
    },
    drift: f => f.t.run(async ctx => { const charge = await ctx.db.get(f.ids.charge); await ctx.db.patch(f.ids.charge, { revision: (charge!.revision ?? 0) + 1 }); }),
  },
  {
    operation: "fees.setDueDate", args: f => ({ chargeId: f.ids.charge, dueAt: Date.UTC(2027, 1, 1, 18) }),
    summary: /^Change the due date of Ava Synthetic's fee "Synthetic shirt fee": the fee type's due date, if any → Feb 1, 2027\.$/, lines: [],
    effect: async f => expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.dueAt).toBe(Date.UTC(2027, 1, 1, 18)),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.charge, { dueAt: Date.UTC(2027, 2, 1, 18) })),
  },
  {
    operation: "roster.update", args: f => ({ studentId: f.ids.ben, subteam: "Electrical", travelTeam: true, legalName: "Ben Synthetic" }),
    summary: /^Change 2 roster details for Ben Synthetic\.$/, lines: ["Subteam: Build → Electrical", "Travel Team: no → yes"],
    effect: async f => expect(await student(f, f.ids.ben)).toMatchObject({ subteam: "Electrical", travelTeam: true, profileRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { profileRevision: 3 })),
  },
  {
    operation: "roster.setGroups", args: f => ({ studentId: f.ids.ben, leadership: true, cad: false }),
    summary: /^Change Ben Synthetic's groups\./, lines: ["Leadership: no → yes"],
    effect: async f => expect(await student(f, f.ids.ben)).toMatchObject({ leadership: true, profileRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { profileRevision: 2 })),
  },
  {
    operation: "first.verifyMany", args: f => ({ students: [{ studentId: f.ids.ava, expectedRevision: 0 }, { studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true }),
    summary: /^Mark FIRST registration verified for 2 students: team invitation accepted and Consent & Release complete\.$/, lines: ["Ava Synthetic", "Ben Synthetic"],
    effect: async f => {
      const states = await f.t.run(ctx => ctx.db.query("firstRegistrationStates").take(5));
      expect(states.map(state => [state.studentId, state.status, state.verifiedBy])).toEqual(expect.arrayContaining([[f.ids.ava, "verified", f.ids.people.coach.app], [f.ids.ben, "verified", f.ids.people.coach.app]]));
    },
    drift: f => f.t.run(ctx => ctx.db.insert("firstRegistrationStates", { studentId: f.ids.ben, seasonId: f.ids.season, status: "awaitingVerification", revision: 1, teamAccepted: false, consentRelease: false })),
  },
  {
    operation: "events.checkOffRequirement", args: f => ({ eventId: f.ids.event, key: "school-form", studentIds: [f.ids.ava, f.ids.ben], complete: true }),
    summary: /^Mark "Bring the signed school form" done for 2 students on Synthetic Demo Night \(/, lines: ["Ava Synthetic: not done → done", "Ben Synthetic: not done → done"],
    effect: async f => expect((await f.t.run(ctx => ctx.db.query("requirementCompletions").take(5))).map(row => row.studentId).sort()).toEqual([f.ids.ava, f.ids.ben].sort()),
    drift: f => f.t.run(ctx => ctx.db.insert("requirementCompletions", { eventId: f.ids.event, studentId: f.ids.ben, key: "school-form", completedBy: f.ids.people.coach.app, completedAt: 1 })),
  },
  {
    operation: "events.create", args: f => ({ name: "Synthetic Library Demo", type: "Outreach", startsAt: Date.now() + 20 * DAY, endsAt: Date.now() + 20 * DAY + 2 * 60 * 60 * 1000, location: "elsewhere", destination: "Synthetic Public Library", feeCents: 0, audience: "students", studentIds: [f.ids.ava], required: false, allowWithdrawal: true, permissionRequired: false, firstRequired: false }),
    summary: /^Create the Outreach event "Synthetic Library Demo", .+ to .+\.$/,
    lines: ["Who: Specific students, optional", "Students: Ava Synthetic", "Place: Synthetic Public Library", "Fee: none", "Students may withdraw: yes", "Permission form: not required", "FIRST registration: not required", "Transportation: None", "Not added to Team Calendar."],
    effect: async f => {
      const created = await f.t.run(ctx => ctx.db.query("events").take(10));
      expect(created.find(event => event.name === "Synthetic Library Demo")).toMatchObject({ destination: "Synthetic Public Library", audienceKind: "students", createdBy: f.ids.people.coach.app });
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ava, { active: false })),
  },
  {
    operation: "events.updateDetails", args: f => ({ eventId: f.ids.event, name: "Synthetic Demo Evening", destination: "Synthetic Library" }),
    summary: /^Change 1 detail of Synthetic Demo Night \(.+\)\. Students and Parents are told about the change\.$/, lines: ["Name: Synthetic Demo Night → Synthetic Demo Evening"],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ name: "Synthetic Demo Evening", calendarRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { calendarRevision: 4 })),
  },
  {
    operation: "events.cancel", args: f => ({ eventId: f.ids.event }),
    summary: /^Cancel Synthetic Demo Night \(.+\)\. Students and Parents are told\.$/, lines: [],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ cancelled: true }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { calendarRevision: 2 })),
  },
  {
    operation: "events.editStudents", args: f => ({ eventId: f.ids.event, add: [f.ids.ben] }),
    summary: /^Change the students on Synthetic Demo Night \(.+\): add 1, remove 0\.$/, lines: ["Add: Ben Synthetic"],
    effect: async f => expect((await f.t.run(ctx => ctx.db.query("eventAudienceStudents").withIndex("by_eventId", q => q.eq("eventId", f.ids.event)).take(10))).map(row => row.studentId)).toContain(f.ids.ben),
    drift: f => f.t.run(ctx => ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.ben, status: "pending", createdAt: 1, updatedAt: 1 })),
  },
  {
    operation: "events.updateShiftSettings", args: f => ({ eventId: f.ids.event, shiftsEnabled: true, maxShiftsPerStudent: 2 }),
    summary: /^Change shift settings for Synthetic Demo Night \(/, lines: ["Students pick shifts: no → yes", "Most shifts per student: no limit → 2"],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ shiftsEnabled: true, maxShiftsPerStudent: 2 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { archived: true })),
  },
];

describe("assistant operations: every new change", { timeout: SLOW_FIXTURE_MS }, () => {
  it("covers every write operation added in this phase", () => {
    const writes = Object.entries(ASSISTANT_OPERATIONS).filter(([, op]) => op.access === "write").map(([name]) => name);
    const covered = new Set([...CASES.map(c => c.operation), "first.verify", "events.updateSettings", "announcements.create"]);
    expect(writes.filter(name => !covered.has(name))).toEqual([]);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: previews from the records and changes nothing", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "none");
    const before = await f.footprint();
    const response = await f.runOp(token, c.operation, c.args(f), true);
    expect(response.body.error ?? null).toBeNull();
    expect(response.body).toMatchObject({ status: "preview", needsApproval: false });
    expect(response.body.preview).toMatch(c.summary);
    expect(response.body.previewLines).toEqual(c.lines.map(line => typeof line === "string" ? line : expect.stringMatching(line)));
    expect(await f.footprint()).toEqual(before);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: waits for the Coach, then approval makes the real change", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const pending = await f.runOp(token, c.operation, c.args(f));
    expect(pending.body.error ?? null).toBeNull();
    expect(pending.body.status).toBe("pending");
    expect(await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).toEqual({ status: "approved", failureMessage: null });
    await c.effect(f);
    const marked = await f.t.run(ctx => ctx.db.query("audit").order("desc").take(200));
    // The app's own audit rows for the change name the key; the request bookkeeping rows don't count.
    expect(marked.some(row => row.assistantKeyName === "Laptop" && row.actorId === f.ids.people.coach.app && row.entity !== "assistantKeys" && row.entity !== "assistantRequests")).toBe(true);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: refuses approval when the records changed after the request", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const pending = await f.runOp(token, c.operation, c.args(f));
    expect(pending.body.status).toBe("pending");
    await c.drift(f);
    const before = await f.footprint();
    const result = await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> });
    expect(result.status).toBe("failed");
    expect(result.failureMessage).toMatch(/changed after the assistant asked, so nothing was changed/);
    // Only the failed request and its audit row are written.
    const after = await f.footprint();
    expect({ ...after, audit: before.audit }).toEqual(before);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: needs write access to its own category", async (_name, c) => {
    const f = await fixture();
    const category = ASSISTANT_OPERATIONS[c.operation as keyof typeof ASSISTANT_OPERATIONS].category as AssistantCategory;
    const token = await f.newKey({ ...ALL_WRITE, [category]: "read" }, "none");
    const response = await f.runOp(token, c.operation, c.args(f));
    expect(response.status).toBe(403);
    expect(response.body.error?.message).toMatch(/doesn't have write access/);
  });
});

/** Requests the app would refuse: refused to the assistant at once with the app's own message, never sent to the Coach. */
const REFUSALS: [string, (f: Fixture) => Record<string, unknown>, number, RegExp][] = [
  ["fundraisers.create", () => ({ name: "freezer raffle", studentBps: 6000, teamBps: 4000, requestKey: "duplicate-0001" }), 422, /A fundraiser with this name already exists in this season\./],
  ["fundraisers.postTotals", f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.gone, grossCents: 100 }], reason: "Synthetic sheet totals", requestKey: "gone-0001" }), 422, /Gone Synthetic: Choose an active student in the current season\./],
  ["fees.addCharge", f => ({ studentIds: [f.ids.ben], label: "Synthetic event fee", amountCents: 1_000, eventId: f.ids.event, requestKey: "event-fee-0001" }), 422, /Add an event fee only for a student who is signed up for the event\./],
  ["fees.recordPayment", f => ({ studentId: f.ids.ava, amountCents: 1_000, method: "check", reference: "", receivedAt: Date.UTC(2026, 11, 1), requestKey: "no-check-0001" }), 422, /Enter the check number\./],
  ["fees.recordPayment", f => ({ studentId: f.ids.ben, amountCents: 150_000, method: "cash", reference: "", receivedAt: Date.UTC(2026, 11, 1), requestKey: "big-cash-0001" }), 422, /Ben Synthetic \$1,500\.00 over Balance due.*confirmLargeOverpayment/],
  ["fees.correctCharge", f => ({ chargeId: f.ids.charge, kind: "adjustment", newAmountCents: 2_500, reason: "Synthetic no-op change", requestKey: "same-0001" }), 422, /The fee is already this amount\./],
  ["roster.update", f => ({ studentId: f.ids.ben, preferredName: "Benny" }), 422, /Changing a name, Room type or active status needs a reason/],
  ["first.verifyMany", f => ({ students: [{ studentId: f.ids.ava, expectedRevision: 3 }], teamAccepted: true, consentRelease: true }), 409, /Ava Synthetic: FIRST registration changed since you opened it/],
  ["events.create", f => ({ name: "Synthetic Backwards", type: "Team", startsAt: Date.now() + 2 * DAY, endsAt: Date.now() + DAY, location: "onsite", feeCents: 0, audience: "students", studentIds: [f.ids.ava], required: false, allowWithdrawal: true, permissionRequired: false, firstRequired: false }), 422, /it needs a name, an end after the start/],
  ["events.editStudents", f => ({ eventId: f.ids.everyone, add: [f.ids.ben] }), 422, /You can only change students on an event set to Specific students\./],
  ["events.checkOffRequirement", f => ({ eventId: f.ids.event, key: "pay", studentIds: [f.ids.ava], complete: true }), 422, /Ava Synthetic: This requirement can't be updated here/],
  ["events.updateShiftSettings", f => ({ eventId: f.ids.event, shiftsEnabled: true, maxShiftsPerStudent: 1, minShiftsPerStudent: 3 }), 422, /./],
];

describe("assistant operations: check on request", { timeout: SLOW_FIXTURE_MS }, () => {
  it.each(REFUSALS.map(([operation, args, status, message]) => [operation, message.source.slice(0, 40), { operation, args, status, message }] as const))("%s refuses: %s", async (_name, _message, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const before = await f.footprint();
    for (const dryRun of [true, false]) {
      const response = await f.runOp(token, c.operation, c.args(f), dryRun);
      expect(response.status).toBe(c.status);
      expect(response.body.error?.message).toMatch(c.message);
    }
    // Nothing waits for the Coach and nothing changed.
    expect(await f.footprint()).toEqual(before);
  });

  it.each<[string, (f: Fixture) => Record<string, unknown>, "pending" | "done"]>([
    ["events.create", CASES.find(c => c.operation === "events.create")!.args, "pending"],
    ["events.editStudents", f => ({ eventId: f.ids.event, add: [f.ids.ben] }), "pending"],
    ["events.cancel", f => ({ eventId: f.ids.event }), "done"],
    ["roster.setGroups", f => ({ studentId: f.ids.ben, leadership: true }), "done"],
  ])("under Confirm sensitive changes only, %s is %s", async (operation, args, expected) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "sensitive");
    expect((await f.runOp(token, operation, args(f))).body.status).toBe(expected);
    const listed = (await f.call(token, "GET", "/operations")).body.operations as { name: string; approval: string; sensitive: boolean }[];
    expect(listed.find(op => op.name === operation)).toMatchObject({ approval: expected === "pending" ? "required" : "notRequired", sensitive: expected === "pending" });
  });

  it("splits a list that is too long with a plain message", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const rows = Array.from({ length: 101 }, () => ({ studentId: f.ids.ava, grossCents: 1 }));
    const response = await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows, reason: "Synthetic sheet totals", requestKey: "too-many-0001" });
    expect(response.status).toBe(400);
    expect(response.body.error?.message).toMatch(/one request takes at most 100\. Split it into smaller requests/);
  });

  it("does not record a payment twice when the same request key comes back", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "write" }, "none");
    const args = { studentId: f.ids.ben, amountCents: 1_500, method: "cash", reference: "", receivedAt: Date.UTC(2026, 11, 1), requestKey: "cash-once-0001" };
    const first = await f.runOp(token, "fees.recordPayment", args);
    const second = await f.runOp(token, "fees.recordPayment", args);
    expect(first.body).toMatchObject({ status: "done" });
    expect(second.body).toMatchObject({ status: "done", result: (first.body as { result: unknown }).result });
    const payments = await f.t.run(ctx => ctx.db.query("ledgerEntries").withIndex("by_studentId_and_recordedAt", q => q.eq("studentId", f.ids.ben)).take(10));
    expect(payments.filter(entry => entry.kind === "payment")).toHaveLength(1);
  });

  it("records a large overpayment only when the assistant confirms it", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "write" }, "all");
    const args = { studentId: f.ids.ben, amountCents: 150_000, method: "cash", reference: "", receivedAt: Date.UTC(2026, 11, 1), requestKey: "big-cash-0002", confirmLargeOverpayment: true };
    const pending = await f.runOp(token, "fees.recordPayment", args);
    expect(pending.body).toMatchObject({ status: "pending", previewLines: ["Balance due now $0.00", "This leaves Ben Synthetic $1,500.00 over Balance due."] });
  });
});

describe("assistant operations: fundraiser reads and never-allowed changes", { timeout: SLOW_FIXTURE_MS }, () => {
  it("lists fundraisers and shows one with its students, only with Student funds access", async () => {
    const f = await fixture();
    expect((await f.runOp(await f.newKey({ fees: "write" }, "none"), "fundraisers.list", {})).status).toBe(403);
    const token = await f.newKey({ funds: "read" }, "none");
    const list = await f.runOp(token, "fundraisers.list", {});
    expect(list.body.result).toMatchObject({ items: [{ fundraiserId: f.ids.fundraiser, name: "Freezer Raffle", state: "draft", studentBps: 6000, teamBps: 4000 }], nextCursor: null });
    const detail = await f.runOp(token, "fundraisers.get", { fundraiserId: f.ids.fundraiser });
    const result = detail.body.result as { students: { items: { name: string; grossCents: number }[] }; totals: { grossCents: number } };
    expect(result.totals.grossCents).toBe(0);
    expect(result.students.items.map(row => row.name).sort()).toEqual(["Ava Synthetic", "Ben Synthetic"]);
  });

  it.each(["fees.recordPayout", "fees.transferToTeam", "fees.editPayment", "fundraisers.close", "fundraisers.changeSplit", "permissions.recordPaperForm", "permissions.review", "events.delete", "roster.changeEmail", "roster.linkParent", "roster.setRole", "health.update", "zeffy.settings", "calendar.settings", "season.transition"])("never offers %s", async operation => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "none");
    expect((await f.runOp(token, operation, {})).status).toBe(404);
    const listed = await f.call(token, "GET", "/operations");
    expect((listed.body.operations as { name: string }[]).map(op => op.name)).not.toContain(operation);
  });
});
