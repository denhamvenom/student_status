/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import { ASSISTANT_EVENT_LIST } from "./app";
import schema from "./schema";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ASSISTANT_LIMITS, ASSISTANT_MAX_LEVEL, ASSISTANT_OPERATIONS, emptyAssistantScopes, type AssistantCategory, type AssistantConfirmationMode, type AssistantScopes } from "../shared/assistant-keys";
import { ensureFinancialAccount, financialAccount } from "./lib/financialSources";
import { effectiveChargeCents } from "./lib/chargeObligation";
import { refreshStudentFinance } from "./lib/financeSummaries";
import { ASSISTANT_CHANGED_SINCE, coachFacingFailure } from "./assistantKeys";
import { chicagoLocal, withLocalTimes } from "./lib/assistantTimes";
import { oneLine, quoted } from "./lib/assistantOpKit";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const revokeKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:revokeKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: "approved" | "failed" | "expired"; failureMessage: string | null }>("assistantKeys:approvePendingRequest");
const deny = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, null>("assistantKeys:denyPendingRequest");
const keyActivity = makeFunctionReference<"query", { keyId: Id<"assistantKeys">; now: number }, { status: string; preview: string; failureMessage: string | null }[]>("assistantKeys:keyActivity");
const featureState = makeFunctionReference<"query", Record<string, never>, { enabled: boolean }>("assistantKeys:featureState");
const createFundraiser = makeFunctionReference<"mutation", { name: string; teamBps: number; studentBps: number; idempotencyKey: string }, Id<"fundraisers">>("fundraisers:create");
const createCharge = makeFunctionReference<"mutation", { studentId: Id<"students">; label: string; amountCents: number; idempotencyKey: string }, Id<"charges"> | null>("finance:createCharge");
const postingPage = makeFunctionReference<"mutation", { jobId: Id<"fundraiserPostingJobs">; cursor: string | null }, null>("fundraiserPosting:processPage");

const DAY = 24 * 60 * 60 * 1000;
/** Each test builds a team with money records; under the full suite's load that can pass the 5 s default (as in paymentAdministration.test.ts). */
const SLOW_FIXTURE_MS = 30_000;
const ALL_WRITE: AssistantScopes = { ...ASSISTANT_MAX_LEVEL };
/** Contact and health text that must never leave through any read (owner decision, December 2, 2026). */
const PRIVATE = ["555-0100", "555-0199", "555-0142", "ava.synthetic@example.invalid", "pat.parent@example.invalid", "guardian@example.invalid", "Synthetic peanut allergy", "Synthetic inhaler"];

beforeEach(() => { vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); });
afterEach(() => { vi.unstubAllEnvs(); });

/**
 * Owner rule: an assistant never clocks anyone in or out. After every test, each fixture it made must hold the VenomTime rows
 * the test set up, in full. A test that adds clock rows itself calls keepClockRows afterwards.
 */
let clockChecks: (() => Promise<void>)[] = [];
afterEach(async () => {
  const checks = clockChecks;
  clockChecks = [];
  for (const check of checks) await check();
});

/** Synthetic team: two Coaches, a Parent, students (one inactive), a "Specific students" event and a fundraiser. */
async function fixture(extraStudents = 0) {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const people: Record<string, { user: Id<"users">; app: Id<"appUsers"> }> = {};
    for (const [key, role] of [["coach", "coach"], ["coach2", "coach"], ["parent", "parent"]] as const) {
      const email = key === "parent" ? "pat.parent@example.invalid" : `${key}@example.invalid`;
      const user = await ctx.db.insert("users", { email });
      people[key] = { user, app: await ctx.db.insert("appUsers", { authUserId: user, email, name: `Synthetic ${key}`, role, active: true, travelLead: false, financialEdit: false, ...(key === "parent" ? { phone: "555-0142" } : {}) }) };
    }
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: people.coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: people.coach.app, updatedAt: 0 });
    const student = async (legalName: string, active = true) => {
      const id = await ctx.db.insert("students", {
        seasonId: season, legalName, preferredName: legalName.split(" ")[0], email: `${legalName.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active, travelTeam: false, roomCategoryLocked: false,
        guardianName: "Synthetic Guardian", guardianPhone: "555-0100", guardianEmail: "guardian@example.invalid", emergencyName: "Synthetic Contact", emergencyPhone: "555-0199",
        allergies: { state: "reported", text: "Synthetic peanut allergy" }, medications: { state: "reported", text: "Synthetic inhaler" },
      });
      if (active) { await ensureFinancialAccount(ctx, id); await refreshStudentFinance(ctx, id); }
      return id;
    };
    const ava = await student("Ava Synthetic"), ben = await student("Ben Synthetic"), gone = await student("Gone Synthetic", false);
    const extra: Id<"students">[] = [];
    for (let i = 0; i < extraStudents; i++) extra.push(await student(`Extra Synthetic${String(i).padStart(3, "0")}`));
    await ctx.db.insert("familyLinks", { parentUserId: people.parent.app, studentId: ava, seasonId: season, active: true, createdBy: people.coach.app });
    const event = await ctx.db.insert("events", { seasonId: season, name: "Synthetic Demo Night", type: "Outreach", startsAt: Date.now() + 10 * DAY, endsAt: Date.now() + 10 * DAY + 3 * 60 * 60 * 1000, destination: "Synthetic Library", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "students", mandatory: false });
    await ctx.db.insert("participants", { eventId: event, studentId: ava, status: "confirmed", createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("requirements", { eventId: event, key: "school-form", label: "Bring the signed school form", kind: "checkoff" });
    const everyone = await ctx.db.insert("events", { seasonId: season, name: "Synthetic Team Meeting", type: "Team", startsAt: Date.now() + 5 * DAY, endsAt: Date.now() + 5 * DAY + 60 * 60 * 1000, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "everyone", mandatory: false });
    // VenomTime is open with Ava and Ben clocked in, so that no change anywhere can clock someone in or out unnoticed (owner
    // rule: an assistant never does). A one-time event, not an Events one.
    const now = Date.now(), hour = 60 * 60 * 1000;
    const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: season, source: "manual", sourceKey: "synthetic-open-session", title: "Synthetic open session", scheduledStart: now - hour, scheduledEnd: now + hour, allDay: false, cancelled: false, observedAt: now, revision: 1, needsReview: false });
    const session = await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: season, state: "open", scheduledStart: now - hour, scheduledEnd: now + hour, effectiveEnd: now + hour, extensionMs: 0, revision: 1, openedBy: people.coach.app, openedAt: now - hour, needsReview: false });
    for (const studentId of [ava, ben]) {
      const intervalId = await ctx.db.insert("timeclockIntervals", { sessionId: session, studentId, inAt: now - hour, openedBy: people.coach.app, openCommandKey: `synthetic-in-${studentId}`, scheduleRevision: 1 });
      await ctx.db.insert("timeclockStudentLocks", { studentId, sessionId: session, intervalId });
    }
    return { people, season, ava, ben, gone, extra, event, everyone };
  });
  const as = (key: string) => t.withIdentity({ subject: `${ids.people[key].user}|session` });
  const fundraiser = await as("coach").mutation(createFundraiser, { name: "Freezer Raffle", teamBps: 4000, studentBps: 6000, idempotencyKey: "synthetic-fundraiser" });
  const charge = (await as("coach").mutation(createCharge, { studentId: ids.ava, label: "Synthetic shirt fee", amountCents: 2500, idempotencyKey: "synthetic-shirt-fee" }))!;
  const newKeyFull = async (scopes: Partial<AssistantScopes>, confirmationMode: AssistantConfirmationMode = "all", owner = "coach") => await as(owner).mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode, expiry: "30d" });
  const newKey = async (scopes: Partial<AssistantScopes>, confirmationMode: AssistantConfirmationMode = "all") => (await newKeyFull(scopes, confirmationMode)).token;
  const call = async (token: string, method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await t.fetch(`/assistant/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { error?: { code: string; message: string } } };
  };
  const runOp = (token: string, operation: string, args: Record<string, unknown>, dryRun = false) => call(token, "POST", "/run", { operation, args, dryRun });
  /** Rows in the tables a change could touch, to prove a preview or refusal wrote nothing. */
  const footprint = () => t.run(async ctx => Object.fromEntries(await Promise.all((["audit", "ledgerEntries", "charges", "events", "fundraisers", "fundraiserPostingJobs", "fundraiserStudentTotals", "assistantRequests", "notifications", "eventAudienceStudents", "requirementCompletions", "firstRegistrationStates"] as const).map(async table => [table, (await ctx.db.query(table).take(1000)).length]))));
  /** Every clock row in full, so a changed time or reason fails as well as a new row. */
  const clockRows = () => t.run(async ctx => ({ sessions: await ctx.db.query("timeclockSessions").take(100), intervals: await ctx.db.query("timeclockIntervals").take(100), locks: await ctx.db.query("timeclockStudentLocks").take(100) }));
  let kept = await clockRows();
  const keepClockRows = async () => { kept = await clockRows(); };
  clockChecks.push(async () => expect(await clockRows()).toEqual(kept));
  return { t, ids: { ...ids, fundraiser, charge }, as, newKey, newKeyFull, call, runOp, footprint, clockRows, keepClockRows };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** One valid request per write operation, with the question the Coach sees, the real effect approval must have, and a later change that must stop approval. */
type Case = {
  operation: string; args: (f: Fixture) => Record<string, unknown>;
  summary: RegExp; note: (string | RegExp)[]; lines: (string | RegExp)[];
  effect: (f: Fixture) => Promise<void>;
  drift: (f: Fixture) => Promise<unknown>;
};

const student = (f: Fixture, id: Id<"students">) => f.t.run(ctx => ctx.db.get(id)) as Promise<Doc<"students">>;
const eventDoc = (f: Fixture, id: Id<"events">) => f.t.run(ctx => ctx.db.get(id)) as Promise<Doc<"events">>;
const payments = (f: Fixture, id: Id<"students">) => f.t.run(async ctx => (await ctx.db.query("ledgerEntries").withIndex("by_studentId_and_recordedAt", q => q.eq("studentId", id)).take(50)).filter(entry => entry.kind === "payment"));
const JOINS = "They are signed up for any future required events for the groups they are now in, and those events' fees are added.";
const EVENT_DAY = "“Synthetic Demo Night” on [A-Z][a-z]{2} \\d{1,2}, \\d{4}";
const DEC_1 = Date.UTC(2026, 11, 1, 18);

const CASES: Case[] = [
  {
    operation: "fundraisers.create", args: () => ({ name: "Synthetic Car Wash", studentBps: 5000, teamBps: 5000, requestKey: "car-wash-0001" }),
    summary: /^Can I add the “Synthetic Car Wash” fundraiser\? Students get 50% of what they raise as Fundraising credit, and the team keeps 50%\.$/, note: [], lines: [],
    effect: async f => expect(await f.t.run(ctx => ctx.db.query("fundraisers").withIndex("by_seasonId_and_nameKey", q => q.eq("seasonId", f.ids.season).eq("nameKey", "synthetic car wash")).unique())).toMatchObject({ studentBps: 5000, teamBps: 5000, state: "draft" }),
    drift: f => f.as("coach").mutation(createFundraiser, { name: "Synthetic Car Wash", teamBps: 5000, studentBps: 5000, idempotencyKey: "car-wash-by-hand" }),
  },
  {
    operation: "fundraisers.postTotals", args: f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 12_550 }, { studentId: f.ids.ben, grossCents: 4_000 }], reason: "Freezer Raffle sheet, week 1", requestKey: "raffle-week-0001" }),
    summary: /^Can I post “Freezer Raffle” totals for 2 students: \$99\.30 in Fundraising credit for students and \$66\.20 for the team\?$/,
    note: ["Credit pays open fees first: $25.00 goes to 1 student's fees right away.", "Reason: Freezer Raffle sheet, week 1"],
    lines: ["Ava Synthetic: raised $0.00 → $125.50, Fundraising credit $0.00 → $75.30; pays $25.00 of open fees", "Ben Synthetic: raised $0.00 → $40.00, Fundraising credit $0.00 → $24.00"],
    effect: async f => {
      const job = await f.t.run(ctx => ctx.db.query("fundraiserPostingJobs").withIndex("by_fundraiserId", q => q.eq("fundraiserId", f.ids.fundraiser)).first());
      expect(job).toMatchObject({ state: "running", originalActorId: f.ids.people.coach.app, assistantKeyName: "Laptop" });
      for (let i = 0; i < 4; i++) {
        const current = await f.t.run(ctx => ctx.db.get(job!._id));
        if (current?.state !== "running") break;
        await f.t.mutation(postingPage, { jobId: job!._id, cursor: current.cursor });
      }
      const totals = await f.t.run(ctx => ctx.db.query("fundraiserStudentTotals").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", f.ids.fundraiser)).take(10));
      expect(totals.map(row => [row.studentId, row.grossCents, row.travelCreditCents, row.teamCents])).toEqual(expect.arrayContaining([[f.ids.ava, 12_550, 7_530, 5_020], [f.ids.ben, 4_000, 2_400, 1_600]]));
      expect(await f.t.run(ctx => financialAccount(ctx, f.ids.ben))).toMatchObject({ fundraisingAvailableCents: 2_400 });
      expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.appliedCents).toBe(2_500);
      // The background posting keeps the key's name on the audit rows it writes later (F4).
      const posted = (await f.t.run(ctx => ctx.db.query("audit").take(500))).filter(row => row.action === "postAmount");
      expect(posted.length).toBe(2);
      expect(posted.every(row => row.assistantKeyName === "Laptop")).toBe(true);
    },
    drift: f => f.t.run(async ctx => { const fundraiser = await ctx.db.get(f.ids.fundraiser); await ctx.db.patch(f.ids.fundraiser, { revision: fundraiser!.revision + 1 }); }),
  },
  {
    operation: "fundraisers.postTeamAmounts", args: f => ({ fundraiserId: f.ids.fundraiser, lines: [{ label: "Entergy", amountCents: 101_000 }, { label: "Mentor", amountCents: 10_500, note: "Cash at the booth" }], reason: "Sponsor checks, week 1", requestKey: "team-money-0001" }),
    summary: /^Can I add \$1,115\.00 of team money to the “Freezer Raffle” fundraiser \(“Entergy” \$1,010\.00, “Mentor” \$105\.00\)\?$/,
    note: ["No student’s money will change.", "Reason: Sponsor checks, week 1"],
    lines: ["“Entergy”: $1,010.00", "“Mentor”: $105.00 (note: “Cash at the booth”)"],
    effect: async f => {
      const lines = await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").withIndex("by_fundraiserId", q => q.eq("fundraiserId", f.ids.fundraiser)).take(10));
      expect(lines.map(line => [line.label, line.amountCents]).sort()).toEqual([["Entergy", 101_000], ["Mentor", 10_500]]);
      expect(await f.t.run(ctx => ctx.db.get(f.ids.fundraiser))).toMatchObject({ teamOnlyCents: 111_500, revision: 1 });
      // No student's money changed.
      expect(await f.t.run(ctx => ctx.db.query("fundraiserStudentTotals").take(10))).toHaveLength(0);
      expect(await f.t.run(ctx => financialAccount(ctx, f.ids.ava))).toMatchObject({ knownRaisedCents: 0, fundraisingAvailableCents: 0 });
      expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.appliedCents).toBe(0);
    },
    drift: f => f.t.run(async ctx => { const fundraiser = await ctx.db.get(f.ids.fundraiser); await ctx.db.patch(f.ids.fundraiser, { revision: fundraiser!.revision + 1 }); }),
  },
  {
    operation: "fees.addCharge", args: f => ({ studentIds: [f.ids.ava, f.ids.ben], label: "Synthetic travel fee", amountCents: 7_500, dueAt: Date.UTC(2027, 0, 15, 18), requestKey: "travel-fee-0001" }),
    summary: /^Can I add a \$75\.00 “Synthetic travel fee” fee to 2 students, due Jan 15, 2027\?$/,
    note: ["Each student's available funds pay it at once in fee order, and Parents are notified. Total added: $150.00."], lines: ["Ava Synthetic: Balance due now $25.00", "Ben Synthetic: Balance due now $0.00"],
    effect: async f => {
      const charges = await f.t.run(ctx => ctx.db.query("charges").take(20));
      expect(charges.filter(charge => charge.label === "Synthetic travel fee").map(charge => [charge.studentId, charge.amountCents, charge.dueAt])).toEqual(expect.arrayContaining([[f.ids.ava, 7_500, Date.UTC(2027, 0, 15, 18)], [f.ids.ben, 7_500, Date.UTC(2027, 0, 15, 18)]]));
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { active: false })),
  },
  {
    operation: "fees.recordPayment", args: f => ({ studentId: f.ids.ava, amountCents: 2_000, method: "check", reference: "1042", receivedAt: DEC_1, note: "Synthetic check", requestKey: "check-1042-ava" }),
    summary: /^Can I record Ava Synthetic's \$20\.00 check payment \(check “1042”\), received Dec 1, 2026\?$/,
    note: ["Note: Synthetic check"], lines: ["Balance due $25.00 → $5.00", "It pays their fees in fee order."],
    effect: async f => {
      expect(await payments(f, f.ids.ava)).toMatchObject([{ amountCents: 2_000, method: "check", reference: "1042", recordedBy: f.ids.people.coach.app }]);
      expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.appliedCents).toBe(2_000);
    },
    drift: f => f.as("coach").mutation(createCharge, { studentId: f.ids.ava, label: "Synthetic extra fee", amountCents: 500, idempotencyKey: "synthetic-extra-fee" }),
  },
  {
    operation: "fees.recordPayments", args: f => ({ payments: [{ studentId: f.ids.ava, amountCents: 1_000, method: "check", reference: "2001", receivedAt: DEC_1, rowKey: "row-1" }, { studentId: f.ids.ben, amountCents: 500, method: "cash", reference: "", receivedAt: DEC_1, rowKey: "row-2" }], requestKey: "payments-0001" }),
    summary: /^Can I record 2 payments totaling \$15\.00\?$/,
    note: ["For 2 students. Each payment pays that student's fees in fee order, and Parents are notified."],
    lines: ["Ava Synthetic: $10.00 check (check “2001”), received Dec 1, 2026. Balance due $25.00 → $15.00", "Ben Synthetic: $5.00 cash, received Dec 1, 2026. Balance due $0.00 → $0.00"],
    effect: async f => {
      expect(await payments(f, f.ids.ava)).toMatchObject([{ amountCents: 1_000, method: "check", reference: "2001" }]);
      expect(await payments(f, f.ids.ben)).toMatchObject([{ amountCents: 500, method: "cash" }]);
    },
    drift: f => f.as("coach").mutation(createCharge, { studentId: f.ids.ava, label: "Synthetic extra fee", amountCents: 500, idempotencyKey: "synthetic-extra-fee" }),
  },
  {
    operation: "fees.correctCharge", args: f => ({ chargeId: f.ids.charge, kind: "cancellation", newAmountCents: 1_000, reason: "Shirt size changed to youth", requestKey: "shirt-fix-0001" }),
    summary: /^Can I lower Ava Synthetic's “Synthetic shirt fee” fee from \$25\.00 to \$10\.00\?$/,
    note: ["Reason: Shirt size changed to youth"], lines: ["Paid so far: $0.00", "Still owed on this fee afterwards: $10.00"],
    effect: async f => {
      const charge = await f.t.run(ctx => ctx.db.get(f.ids.charge));
      expect(charge && effectiveChargeCents(charge)).toBe(1_000);
      expect((await f.t.run(ctx => ctx.db.query("financialOperationJobs").take(5))).find(job => job.kind === "chargeCorrection")).toMatchObject({ assistantKeyName: "Laptop" });
    },
    drift: f => f.t.run(async ctx => { const charge = await ctx.db.get(f.ids.charge); await ctx.db.patch(f.ids.charge, { revision: (charge!.revision ?? 0) + 1 }); }),
  },
  {
    operation: "fees.setDueDate", args: f => ({ chargeId: f.ids.charge, dueAt: Date.UTC(2027, 1, 1, 18) }),
    summary: /^Can I change the due date of Ava Synthetic's “Synthetic shirt fee” fee from the fee type's due date, if any to Feb 1, 2027\?$/, note: [], lines: [],
    effect: async f => expect((await f.t.run(ctx => ctx.db.get(f.ids.charge)))?.dueAt).toBe(Date.UTC(2027, 1, 1, 18)),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.charge, { dueAt: Date.UTC(2027, 2, 1, 18) })),
  },
  {
    operation: "roster.update", args: f => ({ studentId: f.ids.ben, subteam: "Electrical", travelTeam: true, legalName: "Ben Synthetic" }),
    summary: /^Can I change 2 roster details for Ben Synthetic\?$/, note: [JOINS], lines: ["Subteam: Build → Electrical", "Travel Team: no → yes"],
    effect: async f => expect(await student(f, f.ids.ben)).toMatchObject({ subteam: "Electrical", travelTeam: true, profileRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { profileRevision: 3 })),
  },
  {
    operation: "roster.setGroups", args: f => ({ studentId: f.ids.ben, leadership: true, cad: false }),
    summary: /^Can I change Ben Synthetic's groups: add them to Leadership\?$/, note: [JOINS], lines: [],
    effect: async f => expect(await student(f, f.ids.ben)).toMatchObject({ leadership: true, profileRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { profileRevision: 2 })),
  },
  {
    operation: "first.verifyMany", args: f => ({ students: [{ studentId: f.ids.ava, expectedRevision: 0 }, { studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true }),
    summary: /^Can I mark FIRST registration verified for 2 students\? \(Team invitation accepted and Consent & Release complete in FIRST\.\)$/, note: [], lines: ["Ava Synthetic", "Ben Synthetic"],
    effect: async f => {
      const states = await f.t.run(ctx => ctx.db.query("firstRegistrationStates").take(5));
      expect(states.map(state => [state.studentId, state.status, state.verifiedBy])).toEqual(expect.arrayContaining([[f.ids.ava, "verified", f.ids.people.coach.app], [f.ids.ben, "verified", f.ids.people.coach.app]]));
    },
    drift: f => f.t.run(ctx => ctx.db.insert("firstRegistrationStates", { studentId: f.ids.ben, seasonId: f.ids.season, status: "awaitingVerification", revision: 1, teamAccepted: false, consentRelease: false })),
  },
  {
    operation: "events.checkOffRequirement", args: f => ({ eventId: f.ids.event, key: "school-form", studentIds: [f.ids.ava, f.ids.ben], complete: true }),
    summary: new RegExp(`^Can I mark “Bring the signed school form” done for 2 students on ${EVENT_DAY}\\?$`), note: [], lines: ["Ava Synthetic", "Ben Synthetic"],
    effect: async f => expect((await f.t.run(ctx => ctx.db.query("requirementCompletions").take(5))).map(row => row.studentId).sort()).toEqual([f.ids.ava, f.ids.ben].sort()),
    drift: f => f.t.run(ctx => ctx.db.insert("requirementCompletions", { eventId: f.ids.event, studentId: f.ids.ben, key: "school-form", completedBy: f.ids.people.coach.app, completedAt: 1 })),
  },
  {
    operation: "events.create", args: f => ({ name: "Synthetic Library Demo", type: "Outreach", startsAt: Date.now() + 20 * DAY, endsAt: Date.now() + 20 * DAY + 2 * 60 * 60 * 1000, location: "elsewhere", destination: "Synthetic Public Library", feeCents: 0, audience: "students", studentIds: [f.ids.ava], required: false, allowWithdrawal: true, permissionRequired: false, firstRequired: false, requestKey: "library-demo-01" }),
    summary: /^Can I create the Outreach event “Synthetic Library Demo” on .+\?$/,
    note: ["Optional signup for Ava Synthetic. No fee.", "Students and Parents it is for are told. It is not added to Team Calendar."],
    lines: ["Place: “Synthetic Public Library”", /^Ends: /, "Students may withdraw: yes", "Permission form: not required", "FIRST registration: not required", "Transportation: None"],
    effect: async f => {
      const created = await f.t.run(ctx => ctx.db.query("events").take(10));
      expect(created.find(event => event.name === "Synthetic Library Demo")).toMatchObject({ destination: "Synthetic Public Library", audienceKind: "students", createdBy: f.ids.people.coach.app });
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ava, { active: false })),
  },
  {
    operation: "events.updateDetails", args: f => ({ eventId: f.ids.event, name: "Synthetic Demo Evening", destination: "Synthetic Library" }),
    summary: new RegExp(`^Can I change the name of ${EVENT_DAY} from “Synthetic Demo Night” to “Synthetic Demo Evening”\\?$`), note: ["1 student and their Parents are told."], lines: [],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ name: "Synthetic Demo Evening", calendarRevision: 1 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { calendarRevision: 4 })),
  },
  {
    operation: "events.cancel", args: f => ({ eventId: f.ids.event }),
    summary: new RegExp(`^Can I cancel ${EVENT_DAY}\\? 1 student and their Parents will be told\\.$`), note: [], lines: [],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ cancelled: true }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { calendarRevision: 2 })),
  },
  {
    operation: "events.editStudents", args: f => ({ eventId: f.ids.event, add: [f.ids.ben] }),
    summary: new RegExp(`^Can I add Ben Synthetic on ${EVENT_DAY}\\?$`), note: ["Added students can now sign up, and they and their Parents are told."], lines: ["Add: Ben Synthetic"],
    effect: async f => expect((await f.t.run(ctx => ctx.db.query("eventAudienceStudents").withIndex("by_eventId", q => q.eq("eventId", f.ids.event)).take(10))).map(row => row.studentId)).toContain(f.ids.ben),
    drift: f => f.t.run(ctx => ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.ben, status: "pending", createdAt: 1, updatedAt: 1 })),
  },
  {
    operation: "events.updateShiftSettings", args: f => ({ eventId: f.ids.event, shiftsEnabled: true, maxShiftsPerStudent: 2 }),
    summary: new RegExp(`^Can I change the shift settings for ${EVENT_DAY}\\?$`), note: ["Students pick shifts: no → yes", "Most shifts per student: no limit → 2"], lines: [],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ shiftsEnabled: true, maxShiftsPerStudent: 2 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { calendarRevision: 7 })),
  },
  {
    operation: "events.updateSettings", args: f => ({ eventId: f.ids.event, capacity: 40 }),
    summary: new RegExp(`^Can I change capacity for ${EVENT_DAY} from no limit to 40\\?$`), note: [], lines: [],
    effect: async f => expect(await eventDoc(f, f.ids.event)).toMatchObject({ capacity: 40 }),
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.event, { capacity: 30 })),
  },
  {
    operation: "first.verify", args: f => ({ studentId: f.ids.ava, expectedRevision: 0, teamAccepted: true, consentRelease: true }),
    summary: /^Can I mark Ava Synthetic's FIRST registration verified\? \(Team invitation accepted and Consent & Release complete in FIRST\.\)$/, note: [], lines: [],
    effect: async f => expect((await f.t.run(ctx => ctx.db.query("firstRegistrationStates").take(5))).map(state => [state.studentId, state.status])).toEqual([[f.ids.ava, "verified"]]),
    drift: f => f.t.run(ctx => ctx.db.insert("firstRegistrationStates", { studentId: f.ids.ava, seasonId: f.ids.season, status: "awaitingVerification", revision: 1, teamAccepted: false, consentRelease: false })),
  },
];

const textOrPattern = (items: (string | RegExp)[]) => items.map(item => typeof item === "string" ? item : expect.stringMatching(item));

describe("assistant operations: every change", { timeout: SLOW_FIXTURE_MS }, () => {
  it("covers every write operation", () => {
    const writes = Object.entries(ASSISTANT_OPERATIONS).filter(([, op]) => op.access === "write").map(([name]) => name);
    // These writes have their own full tables (the question, a preview that changes nothing, approval, Approve in the assistant,
    // changed records, write access), so they are not repeated in CASES. Every other write must be in CASES or named here.
    // Every test in this file is held against the open VenomTime session's rows (afterEach); a file named here checks its own.
    const coveredInTheirOwnFiles = [
      "events.createSeries", "events.changeSeries", "events.cancelSeries", "events.changeSeriesEnd", // assistantSeriesOps.test.ts
      "timeclock.createEvent", // assistantTimeclockOps.test.ts, and the changed-records check below
      "attendance.setRequired", // assistantTimeclockOps.test.ts
      "attendance.setMeetingGroups", // assistantTimeclockOps.test.ts
      "attendance.setRequiredChoice", // assistantRequiredChoice.test.ts
    ];
    const covered = new Set([...CASES.map(c => c.operation), ...coveredInTheirOwnFiles, "announcements.create", "announcements.update", "fundraisers.removeTeamAmount"]);
    expect(writes.filter(name => !covered.has(name))).toEqual([]);
  });

  it("timeclock.createEvent: refuses approval when the season changed after the request", async () => {
    const f = await fixture();
    const pending = await f.runOp(await f.newKey({ attendance: "write" }, "all"), "timeclock.createEvent", { title: "Synthetic build", durationMinutes: 120, requestKey: "season-change-0001" });
    expect(pending.body.status).toBe("pending");
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.season, { status: "archived" });
      await ctx.db.insert("seasons", { name: "Synthetic next", year: 2027, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: f.ids.people.coach.app });
    });
    expect(await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: one question from the records, and a preview changes nothing", async (_name, c) => {
    const f = await fixture();
    const clock = await f.clockRows();
    // There is something to protect: the open session and both students' clock-ins.
    expect([clock.sessions.length, clock.intervals.length, clock.locks.length]).toEqual([1, 2, 2]);
    const token = await f.newKey(ALL_WRITE, "sensitive");
    const before = await f.footprint();
    const response = await f.runOp(token, c.operation, c.args(f), true);
    expect(response.body.error ?? null).toBeNull();
    expect(response.body.status).toBe("preview");
    expect(response.body.preview).toMatch(c.summary);
    expect(response.body.previewNote).toEqual(textOrPattern(c.note));
    expect(response.body.previewLines).toEqual(textOrPattern(c.lines));
    expect(await f.footprint()).toEqual(before);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: waits for the Coach, then one approval makes the real change", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const pending = await f.runOp(token, c.operation, c.args(f));
    expect(pending.body.error ?? null).toBeNull();
    expect(pending.body.status).toBe("pending");
    expect(await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).toEqual({ status: "approved", failureMessage: null });
    await c.effect(f);
    // The app's own audit rows for the change name the key; the request bookkeeping rows don't count.
    const marked = await f.t.run(ctx => ctx.db.query("audit").order("desc").take(300));
    const changes = marked.filter(row => row.assistantKeyName === "Laptop" && row.actorId === f.ids.people.coach.app && row.entity !== "assistantKeys" && row.entity !== "assistantRequests");
    expect(changes.length).toBeGreaterThan(0);
    // Approved by the Coach in Venom Status.
    expect(changes.every(row => row.assistantApproval === "coach")).toBe(true);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: under Approve in the assistant, runs right away, with no request to approve", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "assistant");
    const response = await f.runOp(token, c.operation, c.args(f));
    expect(response.body.error ?? null).toBeNull();
    expect(response.body).toMatchObject({ status: "done", operation: c.operation, summary: expect.stringMatching(/made right away.*approved in the assistant/) });
    expect(response.body).not.toHaveProperty("requestId");
    await c.effect(f);
    // Nothing waits for the Coach, and every audit row the change wrote names the key and says it was approved in the assistant.
    expect(await f.t.run(ctx => ctx.db.query("assistantRequests").withIndex("by_status_and_expiresAt", q => q.eq("status", "pending")).take(5))).toEqual([]);
    const marked = await f.t.run(ctx => ctx.db.query("audit").order("desc").take(300));
    const changes = marked.filter(row => row.assistantKeyName === "Laptop" && row.actorId === f.ids.people.coach.app && row.entity !== "assistantKeys" && row.entity !== "assistantRequests");
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every(row => row.assistantApproval === "assistant")).toBe(true);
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
    // Coach-facing: never the app's "Reload" step, always what to do next.
    expect(result.failureMessage).not.toMatch(/\breload\b/i);
    const after = await f.footprint();
    expect({ ...after, audit: before.audit }).toEqual(before);
  });

  it.each(CASES.map(c => [c.operation, c] as const))("%s: needs write access to its own area", async (_name, c) => {
    const f = await fixture();
    const category = ASSISTANT_OPERATIONS[c.operation as keyof typeof ASSISTANT_OPERATIONS].category as AssistantCategory;
    const token = await f.newKey({ ...ALL_WRITE, [category]: "read" }, "all");
    const response = await f.runOp(token, c.operation, c.args(f));
    expect(response.status).toBe(403);
    expect(response.body.error?.message).toMatch(/doesn't have write access/);
  });
});

/** Requests the app would refuse, or that would change nothing: refused to the assistant at once, never sent to the Coach. */
const REFUSALS: [string, (f: Fixture) => Record<string, unknown>, number, RegExp][] = [
  ["fundraisers.create", () => ({ name: "freezer raffle", studentBps: 6000, teamBps: 4000, requestKey: "duplicate-0001" }), 422, /A fundraiser with this name already exists in this season\./],
  ["fundraisers.postTotals", f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.gone, grossCents: 100 }], reason: "Synthetic sheet totals", requestKey: "gone-0001" }), 422, /Gone Synthetic: Choose an active student in the current season\./],
  ["fundraisers.postTotals", f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 0 }], reason: "Synthetic sheet totals", requestKey: "zero-0001" }), 422, /Nothing to post: these totals already match/],
  ["fees.addCharge", f => ({ studentIds: [f.ids.ben], label: "Synthetic event fee", amountCents: 1_000, eventId: f.ids.event, requestKey: "event-fee-0001" }), 422, /Add an event fee only for a student who is signed up for the event\./],
  ["fees.recordPayment", f => ({ studentId: f.ids.ava, amountCents: 1_000, method: "check", reference: "", receivedAt: DEC_1, requestKey: "no-check-0001" }), 422, /Enter the check number\./],
  ["fees.recordPayment", f => ({ studentId: f.ids.ben, amountCents: 150_000, method: "cash", reference: "", receivedAt: DEC_1, requestKey: "big-cash-0001" }), 422, /Ben Synthetic \$1,500\.00 over Balance due.*confirmLargeOverpayment/],
  ["fees.recordPayments", f => ({ payments: [{ studentId: f.ids.ben, amountCents: 500, method: "cash", reference: "", receivedAt: DEC_1, rowKey: "a" }, { studentId: f.ids.gone, amountCents: 500, method: "cash", reference: "", receivedAt: DEC_1, rowKey: "b" }], requestKey: "batch-bad-0001" }), 422, /Gone Synthetic \(b\): This student isn't in the current season/],
  ["fees.correctCharge", f => ({ chargeId: f.ids.charge, kind: "adjustment", newAmountCents: 2_500, reason: "Synthetic no-op change", requestKey: "same-0001" }), 422, /Nothing to change: the fee is already \$25\.00\./],
  ["fees.setDueDate", f => ({ chargeId: f.ids.charge, dueAt: null }), 422, /Nothing to change/],
  ["roster.update", f => ({ studentId: f.ids.ben, preferredName: "Benny" }), 422, /Changing a name, Room type or active status needs a reason/],
  ["roster.update", f => ({ studentId: f.ids.ben, subteam: "Build", travelTeam: false }), 422, /Nothing to change: Ben Synthetic's roster details already match\./],
  ["roster.setGroups", f => ({ studentId: f.ids.ben, leadership: false }), 422, /Nothing to change/],
  ["first.verifyMany", f => ({ students: [{ studentId: f.ids.ava, expectedRevision: 3 }], teamAccepted: true, consentRelease: true }), 409, /Ava Synthetic: FIRST registration changed since you opened it/],
  ["events.create", f => ({ name: "Synthetic Backwards", type: "Team", startsAt: Date.now() + 2 * DAY, endsAt: Date.now() + DAY, location: "onsite", feeCents: 0, audience: "students", studentIds: [f.ids.ava], required: false, allowWithdrawal: true, permissionRequired: false, firstRequired: false, requestKey: "backwards-01" }), 422, /it needs a name, an end after the start/],
  ["events.editStudents", f => ({ eventId: f.ids.everyone, add: [f.ids.ben] }), 422, /You can only change students on an event set to Specific students\./],
  ["events.checkOffRequirement", f => ({ eventId: f.ids.event, key: "pay", studentIds: [f.ids.ava], complete: true }), 422, /Ava Synthetic: This requirement can't be updated here/],
  ["events.checkOffRequirement", f => ({ eventId: f.ids.event, key: "school-form", studentIds: [f.ids.ava], complete: false }), 422, /Nothing to change: “Bring the signed school form” is already not done/],
  ["events.updateShiftSettings", f => ({ eventId: f.ids.event, shiftsEnabled: false }), 422, /Nothing to change/],
  ["events.updateDetails", f => ({ eventId: f.ids.event, name: "Synthetic Demo Night" }), 422, /Nothing to change/],
  ["events.updateSettings", f => ({ eventId: f.ids.event, allowWithdrawal: true }), 422, /Nothing to change/],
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

  it("answers an unexpected failure as a server error, not as the app refusing", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.ben, status: "confirmed", createdAt: 0, updatedAt: 0 });
      await ctx.db.patch(f.ids.event, { enrollmentState: "running" });
    });
    const token = await f.newKey({ fees: "write" }, "all");
    // Signups still updating: the app throws a plain error, which isn't a refusal message for the assistant.
    const response = await f.runOp(token, "fees.addCharge", { studentIds: [f.ids.ben], label: "Synthetic event fee", amountCents: 1_000, eventId: f.ids.event, requestKey: "enrolling-0001" });
    expect(response.status).toBe(500);
    expect(response.body.error?.code).toBe("server_error");
  });

  it("treats a Balance due that is still updating as $0, so a large payment still needs confirming", async () => {
    const f = await fixture();
    await f.t.run(async ctx => { const account = await financialAccount(ctx, f.ids.ben); await ctx.db.patch(account!._id, { state: "posting" }); });
    const token = await f.newKey({ fees: "write" }, "all");
    const response = await f.runOp(token, "fees.recordPayment", { studentId: f.ids.ben, amountCents: 150_000, method: "cash", reference: "", receivedAt: DEC_1, requestKey: "updating-0001" });
    expect(response.status).toBe(422);
    expect(response.body.error?.message).toMatch(/\$1,500\.00 over Balance due/);
  });

  it("splits a list that is too long with a plain message", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const rows = Array.from({ length: ASSISTANT_LIMITS.fundraiserRows + 1 }, () => ({ studentId: f.ids.ava, grossCents: 1 }));
    const response = await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows, reason: "Synthetic sheet totals", requestKey: "too-many-0001" });
    expect(response.status).toBe(400);
    expect(response.body.error?.message).toMatch(/one request takes at most 100\. Split it into smaller requests/);
  });

  it("compares event deadlines exactly: seconds apart is a change, the same time is not", async () => {
    const f = await fixture();
    const event = await eventDoc(f, f.ids.event);
    const closes = event.startsAt - 2 * DAY;
    await f.t.run(ctx => ctx.db.patch(f.ids.event, { signupClosesAt: closes }));
    const token = await f.newKey({ events: "write" }, "all");
    expect((await f.runOp(token, "events.updateSettings", { eventId: f.ids.event, signupClosesAt: closes }, true)).status).toBe(422);
    const moved = await f.runOp(token, "events.updateSettings", { eventId: f.ids.event, signupClosesAt: closes + 30_000 }, true);
    expect(moved.body).toMatchObject({ status: "preview" });
    expect(moved.body.preview).toMatch(/^Can I change signup deadline for “Synthetic Demo Night”/);
  });
});

describe("assistant operations: one card per change, and the first answer for a repeated request", { timeout: SLOW_FIXTURE_MS }, () => {
  it("refuses the same change sent again while it waits", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "all");
    const args = { eventId: f.ids.event, shiftsEnabled: true };
    expect((await f.runOp(token, "events.updateShiftSettings", args)).body.status).toBe("pending");
    const again = await f.runOp(token, "events.updateShiftSettings", args);
    expect(again.status).toBe(409);
    expect(again.body.error?.message).toMatch(/already waiting for the Coach's approval/);
    expect(await f.t.run(async ctx => (await ctx.db.query("assistantRequests").take(10)).length)).toBe(1);
  });

  it.each<[string, (f: Fixture) => Record<string, unknown>]>([
    ["fees.correctCharge", f => ({ chargeId: f.ids.charge, kind: "cancellation", newAmountCents: 1_000, reason: "Shirt size changed to youth", requestKey: "shirt-fix-0001" })],
    ["fundraisers.postTotals", f => ({ fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ben, grossCents: 4_000 }], reason: "Freezer Raffle sheet, week 1", requestKey: "raffle-week-0001" })],
    ["fundraisers.postTeamAmounts", f => CASES.find(c => c.operation === "fundraisers.postTeamAmounts")!.args(f)],
    ["events.create", f => CASES.find(c => c.operation === "events.create")!.args(f)],
    ["fees.recordPayments", f => CASES.find(c => c.operation === "fees.recordPayments")!.args(f)],
  ])("%s with the same requestKey returns the first answer after approval and changes nothing twice", async (operation, build) => {
    const f = await fixture();
    // Built once: events.create's times come from the clock.
    const built = build(f);
    const args = () => built;
    const token = await f.newKey(ALL_WRITE, "all");
    const pending = await f.runOp(token, operation, args());
    // Sent again while waiting: the same card comes back.
    expect((await f.runOp(token, operation, args())).body).toMatchObject({ status: "pending", requestId: pending.body.requestId });
    expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    // What a second change would add (a background posting from the first may still be finishing, so totals can move).
    const made = () => f.t.run(async ctx => ({
      requests: (await ctx.db.query("assistantRequests").take(50)).length, postings: (await ctx.db.query("fundraiserPostingJobs").take(50)).length,
      jobs: (await ctx.db.query("financialOperationJobs").take(50)).length, events: (await ctx.db.query("events").take(50)).length,
      charges: (await ctx.db.query("charges").take(50)).length, payments: (await ctx.db.query("ledgerEntries").take(200)).filter(entry => entry.kind === "payment").length,
    }));
    const before = await made();
    const again = await f.runOp(token, operation, args());
    expect(again.body).toMatchObject({ status: "done", repeat: true, summary: "This was already done earlier; nothing new was changed." });
    const stored = await f.t.run(ctx => ctx.db.get(pending.body.requestId as Id<"assistantRequests">));
    expect(again.body.result).toEqual(JSON.parse(stored!.resultJson!));
    expect((await f.runOp(token, operation, args())).body.repeat).toBe(true);
    expect(await made()).toEqual(before);
    const reused = await f.runOp(token, operation, { ...args(), ...(operation === "fees.correctCharge" ? { newAmountCents: 900 } : { reason: "A different synthetic reason" }) });
    if (operation === "fees.correctCharge" || operation === "fundraisers.postTotals" || operation === "fundraisers.postTeamAmounts") {
      expect(reused.status).toBe(400);
      expect(reused.body.error?.message).toMatch(/requestKey was already used for a different change/);
    }
  });

  it("says 'more' or 'less' only for fundraiser totals that were posted before", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const ask = async (grossCents: number) => (await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents }], reason: "Freezer Raffle sheet, week 1", requestKey: `raffle-${grossCents}` }, true)).body.preview;
    expect(await ask(12_550)).toBe("Can I post “Freezer Raffle” Ava Synthetic's total: $75.30 in Fundraising credit for students and $50.20 for the team?");
    const pending = await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 12_550 }], reason: "Freezer Raffle sheet, week 1", requestKey: "raffle-first-0001" });
    expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    const job = await f.t.run(ctx => ctx.db.query("fundraiserPostingJobs").withIndex("by_fundraiserId", q => q.eq("fundraiserId", f.ids.fundraiser)).first());
    for (let i = 0; i < 4; i++) {
      const current = await f.t.run(ctx => ctx.db.get(job!._id));
      if (current?.state !== "running") break;
      await f.t.mutation(postingPage, { jobId: job!._id, cursor: current.cursor });
    }
    expect(await ask(15_000)).toBe("Can I post “Freezer Raffle” Ava Synthetic's total: $14.70 more in Fundraising credit for students and $9.80 more for the team?");
    expect(await ask(12_000)).toBe("Can I post “Freezer Raffle” Ava Synthetic's total: $3.30 less in Fundraising credit for students and $2.20 less for the team?");
  });

  it("says how much new Fundraising credit pays toward open fees", async () => {
    const f = await fixture();
    await f.as("coach").mutation(createCharge, { studentId: f.ids.ben, label: "Synthetic small fee", amountCents: 500, idempotencyKey: "synthetic-small-fee" });
    const token = await f.newKey(ALL_WRITE, "all");
    const preview = (await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 4_000 }, { studentId: f.ids.ben, grossCents: 4_000 }], reason: "Freezer Raffle sheet, week 1", requestKey: "raffle-fees-0001" }, true)).body;
    expect(preview.previewNote).toEqual(["Credit pays open fees first: $29.00 goes to 2 students' fees right away.", "Reason: Freezer Raffle sheet, week 1"]);
    expect(preview.previewLines).toEqual(["Ava Synthetic: raised $0.00 → $40.00, Fundraising credit $0.00 → $24.00; pays $24.00 of open fees", "Ben Synthetic: raised $0.00 → $40.00, Fundraising credit $0.00 → $24.00; pays $5.00 of open fees"]);
  });

  it("keeps the app's retry keys apart for different assistant keys", async () => {
    const f = await fixture();
    const args = { studentIds: [f.ids.ben], label: "Synthetic club fee", amountCents: 1_000, requestKey: "club-fee-0001" };
    for (const token of [await f.newKey({ fees: "write" }, "all"), await f.newKey({ fees: "write" }, "all")]) {
      const pending = await f.runOp(token, "fees.addCharge", args);
      expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    }
    expect((await f.t.run(ctx => ctx.db.query("charges").take(20))).filter(charge => charge.label === "Synthetic club fee")).toHaveLength(2);
  });
});

describe("assistant operations: confirmation, the server switch and Recent activity", { timeout: SLOW_FIXTURE_MS }, () => {
  it.each<[string, (f: Fixture) => Record<string, unknown>, "pending" | "done"]>([
    ["roster.update", f => ({ studentId: f.ids.ben, travelTeam: true }), "pending"],
    ["roster.setGroups", f => ({ studentId: f.ids.ben, leadership: true }), "pending"],
    ["events.updateDetails", f => ({ eventId: f.ids.event, name: "Synthetic Demo Evening" }), "pending"],
    ["events.cancel", f => ({ eventId: f.ids.event }), "pending"],
    ["events.create", CASES.find(c => c.operation === "events.create")!.args, "pending"],
    ["events.editStudents", f => ({ eventId: f.ids.event, add: [f.ids.ben] }), "pending"],
    ["events.updateShiftSettings", f => ({ eventId: f.ids.event, shiftsEnabled: true }), "done"],
    ["first.verifyMany", f => ({ students: [{ studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true }), "done"],
  ])("under Confirm sensitive changes only, %s is %s", async (operation, args, expected) => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "sensitive");
    expect((await f.runOp(token, operation, args(f))).body.status).toBe(expected);
    const listed = (await f.call(token, "GET", "/operations")).body.operations as { name: string; approval: string; sensitive: boolean }[];
    expect(listed.find(op => op.name === operation)).toMatchObject({ approval: expected === "pending" ? "required" : "notRequired", sensitive: expected === "pending" });
  });

  it("sends the same money change to the Coach under Confirm every change, and runs it at once under Approve in the assistant", async () => {
    const f = await fixture();
    const args = { studentIds: [f.ids.ava], label: "Synthetic travel fee", amountCents: 7_500, requestKey: "same-money-0001" };
    const strict = await f.newKey(ALL_WRITE, "all");
    expect((await f.runOp(strict, "fees.addCharge", args)).body.status).toBe("pending");
    const key = await f.newKeyFull(ALL_WRITE, "assistant");
    expect((await f.call(key.token, "GET", "/whoami")).body.confirmationMode).toBe("assistant");
    const listed = (await f.call(key.token, "GET", "/operations")).body.operations as { name: string; approval: string }[];
    expect(listed.filter(op => op.name.startsWith("fees.") && !["fees.charges", "fees.owedSummary", "fees.whoOwes"].includes(op.name)).every(op => op.approval === "notRequired")).toBe(true);
    const preview = await f.runOp(key.token, "fees.addCharge", { ...args, requestKey: "same-money-0002" }, true);
    expect(preview.body).toMatchObject({ status: "preview", needsApproval: false });
    const made = await f.runOp(key.token, "fees.addCharge", { ...args, requestKey: "same-money-0002" });
    expect(made.body.status).toBe("done");
    // The same requestKey again returns the first answer and never charges twice.
    const again = await f.runOp(key.token, "fees.addCharge", { ...args, requestKey: "same-money-0002" });
    expect(again.body).toMatchObject({ status: "done", repeat: true });
    const charges = await f.t.run(ctx => ctx.db.query("charges").take(50));
    expect(charges.filter(charge => charge.label === "Synthetic travel fee")).toHaveLength(1);
  });

  it.each<[string, (f: Fixture, keyId: Id<"assistantKeys">) => Promise<unknown>, string, number, string]>([
    ["a key with only See access to Fees and payments", async () => undefined, "fees", 403, "forbidden"],
    ["a paused key", (f, keyId) => f.t.run(ctx => ctx.db.patch(keyId, { pausedAt: Date.now() })), "all", 403, "paused"],
    ["a key whose Coach was demoted", (f, keyId) => f.t.run(async ctx => { const key = await ctx.db.get(keyId); await ctx.db.patch(key!.coachId, { role: "mentor" }); }), "all", 401, "unauthorized"],
  ])("under Approve in the assistant, %s is still refused", async (_label, change, area, status, code) => {
    const f = await fixture();
    const key = await f.newKeyFull(area === "fees" ? { fees: "read" } : ALL_WRITE, "assistant");
    await change(f, key.keyId);
    const before = await f.footprint();
    const response = await f.runOp(key.token, "fees.addCharge", { studentIds: [f.ids.ava], label: "Synthetic fee", amountCents: 1_000, requestKey: "refused-0001" });
    expect(response.status).toBe(status);
    expect(response.body.error?.code).toBe(code);
    expect(await f.footprint()).toEqual(before);
  });

  it("never lets any key change an area that is see-only, even under Approve in the assistant", async () => {
    const f = await fixture();
    await expect(f.as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), health: "write" }, confirmationMode: "assistant", expiry: "30d" })).rejects.toThrow(/seen at most/);
    await expect(f.as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), rooms: "write" }, confirmationMode: "assistant", expiry: "30d" })).rejects.toThrow(/seen at most/);
  });

  it("reads a key saved with the retired No confirmation choice as Confirm every change", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ first: "write" }, "sensitive");
    await f.t.run(ctx => ctx.db.patch(key.keyId, { confirmationMode: "none" }));
    expect((await f.call(key.token, "GET", "/whoami")).body.confirmationMode).toBe("all");
    expect((await f.runOp(key.token, "first.verifyMany", { students: [{ studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true })).body.status).toBe("pending");
  });

  it("refuses every key, new keys and approvals while the server switch is off", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ first: "write" }, "all");
    const pending = await f.runOp(key.token, "first.verifyMany", { students: [{ studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true });
    vi.stubEnv("ASSISTANT_KEYS_ENABLED", "");
    for (const response of [await f.call(key.token, "GET", "/whoami"), await f.runOp(key.token, "roster.list", {})]) {
      expect(response.status).toBe(503);
      expect(response.body.error?.message).toMatch(/turned off/);
    }
    expect(await f.as("coach").query(featureState, {})).toEqual({ enabled: false });
    await expect(f.newKeyFull({ roster: "read" })).rejects.toThrow(/turned off/);
    const decision = await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> });
    expect(decision).toMatchObject({ status: "failed", failureMessage: expect.stringMatching(/turned off/) });
    expect(await f.t.run(ctx => ctx.db.query("firstRegistrationStates").take(1))).toHaveLength(0);
  });

  it("lets any Coach revoke any key, tells the owner and denies its waiting requests", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ first: "write" }, "all");
    const pending = await f.runOp(key.token, "first.verifyMany", { students: [{ studentId: f.ids.ben, expectedRevision: 0 }], teamAccepted: true, consentRelease: true });
    await f.as("coach2").mutation(revokeKey, { keyId: key.keyId });
    expect((await f.call(key.token, "GET", "/whoami")).status).toBe(401);
    const notices = await f.t.run(ctx => ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", f.ids.people.coach.app)).take(10));
    expect(notices.some(notice => notice.title === "Assistant key revoked")).toBe(true);
    const audits = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(10));
    expect(audits.find(row => row.action === "revokeAssistantKey")).toMatchObject({ actorId: f.ids.people.coach2.app });
    const activity = await f.as("coach").query(keyActivity, { keyId: key.keyId, now: Date.now() });
    expect(activity).toMatchObject([{ status: "denied", failureMessage: expect.stringMatching(/key was revoked/) }]);
    expect((await f.t.run(ctx => ctx.db.get(pending.body.requestId as Id<"assistantRequests">)))?.status).toBe("denied");
  });

  it("shows each key's decided requests and the changes it made right away, with the question", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ events: "write", first: "write" }, "sensitive");
    const done = await f.runOp(key.token, "events.updateShiftSettings", { eventId: f.ids.event, shiftsEnabled: true });
    expect(done.body.status).toBe("done");
    const waiting = await f.runOp(key.token, "events.cancel", { eventId: f.ids.event });
    await f.as("coach").mutation(deny, { requestId: waiting.body.requestId as Id<"assistantRequests"> });
    const activity = await f.as("coach").query(keyActivity, { keyId: key.keyId, now: Date.now() });
    expect(activity.map(item => item.status).sort()).toEqual(["denied", "done"]);
    expect(activity.find(item => item.status === "done")?.preview).toMatch(/^Can I change the shift settings for “Synthetic Demo Night”/);
  });
});

/**
 * What the repeating-meeting, signup, Past events and VenomTime reads need to have something to send: a series, a typed answer
 * with contacts in it, a shift, a past event and an open VenomTime session.
 */
async function addLookUpRows(f: Fixture) {
  const startDate = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
  await f.as("coach").mutation(api.eventSeries.create, {
    name: "Synthetic look-up series", type: "Team", destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false,
    audienceKind: "students", audienceStudentIds: [f.ids.ava], rule: { startDate, weekdays: [new Date(`${startDate}T12:00:00Z`).getUTCDay()], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 60, untilDate: new Date(Date.now() + 21 * DAY).toISOString().slice(0, 10) },
  });
  const rows = await f.t.run(async ctx => {
    const coach = f.ids.people.coach.app;
    const question = await ctx.db.insert("eventQuestions", { eventId: f.ids.event, order: 0, kind: "shortText", prompt: "Anything we should know?", required: false });
    await ctx.db.insert("eventQuestionAnswers", { eventId: f.ids.event, studentId: f.ids.ava, questionId: question, value: "Call 555-0100 or 555-0199, or write ava.synthetic@example.invalid or pat.parent@example.invalid", answeredBy: coach, updatedAt: 1 });
    await ctx.db.patch(f.ids.event, { shiftsEnabled: true });
    const shift = await ctx.db.insert("eventShifts", { eventId: f.ids.event, label: "Synthetic morning shift", startsAt: Date.now() + 10 * DAY, endsAt: Date.now() + 10 * DAY + 60 * 60 * 1000 });
    await ctx.db.insert("shiftSignups", { eventId: f.ids.event, shiftId: shift, studentId: f.ids.ava, createdAt: 1 });
    const past = await ctx.db.insert("events", { seasonId: f.ids.season, name: "Synthetic past night", type: "Team", startsAt: Date.now() - 10 * DAY, endsAt: Date.now() - 10 * DAY + 60 * 60 * 1000, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: true });
    await ctx.db.insert("participants", { eventId: past, studentId: f.ids.ava, status: "confirmed", createdAt: 0, updatedAt: 0 });
    const start = Date.now() - 60 * 60 * 1000, end = Date.now() + 60 * 60 * 1000;
    const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "calendar", sourceKey: "synthetic-look-up", title: "Synthetic build session", allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    const session = await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: f.ids.season, state: "open", scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: coach, needsReview: false });
    await ctx.db.insert("timeclockIntervals", { sessionId: session, studentId: f.ids.ava, inAt: start, openedBy: coach, openCommandKey: "synthetic-look-up-in", scheduleRevision: 1 });
    return { past, session };
  });
  await f.keepClockRows();
  return rows;
}
type LookUpRows = Awaited<ReturnType<typeof addLookUpRows>>;
/** Text each of these look-ups must hold, so its check for private text is never made on an empty answer. */
const SHOWS: Record<string, string> = {
  "events.series": "Synthetic look-up series", "events.signupAnswers": "[hidden]", "events.shiftSignups": "Synthetic morning shift", "events.pastList": "Synthetic past night", "events.pastGet": "Ava Synthetic",
  "timeclock.today": "Synthetic build session", "timeclock.clockedIn": "Ava Synthetic", "timeclock.events": "Synthetic build session", "timeclock.event": "Ava Synthetic",
};

describe("assistant operations: what reads send (owner decision, December 2, 2026)", { timeout: SLOW_FIXTURE_MS }, () => {
  const READS: [string, (f: Fixture, rows: LookUpRows) => Record<string, unknown>][] = [
    ["roster.list", () => ({})], ["roster.get", f => ({ studentId: f.ids.ava })], ["first.list", () => ({})], ["events.list", () => ({})], ["events.get", f => ({ eventId: f.ids.event })],
    ["events.readinessList", () => ({})], ["events.readiness", f => ({ eventId: f.ids.event })], ["attendance.month", f => ({ studentId: f.ids.ava, year: 2026, month: 12 })],
    ["permissions.status", f => ({ studentId: f.ids.ava })], ["fees.charges", f => ({ studentId: f.ids.ava })], ["fees.owedSummary", f => ({ studentId: f.ids.ava })],
    ["funds.balance", f => ({ studentId: f.ids.ava })], ["health.status", f => ({ studentId: f.ids.ava })], ["announcements.list", () => ({})],
    ["fundraisers.list", () => ({})], ["fundraisers.get", f => ({ fundraiserId: f.ids.fundraiser })],
    ["fees.whoOwes", () => ({})], ["permissions.missing", () => ({})], ["health.incomplete", () => ({})], ["requests.list", () => ({})], ["fundraisers.teamLines", f => ({ fundraiserId: f.ids.fundraiser })],
    // Volunteering has its own fixtures and checks in assistantVolunteerOps.test.ts; here only that no contact or health text leaks.
    ["volunteering.openSpots", () => ({})], ["volunteering.signups", () => ({ search: "demo" })], ["volunteering.family", () => ({ search: "Pat" })],
    ["events.series", () => ({})], ["events.signupAnswers", f => ({ eventId: f.ids.event })], ["events.shiftSignups", f => ({ eventId: f.ids.event })],
    ["events.pastList", () => ({})], ["events.pastGet", (_f, rows) => ({ eventId: rows.past })],
    ["timeclock.today", () => ({})], ["timeclock.clockedIn", () => ({})], ["timeclock.events", () => ({})], ["timeclock.event", (_f, rows) => ({ sessionId: rows.session })], ["attendance.requiredChoice", f => ({ eventId: f.ids.event })],
  ];

  it("covers every read operation", () => {
    const reads = Object.entries(ASSISTANT_OPERATIONS).filter(([, op]) => op.access === "read").map(([name]) => name);
    expect(reads.filter(name => !READS.some(([read]) => read === name) && name !== "rooms.workspace")).toEqual([]);
  });

  it.each(READS)("%s never sends phone numbers, emails, addresses or health details", async (operation, args) => {
    const f = await fixture();
    const rows = await addLookUpRows(f);
    const token = await f.newKey(ALL_WRITE, "all");
    const response = await f.runOp(token, operation, args(f, rows));
    expect(response.status).toBe(200);
    const text = JSON.stringify(response.body.result);
    for (const value of PRIVATE) expect(text).not.toContain(value);
    if (SHOWS[operation]) expect(text).toContain(SHOWS[operation]);
  });

  it("events.readinessList says whether some events were left out", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    const result = (await f.runOp(token, "events.readinessList", {})).body.result as { items: unknown[]; moreNotListed: boolean };
    expect(Array.isArray(result.items)).toBe(true);
    expect(result.moreNotListed).toBe(false);
  });

  it("sends a student's record with names and the parent's name only", async () => {
    const f = await fixture();
    const token = await f.newKey({ roster: "read" }, "all");
    const record = (await f.runOp(token, "roster.get", { studentId: f.ids.ava })).body.result as Record<string, unknown>;
    expect(record).toMatchObject({ legalName: "Ava Synthetic", subteam: "Build", parents: [{ name: "Synthetic parent", linked: true }] });
    for (const field of ["email", "guardianPhone", "guardianEmail", "emergencyPhone", "allergies", "medications", "balance"]) expect(record).not.toHaveProperty(field);
    expect((await f.runOp(await f.newKey({ health: "read" }, "all"), "health.status", { studentId: f.ids.ava })).body.result).toEqual({ status: "incomplete" });
  });

  it("sends a parent whose stored name is their email as \"Parent\", never the email", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.ids.people.parent.app, { name: "pat.parent@example.invalid" }));
    const token = await f.newKey({ roster: "read" }, "all");
    const record = (await f.runOp(token, "roster.get", { studentId: f.ids.ava })).body.result as { parents: { name: string; linked: boolean }[] };
    expect(record.parents).toEqual([{ name: "Parent", linked: true }]);
    expect(JSON.stringify(record)).not.toContain("pat.parent@example.invalid");
  });

  it("sends an event creator whose stored name is empty or their email as their role, and a real creator name as it is", async () => {
    const f = await fixture();
    // A Parent with Mentor access who signed in by email code has their email saved as their name.
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.people.parent.app, { name: "pat.parent@example.invalid", parentStaffAccess: "mentor" });
      await ctx.db.patch(f.ids.event, { createdBy: f.ids.people.parent.app });
      await ctx.db.patch(f.ids.everyone, { createdBy: f.ids.people.coach.app });
    });
    const token = await f.newKey({ events: "read" }, "all");
    const creators = async () => {
      const response = await f.runOp(token, "events.list", {});
      expect(JSON.stringify(response.body.result)).not.toContain("pat.parent@example.invalid");
      const items = (response.body.result as { items: { eventId: string; createdBy: { name: string; role: string } | null }[] }).items;
      return [f.ids.event, f.ids.everyone].map(id => items.find(item => item.eventId === id)!.createdBy);
    };
    expect(await creators()).toEqual([{ name: "Mentor", role: "Mentor" }, { name: "Synthetic coach", role: "Coach" }]);
    // A Coach with no name saved is shown by role too.
    await f.t.run(ctx => ctx.db.patch(f.ids.people.coach.app, { name: "  " }));
    expect(await creators()).toEqual([{ name: "Mentor", role: "Mentor" }, { name: "Coach", role: "Coach" }]);
  });

  it("events.list says when there are more events than it lists", async () => {
    const f = await fixture(), token = await f.newKey({ events: "read" }, "all");
    const list = async () => (await f.runOp(token, "events.list", {})).body.result as { more: boolean; items: unknown[] };
    const first = await list();
    expect(first.more).toBe(false);
    const add = (count: number) => f.t.run(async ctx => {
      const { _id, _creationTime, ...event } = (await ctx.db.get(f.ids.event))!;
      for (let i = 0; i < count; i++) await ctx.db.insert("events", event);
    });
    await add(ASSISTANT_EVENT_LIST - first.items.length);
    expect(await list()).toMatchObject({ more: false, items: { length: ASSISTANT_EVENT_LIST } });
    await add(1);
    expect(await list()).toMatchObject({ more: true, items: { length: ASSISTANT_EVENT_LIST } });
  });

  it("records a read only after it passed its checks, with short arguments", async () => {
    const f = await fixture();
    const token = await f.newKey({ roster: "read" }, "all");
    expect((await f.runOp(token, "fees.charges", { studentId: f.ids.ava })).status).toBe(403);
    expect((await f.runOp(token, "roster.list", { everything: true })).status).toBe(400);
    expect((await f.runOp(token, "roster.get", { studentId: f.ids.ava })).status).toBe(200);
    const reads = (await f.t.run(ctx => ctx.db.query("audit").take(100))).filter(row => row.action === "assistantRead");
    expect(reads).toHaveLength(1);
    expect(JSON.parse(reads[0].afterJson!)).toEqual({ operation: "roster.get", args: { studentId: f.ids.ava } });
  });
});

describe("assistant operations: limits", { timeout: 120_000 }, () => {
  it("posts the most fundraiser totals one request allows, then counts large previews toward the hourly limit", async () => {
    const f = await fixture(ASSISTANT_LIMITS.fundraiserRows - 2);
    const token = await f.newKey({ funds: "write" }, "all");
    const rows = [f.ids.ava, f.ids.ben, ...f.ids.extra].map((studentId, index) => ({ studentId, grossCents: 100 + index }));
    const args = { fundraiserId: f.ids.fundraiser, rows, reason: "Synthetic full sheet", requestKey: "full-sheet-0001" };
    const pending = await f.runOp(token, "fundraisers.postTotals", args);
    expect(pending.body.status).toBe("pending");
    expect((pending.body.previewLines as string[]).length).toBe(ASSISTANT_LIMITS.fundraiserRows);
    expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    // A 100-row preview costs 5 of the 20 preview tokens, so the fourth goes through and the fifth waits.
    const fresh = await f.newKey({ funds: "write" }, "all");
    for (let i = 0; i < 4; i++) expect((await f.runOp(fresh, "fundraisers.postTotals", { ...args, requestKey: `preview-${i}-0001` }, true)).status).not.toBe(429);
    expect((await f.runOp(fresh, "fundraisers.postTotals", { ...args, requestKey: "preview-5-0001" }, true)).status).toBe(429);
  });

  it.each<[string, (f: Fixture) => Record<string, unknown>]>([
    ["fees.addCharge", f => ({ studentIds: [f.ids.ava, f.ids.ben, ...f.ids.extra].slice(0, ASSISTANT_LIMITS.feeStudents), label: "Synthetic full fee", amountCents: 1_000, requestKey: "full-fee-0001" })],
    ["fees.recordPayments", f => ({ payments: [f.ids.ava, f.ids.ben, ...f.ids.extra].slice(0, ASSISTANT_LIMITS.paymentRows).map((studentId, index) => ({ studentId, amountCents: 100, method: "cash", reference: "", receivedAt: DEC_1, rowKey: `row-${index}` })), requestKey: "full-batch-0001" })],
  ])("%s at its most students fits in one approval", async (operation, args) => {
    const f = await fixture(ASSISTANT_LIMITS.feeStudents - 2);
    const token = await f.newKey({ fees: "write" }, "all");
    const pending = await f.runOp(token, operation, args(f));
    expect(pending.body.status).toBe("pending");
    expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
  });
});

describe("assistant operations: round 3 review fixes", { timeout: SLOW_FIXTURE_MS }, () => {
  it("sends only that a permission form correction was requested, never the Coach's note", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.event, { permissionRequired: true });
      await ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId: f.ids.ava, eventId: f.ids.event, state: "correction", revision: 1, updatedAt: 1, updatedBy: f.ids.people.coach.app, reason: "Synthetic correction: update the allergy and emergency contact" });
    });
    const response = await f.runOp(await f.newKey({ permissions: "read" }, "all"), "permissions.status", { studentId: f.ids.ava });
    expect(response.status).toBe(200);
    const text = JSON.stringify(response.body.result);
    expect(text).not.toContain("Synthetic correction");
    expect(text).not.toContain("\"reason\"");
    const coverage = (response.body.result as { coverage: { eventId: string; correctionRequested: boolean }[] }).coverage;
    for (const row of coverage.filter(row => row.eventId === f.ids.event)) expect(row.correctionRequested).toBe(true);
  });

  it("answers a list longer than the operation allows with the plain split message, before counting it", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "write" }, "all");
    const response = await f.runOp(token, "fees.addCharge", { studentIds: Array.from({ length: 250 }, () => f.ids.ben), label: "Synthetic fee", amountCents: 100, requestKey: "too-many-0002" });
    expect(response.status).toBe(400);
    expect(response.body.error?.message).toMatch(/250 items; one request takes at most 50\. Split it into smaller requests/);
    // Not counted: a normal request still goes through.
    expect((await f.runOp(token, "fees.addCharge", { studentIds: [f.ids.ben], label: "Synthetic fee", amountCents: 100, requestKey: "after-split-01" })).body.status).toBe("pending");
  });

  it("says when an added student left through a withdrawal and needs Put back, and that families hear about canceled fees", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.event, { signupMode: "assigned", mandatory: true });
      const participantId = await ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.ben, status: "withdrawn", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("withdrawalRequests", { eventId: f.ids.event, studentId: f.ids.ben, participantId, status: "approved", requestedBy: f.ids.people.coach.app, requestedAt: 1, decidedBy: f.ids.people.coach.app, decidedAt: 1, decision: "full", returnCents: 0, retainedCents: 0, cancelUnpaidMain: false, idempotencyKey: "synthetic-ben-withdrawal" });
    });
    const response = await f.runOp(await f.newKey({ events: "write" }, "all"), "events.editStudents", { eventId: f.ids.event, add: [f.ids.ben] }, true);
    expect(response.body.error ?? null).toBeNull();
    expect(response.body.previewNote).toEqual(["Ben Synthetic left this event through a withdrawal, so they are listed again but not signed up; Put back on event signs them up."]);
    expect(response.body.previewLines).toEqual(["Add: Ben Synthetic (listed only; needs Put back on event)"]);
  });

  it("doesn't offer a Mentors-only event, which needs Mentor invitations the assistant can't send", async () => {
    const f = await fixture();
    const args = { ...CASES.find(c => c.operation === "events.create")!.args(f), audience: "mentorsOnly", studentIds: undefined };
    delete (args as Record<string, unknown>).studentIds;
    const response = await f.runOp(await f.newKey({ events: "write" }, "all"), "events.create", args, true);
    expect(response.status).toBe(400);
    expect(response.body.error?.message).toMatch(/args\.audience must be one of: everyone, subteams, students/);
  });

  it("returns the denial when a denied request is sent again with the same requestKey", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "write" }, "all");
    const args = { studentIds: [f.ids.ben], label: "Synthetic club fee", amountCents: 1_000, requestKey: "denied-fee-0001" };
    const pending = await f.runOp(token, "fees.addCharge", args);
    await f.as("coach").mutation(deny, { requestId: pending.body.requestId as Id<"assistantRequests"> });
    const again = await f.runOp(token, "fees.addCharge", args);
    expect(again.status).toBe(422);
    expect(again.body.error?.message).toMatch(/denied/);
    expect(await f.t.run(async ctx => (await ctx.db.query("assistantRequests").take(10)).length)).toBe(1);
  });
});

describe("assistant operations: Coach-facing failure text", () => {
  it.each([
    ["This fundraiser changed or is still posting amounts. Reload, then review the amounts again.", "This fundraiser changed or is still posting amounts. Wait a moment, then ask the assistant to send it again."],
    ["Money records or signups are still updating. Wait a moment, then review the correction again.", "Money records or signups are still updating. Wait a moment, then ask the assistant to send it again."],
    ["Enter the check number.", "Enter the check number."],
  ])("%s", (message, expected) => {
    expect(coachFacingFailure(message)).toBe(expected);
  });
});

describe("assistant operations: typed text in a question", () => {
  it.each([
    ["direction override", "Demo \u202Ethgin\u202C night", "Demo thgin night"],
    ["direction marks and isolates", "\u200FDemo\u200E \u2066night\u2067\u2068\u2069\u061C", "Demo night"],
    ["zero-width characters", "De\u200Bmo\u200C ni\u2060ght\uFEFF", "Demo night"],
    ["a joiner between letters", "De\u200Dmo", "Demo"],
    ["accented letters", "Zo\u00EB N\u00FA\u00F1ez, Zoe\u0308", "Zo\u00EB N\u00FA\u00F1ez, Zoe\u0308"],
    ["joined emoji", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F469}\u{1F3FD}\u200D\u{1F527} \u{1F3F3}\uFE0F\u200D\u{1F308}", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F469}\u{1F3FD}\u200D\u{1F527} \u{1F3F3}\uFE0F\u200D\u{1F308}"],
  ])("%s", (_name, typed, shown) => {
    expect(oneLine(typed)).toBe(shown);
    expect(quoted(typed)).toBe(`\u201C${shown}\u201D`);
  });

  it("events.create: a typed place or transportation can't pass for the app's own words or another line", { timeout: SLOW_FIXTURE_MS }, async () => {
    const f = await fixture();
    const args = { ...CASES.find(c => c.operation === "events.create")!.args(f), destination: "On site (DSHS STEM Center)", travel: "Bus\nPermission form: not required" };
    const { body } = await f.runOp(await f.newKey({ events: "write" }, "all"), "events.create", args, true);
    expect(body.previewLines).toEqual(expect.arrayContaining(["Place: “On site (DSHS STEM Center)”", "Transportation: “Bus Permission form: not required”"]));
  });
});

describe("assistant operations: never-allowed changes", { timeout: SLOW_FIXTURE_MS }, () => {
  it.each(["fees.recordPayout", "fees.transferToTeam", "fees.editPayment", "fundraisers.close", "fundraisers.changeSplit", "permissions.recordPaperForm", "permissions.review", "events.delete", "roster.changeEmail", "roster.linkParent", "roster.setRole", "health.update", "zeffy.settings", "calendar.settings", "season.transition", "timeclock.clockIn", "timeclock.clockOut", "timeclock.clockGroup", "timeclock.clockOutAll", "timeclock.transfer", "timeclock.extend", "timeclock.endEvent", "timeclock.openEvent", "attendance.correct", "events.saveQuestion", "events.setShifts"])("never offers %s", async operation => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    expect((await f.runOp(token, operation, {})).status).toBe(404);
    const listed = await f.call(token, "GET", "/operations");
    expect((listed.body.operations as { name: string }[]).map(op => op.name)).not.toContain(operation);
  });
});

describe("fundraisers.postTeamAmounts", () => {
  const ask = (f: Fixture, token: string, extra: Record<string, unknown> = {}, requestKey = "team-dup-0001") => f.runOp(token, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label: "Entergy", amountCents: 101_000 }], reason: "Sponsor check, week 1", requestKey, ...extra });
  const approveFirst = async (f: Fixture, pending: { body: Record<string, unknown> }) => expect((await f.as("coach").mutation(approve, { requestId: pending.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");

  it("refuses a line already on the fundraiser unless allowDuplicate is true", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    await approveFirst(f, await ask(f, token, {}, "team-first-0001"));
    const repeat = await ask(f, token, {}, "team-second-0001");
    expect(repeat.status).toBe(422);
    expect(repeat.body.error?.message).toMatch(/“Entergy” for \$1,010\.00 is already on “Freezer Raffle”/);
    expect((await ask(f, token, { lines: [{ label: "A", amountCents: 100 }, { label: "a", amountCents: 100 }] }, "team-twice-0001")).status).toBe(422);
    const allowed = await ask(f, token, { allowDuplicate: true }, "team-third-0001");
    expect(allowed.body.status).toBe("pending");
    // The Coach sees which line repeats one already on the fundraiser.
    const shown = await f.runOp(token, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label: "Entergy", amountCents: 101_000 }, { label: "New sponsor", amountCents: 500 }], allowDuplicate: true, reason: "Sponsor check, week 1", requestKey: "team-show-0001" }, true);
    expect(shown.body.previewLines).toEqual(["“Entergy”: $1,010.00 (the same name and amount is already on this fundraiser)", "“New sponsor”: $5.00"]);
    await approveFirst(f, allowed);
    // The line records which assistant key added it.
    expect((await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(10))).every(line => line.viaAssistantKeyName === "Laptop")).toBe(true);
    expect(await f.t.run(ctx => ctx.db.get(f.ids.fundraiser))).toMatchObject({ teamOnlyCents: 202_000 });
  });

  it("refuses a fundraiser from another season", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    await f.t.run(async ctx => { const old = await ctx.db.insert("seasons", { name: "Old", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: f.ids.people.coach.app }); await ctx.db.patch(f.ids.fundraiser, { seasonId: old }); });
    for (const [operation, args] of [["fundraisers.postTeamAmounts", { lines: [{ label: "Entergy", amountCents: 100 }], reason: "Sponsor check, week 1", requestKey: "old-season-0001" }], ["fundraisers.postTotals", { rows: [{ studentId: f.ids.ava, grossCents: 100 }], reason: "Synthetic sheet totals", requestKey: "old-season-0002" }]] as const) {
      const response = await f.runOp(token, operation, { fundraiserId: f.ids.fundraiser, ...args });
      expect(response.status).toBe(422);
      expect(response.body.error?.message).toMatch(/isn't in the current season/);
    }
  });

  it("is refused on a closed fundraiser with a plain next step, before anything is stored", async () => {
    const f = await fixture();
    const token = await f.newKey(ALL_WRITE, "all");
    await f.t.run(ctx => ctx.db.patch(f.ids.fundraiser, { state: "closed" }));
    const before = await f.footprint();
    const response = await ask(f, token);
    expect(response.status).toBe(422);
    expect(response.body.error?.message).toMatch(/This fundraiser is closed, so team money can't change/);
    expect(await f.footprint()).toEqual(before);
  });
});

// ---------- Duet's streamlining requests (owner decisions, December 8, 2026) ----------

const addTeamAmounts = makeFunctionReference<"mutation", { fundraiserId: Id<"fundraisers">; expectedRevision: number; lines: { label: string; amountCents: number }[]; reason?: string; idempotencyKey: string }, Id<"fundraiserTeamLines">[]>("fundraisers:addTeamAmounts");
const editAnnouncement = makeFunctionReference<"mutation", { id: Id<"teamAnnouncements">; title?: string; body: string }, null>("announcements:update");
const recordPayment = makeFunctionReference<"mutation", Record<string, unknown>, unknown>("paymentAdministration:recordPayment");
type Listed = { items: Record<string, unknown>[]; nextCursor: string | null };
const listed = (response: { body: Record<string, unknown> }) => response.body.result as Listed;
const names = (response: { body: Record<string, unknown> }) => listed(response).items.map(item => item.name);

describe("assistant operations: name search", { timeout: SLOW_FIXTURE_MS }, () => {
  it.each<[string, string[]]>([
    ["ava", ["Ava Synthetic"]], ["AVA", ["Ava Synthetic"]], ["  synth  ", ["Ava Synthetic", "Ben Synthetic"]], ["ava synth", ["Ava Synthetic"]], ["synth ben", ["Ben Synthetic"]],
    ["nobody", []], ["gone", []],
  ])("roster.list search %j finds %j (active students only, any capitalization)", async (search, expected) => {
    const f = await fixture();
    const token = await f.newKey({ roster: "read" }, "all");
    const found = await f.runOp(token, "roster.list", { search });
    expect(found.status).toBe(200);
    expect(names(found)).toEqual(expected);
    expect(listed(found).nextCursor).toBeNull();
  });

  it("shows the same fields as the plain list, pages a search with a cursor, and never sends private details", async () => {
    const f = await fixture();
    const token = await f.newKey({ roster: "read" }, "all");
    const plain = listed(await f.runOp(token, "roster.list", {})).items.find(item => item.name === "Ava Synthetic")!;
    const first = await f.runOp(token, "roster.list", { search: "synthetic", limit: 1 });
    expect(listed(first).items).toEqual([plain]);
    expect(listed(first).nextCursor).toEqual(expect.any(String));
    const second = await f.runOp(token, "roster.list", { search: "synthetic", limit: 1, cursor: listed(first).nextCursor });
    expect(names(second)).toEqual(["Ben Synthetic"]);
    expect(listed(second).nextCursor).toBeNull();
    for (const value of PRIVATE) expect(JSON.stringify([first.body, second.body])).not.toContain(value);
    // A cursor that isn't from this list is refused plainly.
    expect((await f.runOp(token, "roster.list", { search: "synthetic", cursor: "x" })).status).toBe(400);
  });

  it.each<[string, string[]]>([["freezer", ["Freezer Raffle"]], ["RAFFLE", ["Freezer Raffle"]], ["freezer raff", ["Freezer Raffle"]], ["car wash", []]])("fundraisers.list search %j finds %j", async (search, expected) => {
    const f = await fixture();
    const token = await f.newKey({ funds: "read" }, "all");
    const found = await f.runOp(token, "fundraisers.list", { search });
    expect(names(found)).toEqual(expected);
    expect(listed(found).nextCursor).toBeNull();
  });
});

describe("assistant operations: team-wide lists", { timeout: SLOW_FIXTURE_MS }, () => {
  it("fees.whoOwes lists what the app's Balance due summary says, with the oldest due date, a page at a time", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "read" }, "all");
    const dueAt = Date.UTC(2026, 11, 10, 0, 0);
    await f.t.run(ctx => ctx.db.patch(f.ids.charge, { dueAt }));
    await f.as("coach").mutation(createCharge, { studentId: f.ids.ben, label: "Synthetic club fee", amountCents: 1_000, idempotencyKey: "synthetic-club-fee" });
    const all = listed(await f.runOp(token, "fees.whoOwes", {}));
    expect(all.items).toEqual([
      { studentId: f.ids.ava, name: "Ava Synthetic", owedCents: 2_500, oldestDueAt: dueAt, oldestDueAtLocal: "Wed, Dec 9, 2026, 6:00 PM CST" },
      { studentId: f.ids.ben, name: "Ben Synthetic", owedCents: 1_000, oldestDueAt: null },
    ]);
    for (const item of all.items) {
      const summary = (await f.runOp(token, "fees.owedSummary", { studentId: item.studentId })).body.result as { owedCents: number; soonestDueAt: number | null };
      expect([summary.owedCents, summary.soonestDueAt]).toEqual([item.owedCents, item.oldestDueAt]);
    }
    const first = await f.runOp(token, "fees.whoOwes", { limit: 1 });
    expect(names(first)).toEqual(["Ava Synthetic"]);
    expect(names(await f.runOp(token, "fees.whoOwes", { limit: 1, cursor: listed(first).nextCursor }))).toEqual(["Ben Synthetic"]);
    // Paying it in full takes the student off the list.
    await f.as("coach").mutation(recordPayment, { studentId: f.ids.ben, amountCents: 1_000, method: "cash", reference: "", occurredAt: Date.now(), note: "", idempotencyKey: "synthetic-pay-ben" });
    expect(names(await f.runOp(token, "fees.whoOwes", {}))).toEqual(["Ava Synthetic"]);
  });

  it("permissions.missing lists confirmed signups with no complete form, with the status only", async () => {
    const f = await fixture(1);
    const token = await f.newKey({ permissions: "read" }, "all");
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.event, { permissionRequired: true });
      await ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.ben, status: "confirmed", createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("participants", { eventId: f.ids.event, studentId: f.ids.extra[0], status: "waitlist", createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId: f.ids.ben, eventId: f.ids.event, state: "pending", revision: 1, updatedAt: 0, updatedBy: f.ids.people.coach.app });
    });
    const expected = [
      { studentId: f.ids.ava, name: "Ava Synthetic", eventId: f.ids.event, eventName: "Synthetic Demo Night", status: "notSigned" },
      { studentId: f.ids.ben, name: "Ben Synthetic", eventId: f.ids.event, eventName: "Synthetic Demo Night", status: "inReview" },
    ];
    for (const args of [{ eventId: f.ids.event }, {}]) {
      const response = await f.runOp(token, "permissions.missing", args);
      expect(response.status).toBe(200);
      expect(listed(response).items).toMatchObject(expected);
      // Only these fields (and the event's start with its readable form): never health, contacts or notes.
      expect(Object.keys(listed(response).items[0]).sort()).toEqual(["eventId", "eventName", "eventStartsAt", "eventStartsAtLocal", "name", "status", "studentId"]);
      for (const value of PRIVATE) expect(JSON.stringify(response.body)).not.toContain(value);
    }
    expect(((await f.runOp(token, "permissions.missing", {})).body.result as { events: { name: string }[] }).events.map(event => event.name)).toEqual(["Synthetic Demo Night"]);
    const first = await f.runOp(token, "permissions.missing", { limit: 1 });
    expect(names(first)).toEqual(["Ava Synthetic"]);
    expect(names(await f.runOp(token, "permissions.missing", { limit: 1, cursor: listed(first).nextCursor }))).toEqual(["Ben Synthetic"]);
    // An event that needs no form has no one missing it.
    await f.t.run(ctx => ctx.db.patch(f.ids.event, { permissionRequired: false }));
    expect(await f.runOp(token, "permissions.missing", { eventId: f.ids.event })).toMatchObject({ body: { result: { items: [], note: expect.stringMatching(/doesn't need a permission form/) } } });
  });

  it("health.incomplete names students whose health information is not complete, and nothing else", async () => {
    const f = await fixture();
    const token = await f.newKey({ health: "read" }, "all");
    expect(listed(await f.runOp(token, "health.incomplete", {})).items).toEqual([{ studentId: f.ids.ava, name: "Ava Synthetic", status: "incomplete" }, { studentId: f.ids.ben, name: "Ben Synthetic", status: "incomplete" }]);
    // A confirmed health form takes the student off the list, as health.status says.
    await f.t.run(ctx => ctx.db.patch(f.ids.ben, { consentProfileV2CompletedAt: 2, consentProfileV2ConfirmedBy: f.ids.people.parent.app, consentProfileV2: { grade: "11", dateOfBirth: "2010-01-01", guardian: { name: "Synthetic Guardian", relationship: "Parent", phone: "555-0100", email: "guardian@example.invalid" }, emergency: { name: "Synthetic Contact", relationship: "Family", phone: "555-0199" }, allergies: { state: "none", entries: [] }, prescriptions: { state: "none", entries: [] }, insurance: { state: "unavailable", provider: null, policy: null }, physician: { state: "unavailable", name: null, phone: null } } }));
    const response = await f.runOp(token, "health.incomplete", {});
    expect(names(response)).toEqual(["Ava Synthetic"]);
    expect((await f.runOp(token, "health.status", { studentId: f.ids.ben })).body.result).toEqual({ status: "complete" });
    for (const value of PRIVATE) expect(JSON.stringify(response.body)).not.toContain(value);
  });

  it.each(["fees.whoOwes", "permissions.missing", "health.incomplete"])("%s needs its own area's access", async operation => {
    const f = await fixture();
    const token = await f.newKey({ roster: "read", announcements: "read" }, "all");
    const refused = await f.runOp(token, operation, {});
    expect(refused.status).toBe(403);
    expect(refused.body.error?.message).toMatch(/doesn't have read access to/);
    expect((await f.call(token, "GET", "/operations")).body.operations).not.toContainEqual(expect.objectContaining({ name: operation }));
  });
});

describe("assistant operations: this connection's own requests", { timeout: SLOW_FIXTURE_MS }, () => {
  const feeArgs = (f: Fixture, requestKey: string) => ({ studentIds: [f.ids.ben], label: "Synthetic club fee", amountCents: 1_000, requestKey });

  it("lists only this key's requests, waiting ones by default, newest first, with the fields check_request returns", async () => {
    const f = await fixture();
    const [a, b, none] = [await f.newKey({ fees: "write", events: "write" }, "all"), await f.newKey({ fees: "write" }, "all"), await f.newKey({}, "all")];
    const first = (await f.runOp(a, "fees.addCharge", feeArgs(f, "list-a-0001"))).body.requestId as string;
    const second = (await f.runOp(a, "events.updateShiftSettings", { eventId: f.ids.event, shiftsEnabled: true })).body.requestId as string;
    const others = (await f.runOp(b, "fees.addCharge", feeArgs(f, "list-b-0001"))).body.requestId as string;
    const waiting = listed(await f.runOp(a, "requests.list", {}));
    expect(waiting.items.map(item => item.requestId)).toEqual([second, first]);
    expect(JSON.stringify(waiting)).not.toContain(others);
    expect(listed(await f.runOp(a, "requests.list", { limit: 1 })).items.map(item => item.requestId)).toEqual([second]);
    // The same fields check_request returns, plus its one-sentence summary.
    const checked = (await f.call(a, "GET", `/requests/${first}`)).body;
    const item = waiting.items.find(row => row.requestId === first)!;
    for (const [field, value] of Object.entries(checked)) expect(item[field]).toEqual(value);
    expect(item).toMatchObject({ status: "pending", summary: "Still waiting for the Coach to approve it in Venom Status.", createdAtLocal: expect.stringMatching(/ (CST|CDT)$/) });
    // A key with no areas at all can still list its own (empty) requests, and never sees another key's.
    expect(listed(await f.runOp(none, "requests.list", {})).items).toEqual([]);
    expect((await f.call(none, "GET", "/operations")).body.operations).toContainEqual(expect.objectContaining({ name: "requests.list", access: "read" }));
    expect((await f.call(none, "GET", `/requests/${first}`)).status).toBe(404);
    // Another status shows what happened to each.
    await f.as("coach").mutation(deny, { requestId: first as Id<"assistantRequests"> });
    expect(listed(await f.runOp(a, "requests.list", { status: "denied" })).items.map(row => row.requestId)).toEqual([first]);
    expect(listed(await f.runOp(a, "requests.list", {})).items.map(row => row.requestId)).toEqual([second]);
    // A waiting request past its time reads as expired.
    await f.t.run(ctx => ctx.db.patch(second as Id<"assistantRequests">, { expiresAt: Date.now() - 1000 }));
    expect(listed(await f.runOp(a, "requests.list", {})).items).toEqual([]);
    expect(listed(await f.runOp(a, "requests.list", { status: "expired" })).items).toMatchObject([{ requestId: second, status: "expired" }]);
  });

  it("lists changes made right away under Approve in the assistant as done", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "assistant");
    expect((await f.runOp(token, "events.updateShiftSettings", { eventId: f.ids.event, shiftsEnabled: true })).body.status).toBe("done");
    expect(listed(await f.runOp(token, "requests.list", { status: "done" })).items).toMatchObject([{ operation: "events.updateShiftSettings", status: "done", summary: "The change was made right away." }]);
    expect(listed(await f.runOp(token, "requests.list", {})).items).toEqual([]);
  });
});

describe("assistant operations: readable times", () => {
  // One fixed moment on each side of both daylight-saving changes (2026: March 8 and November 1), in Central time.
  it.each<[number, string]>([
    [Date.UTC(2026, 11, 10, 0, 0), "Wed, Dec 9, 2026, 6:00 PM CST"],
    [Date.UTC(2026, 6, 4, 19, 30), "Sat, Jul 4, 2026, 2:30 PM CDT"],
    [Date.UTC(2026, 2, 8, 7, 59), "Sun, Mar 8, 2026, 1:59 AM CST"],
    [Date.UTC(2026, 2, 8, 8, 0), "Sun, Mar 8, 2026, 3:00 AM CDT"],
    [Date.UTC(2026, 10, 1, 6, 59), "Sun, Nov 1, 2026, 1:59 AM CDT"],
    [Date.UTC(2026, 10, 1, 7, 0), "Sun, Nov 1, 2026, 1:00 AM CST"],
  ])("%d reads %s", (ms, text) => {
    expect(chicagoLocal(ms)).toBe(text);
  });

  it("adds a Local string beside each time, keeps the number, and leaves other numbers and text alone", () => {
    const at = Date.UTC(2026, 11, 10, 0, 0);
    expect(withLocalTimes({ dueAt: at, startsAt: at, scheduledStart: at, showUntil: at, feeCents: at, capacity: 12, name: "dueAt", updatedAt: 5, soonestDueAt: null, items: [{ inAt: at }] })).toEqual({
      dueAt: at, dueAtLocal: "Wed, Dec 9, 2026, 6:00 PM CST", startsAt: at, startsAtLocal: "Wed, Dec 9, 2026, 6:00 PM CST", scheduledStart: at, scheduledStartLocal: "Wed, Dec 9, 2026, 6:00 PM CST",
      showUntil: at, showUntilLocal: "Wed, Dec 9, 2026, 6:00 PM CST", feeCents: at, capacity: 12, name: "dueAt", updatedAt: 5, soonestDueAt: null, items: [{ inAt: at, inAtLocal: "Wed, Dec 9, 2026, 6:00 PM CST" }],
    });
  });

  it("comes back with every read, in one place", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "read" }, "all");
    await f.t.run(ctx => ctx.db.patch(f.ids.event, { startsAt: Date.UTC(2026, 11, 10, 0, 0), endsAt: Date.UTC(2026, 6, 4, 19, 30), signupClosesAt: Date.UTC(2026, 2, 8, 8, 0) }));
    const event = ((await f.runOp(token, "events.get", { eventId: f.ids.event })).body.result as { event: Record<string, unknown> }).event;
    expect(event).toMatchObject({
      startsAt: Date.UTC(2026, 11, 10, 0, 0), startsAtLocal: "Wed, Dec 9, 2026, 6:00 PM CST", endsAt: Date.UTC(2026, 6, 4, 19, 30), endsAtLocal: "Sat, Jul 4, 2026, 2:30 PM CDT",
      signupClosesAt: Date.UTC(2026, 2, 8, 8, 0), signupClosesAtLocal: "Sun, Mar 8, 2026, 3:00 AM CDT",
    });
    expect(event).not.toHaveProperty("capacityLocal");
  });
});

describe("assistant operations: fundraisers.get hideZero", { timeout: SLOW_FIXTURE_MS }, () => {
  it("leaves out students with $0 raised and keeps the totals", async () => {
    const f = await fixture();
    const token = await f.newKey({ funds: "write" }, "assistant");
    const posted = await f.runOp(token, "fundraisers.postTotals", { fundraiserId: f.ids.fundraiser, rows: [{ studentId: f.ids.ava, grossCents: 12_550 }], reason: "Freezer Raffle sheet, week 1", requestKey: "hide-zero-0001" });
    expect(posted.body.status).toBe("done");
    const job = await f.t.run(ctx => ctx.db.query("fundraiserPostingJobs").withIndex("by_fundraiserId", q => q.eq("fundraiserId", f.ids.fundraiser)).first());
    for (let i = 0; i < 4; i++) {
      const current = await f.t.run(ctx => ctx.db.get(job!._id));
      if (current?.state !== "running") break;
      await f.t.mutation(postingPage, { jobId: job!._id, cursor: current.cursor });
    }
    type Got = { totals: unknown; students: { items: { name: string; grossCents: number }[] } };
    const everyone = (await f.runOp(token, "fundraisers.get", { fundraiserId: f.ids.fundraiser })).body.result as Got;
    const raised = (await f.runOp(token, "fundraisers.get", { fundraiserId: f.ids.fundraiser, hideZero: true })).body.result as Got;
    expect(everyone.students.items.map(item => item.name)).toEqual(["Ava Synthetic", "Ben Synthetic"]);
    expect(raised.students.items).toMatchObject([{ name: "Ava Synthetic", grossCents: 12_550 }]);
    expect(raised.totals).toEqual(everyone.totals);
    expect(((await f.runOp(token, "fundraisers.get", { fundraiserId: f.ids.fundraiser, hideZero: false })).body.result as Got).students.items).toHaveLength(2);
  });
});

describe("assistant operations: team money this connection added", { timeout: SLOW_FIXTURE_MS }, () => {
  /** Adds one line through this key (waiting for the Coach's approval where the mode needs it) and returns its id. */
  const addOwn = async (f: Fixture, token: string, label: string, requestKey: string) => {
    const asked = await f.runOp(token, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label, amountCents: 5_000 }], reason: "Sponsor check, week 2", requestKey });
    if (asked.body.status === "pending") expect((await f.as("coach").mutation(approve, { requestId: asked.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    return (await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(20))).find(line => line.label === label)!._id;
  };
  const teamCents = async (f: Fixture) => (await f.t.run(ctx => ctx.db.get(f.ids.fundraiser)))?.teamOnlyCents ?? 0;
  const removalAudit = async (f: Fixture) => (await f.t.run(ctx => ctx.db.query("audit").take(100))).find(row => row.action === "removeTeamMoney");
  const personLine = async (f: Fixture, key: string) => (await f.as("coach").mutation(addTeamAmounts, { fundraiserId: f.ids.fundraiser, expectedRevision: (await f.t.run(ctx => ctx.db.get(f.ids.fundraiser)))!.revision, lines: [{ label: "By a person", amountCents: 700 }], idempotencyKey: key }))[0];
  /** A line from before lines recorded their connection: it has the connection's name but no id. */
  const olderLine = (f: Fixture, key: string) => f.t.run(async ctx => {
    await ctx.db.patch(f.ids.fundraiser, { teamOnlyCents: ((await ctx.db.get(f.ids.fundraiser))!.teamOnlyCents ?? 0) + 300 });
    return await ctx.db.insert("fundraiserTeamLines", { fundraiserId: f.ids.fundraiser, seasonId: f.ids.season, label: "Before key ids", amountCents: 300, reason: "Added: Before key ids", recordedBy: f.ids.people.coach.app, recordedAt: 1, idempotencyKey: key, viaAssistantKeyName: "Laptop" });
  });

  it.each<[AssistantConfirmationMode, "pending" | "done", "coach" | "auto" | "assistant"]>([["all", "pending", "coach"], ["sensitive", "done", "auto"], ["assistant", "done", "assistant"]])(
    "under %s, removing a line this connection added is %s, and the history keeps it", async (mode, status, approval) => {
      const f = await fixture();
      const key = await f.newKeyFull({ funds: "write" }, mode);
      const lineId = await addOwn(f, key.token, "Mistaken sponsor", "own-line-0001");
      expect(await teamCents(f)).toBe(5_000);
      const listedOps = (await f.call(key.token, "GET", "/operations")).body.operations as { name: string; approval: string; sensitive: boolean }[];
      expect(listedOps.find(op => op.name === "fundraisers.removeTeamAmount")).toMatchObject({ sensitive: false, approval: mode === "all" ? "required" : "notRequired" });
      const args = { lineId, reason: "Entered twice by mistake" };
      const preview = await f.runOp(key.token, "fundraisers.removeTeamAmount", args, true);
      expect(preview.body).toMatchObject({ status: "preview", needsApproval: mode === "all", preview: "Can I remove the team money line “Mistaken sponsor” ($50.00) from the “Freezer Raffle” fundraiser?", previewNote: ["The fundraiser's Raised and Team share go down by $50.00. No student's money changes.", "Reason: Entered twice by mistake"] });
      const asked = await f.runOp(key.token, "fundraisers.removeTeamAmount", args);
      expect(asked.body.status).toBe(status);
      if (status === "pending") {
        expect(await teamCents(f)).toBe(5_000);
        expect((await f.as("coach").mutation(approve, { requestId: asked.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
      }
      expect(await teamCents(f)).toBe(0);
      expect(await f.t.run(ctx => ctx.db.get(lineId))).toMatchObject({ removedAt: expect.any(Number), removedBy: f.ids.people.coach.app, removeReason: "Entered twice by mistake", amountCents: 5_000 });
      expect(await removalAudit(f)).toMatchObject({ assistantKeyId: key.keyId, assistantKeyName: "Laptop", assistantApproval: approval, reason: "Entered twice by mistake" });
      // The key's own read shows it removed, through this connection.
      const lines = (await f.runOp(key.token, "fundraisers.teamLines", { fundraiserId: f.ids.fundraiser })).body.result as { items: Record<string, unknown>[]; totalCents: number };
      expect(lines).toMatchObject({ totalCents: 0, items: [{ lineId, removed: true, removeReason: "Entered twice by mistake", removedThrough: "Laptop", canRemoveWithThisConnection: false }] });
    });

  it("lists each line with whether this connection added it, and shows no key ids", async () => {
    const f = await fixture();
    const mine = await f.newKeyFull({ funds: "write" }, "assistant"), other = await f.newKeyFull({ funds: "write" }, "assistant");
    await addOwn(f, mine.token, "Mine", "mine-0001");
    await addOwn(f, other.token, "Other connection", "other-0001");
    await personLine(f, "person-line-0001");
    await olderLine(f, "legacy-0001");
    const response = await f.runOp(mine.token, "fundraisers.teamLines", { fundraiserId: f.ids.fundraiser });
    const items = (response.body.result as { items: Record<string, unknown>[] }).items;
    expect(Object.fromEntries(items.map(item => [item.label, [item.addedThrough, item.addedThroughThisConnection, item.canRemoveWithThisConnection]]))).toEqual({
      "Mine": ["Laptop", true, true], "Other connection": ["Laptop", false, false], "By a person": [null, false, false], "Before key ids": ["Laptop", false, false],
    });
    expect(items.find(item => item.label === "By a person")).toMatchObject({ addedByName: "Synthetic coach", amountCents: 700, reason: "Added: By a person", removed: false });
    expect(JSON.stringify(response.body)).not.toContain(mine.keyId);
    expect(JSON.stringify(response.body)).not.toContain(other.keyId);
  });

  it.each<AssistantConfirmationMode>(["all", "sensitive", "assistant"])("under %s, refuses a line a person, another connection or an older version added, before anything reaches the Coach", async mode => {
    const f = await fixture();
    const key = await f.newKeyFull({ funds: "write" }, mode);
    const other = await f.newKeyFull({ funds: "write" }, "assistant");
    const otherLine = await addOwn(f, other.token, "Other connection", "other-0002");
    const byPerson = await personLine(f, "person-line-0002");
    const older = await olderLine(f, "legacy-0002");
    const total = await teamCents(f);
    const before = await f.footprint();
    for (const lineId of [otherLine, byPerson, older]) for (const dryRun of [true, false]) {
      const refused = await f.runOp(key.token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" }, dryRun);
      expect(refused.status).toBe(422);
      expect(refused.body.error?.message).toBe("This assistant can only remove team money it added itself. Ask the Coach to remove this line on Money → Fundraisers.");
    }
    expect(await teamCents(f)).toBe(total);
    expect(await f.footprint()).toEqual(before);
    expect((await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(10))).filter(line => line.removedAt !== undefined)).toEqual([]);
  });

  it("needs a reason of at least 8 characters, and keeps the app's own rules (closed, already removed)", async () => {
    const f = await fixture();
    const token = await f.newKey({ funds: "write" }, "assistant");
    const lineId = await addOwn(f, token, "Mistaken sponsor", "own-line-0003");
    expect((await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "oops" })).status).toBe(400);
    await f.t.run(ctx => ctx.db.patch(f.ids.fundraiser, { state: "closed" }));
    const closed = await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" });
    expect([closed.status, closed.body.error?.message]).toEqual([422, expect.stringMatching(/This fundraiser is closed, so team money can't change/)]);
    await f.t.run(ctx => ctx.db.patch(f.ids.fundraiser, { state: "draft" }));
    expect((await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" })).body.status).toBe("done");
    const again = await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" });
    expect([again.status, again.body.error?.message]).toEqual([422, expect.stringMatching(/already removed/)]);
    expect(await teamCents(f)).toBe(0);
  });

  it("is refused without Student funds write access", async () => {
    const f = await fixture();
    const writer = await f.newKey({ funds: "write" }, "assistant");
    const lineId = await addOwn(f, writer, "Mistaken sponsor", "own-line-0004");
    const reader = await f.newKey({ funds: "read" }, "assistant");
    expect((await f.runOp(reader, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" })).status).toBe(403);
  });
});

describe("assistant operations: announcements.update", { timeout: SLOW_FIXTURE_MS }, () => {
  const posted = (f: Fixture) => f.t.run(ctx => ctx.db.insert("teamAnnouncements", { seasonId: f.ids.season, audience: "students", title: "Old title", body: "Old body", authorId: f.ids.people.coach.app, authorRole: "coach", pinned: false, createdAt: Date.now(), updatedAt: Date.now() }));
  const row = (f: Fixture, id: Id<"teamAnnouncements">) => f.t.run(ctx => ctx.db.get(id));

  it.each<[AssistantConfirmationMode, "pending" | "done"]>([["all", "pending"], ["sensitive", "pending"], ["assistant", "done"]])("under %s an edit is %s (announcements are sensitive)", async (mode, status) => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, mode);
    const announcementId = await posted(f);
    const args = { announcementId, title: "New title", body: "New body" };
    const asked = await f.runOp(token, "announcements.update", args);
    expect(asked.body.status).toBe(status);
    expect(((await f.call(token, "GET", "/operations")).body.operations as { name: string; sensitive: boolean }[]).find(op => op.name === "announcements.update")?.sensitive).toBe(true);
    if (status === "pending") {
      expect(await row(f, announcementId)).toMatchObject({ title: "Old title", body: "Old body" });
      expect((await f.as("coach").mutation(approve, { requestId: asked.body.requestId as Id<"assistantRequests"> })).status).toBe("approved");
    }
    expect(await row(f, announcementId)).toMatchObject({ title: "New title", body: "New body", audience: "students", pinned: false });
    expect((await f.t.run(ctx => ctx.db.query("audit").take(100))).find(entry => entry.action === "updateAnnouncement")).toMatchObject({ assistantKeyName: "Laptop", assistantApproval: mode === "assistant" ? "assistant" : "coach" });
  });

  it("asks one question from the records with the old and the new text, and a preview changes nothing", async () => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "all");
    const announcementId = await posted(f);
    const before = await f.footprint();
    const preview = await f.runOp(token, "announcements.update", { announcementId, body: "Bring a \"synthetic\" jacket", audience: "both", showUntil: Date.now() + 5 * DAY }, true);
    expect(preview.body).toMatchObject({
      status: "preview", needsApproval: true,
      preview: "Can I change who sees this announcement to Students and Parents? People who already got it are not sent it again.",
      previewNote: ["Was: “Old title: Old body”", "Now: “Old title: Bring a 'synthetic' jacket”"],
      previewLines: ["Message: “Old body” → “Bring a 'synthetic' jacket”", "Audience: Students → Students and Parents", expect.stringMatching(/^Show until: none → [A-Z][a-z]{2} \d{1,2}, \d{4}$/)],
    });
    expect(await f.footprint()).toEqual(before);
    expect(await row(f, announcementId)).toMatchObject({ body: "Old body", audience: "students" });
  });

  it("removes a title with an empty one, and says so when nothing would change", async () => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "assistant");
    const announcementId = await posted(f);
    expect((await f.runOp(token, "announcements.update", { announcementId, title: "" })).body.status).toBe("done");
    expect((await row(f, announcementId))?.title).toBeUndefined();
    const same = await f.runOp(token, "announcements.update", { announcementId, body: "Old body" });
    expect([same.status, same.body.error?.message]).toEqual([422, expect.stringMatching(/^Nothing to change/)]);
  });

  it("stops an approval when the announcement was edited meanwhile, and refuses a removed one", async () => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "all");
    const announcementId = await posted(f);
    const asked = await f.runOp(token, "announcements.update", { announcementId, body: "New body" });
    await f.as("coach").mutation(editAnnouncement, { id: announcementId, title: "Old title", body: "Edited by a Coach" });
    expect(await f.as("coach").mutation(approve, { requestId: asked.body.requestId as Id<"assistantRequests"> })).toMatchObject({ status: "failed", failureMessage: expect.stringMatching(/Something changed after the assistant asked/) });
    expect((await row(f, announcementId))?.body).toBe("Edited by a Coach");
    await f.t.run(ctx => ctx.db.patch(announcementId, { archivedAt: Date.now() }));
    const gone = await f.runOp(token, "announcements.update", { announcementId, body: "Newer body" });
    expect([gone.status, gone.body.error?.message]).toEqual([422, expect.stringMatching(/was removed/)]);
  });

  it("is never a way to delete: no operation deletes, archives or purges, and the only removal is team money this connection added", async () => {
    const f = await fixture();
    const operations = Object.keys(ASSISTANT_OPERATIONS);
    expect(operations.filter(name => /delete|archive|purge|destroy|remove/i.test(name))).toEqual(["fundraisers.removeTeamAmount"]);
    expect(operations.filter(name => name.startsWith("announcements."))).toEqual(["announcements.list", "announcements.create", "announcements.update"]);
    const token = await f.newKey(ALL_WRITE, "assistant");
    for (const operation of ["announcements.delete", "announcements.archive", "announcements.remove"]) expect((await f.runOp(token, operation, {})).status).toBe(404);
  });
});

// ---------- Review fixes (December 8, 2026) ----------

const listForStaff = makeFunctionReference<"query", Record<string, never>, { pinned: { id: Id<"teamAnnouncements">; assistantKeyName: string | null }[]; notPinned: { id: Id<"teamAnnouncements">; assistantKeyName: string | null; assistantApproval: string | null }[] }>("announcements:listForStaff");
const teamLinesQuery = makeFunctionReference<"query", { fundraiserId: Id<"fundraisers"> }, { lines: { _id: Id<"fundraiserTeamLines">; label: string; assistantKeyName: string | null; removedAssistantKeyName: string | null; removedAssistantApproval: string | null }[] }>("fundraisers:teamLines");
const removeTeamAmountByHand = makeFunctionReference<"mutation", { lineId: Id<"fundraiserTeamLines">; reason: string }, null>("fundraisers:removeTeamAmount");
const financeStatus = makeFunctionReference<"query", { studentId: Id<"students"> }, { job: Record<string, unknown> | null }>("financialOperationsWorker:status");

describe("assistant operations: team money removal is checked at preview", { timeout: SLOW_FIXTURE_MS }, () => {
  it.each<[string, (f: Fixture, own: Id<"fundraiserTeamLines">) => Promise<{ lineId: Id<"fundraiserTeamLines">; message: RegExp }>]>([
    ["a line another connection added", async f => {
      const other = await f.newKey({ funds: "write" }, "assistant");
      const asked = await f.runOp(other, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label: "Other", amountCents: 100 }], reason: "Sponsor check, week 2", requestKey: "other-prev-0001" });
      expect(asked.body.status).toBe("done");
      return { lineId: (await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(10))).find(line => line.label === "Other")!._id, message: /can only remove team money it added itself/ };
    }],
    ["a line already removed", async (f, own) => {
      await f.t.run(ctx => ctx.db.patch(own, { removedAt: Date.now(), removedBy: f.ids.people.coach.app, removeReason: "Entered twice by mistake" }));
      return { lineId: own, message: /already removed/ };
    }],
    ["a line on a closed fundraiser", async (f, own) => {
      await f.t.run(ctx => ctx.db.patch(f.ids.fundraiser, { state: "closed" }));
      return { lineId: own, message: /This fundraiser is closed/ };
    }],
  ])("%s is refused by the preview itself, and nothing waits for the Coach", async (_name, setup) => {
    const f = await fixture();
    const token = await f.newKey({ funds: "write" }, "all");
    const asked = await f.runOp(token, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label: "Mine", amountCents: 5_000 }], reason: "Sponsor check, week 2", requestKey: "mine-prev-0001" });
    await f.as("coach").mutation(approve, { requestId: asked.body.requestId as Id<"assistantRequests"> });
    const own = (await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(10))).find(line => line.label === "Mine")!._id;
    const { lineId, message } = await setup(f, own);
    const before = await f.footprint();
    const refused = await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" }, true);
    expect([refused.status, refused.body.error?.message]).toEqual([422, expect.stringMatching(message)]);
    expect(refused.body.error?.message).not.toMatch(/reload/i);
    expect((await f.runOp(token, "fundraisers.removeTeamAmount", { lineId, reason: "Entered twice by mistake" })).status).toBe(422);
    expect(await f.footprint()).toEqual(before);
  });
});

describe("assistant operations: announcements.update question and checks", { timeout: SLOW_FIXTURE_MS }, () => {
  const post = (f: Fixture, extra: Partial<Doc<"teamAnnouncements">> = {}) => f.t.run(ctx => ctx.db.insert("teamAnnouncements", { seasonId: f.ids.season, audience: "students", title: "Old title", body: "Old body", authorId: f.ids.people.coach.app, authorRole: "coach", pinned: false, createdAt: Date.now(), updatedAt: Date.now(), ...extra }));

  it.each<[string, Partial<Doc<"teamAnnouncements">>, Record<string, unknown>, string]>([
    ["only the message", {}, { body: "New body" }, "Can I edit this announcement's message? People who already got it are not sent it again."],
    ["only the title", {}, { title: "New title" }, "Can I edit this announcement's title? People who already got it are not sent it again."],
    ["title and message", {}, { title: "New title", body: "New body" }, "Can I edit this announcement's title and message? People who already got it are not sent it again."],
    ["only the Show until time", {}, { showUntil: Date.now() + 5 * DAY }, "Can I edit this announcement's Show until time? People who already got it are not sent it again."],
    ["who sees it", {}, { audience: "parents" }, "Can I change who sees this announcement to Parents? People who already got it are not sent it again."],
    ["a pinned one", { pinned: true, pinnedAt: 1, audience: "everyone" }, { body: "New body" }, "Can I edit this announcement's message? This announcement is pinned to everyone’s Home. People who already got it are not sent it again."],
    ["an urgent one", { urgent: true }, { body: "New body" }, "Can I edit this announcement's message? This announcement was sent as urgent. People who already got it are not sent it again."],
    ["a pinned urgent one", { pinned: true, pinnedAt: 1, urgent: true }, { body: "New body" }, "Can I edit this announcement's message? This announcement is pinned to students’ Home and was sent as urgent. People who already got it are not sent it again."],
  ])("asks about %s in its own words", async (_name, extra, args, summary) => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "all");
    const announcementId = await post(f, extra);
    expect((await f.runOp(token, "announcements.update", { announcementId, ...args }, true)).body).toMatchObject({ status: "preview", preview: summary });
  });

  it("refuses a Show until in the past, and a new audience that would break the pin limit, before anything waits", async () => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "all");
    const announcementId = await post(f, { pinned: true, pinnedAt: 1 });
    // Five parents announcements are already pinned, so moving this pinned one there would be a sixth.
    for (let i = 0; i < 5; i++) await post(f, { audience: "parents", pinned: true, pinnedAt: 10 + i });
    const before = await f.footprint();
    const past = await f.runOp(token, "announcements.update", { announcementId, showUntil: Date.now() - 1000 });
    expect([past.status, past.body.error?.message]).toEqual([422, expect.stringMatching(/hasn't passed/)]);
    const full = await f.runOp(token, "announcements.update", { announcementId, audience: "parents" });
    expect([full.status, full.body.error?.message]).toEqual([422, expect.stringMatching(/Five announcements are already pinned/)]);
    expect(await f.footprint()).toEqual(before);
    const gone = await f.runOp(token, "announcements.update", { announcementId: await post(f, { archivedAt: Date.now() }), body: "New" });
    expect(gone.body.error?.message).not.toMatch(/reload/i);
  });

  it("shows the connection on an announcement until a person edits it by hand", async () => {
    const f = await fixture();
    const token = await f.newKey({ announcements: "write" }, "assistant");
    const announcementId = await post(f);
    const stamp = async () => (await f.as("coach").query(listForStaff, {})).notPinned.find(row => row.id === announcementId);
    expect(await stamp()).toMatchObject({ assistantKeyName: null });
    expect((await f.runOp(token, "announcements.update", { announcementId, body: "Edited by the assistant" })).body.status).toBe("done");
    expect(await stamp()).toMatchObject({ assistantKeyName: "Laptop", assistantApproval: "assistant" });
    await f.as("coach").mutation(editAnnouncement, { id: announcementId, title: "Old title", body: "Edited by a person" });
    expect(await stamp()).toMatchObject({ assistantKeyName: null, assistantApproval: null });
  });
});

describe("assistant operations: history names the right source", { timeout: SLOW_FIXTURE_MS }, () => {
  it("a team money removal is attributed to its own line, and a line with no matching record has no source", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ funds: "write" }, "assistant");
    const asked = await f.runOp(key.token, "fundraisers.postTeamAmounts", { fundraiserId: f.ids.fundraiser, lines: [{ label: "By assistant", amountCents: 5_000 }], reason: "Sponsor check, week 2", requestKey: "hist-0001" });
    expect(asked.body.status).toBe("done");
    const [byPerson] = await f.as("coach").mutation(addTeamAmounts, { fundraiserId: f.ids.fundraiser, expectedRevision: (await f.t.run(ctx => ctx.db.get(f.ids.fundraiser)))!.revision, lines: [{ label: "By a person", amountCents: 700 }], idempotencyKey: "hist-person-0001" });
    const lines = () => f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(10));
    const mine = (await lines()).find(line => line.label === "By assistant")!._id;
    // A person removes theirs a moment before the assistant removes its own: each removal keeps its own source.
    await f.as("coach").mutation(removeTeamAmountByHand, { lineId: byPerson, reason: "Entered twice by mistake" });
    expect((await f.runOp(key.token, "fundraisers.removeTeamAmount", { lineId: mine, reason: "Entered twice by mistake" })).body.status).toBe("done");
    const shown = async () => Object.fromEntries((await f.as("coach").query(teamLinesQuery, { fundraiserId: f.ids.fundraiser })).lines.map(line => [line.label, [line.assistantKeyName, line.removedAssistantKeyName, line.removedAssistantApproval]]));
    expect(await shown()).toEqual({ "By assistant": ["Laptop", "Laptop", "assistant"], "By a person": [null, null, null] });
    // A removal time with no record near it never borrows another's.
    await f.t.run(ctx => ctx.db.patch(mine, { removedAt: Date.now() + 3_600_000 }));
    expect((await shown())["By assistant"]).toEqual(["Laptop", null, null]);
  });

  it("a Balance due list skips a student whose summary can't be worked out, and names them", async () => {
    const f = await fixture();
    const token = await f.newKey({ fees: "read" }, "all");
    await f.t.run(async ctx => {
      const { _id, _creationTime, ...charge } = (await ctx.db.get(f.ids.charge))!;
      for (let i = 0; i < 201; i++) await ctx.db.insert("charges", { ...charge, studentId: f.ids.ben, label: `Synthetic fee ${i}` });
    });
    expect((await f.runOp(token, "fees.owedSummary", { studentId: f.ids.ben })).status).toBe(422);
    const response = await f.runOp(token, "fees.whoOwes", {});
    expect(response.status).toBe(200);
    expect(names(response)).toEqual(["Ava Synthetic"]);
    expect(response.body.result).toMatchObject({ notChecked: [{ studentId: f.ids.ben, name: "Ben Synthetic" }], note: expect.stringMatching(/couldn't work out the Balance due for 1 student \(Ben Synthetic\).*Check that student in Venom Status on Money\./) });
  });
});

describe("assistant operations: permissions.missing events", { timeout: SLOW_FIXTURE_MS }, () => {
  const need = (f: Fixture, patch: Partial<Doc<"events">>) => f.t.run(ctx => ctx.db.insert("events", { seasonId: f.ids.season, name: "Synthetic Trip", type: "Competition", startsAt: Date.now() + DAY, endsAt: Date.now() + 2 * DAY, destination: "Synthetic Arena", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: true, firstRequired: false, archived: false, audienceKind: "students", mandatory: false, ...patch }));
  const sign = (f: Fixture, eventId: Id<"events">, ...students: Id<"students">[]) => f.t.run(async ctx => { for (const studentId of students) await ctx.db.insert("participants", { eventId, studentId, status: "confirmed", createdAt: 0, updatedAt: 0 }); });
  type Result = { events: { name: string; allSignupsChecked: boolean }[]; eventsNotCheckedYet?: { name: string }[]; items: { eventName: string }[]; note?: string };

  it("includes an event in progress, not one that has ended, and canceled ones say so separately from no-form ones", async () => {
    const f = await fixture();
    const token = await f.newKey({ permissions: "read" }, "all");
    const running = await need(f, { name: "Running Now", startsAt: Date.now() - DAY, endsAt: Date.now() + DAY });
    const over = await need(f, { name: "Already Over", startsAt: Date.now() - 3 * DAY, endsAt: Date.now() - DAY });
    await sign(f, running, f.ids.ava);
    await sign(f, over, f.ids.ava);
    const all = (await f.runOp(token, "permissions.missing", {})).body.result as Result;
    expect(all.events.map(event => event.name)).toEqual(["Running Now"]);
    expect(all.items).toMatchObject([{ eventName: "Running Now" }]);
    const canceled = await need(f, { name: "Called Off", cancelled: true });
    const noForm = await need(f, { name: "No Form", permissionRequired: false });
    expect((await f.runOp(token, "permissions.missing", { eventId: canceled })).body.result).toMatchObject({ items: [], note: "Called Off is canceled, so no one is missing a permission form for it." });
    expect((await f.runOp(token, "permissions.missing", { eventId: noForm })).body.result).toMatchObject({ items: [], note: "No Form doesn't need a permission form, so no one is missing one." });
  });

  it("says when an event has more signups than are checked, and when events were not checked", async () => {
    const f = await fixture(201);
    const token = await f.newKey({ permissions: "read" }, "all");
    const big = await need(f, { name: "Big Trip" });
    await sign(f, big, f.ids.ava, f.ids.ben, ...f.ids.extra);
    const capped = (await f.runOp(token, "permissions.missing", { eventId: big, limit: 1 })).body.result as Result;
    expect(capped.events).toMatchObject([{ name: "Big Trip", allSignupsChecked: false }]);
    expect(capped.note).toBe("Big Trip has more than 200 confirmed signups, so only the first 200 were checked.");
    // A page that fills up stops there, and the events it did not reach are not listed as checked.
    const second = (await f.runOp(token, "permissions.missing", { limit: 1 })).body.result as Result;
    expect(second.events.map(event => event.name)).toEqual(["Big Trip"]);
  });

  it("checks at most 8 upcoming events at a time and says how many it left", async () => {
    const f = await fixture();
    const token = await f.newKey({ permissions: "read" }, "all");
    for (let i = 0; i < 10; i++) await need(f, { name: `Trip ${i}`, startsAt: Date.now() + (1 + i) * DAY, endsAt: Date.now() + (2 + i) * DAY });
    const many = (await f.runOp(token, "permissions.missing", {})).body.result as Result;
    expect(many.events.map(event => event.name)).toEqual(Array.from({ length: 8 }, (_, n) => `Trip ${n}`));
    expect(many.note).toBe("2 more upcoming events that need a permission form were not checked. Pass eventId to check another event.");
  });

  it("finds a trip behind a season of meetings, and says when it did not look that far", async () => {
    const f = await fixture();
    const token = await f.newKey({ permissions: "read" }, "all");
    const meetings = (from: number, to: number) => f.t.run(async ctx => {
      for (let i = from; i < to; i++) await ctx.db.insert("events", { seasonId: f.ids.season, name: `Meeting ${i}`, type: "Team", startsAt: Date.now() + DAY + i * 60_000, endsAt: Date.now() + DAY + (i + 1) * 60_000, destination: "Synthetic Room", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
    });
    await meetings(0, 299);
    const trip = await need(f, { name: "Spring Trip", startsAt: Date.now() + 30 * DAY, endsAt: Date.now() + 31 * DAY });
    await sign(f, trip, f.ids.ava);
    const all = (await f.runOp(token, "permissions.missing", {})).body.result as Result;
    expect(all.events.map(event => event.name)).toEqual(["Spring Trip"]);
    expect(all.items).toMatchObject([{ eventName: "Spring Trip" }]);
    expect(all.note).toBeUndefined();
    await meetings(299, 400);
    const cut = (await f.runOp(token, "permissions.missing", {})).body.result as Result;
    expect(cut.note).toMatch(/^Only the first 400 upcoming events were looked at, so an event after \w{3}, \w{3} \d{1,2} that needs a permission form is not included\. Pass eventId to check it\.$/);
  });
});

describe("assistant operations: job rows never carry a key id to the browser", { timeout: SLOW_FIXTURE_MS }, () => {
  it("financialOperationsWorker.status keeps the connection's name and leaves out its id", async () => {
    const f = await fixture();
    const key = await f.newKeyFull({ fees: "write" }, "assistant");
    const made = await f.runOp(key.token, "fees.correctCharge", { chargeId: f.ids.charge, kind: "cancellation", newAmountCents: 1_000, reason: "Shirt size changed to youth", requestKey: "job-leak-0001" });
    expect(made.body.status).toBe("done");
    const stored = await f.t.run(ctx => ctx.db.query("financialOperationJobs").first());
    expect(stored).toMatchObject({ assistantKeyId: key.keyId, assistantKeyName: "Laptop" });
    // The student's money page shows the latest job.
    await f.t.run(async ctx => { const account = await ctx.db.query("financialAccounts").withIndex("by_studentId", q => q.eq("studentId", f.ids.ava)).unique(); await ctx.db.patch(account!._id, { operationJobId: stored!._id }); });
    const status = await f.as("coach").query(financeStatus, { studentId: f.ids.ava });
    expect(status.job).toMatchObject({ assistantKeyName: "Laptop" });
    expect(JSON.stringify(status)).not.toContain(key.keyId);
    expect(status.job).not.toHaveProperty("assistantKeyId");
  });
});
