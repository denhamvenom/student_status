/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest as convexTest } from "../testUtils";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000;
// Tuesday October 6, 2026, 6-8 PM Chicago (CDT = UTC-5). The season starts September 1, 2026. All data is synthetic.
const OPEN_AT = Date.UTC(2026, 9, 6, 22, 50);
const START = Date.UTC(2026, 9, 6, 23, 0);
const END = START + 2 * 60 * MIN;
const STUDENTS = 6;
const TAPS = 30;

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(OPEN_AT); });
afterEach(() => { vi.useRealTimers(); });

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const authCoach = await ctx.db.insert("users", { email: "synthetic-coach@example.org", name: "Coach" });
    const coach = await ctx.db.insert("appUsers", { authUserId: authCoach, email: "synthetic-coach@example.org", name: "Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: Date.UTC(2026, 8, 1, 5), permissionVersion: "test", createdBy: coach });
    const students: Id<"students">[] = [];
    for (let i = 0; i < STUDENTS; i++) students.push(await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic Student ${i}`, preferredName: `S${i}`, firstName: "Synthetic", lastName: `Student${i}`, structuredNameReviewed: true, email: `s${i}@example.org`, subteam: "Test", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } }));
    const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: season, source: "manual", sourceKey: "synthetic-meeting", title: "Synthetic meeting", allDay: false, scheduledStart: START, scheduledEnd: END, cancelled: false, observedAt: OPEN_AT, revision: 1, needsReview: false });
    return { authCoach, students, occurrence };
  });
  const coach = t.withIdentity({ subject: `${ids.authCoach}|test` });
  const opened = await coach.mutation(api.timeclock.openOccurrence, { occurrenceId: ids.occurrence, key: "synthetic-open-0001" });
  expect(opened.ok).toBe(true);
  return { t, ids, coach, sessionId: opened.sessionId as Id<"timeclockSessions"> };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const reportState = (f: Fixture) => f.t.run(ctx => ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", f.sessionId)).unique());
const summaries = (f: Fixture) => f.t.run(async ctx => {
  const rows = await ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", f.sessionId)).take(100);
  return Object.fromEntries(rows.map(row => [f.ids.students.indexOf(row.studentId), { totalMs: row.totalMs, earlyMs: row.earlyMs, scheduledMs: row.scheduledMs, extendedMs: row.extendedMs, qualifies: row.qualifies }]));
});

/** 30 one-student taps from two consoles, 3 minutes apart from 5:55 PM: each student taps in, out, in, out, in. */
async function tapThirtyTimes(f: Fixture) {
  for (let i = 0; i < TAPS; i++) {
    vi.setSystemTime(OPEN_AT + 5 * MIN + i * 3 * MIN);
    const studentId = f.ids.students[i % STUDENTS];
    const preview = await f.coach.query(api.timeclock.previewGroup, { sessionId: f.sessionId, studentIds: [studentId] });
    if (!preview.ok) throw new Error(preview.code);
    const mode = preview.expected[0].intervalId ? "out" as const : "in" as const;
    const result = await f.coach.mutation(api.timeclock.clockGroup, { sessionId: f.sessionId, mode, expectedRevision: preview.sessionRevision, expected: preview.expected, profileId: i % 2 ? "synthetic-console-b-0001" : "synthetic-console-a-0001", key: `synthetic-tap-${String(i).padStart(4, "0")}` });
    expect(result).toMatchObject({ ok: true, count: 1 });
  }
}

async function closeAndSettle(f: Fixture) {
  vi.setSystemTime(END + 1000);
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
}

// Whole-meeting totals per student, recorded from the code before D-6 (every tap invalidated the report state).
// Student i taps in at 5:55 PM + 3i min, out 18 min later, in again 18 min after that, out, in; 8 PM closes the last interval.
const EXPECTED_TOTAL_MIN = [89, 86, 83, 80, 77, 74];

describe("D-6: taps on an open session leave the report state alone", () => {
  it("writes no report state during 30 taps from two consoles, and the totals after close match the old code", async () => {
    const f = await fixture();
    const before = await reportState(f);
    expect(before).toMatchObject({ sessionState: "open", state: "ready" });
    await tapThirtyTimes(f);
    // The document is byte-for-byte unchanged: no write happened on any tap.
    expect(await reportState(f)).toEqual(before);
    expect(await summaries(f)).toEqual({});

    await closeAndSettle(f);
    const after = await reportState(f);
    expect(after).toMatchObject({ sessionState: "closed", state: "ready", reportGeneration: before!.reportGeneration + 1 });
    const totals = await summaries(f);
    expect(Object.keys(totals)).toHaveLength(STUDENTS);
    for (let i = 0; i < STUDENTS; i++) expect(totals[i].totalMs).toBe(EXPECTED_TOTAL_MIN[i] * MIN);
  });

  it("re-projects a closed session after a Coach correction, as before", async () => {
    const f = await fixture();
    await tapThirtyTimes(f);
    await closeAndSettle(f);
    const closed = await reportState(f);
    expect(Object.values(await summaries(f)).map(row => row.totalMs / MIN)).toEqual(EXPECTED_TOTAL_MIN);
    const interval = await f.t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", f.sessionId).eq("studentId", f.ids.students[0])).first());
    // Student 0's first interval (5:55-6:13 PM, 18 min) becomes 6:00-6:20 PM (20 min); their next interval starts at 6:31.
    const result = await f.coach.mutation(api.timeclock.correctInterval, { sessionId: f.sessionId, studentId: f.ids.students[0], originalIntervalId: interval!._id, kind: "replace", inAt: START, outAt: START + 20 * MIN, reason: "Synthetic correction", key: "synthetic-correct-0001" });
    expect(result.ok).toBe(true);
    const pending = await reportState(f);
    expect(pending).toMatchObject({ state: "rebuilding", reportGeneration: closed!.reportGeneration + 1 });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reportState(f)).toMatchObject({ state: "ready", reportGeneration: closed!.reportGeneration + 1 });
    const totals = await summaries(f);
    expect(totals[0].totalMs).toBe((EXPECTED_TOTAL_MIN[0] - 18 + 20) * MIN);
    for (let i = 1; i < STUDENTS; i++) expect(totals[i].totalMs).toBe(EXPECTED_TOTAL_MIN[i] * MIN);
  });
});
