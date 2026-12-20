/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest as convexTest } from "../testUtils";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { COMMAND_RECEIPT_PURGE_BATCH } from "./timeclock";

const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Tuesday October 6, 2026, 6-8 PM Chicago; the season starts September 1, 2026. All data is synthetic.
const OPEN_AT = Date.UTC(2026, 9, 6, 22, 50);
const START = Date.UTC(2026, 9, 6, 23, 0);
const END = START + 2 * 60 * MIN;
const PIN = "synthetic-test-pin-3190";
let oldPin: string | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(OPEN_AT);
  oldPin = process.env.TIMECLOCK_OPERATOR_PIN; process.env.TIMECLOCK_OPERATOR_PIN = PIN;
});
afterEach(() => {
  vi.useRealTimers();
  if (oldPin === undefined) delete process.env.TIMECLOCK_OPERATOR_PIN; else process.env.TIMECLOCK_OPERATOR_PIN = oldPin;
});

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const authCoach = await ctx.db.insert("users", { email: "synthetic-coach@example.org", name: "Coach" });
    const coach = await ctx.db.insert("appUsers", { authUserId: authCoach, email: "synthetic-coach@example.org", name: "Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: Date.UTC(2026, 8, 1, 5), permissionVersion: "test", createdBy: coach });
    const students: Id<"students">[] = [];
    for (let i = 0; i < 3; i++) students.push(await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic Student ${i}`, preferredName: `S${i}`, firstName: "Synthetic", lastName: `Student${i}`, structuredNameReviewed: true, email: `s${i}@example.org`, subteam: "Test", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } }));
    const occurrence = (key: string) => ctx.db.insert("timeclockOccurrences", { seasonId: season, source: "manual", sourceKey: key, title: key, allDay: false, scheduledStart: START, scheduledEnd: END, cancelled: false, observedAt: OPEN_AT, revision: 1, needsReview: false });
    return { authCoach, coach, season, students, s: await occurrence("synthetic-s"), t: await occurrence("synthetic-t") };
  });
  const coach = t.withIdentity({ subject: `${ids.authCoach}|test` });
  const open = async (occurrenceId: Id<"timeclockOccurrences">, key: string) => {
    const result = await coach.mutation(api.timeclock.openOccurrence, { occurrenceId, key });
    expect(result.ok).toBe(true);
    return result.sessionId as Id<"timeclockSessions">;
  };
  return { t, ids, coach, s: await open(ids.s, "synthetic-open-s"), tt: await open(ids.t, "synthetic-open-t") };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const receipts = (f: Fixture) => f.t.run(ctx => ctx.db.query("timeclockCommands").take(1000));
/** Everything a command could change, except the receipts themselves. */
const snapshot = (f: Fixture) => f.t.run(async ctx => ({
  occurrences: await ctx.db.query("timeclockOccurrences").take(100),
  sessions: await ctx.db.query("timeclockSessions").take(100),
  intervals: await ctx.db.query("timeclockIntervals").take(100),
  locks: await ctx.db.query("timeclockStudentLocks").take(100),
  corrections: await ctx.db.query("timeclockCorrections").take(100),
  extensions: await ctx.db.query("timeclockExtensions").take(100),
  summaries: await ctx.db.query("timeclockAttendanceSummaries").take(100),
  reportStates: await ctx.db.query("timeclockSessionReportStates").take(100),
}));

async function tap(f: Fixture, sessionId: Id<"timeclockSessions">, studentId: Id<"students">, mode: "in" | "out" | "transfer", key: string) {
  const preview = await f.coach.query(api.timeclock.previewGroup, { sessionId, studentIds: [studentId] });
  if (!preview.ok) throw new Error(preview.code);
  const args = { sessionId, mode, expectedRevision: preview.sessionRevision, expected: preview.expected, key, ...(mode === "transfer" ? { pin: PIN } : {}) };
  expect(await f.coach.mutation(api.timeclock.clockGroup, args)).toMatchObject({ ok: true });
  return args;
}

describe("D-10: Timeclock command receipts", () => {
  it("a late retry of every command kind after its receipt is purged changes nothing", async () => {
    const f = await fixture();
    const [a, b, c] = f.ids.students;
    const step = (minutes: number) => vi.setSystemTime(OPEN_AT + minutes * MIN);
    step(5);
    const extendArgs = { sessionId: f.s, halfHours: 1, expectedRevision: 1, pin: PIN, key: "synthetic-extend-s" };
    expect(await f.coach.mutation(api.timeclock.extend, extendArgs)).toMatchObject({ ok: true, revision: 2 });
    const manualArgs = { title: "Synthetic unscheduled", durationMs: 60 * MIN, key: "synthetic-manual-0001" };
    const manual = await f.coach.mutation(api.timeclock.createUnscheduled, manualArgs);
    expect(manual.ok).toBe(true);
    step(10); const inA = await tap(f, f.s, a, "in", "synthetic-in-a");
    step(30); const outA = await tap(f, f.s, a, "out", "synthetic-out-a");
    step(35); await tap(f, f.s, b, "in", "synthetic-in-b");
    step(50); const transferB = await tap(f, f.tt, b, "transfer", "synthetic-transfer-b");
    step(55); await tap(f, f.s, c, "in", "synthetic-in-c");
    step(80);
    const outAllArgs = { sessionId: f.s, expectedRevision: 2, key: "synthetic-out-all-s" };
    expect(await f.coach.mutation(api.timeclock.clockOutAll, outAllArgs)).toMatchObject({ ok: true, count: 1 });

    // Both meetings (and the unscheduled one) close on schedule; the reports settle.
    vi.setSystemTime(END + 31 * MIN);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const sessions = await f.t.run(ctx => ctx.db.query("timeclockSessions").take(10));
    expect(sessions.map(s => s.state)).toEqual(["closed", "closed", "closed"]);
    const interval = await f.t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", f.s).eq("studentId", a)).first());
    const correctArgs = { sessionId: f.s, studentId: a, originalIntervalId: interval!._id, kind: "replace" as const, inAt: START, outAt: START + 15 * MIN, reason: "Synthetic correction", key: "synthetic-correct-a" };
    const corrected = await f.coach.mutation(api.timeclock.correctInterval, correctArgs);
    expect(corrected.ok).toBe(true);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);

    // Eight days later every receipt is purged: each command's session is closed or its kind is safe without one.
    vi.setSystemTime(END + 8 * DAY);
    expect((await receipts(f)).length).toBe(11);
    await f.t.mutation(internal.timeclock.purgeCommandReceipts, {});
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await receipts(f)).toEqual([]);

    const before = await snapshot(f);
    const retries: [string, () => Promise<unknown>, unknown][] = [
      ["clock in", () => f.coach.mutation(api.timeclock.clockGroup, inA), { ok: false, code: "FINISHED" }],
      ["clock out", () => f.coach.mutation(api.timeclock.clockGroup, outA), { ok: false, code: "FINISHED" }],
      ["transfer", () => f.coach.mutation(api.timeclock.clockGroup, transferB), { ok: false, code: "FINISHED" }],
      ["clock out all", () => f.coach.mutation(api.timeclock.clockOutAll, outAllArgs), { ok: false, code: "FINISHED" }],
      ["extend", () => f.coach.mutation(api.timeclock.extend, extendArgs), { ok: false, code: "FINISHED" }],
      ["open", () => f.coach.mutation(api.timeclock.openOccurrence, { occurrenceId: f.ids.s, key: "synthetic-open-s" }), { ok: false, code: "FINISHED" }],
      ["unscheduled", () => f.coach.mutation(api.timeclock.createUnscheduled, manualArgs), manual],
      ["correction", () => f.coach.mutation(api.timeclock.correctInterval, correctArgs), corrected],
    ];
    for (const [name, run, expected] of retries) expect(await run(), name).toEqual(expected);
    expect(await snapshot(f)).toEqual(before);
  });

  it("keeps open-session and recent receipts, and deletes old closed-session receipts across batches", async () => {
    const f = await fixture();
    vi.setSystemTime(END + 31 * MIN);
    // Close S only; T stays open (as a long meeting would). The fixture's two open receipts are hours old and stay.
    await f.t.run(ctx => ctx.db.patch(f.s, { state: "closed", closedAt: END }));
    const now = Date.now();
    const old = COMMAND_RECEIPT_PURGE_BATCH + 30;
    await f.t.run(async ctx => {
      const receipt = (session: Id<"timeclockSessions">, key: string, at: number) => ctx.db.insert("timeclockCommands", { actorId: f.ids.coach, key, fingerprint: JSON.stringify(["group", session, "in", 1, []]), resultJson: JSON.stringify({ ok: true }), at });
      for (let i = 0; i < old; i++) await receipt(f.s, `synthetic-old-closed-${i}`, now - 8 * DAY + i);
      for (let i = 0; i < 5; i++) await receipt(f.s, `synthetic-recent-closed-${i}`, now - 6 * DAY + i);
      for (let i = 0; i < 3; i++) await receipt(f.tt, `synthetic-old-open-${i}`, now - 8 * DAY + i);
      await ctx.db.insert("timeclockCommands", { actorId: f.ids.coach, key: "synthetic-old-unknown", fingerprint: JSON.stringify(["future-kind", f.s]), resultJson: "{}", at: now - 8 * DAY });
    });
    await f.t.mutation(internal.timeclock.purgeCommandReceipts, {});
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = (await receipts(f)).map(r => r.key).sort();
    expect(left).toEqual([...[0, 1, 2].map(i => `synthetic-old-open-${i}`), "synthetic-old-unknown", "synthetic-open-s", "synthetic-open-t", ...[0, 1, 2, 3, 4].map(i => `synthetic-recent-closed-${i}`)].sort());
    const continuations = await f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.endsWith("purgeCommandReceipts")));
    expect(continuations.length).toBeGreaterThanOrEqual(1);
  });

  it("after a purge, operator B reusing operator A's key gets nothing of A's", async () => {
    const f = await fixture();
    const authB = await f.t.run(async ctx => {
      const auth = await ctx.db.insert("users", { email: "synthetic-coach-b@example.org", name: "Coach B" });
      await ctx.db.insert("appUsers", { authUserId: auth, email: "synthetic-coach-b@example.org", name: "Coach B", role: "coach", travelLead: false, financialEdit: false, active: true });
      return auth;
    });
    const coachB = f.t.withIdentity({ subject: `${authB}|test` });
    vi.setSystemTime(OPEN_AT + 5 * MIN);
    const manualArgs = { title: "Synthetic unscheduled", durationMs: 60 * MIN, key: "synthetic-manual-shared" };
    expect((await f.coach.mutation(api.timeclock.createUnscheduled, manualArgs)).ok).toBe(true);
    vi.setSystemTime(OPEN_AT + 10 * MIN); await tap(f, f.s, f.ids.students[0], "in", "synthetic-in-shared");
    vi.setSystemTime(END + MIN);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const interval = await f.t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", f.s).eq("studentId", f.ids.students[0])).first());
    const correctArgs = { sessionId: f.s, studentId: f.ids.students[0], originalIntervalId: interval!._id, kind: "replace" as const, inAt: START, outAt: START + 15 * MIN, reason: "Synthetic correction", key: "synthetic-correct-shared" };
    const corrected = await f.coach.mutation(api.timeclock.correctInterval, correctArgs);
    expect(corrected.ok).toBe(true);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.setSystemTime(END + 8 * DAY);
    await f.t.mutation(internal.timeclock.purgeCommandReceipts, {});
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await receipts(f)).toEqual([]);

    const before = await snapshot(f);
    expect(await coachB.mutation(api.timeclock.createUnscheduled, manualArgs)).toEqual({ ok: false, code: "KEY_REUSED" });
    expect(await snapshot(f)).toEqual(before);
    const bReceipts = await receipts(f);
    expect(bReceipts.map(r => r.key)).toEqual([manualArgs.key]);
    expect(bReceipts[0].actorId).not.toBe(f.ids.coach);
    const fromB = await coachB.mutation(api.timeclock.correctInterval, correctArgs);
    expect(fromB.correctionId).not.toBe(corrected.correctionId);
  });

  it("an idle run with nothing older than 7 days reads at most 5 documents", async () => {
    const f = await fixture();
    await f.t.run(async ctx => { for (let i = 0; i < 20; i++) await ctx.db.insert("timeclockCommands", { actorId: f.ids.coach, key: `synthetic-recent-${i}`, fingerprint: JSON.stringify(["group", f.s]), resultJson: "{}", at: Date.now() - DAY }); });
    const read = await f.t.run(async ctx => {
      await ctx.runMutation(internal.timeclock.purgeCommandReceipts, {});
      return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
    });
    expect(read).toBeLessThanOrEqual(5);
    expect((await receipts(f)).length).toBe(22);
  });
});
