/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { clockRowFor, clockSingle, previewAgain, singleTapRequest, statusQueryFor } from "../apps/timeclock/src/tapFlow";

const modules = import.meta.glob("./**/*.ts");
const SEASON_START = Date.UTC(2026, 8, 1);

async function fixture(size: number) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "activity-coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, email: "activity-coach@example.invalid", name: "Synthetic Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: SEASON_START, permissionVersion: "DRAFT", createdBy: coach });
    const student = (i: number, extra: { active?: boolean; structuredNameReviewed?: boolean } = {}) => ctx.db.insert("students", { seasonId: season, legalName: `Synthetic ${i}`, firstName: "Synthetic", lastName: `Student${String(i).padStart(3, "0")}`, structuredNameReviewed: extra.structuredNameReviewed ?? true, preferredName: "", email: "synthetic@example.invalid", subteam: "Build", active: extra.active ?? true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    const students: Id<"students">[] = [];
    for (let i = 0; i < size; i++) students.push(await student(i));
    const unreviewed = await student(900, { structuredNameReviewed: false });
    const inactive = await student(901, { active: false });
    const start = Date.now() - 60_000, end = start + 2 * 60 * 60_000;
    const session = async (title: string, state: "open" | "closed" = "open", at = start, until = end) => {
      const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: season, source: "manual", sourceKey: `activity-${title}`, title, allDay: false, scheduledStart: at, scheduledEnd: until, cancelled: false, observedAt: at, revision: 1, needsReview: false });
      return await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: season, state, scheduledStart: at, scheduledEnd: until, effectiveEnd: until, extensionMs: 0, revision: 1, openedAt: at, openedBy: coach, needsReview: false, ...(state === "closed" ? { closedAt: until } : {}) });
    };
    return { auth, coach, season, students, unreviewed, inactive, a: await session("Selected"), b: await session("Other"), c: await session("Finished", "closed", SEASON_START + 3_600_000, SEASON_START + 7_200_000) };
  });
  return { t, ids, coach: t.withIdentity({ subject: `${ids.auth}|activity` }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let keySeq = 0;
const key = () => `activity-key-${String(++keySeq).padStart(6, "0")}`;
const activity = (f: Fixture, sessionId: Id<"timeclockSessions">) => f.coach.query(api.timeclockRoster.clockActivity, { sessionId });
/** The kiosk's one-call tap: expected state from the live status, sent straight to clockGroup. */
async function tap(f: Fixture, sessionId: Id<"timeclockSessions">, studentId: Id<"students">, mode: "in" | "out") {
  const status = await activity(f, sessionId);
  const request = singleTapRequest(mode, clockRowFor(new Map(status.students.map(r => [r.studentId, r])), studentId), status.revision);
  if (!request) return { ok: false, code: "PREVIEW" };
  return await f.coach.mutation(api.timeclock.clockGroup, { sessionId, mode, expectedRevision: request.sessionRevision, expected: request.expected, key: key() });
}
async function measure(f: Fixture, reference: typeof api.timeclockRoster.clockActivity | typeof api.timeclockRoster.clockStatus, sessionId: Id<"timeclockSessions">) {
  return await f.coach.run(async ctx => {
    await ctx.runQuery(reference, { sessionId });
    const metrics = await ctx.meta.getTransactionMetrics();
    return { documentsRead: metrics.documentsRead.used, databaseQueries: metrics.databaseQueries.used };
  });
}

describe("clockActivity reads", () => {
  it("stays under 80 documents at 60 students after 30 taps and ignores past sessions", async () => {
    const f = await fixture(60);
    for (const studentId of f.ids.students.slice(0, 30)) expect((await tap(f, f.ids.a, studentId, "in")).ok).toBe(true);
    const fresh = await measure(f, api.timeclockRoster.clockActivity, f.ids.a);
    const legacy = await measure(f, api.timeclockRoster.clockStatus, f.ids.a);
    expect(fresh.documentsRead).toBeLessThanOrEqual(80);
    // Five more out-and-in cycles for the same 30 students in the same event: still one document per student.
    for (let cycle = 0; cycle < 5; cycle++) for (const mode of ["out", "in"] as const) for (const studentId of f.ids.students.slice(0, 30)) expect((await tap(f, f.ids.a, studentId, mode)).ok).toBe(true);
    const cycled = await measure(f, api.timeclockRoster.clockActivity, f.ids.a);
    expect(cycled.documentsRead).toBe(fresh.documentsRead);
    // Thirty finished sessions earlier in the season, each with a closed visit for every student.
    await f.t.run(async ctx => {
      for (let s = 0; s < 30; s++) {
        const at = SEASON_START + s * 86_400_000;
        const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: `past-${s}`, title: `Past ${s}`, allDay: false, scheduledStart: at, scheduledEnd: at + 7_200_000, cancelled: false, observedAt: at, revision: 1, needsReview: false });
        const sessionId = await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: f.ids.season, state: "closed", scheduledStart: at, scheduledEnd: at + 7_200_000, effectiveEnd: at + 7_200_000, extensionMs: 0, revision: 2, openedAt: at, openedBy: f.ids.coach, closedAt: at + 7_200_000, needsReview: false });
        for (const studentId of f.ids.students) await ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt: at, outAt: at + 3_600_000, openedBy: f.ids.coach, openCommandKey: `past-${s}`, scheduleRevision: 1 });
      }
    });
    const withHistory = await measure(f, api.timeclockRoster.clockActivity, f.ids.a);
    expect(withHistory.documentsRead).toBe(fresh.documentsRead);
    console.info("clockActivity vs clockStatus, 60 students, 30 taps", { clockActivity: fresh, clockStatus: legacy, clockActivityAfter5Cycles: cycled, clockActivityWith30PastSessions: withHistory });
  }, 120_000);
});

type Scenario = { name: string; setup: (f: Fixture) => Promise<void>; subject: (f: Fixture) => Id<"students">; expected: { status: "in" | "out" | "no_activity"; active: "a" | "b" | null; hasConflict: boolean } | "hidden" };
const visit = (f: Fixture, sessionId: Id<"timeclockSessions">, studentId: Id<"students">, open: boolean, lock = open) => f.t.run(async ctx => {
  const id = await ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt: Date.now() - 30_000, ...(open ? {} : { outAt: Date.now() - 10_000 }), openedBy: f.ids.coach, openCommandKey: "synthetic-visit", scheduleRevision: 1 });
  if (lock) await ctx.db.insert("timeclockStudentLocks", { studentId, sessionId, intervalId: id });
  return id;
});
const first = (f: Fixture) => f.ids.students[0];
const scenarios: Scenario[] = [
  { name: "no activity", setup: async () => {}, subject: first, expected: { status: "no_activity", active: null, hasConflict: false } },
  { name: "clocked in", setup: async f => { await tap(f, f.ids.a, first(f), "in"); }, subject: first, expected: { status: "in", active: "a", hasConflict: false } },
  { name: "clocked out", setup: async f => { await tap(f, f.ids.a, first(f), "in"); await tap(f, f.ids.a, first(f), "out"); }, subject: first, expected: { status: "out", active: null, hasConflict: false } },
  { name: "several visits, back in", setup: async f => { for (const mode of ["in", "out", "in", "out", "in"] as const) await tap(f, f.ids.a, first(f), mode); }, subject: first, expected: { status: "in", active: "a", hasConflict: false } },
  { name: "in another open event", setup: async f => { await tap(f, f.ids.b, first(f), "in"); }, subject: first, expected: { status: "no_activity", active: "b", hasConflict: true } },
  { name: "out here, now in another event", setup: async f => { await tap(f, f.ids.a, first(f), "in"); await tap(f, f.ids.a, first(f), "out"); await tap(f, f.ids.b, first(f), "in"); }, subject: first, expected: { status: "out", active: "b", hasConflict: true } },
  { name: "stale lock to a closed session", setup: async f => { await visit(f, f.ids.c, first(f), true); }, subject: first, expected: { status: "no_activity", active: null, hasConflict: false } },
  { name: "lock to a closed visit", setup: async f => { await visit(f, f.ids.a, first(f), false, true); }, subject: first, expected: { status: "out", active: null, hasConflict: false } },
  { name: "lock to another student's visit", setup: async f => { const other = await visit(f, f.ids.a, f.ids.students[1], true, false); await f.t.run(async ctx => { await ctx.db.insert("timeclockStudentLocks", { studentId: first(f), sessionId: f.ids.a, intervalId: other }); }); }, subject: first, expected: { status: "no_activity", active: null, hasConflict: false } },
  { name: "selected session closed with an open pointer", setup: async f => { await visit(f, f.ids.a, first(f), true); await f.t.run(ctx => ctx.db.patch(f.ids.a, { state: "closed", closedAt: Date.now() })); }, subject: first, expected: { status: "out", active: null, hasConflict: false } },
  { name: "unreviewed student with an open visit", setup: async f => { await visit(f, f.ids.a, f.ids.unreviewed, true); }, subject: f => f.ids.unreviewed, expected: "hidden" },
  { name: "inactive student with an open visit", setup: async f => { await visit(f, f.ids.a, f.ids.inactive, true); }, subject: f => f.ids.inactive, expected: "hidden" },
];

describe("clockActivity matches clockStatus for the operator roster", () => {
  it.each(scenarios)("$name", async ({ setup, subject, expected }) => {
    const f = await fixture(4);
    await setup(f);
    const legacy = await f.coach.query(api.timeclockRoster.clockStatus, { sessionId: f.ids.a });
    const sparse = await activity(f, f.ids.a);
    const roster = await f.coach.query(api.timeclockRoster.list, {});
    expect({ sessionId: sparse.sessionId, state: sparse.state, revision: sparse.revision }).toEqual({ sessionId: legacy.sessionId, state: legacy.state, revision: legacy.revision });
    // The kiosk shows the roster joined to the activity rows; that view must equal clockStatus row for row.
    const rows = new Map(sparse.students.map(r => [r.studentId, r]));
    expect(roster.students.map(s => clockRowFor(rows, s.studentId))).toEqual(roster.students.map(s => legacy.students.find(r => r.studentId === s.studentId)));
    expect(roster.students).toHaveLength(legacy.students.length);
    const id = subject(f);
    if (expected === "hidden") {
      expect(roster.students.some(s => s.studentId === id)).toBe(false);
      expect(legacy.students.some(s => s.studentId === id)).toBe(false);
      return;
    }
    const row = clockRowFor(rows, id);
    expect({ status: row.status, active: row.activeSessionId === null ? null : row.activeSessionId === f.ids.a ? "a" : "b", hasConflict: row.hasConflict }).toEqual(expected);
    expect(row.activeIntervalId === null).toBe(expected.active === null);
  }, 20_000);
});

describe("single-student tap", () => {
  it.each([
    { name: "no conflict: one clockGroup call", request: true, result: { ok: true }, sends: 1, previews: 0 },
    { name: "conflict shown: preview only", request: false, result: { ok: true }, sends: 0, previews: 1 },
    { name: "server reports a transfer: preview after the call", request: true, result: { ok: false, code: "TRANSFER_REQUIRED" }, sends: 1, previews: 1 },
    { name: "stale status: preview after the call", request: true, result: { ok: false, code: "STALE_STUDENT" }, sends: 1, previews: 1 },
    { name: "other refusal: no preview", request: true, result: { ok: false, code: "EVENT_CAPACITY" }, sends: 1, previews: 0 },
    { name: "lost response: no preview", request: true, result: undefined, sends: 1, previews: 0 },
  ])("$name", async ({ request, result, sends, previews }) => {
    const send = vi.fn(async () => result);
    const preview = vi.fn(async () => {});
    await clockSingle(request ? { direct: true } : null, { send, preview });
    expect(send).toHaveBeenCalledTimes(sends);
    expect(preview).toHaveBeenCalledTimes(previews);
  });

  it("uses the live status as expected state and never transfers without the preview", async () => {
    const f = await fixture(2);
    const [s1, s2] = f.ids.students;
    // Shown in another event: no direct request; the preview names the conflict for the transfer step.
    await tap(f, f.ids.b, s1, "in");
    expect(await tap(f, f.ids.a, s1, "in")).toEqual({ ok: false, code: "PREVIEW" });
    expect((await f.coach.query(api.timeclock.previewGroup, { sessionId: f.ids.a, studentIds: [s1] }))).toMatchObject({ ok: true, conflicts: [{ studentId: s1, sessionId: f.ids.b }] });
    // Status read before another console clocks the student elsewhere: the server refuses, the kiosk previews again.
    const status = await activity(f, f.ids.a);
    const request = singleTapRequest("in", clockRowFor(new Map(status.students.map(r => [r.studentId, r])), s2), status.revision)!;
    await tap(f, f.ids.b, s2, "in");
    const refused = await f.coach.mutation(api.timeclock.clockGroup, { sessionId: f.ids.a, mode: "in", expectedRevision: request.sessionRevision, expected: request.expected, key: key() });
    expect(refused.ok).toBe(false);
    expect(previewAgain(refused.code)).toBe(true);
    expect((await activity(f, f.ids.a)).students.find(r => r.studentId === s2)).toMatchObject({ status: "no_activity", activeSessionId: f.ids.b, hasConflict: true });
  }, 20_000);
});

describe("release safety", () => {
  it.each([
    { name: "console state still loading", consoleState: undefined, query: null },
    { name: "backend without clockActivity (no field)", consoleState: {}, query: "clockStatus" },
    { name: "backend with clockActivity", consoleState: { activityStatus: true as const }, query: "clockActivity" },
  ])("kiosk status query: $name", ({ consoleState, query }) => {
    expect(statusQueryFor(consoleState)).toBe(query);
  });

  it("consoleStatus reports the clockActivity capability with and without a selected event", async () => {
    const f = await fixture(1);
    const profileId = "activity-profile-0001";
    expect(await f.coach.query(api.timeclock.consoleStatus, { profileId })).toMatchObject({ selectedSessionId: null, activityStatus: true });
    expect((await f.coach.mutation(api.timeclock.selectConsole, { profileId, expectedRevision: 0, selectedSessionId: f.ids.a })).ok).toBe(true);
    expect(await f.coach.query(api.timeclock.consoleStatus, { profileId })).toMatchObject({ selectedSessionId: f.ids.a, session: { title: "Selected" }, activityStatus: true });
  }, 20_000);

  it.each([
    { name: "deactivated", change: { active: false } },
    { name: "name needs review", change: { structuredNameReviewed: false } },
  ])("a tap for a student removed from the roster ($name) returns STUDENT_UNAVAILABLE and changes nothing", async ({ change }) => {
    const f = await fixture(1);
    const [studentId] = f.ids.students;
    await f.t.run(ctx => ctx.db.patch(studentId, change));
    const result = await f.coach.mutation(api.timeclock.clockGroup, { sessionId: f.ids.a, mode: "in", expectedRevision: 1, expected: [{ studentId, intervalId: null, sessionId: null }], key: key() });
    expect(result).toMatchObject({ ok: false, code: "STUDENT_UNAVAILABLE", studentId });
    expect(previewAgain(result.code)).toBe(false);
    expect(await f.t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", f.ids.a).eq("studentId", studentId)).first())).toBeNull();
  }, 20_000);
});
