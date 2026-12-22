/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { componentsGeneric, mutationGeneric } from "convex/server";
import { v } from "convex/values";
import aggregate from "@convex-dev/aggregate/test";
import { createTest } from "../testUtils";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { discoverReportMember, invalidateAttendanceSession, projectAttendanceMember, sessionReportFacts } from "./lib/attendanceReports";
import { attendanceNamespace, reportAggregate, studentAttendanceNamespace, studentBuildMinutesNamespace, studentWeekendBuildMinutesNamespace, updateSessionAggregate } from "./lib/reportAggregates";
import { STUDENTS_PER_STEP } from "./attendanceReportMaintenance";

const modules = import.meta.glob("./**/*.ts");
// Each test projects 30 students through the real aggregate component, which can pass the default 5 seconds when the whole suite runs.
vi.setConfig({ testTimeout: 30_000 });
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// Saturday January 16, 2027, 9 AM to noon Chicago, after kickoff. A Required Build day fills all six per-student aggregates. All data is synthetic.
const START = Date.parse("2027-01-16T15:00:00Z"), END = START + 3 * HOUR;
const WEEK = "2027-01-11";
const STUDENTS = 30;
const FAILED = "Attendance evidence needs Coach review before reports can be rebuilt.";

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(END + MIN); });
afterEach(() => { vi.useRealTimers(); });

async function fixture(count = STUDENTS, t = createTest(schema, modules)) {
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "batch-coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, email: "batch-coach@example.invalid", name: "Synthetic Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T05:00:00Z"), permissionVersion: "test", createdBy: coach });
    const students: Id<"students">[] = [];
    for (let i = 0; i < count; i++) students.push(await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic ${i}`, preferredName: `Synthetic ${i}`, email: `batch-${i}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } }));
    return { auth, coach, season, students };
  });
  return { t, ids, coach: t.withIdentity({ subject: `${ids.auth}|session` }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function addSession(f: Fixture, name: string, start = START, { title = `${name} Build day`, requiredOverride = true } = {}) {
  return await f.t.run(async ctx => {
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: name, title, allDay: false, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    return await ctx.db.insert("timeclockSessions", { seasonId: f.ids.season, occurrenceId, state: "open", scheduledStart: start, scheduledEnd: start + 3 * HOUR, effectiveEnd: start + 3 * HOUR, extensionMs: 0, openedAt: start, openedBy: f.ids.coach, revision: 1, needsReview: false, requiredOverride });
  });
}
const interval = (ctx: MutationCtx, f: Fixture, sessionId: Id<"timeclockSessions">, studentId: Id<"students">, inAt: number, outAt?: number) =>
  ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt, outAt, openedBy: f.ids.coach, openCommandKey: `synthetic-${studentId}-${inAt}`, scheduleRevision: 1 });

/** Student i: every third one leaves after 30 minutes; the others stay from minute i to the end, half of them with a 10-minute break. */
async function attend(f: Fixture, sessionId: Id<"timeclockSessions">, start = START) {
  await f.t.run(async ctx => {
    for (const [i, id] of f.ids.students.entries()) {
      const arrived = start + i * MIN;
      if (i % 3 === 0) await interval(ctx, f, sessionId, id, arrived, arrived + 30 * MIN);
      else if (i % 2 === 0) await interval(ctx, f, sessionId, id, arrived);
      else {
        await interval(ctx, f, sessionId, id, arrived, start + 40 * MIN);
        await interval(ctx, f, sessionId, id, start + 50 * MIN);
      }
    }
  });
}
/** The same plan worked out by hand, in minutes. Staying to the end always includes one stretch of over an hour, so it qualifies. */
const plannedMinutes = (i: number) => i % 3 === 0 ? 30 : i % 2 === 0 ? 180 - i : 180 - i - 10;
type Expected = { minutes: number; qualifies: boolean };
const planned = (count = STUDENTS): Expected[] => Array.from({ length: count }, (_, i) => ({ minutes: plannedMinutes(i), qualifies: i % 3 !== 0 }));

const close = (f: Fixture, sessionId: Id<"timeclockSessions">, end = END) => f.t.mutation(internal.timeclock.scheduledClose, { sessionId, expectedRevision: 1, expectedEnd: end });
const finish = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
/** Runs exactly the next scheduled step, leaving the rest of the chain queued. */
async function runNextStep(f: Fixture) { vi.advanceTimersToNextTimer(); await f.t.finishInProgressScheduledFunctions(); }
const steps = (f: Fixture) => f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.includes("continueSession")).length);
const reportState = (f: Fixture, sessionId: Id<"timeclockSessions">) => f.t.run(async ctx => (await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", sessionId)).unique())!);

/** Everything the projection writes, by student number, without IDs. */
async function stored(f: Fixture, sessionId: Id<"timeclockSessions">) {
  return await f.t.run(async ctx => {
    const students = [];
    for (const studentId of f.ids.students) {
      const row = await ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", sessionId).eq("studentId", studentId)).unique();
      const total = await ctx.db.query("attendanceStudentTotals").withIndex("by_seasonId_and_studentId", q => q.eq("seasonId", f.ids.season).eq("studentId", studentId)).unique();
      const member = await ctx.db.query("timeclockAttendanceReportMembers").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", sessionId).eq("studentId", studentId)).unique();
      const counts: Record<string, number> = {};
      for (const day of ["all", "Tuesday", "other", "Required", "Other", "Outreach", "BuildWeekday", "BuildSaturday", "BuildSunday"] as const) counts[day] = await reportAggregate.count(ctx, { namespace: studentAttendanceNamespace(f.ids.season, studentId, day) });
      const { _id, _creationTime, sessionId: _session, studentId: _student, seasonId: _season, ...summary } = row ?? {} as NonNullable<typeof row>;
      void [_id, _creationTime, _session, _student, _season];
      students.push({
        summary: row ? summary : null, total: total ? { totalMs: total.totalMs, weeks: total.weeks } : null, projected: member?.projectedGeneration ?? null, counts,
        build: await reportAggregate.sum(ctx, { namespace: studentBuildMinutesNamespace(f.ids.season, studentId) }),
        weekend: await reportAggregate.sum(ctx, { namespace: studentWeekendBuildMinutesNamespace(f.ids.season, studentId) }),
      });
    }
    const sessions: Record<string, number> = {};
    for (const metric of ["held", "pending", "failed"] as const) for (const day of ["all", "Required", "Other", "Outreach", "BuildSaturday"] as const) sessions[`${metric} ${day}`] = await reportAggregate.count(ctx, { namespace: attendanceNamespace(f.ids.season, metric, day) });
    return { students, sessions };
  });
}
const NO_COUNTS = { all: 0, Tuesday: 0, other: 0, Required: 0, Other: 0, Outreach: 0, BuildWeekday: 0, BuildSaturday: 0, BuildSunday: 0 };
/** The team's meeting counts: the given ones, and zero for every other. */
const sessionCounts = (some: Record<string, number>) => ({ ...Object.fromEntries(["held", "pending", "failed"].flatMap(metric => ["all", "Required", "Other", "Outreach", "BuildSaturday"].map(day => [`${metric} ${day}`, 0]))), ...some });
/** One finished meeting against values worked out from the plan, not from the projection. */
function expectFinished(actual: Awaited<ReturnType<typeof stored>>, expected: Expected[], generation: number) {
  expect(actual.sessions).toEqual(sessionCounts({ "held all": 1, "held Required": 1, "held BuildSaturday": 1 }));
  for (const [i, { minutes, qualifies }] of expected.entries()) {
    const row = actual.students[i], one = qualifies ? 1 : 0;
    expect(row.summary, `student ${i}`).toMatchObject({ totalMs: minutes * MIN, scheduledMs: minutes * MIN, earlyMs: 0, extendedMs: 0, qualifies, required: true, outreach: false, buildDay: "saturday", reportGeneration: generation, sessionState: "closed", needsReview: false });
    expect(row.total, `student ${i}`).toEqual({ totalMs: minutes * MIN, weeks: minutes ? [{ week: WEEK, ms: minutes * MIN }] : [] });
    expect(row.counts, `student ${i}`).toEqual({ ...NO_COUNTS, all: one, other: one, Required: one, BuildSaturday: one });
    expect([row.build, row.weekend, row.projected], `student ${i}`).toEqual([minutes, minutes, generation]);
  }
}

/** The old way: discover everyone, then one student per transaction. */
async function projectOneByOne(f: Fixture, sessionId: Id<"timeclockSessions">, upTo = STUDENTS) {
  const generation = (await reportState(f, sessionId)).reportGeneration;
  await f.t.run(async ctx => { for (const id of f.ids.students) await discoverReportMember(ctx, sessionId, id, generation); });
  let cursor: string | null = null;
  for (let i = 0; i < upTo; i++) cursor = await f.t.run(async ctx => {
    const session = (await ctx.db.get(sessionId))!;
    const page = await ctx.db.query("timeclockAttendanceReportMembers").withIndex("by_sessionId_and_reportGeneration", q => q.eq("sessionId", sessionId).eq("reportGeneration", generation)).paginate({ numItems: 1, cursor });
    for (const member of page.page) {
      await projectAttendanceMember(ctx, session, await sessionReportFacts(ctx, session), member.studentId, generation);
      await ctx.db.patch(member._id, { projectedGeneration: generation });
    }
    return page.continueCursor;
  });
  return cursor;
}

/** The whole old way: every student one by one, then the session marked ready. Never runs the queued steps. */
async function rebuildOneByOne(f: Fixture, sessionId: Id<"timeclockSessions">) {
  await projectOneByOne(f, sessionId);
  await f.t.run(async ctx => {
    const state = (await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", sessionId)).unique())!;
    await ctx.db.patch(state._id, { state: "ready" });
    await updateSessionAggregate(ctx, state, (await ctx.db.get(state._id))!);
  });
}

describe("closing a meeting in batches", () => {
  it("closes 30 students in at most 8 steps with the same values as one student at a time", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic");
    await attend(f, sessionId);
    await close(f, sessionId);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "rebuilding" });
    await finish(f);
    expect(await steps(f)).toBeLessThanOrEqual(8);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", processed: STUDENTS, cursor: null });
    const batched = await stored(f, sessionId);
    expectFinished(batched, planned(), 1);

    const old = await fixture(), oldSession = await addSession(old, "Synthetic");
    await attend(old, oldSession);
    await close(old, oldSession);
    await rebuildOneByOne(old, oldSession);
    expect(batched).toEqual(await stored(old, oldSession));
  });

  const TUESDAY = START - 4 * DAY;
  type Kind = { name: string; start?: number; title?: string; requiredOverride?: boolean; change?: { state?: "cancelled"; needsReview?: boolean }; held: Record<string, number>; counted: string[]; build: boolean };
  it.each<Kind>([
    { name: "an Outreach meeting", title: "Synthetic Outreach", held: { "held all": 1, "held Outreach": 1 }, counted: ["all", "other", "Outreach"], build: false },
    { name: "a plain Tuesday meeting that is not Build", start: TUESDAY, title: "Synthetic meeting", requiredOverride: false, held: { "held all": 1, "held Other": 1 }, counted: ["all", "Tuesday", "Other"], build: false },
    // These two are first projected as a normal meeting, so every page also has to take its students' earlier values out again.
    { name: "a meeting marked needs review", change: { needsReview: true }, held: {}, counted: [], build: true },
    { name: "a cancelled meeting", change: { state: "cancelled", needsReview: true }, held: {}, counted: [], build: true },
  ])("gives $name the same values as one student at a time", async ({ start = START, title, requiredOverride, change, held, counted, build }) => {
    const run = async (rebuild: (f: Fixture, sessionId: Id<"timeclockSessions">) => Promise<unknown>) => {
      const f = await fixture(), sessionId = await addSession(f, "Synthetic", start, { title, requiredOverride });
      await attend(f, sessionId, start);
      await close(f, sessionId, start + 3 * HOUR);
      await rebuild(f, sessionId);
      if (change) {
        expect((await stored(f, sessionId)).sessions["held all"]).toBe(1);
        await f.t.run(async ctx => { await ctx.db.patch(sessionId, { ...change, revision: 3 }); await invalidateAttendanceSession(ctx, sessionId); });
        await rebuild(f, sessionId);
      }
      expect(await reportState(f, sessionId)).toMatchObject({ state: "ready" });
      return await stored(f, sessionId);
    };
    const batched = await run(finish);
    expect(batched.sessions).toEqual(sessionCounts(held));
    for (const [i, { minutes, qualifies }] of planned().entries()) {
      const row = batched.students[i], counts = qualifies ? Object.fromEntries(counted.map(day => [day, 1])) : {};
      expect(row.summary, `student ${i}`).toMatchObject({ totalMs: minutes * MIN, qualifies, buildDay: build ? "saturday" : null, sessionState: change?.state ?? "closed", needsReview: change?.needsReview ?? false });
      expect(row.counts, `student ${i}`).toEqual({ ...NO_COUNTS, ...counts });
      expect([row.build, row.weekend], `student ${i}`).toEqual([0, 0]);
      expect(row.total, `student ${i}`).toEqual(change ? { totalMs: 0, weeks: [] } : { totalMs: minutes * MIN, weeks: [{ week: WEEK, ms: minutes * MIN }] });
    }
    expect(batched).toEqual(await run(rebuildOneByOne));
  });

  it("stays rebuilding between pages and shows no finished totals", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic");
    await attend(f, sessionId);
    await f.coach.mutation(api.attendanceReportMaintenance.start, {});
    await finish(f);
    await close(f, sessionId);
    for (let i = 0; i < 3; i++) await runNextStep(f);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "rebuilding", phase: "verify", processed: STUDENTS_PER_STEP });
    const view = () => f.coach.query(api.dashboardReports.familyAttendance, { studentId: f.ids.students[1], asOf: END + HOUR });
    expect(await view()).toMatchObject({ state: "updating", verified: null });
    await finish(f);
    expect(await view()).toMatchObject({ state: "ready", verified: { sessionsHeld: 1, sessionsAttended: 1 } });
  });

  it("writes nothing of a page with a student who cannot be projected, and Recalculate attendance repairs it", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic"), bad = STUDENTS_PER_STEP + 4;
    await attend(f, sessionId);
    const overlap = await f.t.run(ctx => interval(ctx, f, sessionId, f.ids.students[bad], START + (bad + 1) * MIN, START + (bad + 5) * MIN));
    await close(f, sessionId);
    await finish(f);
    const state = await reportState(f, sessionId);
    expect(state).toMatchObject({ state: "failed", phase: "verify", processed: STUDENTS_PER_STEP });
    expect(state.lastError).toContain(FAILED);
    const failed = await stored(f, sessionId);
    expect(failed.sessions).toMatchObject({ "held all": 0, "pending all": 0, "failed all": 1 });
    for (const [i, row] of failed.students.entries()) {
      if (i < STUDENTS_PER_STEP) expect(row.projected, `student ${i}`).toBe(1);
      else expect(row, `student ${i}`).toEqual({ summary: null, total: null, projected: null, counts: NO_COUNTS, build: 0, weekend: 0 });
    }
    await f.t.run(ctx => ctx.db.delete(overlap));
    await f.coach.mutation(api.attendanceReportMaintenance.start, {});
    await finish(f);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready" });
    expectFinished(await stored(f, sessionId), planned(), 2);
  });

  it("ends with the right totals after corrections between pages, for a student already projected and one still waiting", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic"), done = 2, waiting = STUDENTS_PER_STEP + 4;
    await attend(f, sessionId);
    await close(f, sessionId);
    for (let i = 0; i < 3; i++) await runNextStep(f);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "rebuilding", processed: STUDENTS_PER_STEP });
    const intervals = await f.t.run(async ctx => await Promise.all([done, waiting].map(i => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", sessionId).eq("studentId", f.ids.students[i])).first())));
    const correct = { sessionId, reason: "Synthetic correction" };
    expect(await f.coach.mutation(api.timeclock.correctInterval, { ...correct, studentId: f.ids.students[done], originalIntervalId: intervals[0]!._id, kind: "void", key: "synthetic-correct-0001" })).toMatchObject({ ok: true });
    expect(await f.coach.mutation(api.timeclock.correctInterval, { ...correct, studentId: f.ids.students[waiting], originalIntervalId: intervals[1]!._id, kind: "replace", inAt: START, outAt: START + 90 * MIN, key: "synthetic-correct-0002" })).toMatchObject({ ok: true });
    await finish(f);
    const expected = planned();
    expected[done] = { minutes: 0, qualifies: false };
    expected[waiting] = { minutes: 90, qualifies: true };
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", reportGeneration: 3, processed: STUDENTS });
    expectFinished(await stored(f, sessionId), expected, 3);
  });

  it("restarts under a new session revision between pages and lets the old chain stop", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic");
    await attend(f, sessionId);
    await close(f, sessionId);
    for (let i = 0; i < 3; i++) await runNextStep(f);
    await f.t.run(async ctx => { await ctx.db.patch(sessionId, { revision: 3 }); await invalidateAttendanceSession(ctx, sessionId); });
    await finish(f);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", sessionRevision: 3, processed: STUDENTS });
    const after = await stored(f, sessionId);
    expectFinished(after, planned(), 2);
    expect(after.students.every(row => row.summary?.sessionRevision === 3)).toBe(true);
  });

  it("finishes two meetings that close together and share every student", async () => {
    const f = await fixture(), first = await addSession(f, "First"), second = await addSession(f, "Second", START + 4 * HOUR);
    await attend(f, first);
    await attend(f, second, START + 4 * HOUR);
    await close(f, first);
    await close(f, second, END + 4 * HOUR);
    await finish(f);
    for (const id of [first, second]) expect(await reportState(f, id)).toMatchObject({ state: "ready", processed: STUDENTS });
    const { students, sessions } = await stored(f, first);
    expect(sessions).toMatchObject({ "held all": 2, "pending all": 0, "failed all": 0 });
    for (const [i, row] of students.entries()) {
      expect(row.total, `student ${i}`).toEqual({ totalMs: 2 * plannedMinutes(i) * MIN, weeks: [{ week: WEEK, ms: 2 * plannedMinutes(i) * MIN }] });
      expect([row.counts.all, row.build], `student ${i}`).toEqual([i % 3 ? 2 : 0, 2 * plannedMinutes(i)]);
    }
  });
});

describe("steps the old code scheduled before the deploy", () => {
  /** Puts the state where the old code left it, with its next step queued. */
  async function queueOldStep(f: Fixture, sessionId: Id<"timeclockSessions">, phase: "originals" | "corrections" | "verify", cursor: string | null, processed: number) {
    await f.t.run(async ctx => {
      const state = (await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", sessionId)).unique())!;
      await ctx.db.patch(state._id, { phase, cursor, processed });
      await ctx.scheduler.runAfter(0, internal.attendanceReportMaintenance.continueSession, { sessionId, expectedGeneration: state.reportGeneration, expectedSessionRevision: state.sessionRevision, expectedPhase: phase, expectedCursor: cursor });
    });
  }

  it("finishes a one-student verify page from its cursor", async () => {
    const f = await fixture(), sessionId = await addSession(f, "Synthetic");
    await attend(f, sessionId);
    await close(f, sessionId);
    const cursor = await projectOneByOne(f, sessionId, 7);
    await queueOldStep(f, sessionId, "verify", cursor, 7);
    await finish(f);
    // 30 processed, not 37: the first seven students were not projected again.
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", processed: STUDENTS });
    expectFinished(await stored(f, sessionId), planned(), 1);
  });

  it("finishes a twenty-row discovery page from its cursor, and the corrections phase", async () => {
    for (const phase of ["originals", "corrections"] as const) {
      const f = await fixture(), sessionId = await addSession(f, "Synthetic");
      await attend(f, sessionId);
      await close(f, sessionId);
      const cursor = await f.t.run(async ctx => {
        const page = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", sessionId)).paginate({ numItems: phase === "originals" ? 20 : 100, cursor: null });
        for (const row of page.page) await discoverReportMember(ctx, sessionId, row.studentId, 1);
        return page.continueCursor;
      });
      await queueOldStep(f, sessionId, phase, phase === "originals" ? cursor : null, 0);
      await finish(f);
      expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", processed: STUDENTS });
      expectFinished(await stored(f, sessionId), planned(), 1);
    }
  });
});

describe("cost of one step", () => {
  // Convex's documented limits per transaction: https://docs.convex.dev/production/state/limits
  const LIMITS = { databaseQueries: 4_096, documentsRead: 32_000, documentsWritten: 16_000, bytesRead: 16 * 2 ** 20, bytesWritten: 16 * 2 ** 20 };
  // The most expensive history found by trying every meeting of every length up to 300: 242 meetings in date order, rebuilding the 90th.
  const MEETINGS = 242, THIS_ONE = 90;

  /** Test-only function inside the aggregate component: gives other namespaces a copy of one finished tree, far faster than inserting it again. */
  const copyTree = mutationGeneric({
    args: { from: v.string(), to: v.array(v.string()) }, returns: v.null(),
    handler: async (ctx, args) => {
      const tree = (namespace: string) => ctx.db.query("btree").withIndex("by_namespace", q => q.eq("namespace", namespace)).unique();
      const source = (await tree(args.from))!;
      const copy = async (id: typeof source.root): Promise<typeof source.root> => {
        const node = (await ctx.db.get(id))!, subtrees = [];
        for (const child of node.subtrees) subtrees.push(await copy(child));
        return await ctx.db.insert("btreeNode", { items: node.items, subtrees, ...(node.aggregate ? { aggregate: node.aggregate } : {}) });
      };
      for (const namespace of args.to) {
        const root = await copy(source.root), old = await tree(namespace);
        if (old) await ctx.db.patch(old._id, { root });
        else await ctx.db.insert("btree", { root, namespace, maxNodeSize: source.maxNodeSize });
      }
      return null;
    },
  });

  /** A page of students who all have the most expensive history in all six aggregates, one step before their projection. */
  async function worstPage() {
    const t = convexTest(schema, modules);
    t.registerComponent("reportAggregates", aggregate.schema, { ...aggregate.modules, "./component/copyTree.ts": async () => ({ copyTree }) });
    const f = await fixture(STUDENTS_PER_STEP, t), sessionId = await addSession(f, "Synthetic");
    await f.t.run(async ctx => { for (const id of f.ids.students) await interval(ctx, f, sessionId, id, START); });
    await close(f, sessionId);
    await finish(f);
    for (let n = 1; n <= MEETINGS; n++) await f.t.run(ctx => reportAggregate.insert(ctx, { namespace: "template", key: START + (n - THIS_ONE) * DAY, id: n === THIS_ONE ? sessionId : `meeting-${n}`, sumValue: 180 }));
    const days = ["all", "other", "Required", "BuildSaturday"] as const, season = f.ids.season;
    const to = [...days.map(day => attendanceNamespace(season, "held", day)), ...f.ids.students.flatMap(id => [...days.map(day => studentAttendanceNamespace(season, id, day)), studentBuildMinutesNamespace(season, id), studentWeekendBuildMinutesNamespace(season, id)])];
    await f.t.run(ctx => ctx.runMutation(componentsGeneric().reportAggregates.copyTree.copyTree as never, { from: "template", to } as never));
    await f.t.run(ctx => invalidateAttendanceSession(ctx, sessionId));
    for (let i = 0; i < 2; i++) await runNextStep(f);
    expect(await reportState(f, sessionId)).toMatchObject({ state: "rebuilding", phase: "verify", processed: 0 });
    return { f, sessionId };
  }
  it("fits a page of worst-case students in half of the limits", async () => {
    const { f, sessionId } = await worstPage(), state = await reportState(f, sessionId);
    const used = await f.t.run(async ctx => {
      await ctx.runMutation(internal.attendanceReportMaintenance.continueSession, { sessionId, expectedGeneration: state.reportGeneration, expectedSessionRevision: state.sessionRevision, expectedPhase: state.phase, expectedCursor: state.cursor });
      return await ctx.meta.getTransactionMetrics();
    });
    expect(await reportState(f, sessionId)).toMatchObject({ state: "ready", processed: STUDENTS_PER_STEP });
    const after = await stored(f, sessionId);
    expect(after.students.every(row => row.counts.all === MEETINGS && row.counts.BuildSaturday === MEETINGS && row.build === MEETINGS * 180 && row.weekend === MEETINGS * 180 && row.projected === 2)).toBe(true);
    // More than 1,700 shows the history really is the expensive one.
    expect(used.databaseQueries.used).toBeGreaterThan(1_700);
    for (const [name, limit] of Object.entries(LIMITS)) expect(used[name as keyof typeof LIMITS].used, name).toBeLessThan(limit / 2);
  });
});
