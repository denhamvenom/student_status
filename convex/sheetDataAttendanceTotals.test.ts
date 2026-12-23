/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FunctionReference } from "convex/server";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { attendanceWeekday, invalidateAttendanceSession } from "./lib/attendanceReports";
import { ensureStudentTotals, startStudentTotals, TOTALS_FILL_STALLED_MS, TOTALS_FILL_STUDENTS, TOTALS_RECHECK_MS, updateStudentTotals } from "./lib/attendanceTotals";
import { updateSessionAggregate, updateStudentAttendanceAggregate } from "./lib/reportAggregates";
import schema from "./schema";
import { attendanceTabs } from "./sheetKinds/attendance";
import { ATTENDANCE_NOT_READY, load } from "./sheetData/attendance";

const modules = import.meta.glob("./**/*.ts");
const hour = 3_600_000;
const DAY = 24 * hour;
const SEASON_START = Date.parse("2026-09-01T05:00:00Z");
const at = (date: string) => Date.parse(`${date}T23:00:00Z`);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse("2027-06-30T17:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type Ctx = Parameters<Parameters<ReturnType<typeof createTest>["run"]>[0]>[0];
const addStudent = (ctx: Ctx, seasonId: Id<"seasons">, i: number) => ctx.db.insert("students", { seasonId, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, legalName: `Student ${String(i).padStart(3, "0")} Synthetic`, preferredName: `S${i}`, email: `s${i}@example.invalid`, subteam: ["Build", "Programming", "Business"][i % 3] });

async function fixture(students: number) {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, name: "Casey Coach", email: "coach@example.invalid", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026-27", year: 2027, startsAt: SEASON_START, status: "active", permissionVersion: "DRAFT", createdBy: coach });
    const list: Id<"students">[] = [];
    for (let i = 0; i < students; i++) list.push(await addStudent(ctx, season, i));
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    return { auth, coach, season, students: list };
  });
  return { t, ids, coach: t.withIdentity({ subject: `${ids.auth}|session` }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const finish = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
type Visit = { student: Id<"students">; ms: number };

/** An open meeting with its clock-ins. Like taps after PR #155, nothing touches the report state before the meeting closes. */
async function openMeeting(f: Fixture, title: string, start: number, visits: Visit[]) {
  return await f.t.run(async ctx => {
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: `${start}-${title}`, title, allDay: false, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    const end = start + 2 * hour;
    const session = await ctx.db.insert("timeclockSessions", { seasonId: f.ids.season, occurrenceId, state: "open", scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: f.ids.coach, needsReview: false });
    const intervals: Id<"timeclockIntervals">[] = [];
    for (const [i, visit] of visits.entries()) intervals.push(await ctx.db.insert("timeclockIntervals", { sessionId: session, studentId: visit.student, inAt: start, outAt: start + visit.ms, openedBy: f.ids.coach, openCommandKey: `${start}-${i}`, scheduleRevision: 1 }));
    return { session, intervals, start, end };
  });
}
/** Closes it the way the app does, then lets every report step run. */
async function meeting(f: Fixture, title: string, start: number, visits: Visit[]) {
  const made = await openMeeting(f, title, start, visits);
  await f.t.mutation(internal.timeclock.scheduledClose, { sessionId: made.session, expectedRevision: 1, expectedEnd: made.end });
  await finish(f);
  return made;
}

const fill = (f: Fixture) => f.t.run(ctx => ctx.db.query("attendanceStudentTotalsBackfills").withIndex("by_key", q => q.eq("key", "v1")).unique());
const setFill = (f: Fixture, state: "running" | "complete") => f.t.run(async ctx => {
  const row = await ctx.db.query("attendanceStudentTotalsBackfills").withIndex("by_key", q => q.eq("key", "v1")).unique();
  const fields = { key: "v1" as const, state, cursor: null, processed: 0, corrected: 0, updatedAt: Date.now() };
  if (row) await ctx.db.replace(row._id, fields); else await ctx.db.insert("attendanceStudentTotalsBackfills", fields);
});
const loadFrom = (f: Fixture, seasonId: Id<"seasons">) => load({ runQuery: (ref: FunctionReference<"query", "internal">, args: Record<string, unknown>) => f.t.query(ref, args) } as unknown as ActionCtx, { seasonId, eventId: null });

/** The old builder (summaries) and the new one (totals) must give the same data and file, and the stored totals must match the summaries. */
async function expectSameFile(f: Fixture, seasonId = f.ids.season) {
  await setFill(f, "running");
  const old = await loadFrom(f, seasonId);
  await setFill(f, "complete");
  const now = await loadFrom(f, seasonId);
  expect(now).toEqual(old);
  expect(attendanceTabs(now)).toEqual(attendanceTabs(old));
  await f.t.run(ctx => startStudentTotals(ctx, "checking"));
  await finish(f);
  expect(await fill(f)).toMatchObject({ state: "complete", corrected: 0 });
  return new Map(now.students.map(student => [student.name.slice(8, 11), student.totalMs / hour]));
}

describe("attendance spreadsheet from per-student totals", () => {
  it("writes the same file as the per-session builder after every path that changes attendance", async () => {
    const f = await fixture(4);
    const [a, b, c, d] = f.ids.students;
    let key = 0;
    const correct = async (sessionId: Id<"timeclockSessions">, studentId: Id<"students">, change: { kind: "add" | "replace" | "void"; originalIntervalId?: Id<"timeclockIntervals">; inAt?: number; outAt?: number }) => {
      expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId, studentId, ...change, reason: "Synthetic correction", key: `correction-key-${++key}` })).toMatchObject({ ok: true });
      await finish(f);
    };

    // Close, across subteams, weeks (one with no meetings between), Outreach, a Build day after kickoff and the November clock change.
    const first = await meeting(f, "Tuesday", at("2026-10-13"), [{ student: a, ms: 2 * hour }, { student: b, ms: hour / 2 }]);
    await meeting(f, "Park Outreach", at("2026-11-01"), [{ student: b, ms: 1.5 * hour }]);
    await meeting(f, "Build meeting", at("2027-01-12"), [{ student: a, ms: 1.5 * hour }, { student: d, ms: hour + 59_999 }]);
    const last = await meeting(f, "Thursday", at("2026-12-03"), [{ student: c, ms: hour }, { student: d, ms: 2 * hour }]);
    // Cancelled while open, with time already clocked: none of it counts.
    const cancelled = await openMeeting(f, "Cancelled", at("2026-10-15"), [{ student: a, ms: hour }, { student: c, ms: hour }]);
    await f.t.mutation(internal.timeclock.continueClose, { sessionId: cancelled.session, expectedRevision: 1, at: cancelled.start + hour, reason: "calendar_cancelled", cancelled: true });
    await finish(f);
    const uncounted = await f.t.run(ctx => ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", cancelled.session)).collect());
    expect(uncounted.map(row => [row.sessionState, row.totalMs])).toEqual([["cancelled", hour], ["cancelled", hour]]);
    expect(Object.fromEntries(await expectSameFile(f))).toMatchObject({ "000": 3.5, "001": 2, "002": 1 });

    // Corrections: a missing visit added, a time replaced, a visit removed (that student's only time that week).
    await correct(first.session, c, { kind: "add", inAt: first.start, outAt: first.start + hour });
    await correct(first.session, a, { kind: "replace", originalIntervalId: first.intervals[0], inAt: first.start, outAt: first.start + hour });
    await correct(first.session, b, { kind: "void", originalIntervalId: first.intervals[1] });
    expect(Object.fromEntries(await expectSameFile(f))).toMatchObject({ "000": 2.5, "001": 1.5, "002": 2 });

    // Projected again with a new generation: nothing is counted twice. Then marked for review, and cleared.
    const change = async (session: Id<"timeclockSessions">, patch: { needsReview?: boolean; scheduledStart?: number }) => {
      await f.t.run(async ctx => { await ctx.db.patch(session, patch); await invalidateAttendanceSession(ctx, session); });
      await finish(f);
    };
    await change(last.session, {});
    expect((await expectSameFile(f)).get("002")).toBe(2);
    await change(last.session, { needsReview: true });
    expect((await expectSameFile(f)).get("002")).toBe(1);
    await change(last.session, { needsReview: false });
    expect((await expectSameFile(f)).get("002")).toBe(2);
    // The meeting moved to another week: its time moves column.
    await change(last.session, { scheduledStart: at("2026-11-24") });
    await expectSameFile(f);

    // History import.
    const imported = at("2026-10-20");
    const occurrenceId = await f.t.run(ctx => ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "calendar", sourceKey: "imported", title: "Tuesday", allDay: false, scheduledStart: imported, scheduledEnd: imported + 2 * hour, cancelled: false, observedAt: imported, revision: 1, needsReview: false }));
    await f.coach.mutation(api.timeclockHistoryImport.importOccurrence, { occurrenceId, expectedRevision: 1, expectedScheduledStart: imported, expectedScheduledEnd: imported + 2 * hour, outreach: false, sourceSha256: "a".repeat(64), reason: "Synthetic history import", rows: [{ studentId: b, inAt: imported, outAt: imported + hour }], dryRun: false });
    await finish(f);
    expect((await expectSameFile(f)).get("001")).toBe(2.5);

    // A student changes subteam, one leaves the active list and comes back with the same hours.
    await f.t.run(async ctx => { await ctx.db.patch(a, { subteam: "Business" }); await ctx.db.patch(c, { active: false }); });
    expect((await expectSameFile(f)).has("002")).toBe(false);
    await f.t.run(ctx => ctx.db.patch(c, { active: true }));
    expect((await expectSameFile(f)).get("002")).toBe(2);

    // A new season starts empty; a correction to the past season changes only the past season.
    const season = await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.season, { status: "archived" });
      const next = await ctx.db.insert("seasons", { name: "Synthetic 2027-28", year: 2028, startsAt: SEASON_START + 365 * DAY, status: "active", permissionVersion: "DRAFT", createdBy: f.ids.coach });
      await ctx.db.insert("attendanceReportBackfills", { seasonId: next, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
      await addStudent(ctx, next, 0);
      return next;
    });
    const { id: correctionSessionId } = await f.coach.mutation(api.historicalCorrections.open, { seasonId: f.ids.season, reason: "Synthetic past correction", acknowledged: true });
    const revision = (await f.t.run(ctx => ctx.db.get(first.session)))!.revision;
    await f.coach.mutation(api.historicalCorrections.correctAttendance, { correctionSessionId, expectedRevision: revision, sessionId: first.session, studentId: b, kind: "add", inAt: first.start, outAt: first.start + 2 * hour, reason: "Synthetic past correction", key: "past-correction-key" });
    await finish(f);
    expect((await expectSameFile(f)).get("001")).toBe(4.5);
    expect(Object.fromEntries(await expectSameFile(f, season))).toEqual({ "000": 0 });
  }, 60_000);
});

describe("attendance spreadsheet while something happens during a load", () => {
  /** Six students are two pages of the loader. The renamed meeting is not the latest one written. */
  async function twoPages() {
    const f = await fixture(6);
    const everyone = f.ids.students.map(student => ({ student, ms: 2 * hour }));
    const team = await meeting(f, "Team meeting", at("2027-01-12"), everyone);
    await meeting(f, "Build meeting", at("2027-01-19"), everyone);
    return { f, team };
  }
  /** Loads the file, running `between` after the first page of students and before the second. */
  async function loadWith(f: Fixture, between: () => Promise<void>) {
    let calls = 0;
    const ctx = { runQuery: async (ref: FunctionReference<"query", "internal">, args: Record<string, unknown>) => {
      const result = await f.t.query(ref, args);
      if (++calls === 2) await between(); // 1 is the first gate read, 2 the first page.
      return result;
    } } as unknown as ActionCtx;
    const data = await load(ctx, { seasonId: f.ids.season, eventId: null });
    expect(calls).toBe(4);
    return data;
  }
  const buildMinutes = (data: Awaited<ReturnType<typeof loadWith>>) => data.students.map(student => student.buildMinutes);
  const later = () => vi.setSystemTime(Date.now() + 60_000);
  type Team = Awaited<ReturnType<typeof twoPages>>["team"];

  it.each([
    { name: "a closed meeting is renamed", change: async (f: Fixture, team: Team) => {
      await f.t.run(async ctx => {
        await ctx.db.patch((await ctx.db.get(team.session))!.occurrenceId, { title: "Build meeting" });
        await invalidateAttendanceSession(ctx, team.session);
      });
    }, minutes: 240 },
    { name: "a closed meeting is corrected", change: async (f: Fixture, team: Team) => {
      expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId: team.session, studentId: f.ids.students[0], kind: "replace", originalIntervalId: team.intervals[0], inAt: team.start, outAt: team.start + hour, reason: "Synthetic correction", key: "during-load-correction" })).toMatchObject({ ok: true });
    }, minutes: 120 },
  ])("keeps the last file when $name and rebuilt during the load", async ({ change, minutes }) => {
    const { f, team } = await twoPages();
    await expect(loadWith(f, async () => { later(); await change(f, team); await finish(f); })).rejects.toThrow(ATTENDANCE_NOT_READY);
    // The rebuild was over by the last check, so the next update builds the file.
    expect(buildMinutes(await loadWith(f, async () => {}))).toContain(minutes);
  });

  it("builds the same file when nothing changes", async () => {
    const { f } = await twoPages();
    const data = await loadWith(f, async () => { later(); });
    expect(data).toEqual(await loadFrom(f, f.ids.season));
    expect(data.students.map(student => [student.totalMs, student.buildMinutes])).toEqual(f.ids.students.map(() => [4 * hour, 120]));
  });

  it("builds the file while students clock in at an open meeting", async () => {
    const { f } = await twoPages();
    const now = Date.now();
    const occurrenceId = await f.t.run(async ctx => {
      for (const studentId of f.ids.students) await ctx.db.patch(studentId, { firstName: "Synthetic", lastName: "Student", structuredNameReviewed: true });
      return await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: "open-now", title: "Team meeting", allDay: false, scheduledStart: now, scheduledEnd: now + 2 * hour, cancelled: false, observedAt: now, revision: 1, needsReview: false });
    });
    const opened = await f.coach.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "during-load-open" });
    const sessionId = opened.sessionId as Id<"timeclockSessions">;
    const before = await loadFrom(f, f.ids.season);
    const data = await loadWith(f, async () => {
      later();
      expect(await f.coach.mutation(api.timeclock.clockGroup, { sessionId, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.students[0], intervalId: null }], key: "during-load-clock-in" })).toMatchObject({ ok: true, count: 1 });
    });
    expect(data).toEqual(before);
  });
});

describe("filling the per-student totals", () => {
  /** Six students (more than one step) with one meeting, and no totals yet: the state right after the first deploy. */
  async function unfilled() {
    const f = await fixture(TOTALS_FILL_STUDENTS + 2);
    const made = await meeting(f, "Tuesday", at("2026-10-13"), f.ids.students.map(student => ({ student, ms: hour })));
    await f.t.run(async ctx => { for (const row of await ctx.db.query("attendanceStudentTotals").collect()) await ctx.db.delete(row._id); });
    return { ...f, made };
  }
  const step = (f: Fixture, expectedCursor: string | null) => f.t.mutation(internal.attendanceReportMaintenance.continueStudentTotals, { expectedCursor });
  const start = (f: Fixture, state: "running" | "checking" = "running") => f.t.run(ctx => startStudentTotals(ctx, state));

  it("starts from the scheduled spreadsheet update; the old builder serves until it is done", async () => {
    const f = await unfilled();
    for (const [name, value] of [["GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL", "reports@synthetic.invalid"], ["GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY", "synthetic"], ["GOOGLE_SHEETS_EXPORT_ENABLED", "true"]]) vi.stubEnv(name, value);
    await f.t.run(ctx => ctx.db.insert("sheetExportSettings", { driveId: "drive", generalFolderId: "general", moneyFolderId: "money", healthFolderId: "health", eventsFolderId: "events", setBy: f.ids.coach, setAt: 1 }));
    vi.setSystemTime(Date.parse("2027-07-01T10:05:00Z")); // 5:05 AM Chicago
    await f.t.mutation(internal.sheetExports.hourly, {});
    expect(await fill(f)).toMatchObject({ state: "running", cursor: null });
    await step(f, null);
    const partly = await fill(f);
    expect(partly).toMatchObject({ state: "running", processed: TOTALS_FILL_STUDENTS });
    // Two students have no totals yet: reading the totals now would show them as 0 hours.
    expect((await loadFrom(f, f.ids.season)).students.map(student => student.totalMs)).toEqual(f.ids.students.map(() => hour));
    await step(f, partly!.cursor);
    expect(await fill(f)).toMatchObject({ state: "complete", processed: f.ids.students.length });
    await expectSameFile(f);
  });

  it.each(["restarted while a step waits", "same step delivered twice"])("ends right and counts each student once when runs overlap: %s", async how => {
    const f = await unfilled();
    await start(f);
    await step(f, null);
    const cursor = (await fill(f))!.cursor;
    if (how.startsWith("restarted")) {
      await start(f);
      await step(f, cursor); // the older chain: refused, its cursor is no longer the stored one
      expect(await fill(f)).toMatchObject({ processed: 0, cursor: null });
    } else {
      await step(f, null); // already done: refused
      expect(await fill(f)).toMatchObject({ processed: TOTALS_FILL_STUDENTS, cursor });
    }
    await finish(f);
    expect(await fill(f)).toMatchObject({ state: "complete", processed: f.ids.students.length });
    await expectSameFile(f);
  });

  it("keeps attendance written while the fill runs, for students it has passed and students it has not reached", async () => {
    const f = await unfilled();
    const passed = f.ids.students[0], waiting = f.ids.students[TOTALS_FILL_STUDENTS + 1];
    await start(f);
    await step(f, null);
    const cursor = (await fill(f))!.cursor;
    // Both students lose half an hour. The waiting one has no totals row, so the change alone would leave a wrong one.
    await f.t.run(async ctx => {
      for (const student of [passed, waiting]) await ctx.db.insert("timeclockCorrections", { sessionId: f.made.session, studentId: student, originalIntervalId: f.made.intervals[f.ids.students.indexOf(student)], kind: "replace", inAt: f.made.start, outAt: f.made.start + hour / 2, reason: "Synthetic", actorId: f.ids.coach, at: 1, commandKey: `during-${student}` });
      await invalidateAttendanceSession(ctx, f.made.session);
    });
    for (let i = 0; i < 40; i++) {
      const state = (await f.t.run(ctx => ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", f.made.session)).unique()))!;
      if (state.state === "ready") break;
      await f.t.mutation(internal.attendanceReportMaintenance.continueSession, { sessionId: f.made.session, expectedGeneration: state.reportGeneration, expectedSessionRevision: state.sessionRevision, expectedPhase: state.phase, expectedCursor: state.cursor });
    }
    await step(f, cursor);
    expect((await fill(f))!.state).toBe("complete");
    const hours = await expectSameFile(f);
    expect([hours.get("000"), hours.get("001"), hours.get("005")]).toEqual([0.5, 1, 0.5]);
  });

  it("restarts a stopped fill, reads one row when there is nothing to do, and corrects wrong totals at the weekly check", async () => {
    const f = await unfilled();
    const ensure = (later: number) => { vi.setSystemTime(Date.now() + later); return f.t.run(async ctx => { await ensureStudentTotals(ctx); return (await ctx.meta.getTransactionMetrics()).documentsRead.used; }); };
    // The first fill writes every student's totals: that is not a correction, so nothing is logged.
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    await start(f);
    await step(f, null);
    const stopped = (await fill(f))!.cursor;
    await ensure(TOTALS_FILL_STALLED_MS - 1);
    expect((await fill(f))!.cursor).toBe(stopped);
    await ensure(1);
    expect(await fill(f)).toMatchObject({ state: "running", cursor: null, processed: 0 });
    await finish(f);
    expect(await ensure(DAY)).toBe(1);
    expect((await fill(f))!.state).toBe("complete");

    expect(warned).not.toHaveBeenCalled();

    // A wrong row in each of the two steps (some future write that bypasses the projection). The totals stay in use while the check runs.
    await f.t.run(async ctx => {
      for (const studentId of [f.ids.students[0], f.ids.students[TOTALS_FILL_STUDENTS]]) {
        const row = (await ctx.db.query("attendanceStudentTotals").withIndex("by_seasonId_and_studentId", q => q.eq("seasonId", f.ids.season).eq("studentId", studentId)).unique())!;
        await ctx.db.patch(row._id, { totalMs: row.totalMs + hour });
      }
    });
    await ensure(TOTALS_RECHECK_MS);
    expect((await fill(f))!.state).toBe("checking");
    expect(await f.t.query(internal.sheetData.attendance.gate, { seasonId: f.ids.season })).toMatchObject({ totals: true });
    // The first step logs what it corrected before the pass is over, so a pass that stops here still leaves a trace.
    await step(f, null);
    expect((await fill(f))!.state).toBe("checking");
    expect(warned).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("corrected"), { students: 1 });
    await finish(f);
    expect(await fill(f)).toMatchObject({ state: "complete", corrected: 2 });
    expect(warned.mock.calls.map(call => call[1])).toEqual([{ students: 1 }, { students: 1 }]);

    // Nothing wrong: the next check logs nothing.
    warned.mockClear();
    await ensure(TOTALS_RECHECK_MS);
    expect((await fill(f))!.state).toBe("checking");
    await finish(f);
    expect(await fill(f)).toMatchObject({ state: "complete", corrected: 0 });
    expect(warned).not.toHaveBeenCalled();
    await expectSameFile(f);
  });

  it("Recalculate attendance rebuilds wrong totals", async () => {
    const f = await unfilled();
    await start(f);
    await finish(f);
    await f.t.run(async ctx => { const row = (await ctx.db.query("attendanceStudentTotals").first())!; await ctx.db.patch(row._id, { totalMs: 1, weeks: [] }); });
    await f.coach.mutation(api.attendanceReportMaintenance.start, {});
    expect((await fill(f))!.state).toBe("running");
    await finish(f);
    expect(await fill(f)).toMatchObject({ state: "complete", corrected: 1 });
    await expectSameFile(f);
  });
});

describe("attendance spreadsheet read cost", () => {
  /** Closed, reviewed meetings every other day attended by every student, stored the way the projection stores them. */
  async function seed(f: Fixture, sessions: number) {
    for (let s = 0; s < sessions; s++) await f.t.run(async ctx => {
      const start = SEASON_START + (2 + s * 2) * DAY + 18 * hour;
      const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: `seed-${s}`, title: "Meeting", allDay: false, cancelled: false, observedAt: start, revision: 1, needsReview: false });
      const sessionId = await ctx.db.insert("timeclockSessions", { seasonId: f.ids.season, occurrenceId, state: "closed", scheduledStart: start, scheduledEnd: start + 2 * hour, effectiveEnd: start + 2 * hour, extensionMs: 0, revision: 1, openedAt: start, openedBy: f.ids.coach, closedAt: start + 2 * hour, needsReview: false });
      const shared = { seasonId: f.ids.season, sessionId, scheduledStart: start, weekday: attendanceWeekday(start), required: s % 2 === 0, outreach: false, buildDay: null, occurrenceTitle: "Meeting", needsReview: false, sessionRevision: 1, reportGeneration: 1, sessionState: "closed" as const, updatedAt: 1 };
      const state = await ctx.db.insert("timeclockSessionReportStates", { ...shared, build: false, state: "ready", phase: "verify", cursor: null, processed: 0 });
      await updateSessionAggregate(ctx, null, (await ctx.db.get(state))!);
      for (const [i, studentId] of f.ids.students.entries()) {
        const totalMs = (60 + (i + s) % 60) * 60_000;
        const id = await ctx.db.insert("timeclockAttendanceSummaries", { ...shared, studentId, totalMs, earlyMs: 0, scheduledMs: totalMs, extendedMs: 0, longestScheduledMs: totalMs, qualifies: true, version: 1 });
        const row = (await ctx.db.get(id))!;
        await updateStudentAttendanceAggregate(ctx, null, row);
        await updateStudentTotals(ctx, null, row);
      }
    });
  }

  it("grows with the students, not with their sessions", async () => {
    const STUDENTS = 5;
    const reads = async (sessions: number, state: "running" | "complete") => {
      const f = await fixture(STUDENTS);
      await seed(f, sessions);
      await setFill(f, state);
      return await f.t.run(async ctx => { await load(ctx as unknown as ActionCtx, { seasonId: f.ids.season, eventId: null }); return (await ctx.meta.getTransactionMetrics()).documentsRead.used; });
    };
    const [oldFew, oldMany, newFew, newMany] = await Promise.all([reads(15, "running"), reads(45, "running"), reads(15, "complete"), reads(45, "complete")]);
    // Before: two documents (summary and report state) per student and session.
    expect(oldMany - oldFew).toBeGreaterThanOrEqual(2 * STUDENTS * 30);
    // Now only the shared counters' trees grow, by a node per 16 or so sessions.
    expect(newMany - newFew).toBeLessThan(STUDENTS * 30 / 2);
  }, 60_000);
});
