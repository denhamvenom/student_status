/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { HOUR_MS, MAX_EVENT_MS, MAX_SESSIONS_FOR_UNSCHEDULED, MAX_UNSCHEDULED_PER_DAY } from "./lib/timeclock";
import { COMMAND_RECEIPT_RETENTION_MS } from "./timeclock";

// Owner decision December 22, 2026: limits on unscheduled events and event length, and End event for Coaches.
const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000;
// Tuesday November 10, 2026, 5 PM in Chicago; one hour later it is already November 11 in UTC. All data is synthetic.
const NOW = Date.parse("2026-11-10T17:00:00-06:00");
const PIN = "synthetic-test-pin-7714";
const PROFILE = "synthetic-profile-0001";
let oldPin: string | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  oldPin = process.env.TIMECLOCK_OPERATOR_PIN; process.env.TIMECLOCK_OPERATOR_PIN = PIN;
});
afterEach(() => {
  vi.useRealTimers();
  if (oldPin === undefined) delete process.env.TIMECLOCK_OPERATOR_PIN; else process.env.TIMECLOCK_OPERATOR_PIN = oldPin;
});

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor", travelLead = false) => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead, financialEdit: false, active: true }) };
    };
    const coach = await account("coach", "coach"); const mentor = await account("mentor", "mentor"); const travelLead = await account("travel-lead", "mentor", true);
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const students: Id<"students">[] = [];
    for (let i = 0; i < 3; i++) students.push(await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic Student${i}`, preferredName: `S${i}`, firstName: "Synthetic", lastName: `Student${i}`, structuredNameReviewed: true, email: `s${i}@example.invalid`, subteam: "Test", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } }));
    return { coach, mentor, travelLead, season, students };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor), travelLead: as(ids.travelLead) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Operator = Fixture["coach"];

const create = (who: Operator, key: string, durationMs = HOUR_MS) => who.mutation(api.timeclock.createUnscheduled, { title: "Synthetic extra session", durationMs, key: `synthetic-create-${key}` });
async function createMany(who: Operator, count: number, prefix: string) {
  for (let i = 0; i < count; i++) expect(await create(who, `${prefix}-${i}`)).toMatchObject({ ok: true });
}

type Window = { start: number; end: number } | { allDay: true };
const occurrence = (f: Fixture, key: string, window: Window) => f.t.run(ctx => ctx.db.insert("timeclockOccurrences", {
  seasonId: f.ids.season, source: "calendar", sourceKey: key, title: "Team meeting", cancelled: false, observedAt: NOW, revision: 1, needsReview: false,
  ...("allDay" in window ? { allDay: true, allDayStartDate: "2026-11-10", allDayEndDate: "2026-11-11" } : { allDay: false, scheduledStart: window.start, scheduledEnd: window.end }),
}));
const open = async (f: Fixture, who: Operator, key: string, window: Window, allDayEnd?: number) =>
  who.mutation(api.timeclock.openOccurrence, { occurrenceId: await occurrence(f, key, window), allDayEnd, key: `synthetic-open-${key}` });

/** Closed Team Calendar meetings at the given times, straight into the database. */
const seedSessions = (f: Fixture, starts: number[]) => f.t.run(async ctx => {
  for (const [i, start] of starts.entries()) {
    const row = { seasonId: f.ids.season, scheduledStart: start, scheduledEnd: start + MIN, revision: 1, needsReview: false };
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { ...row, source: "calendar", sourceKey: `seed-${start}-${i}`, title: "Seeded", allDay: false, cancelled: false, observedAt: start });
    await ctx.db.insert("timeclockSessions", { ...row, occurrenceId, state: "closed", effectiveEnd: start + MIN, extensionMs: 0, openedAt: start, openedBy: f.ids.coach.user, closedAt: start + MIN });
  }
});

describe("unscheduled event limits", () => {
  it("allows 10 a day per person, ended ones included, and still answers a retry", async () => {
    const f = await fixture();
    // Team Calendar events opened by the same person do not count.
    for (let i = 0; i < 2; i++) expect(await open(f, f.mentor, `calendar-${i}`, { start: NOW, end: NOW + HOUR_MS })).toMatchObject({ ok: true });
    const first = await create(f.mentor, "day-first", 5 * MIN);
    vi.setSystemTime(NOW + 10 * MIN); // the first one is over by now
    await f.t.mutation(internal.timeclock.scheduledClose, { sessionId: first.sessionId!, expectedRevision: 1, expectedEnd: NOW + 5 * MIN });
    await createMany(f.mentor, MAX_UNSCHEDULED_PER_DAY - 1, "day");

    const count = () => f.t.run(async ctx => (await ctx.db.query("timeclockSessions").take(100)).length);
    const before = await count();
    expect(await create(f.mentor, "day-over")).toEqual({ ok: false, code: "UNSCHEDULED_DAY_LIMIT", limit: 10 });
    expect(await create(f.mentor, "day-first", 5 * MIN)).toEqual(first);
    // The same answer once the receipt is gone.
    await f.t.run(async ctx => { for (const row of await ctx.db.query("timeclockCommands").take(100)) await ctx.db.delete(row._id); });
    expect(await create(f.mentor, "day-first", 5 * MIN)).toEqual(first);
    expect(await count()).toBe(before);

    expect(await create(f.coach, "someone-else")).toMatchObject({ ok: true });
  });

  it("starts a new count at midnight in Chicago, not in UTC", async () => {
    const f = await fixture();
    await createMany(f.mentor, MAX_UNSCHEDULED_PER_DAY, "midnight");
    const midnight = Date.parse("2026-11-11T00:00:00-06:00");
    vi.setSystemTime(midnight - 1);
    expect(await create(f.mentor, "just-before")).toMatchObject({ ok: false, code: "UNSCHEDULED_DAY_LIMIT" });
    vi.setSystemTime(midnight);
    expect(await create(f.mentor, "just-after")).toMatchObject({ ok: true });
  });

  it("stops when the Chicago month holds 100 sessions; Team Calendar events still open", async () => {
    const f = await fixture();
    const monthStart = Date.parse("2026-11-01T00:00:00-05:00");
    const monthEnd = Date.parse("2026-12-01T00:00:00-06:00");
    const inMonth = Array.from({ length: MAX_SESSIONS_FOR_UNSCHEDULED - 3 }, (_, i) => monthStart + i * HOUR_MS);
    // Sessions just outside the month do not count; the last moment inside it does.
    await seedSessions(f, [monthStart - 1, monthEnd, monthEnd - 1, monthStart + MIN, ...inMonth]);
    expect(await create(f.mentor, "month-last")).toMatchObject({ ok: true });
    expect(await create(f.mentor, "month-over")).toEqual({ ok: false, code: "UNSCHEDULED_MONTH_LIMIT", limit: 100 });
    expect(await open(f, f.mentor, "month-calendar", { start: NOW, end: NOW + HOUR_MS })).toMatchObject({ ok: true });
    vi.setSystemTime(monthEnd);
    expect(await create(f.mentor, "next-month")).toMatchObject({ ok: true });
  });
});

describe("event length limit", () => {
  const tooLong = { ok: false, code: "EVENT_TOO_LONG", limit: 18 };
  it.each([
    { name: "an unscheduled event of exactly 18 hours", run: (f: Fixture) => create(f.mentor, "length", MAX_EVENT_MS), expected: { ok: true } },
    { name: "an unscheduled event 1 ms longer", run: (f: Fixture) => create(f.mentor, "length", MAX_EVENT_MS + 1), expected: tooLong },
    { name: "an all-day event ending exactly 18 hours from now", run: (f: Fixture) => open(f, f.mentor, "length", { allDay: true }, NOW + MAX_EVENT_MS), expected: { ok: true } },
    { name: "an all-day event ending 1 ms later", run: (f: Fixture) => open(f, f.mentor, "length", { allDay: true }, NOW + MAX_EVENT_MS + 1), expected: tooLong },
    { name: "a timed Team Calendar event of 48 hours", run: (f: Fixture) => open(f, f.mentor, "length", { start: NOW, end: NOW + 48 * HOUR_MS }), expected: { ok: true } },
  ])("$name", async ({ run, expected }) => {
    const f = await fixture();
    expect(await run(f)).toMatchObject(expected);
    const sessions = await f.t.run(ctx => ctx.db.query("timeclockSessions").take(10));
    expect(sessions).toHaveLength(expected.ok ? 1 : 0);
  });
});

/** A meeting from 5 PM (two hours unless given) opened at 5 PM and selected on the console, with students 0 and 1 clocked in. */
async function meeting(hours = 2) {
  const f = await fixture();
  const opened = await open(f, f.coach, "meeting", { start: NOW, end: NOW + hours * HOUR_MS });
  const sessionId = opened.sessionId!;
  expect(await f.coach.mutation(api.timeclock.selectConsole, { profileId: PROFILE, expectedRevision: 0, selectedSessionId: sessionId })).toMatchObject({ ok: true });
  for (const i of [0, 1]) expect(await clock(f, sessionId, i, "in")).toMatchObject({ ok: true });
  const end = (who: Operator, key: string, change: { pin?: string; expectedRevision?: number } = {}) => who.mutation(api.timeclock.endEvent, { sessionId, expectedRevision: 1, pin: PIN, key: `synthetic-end-${key}`, ...change });
  return { ...f, sessionId, end };
}
type Meeting = Awaited<ReturnType<typeof meeting>>;
async function clock(f: Fixture, sessionId: Id<"timeclockSessions">, index: number, mode: "in" | "out") {
  const preview = await f.coach.query(api.timeclock.previewGroup, { sessionId, studentIds: [f.ids.students[index]] });
  if (!preview.ok) throw new Error(preview.code);
  return f.coach.mutation(api.timeclock.clockGroup, { sessionId, mode, expectedRevision: preview.sessionRevision, expected: preview.expected, key: `synthetic-${mode}-${index}-${Date.now()}` });
}
const state = (f: Pick<Meeting, "t" | "sessionId">) => f.t.run(async ctx => ({
  session: await ctx.db.get(f.sessionId),
  intervals: await ctx.db.query("timeclockIntervals").take(20),
  locks: await ctx.db.query("timeclockStudentLocks").take(20),
  unlocks: await ctx.db.query("timeclockGroupUnlocks").take(20),
  audit: await ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "timeclockSession").eq("entityId", f.sessionId)).take(20),
  report: await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", f.sessionId)).unique(),
}));

describe("End event", () => {
  it("clocks everyone out now, closes the event for good and keeps its scheduled times", async () => {
    const f = await meeting();
    expect(await f.coach.mutation(api.timeclock.unlockGroupClock, { profileId: PROFILE, sessionId: f.sessionId, pin: PIN })).toMatchObject({ ok: true });
    const before = await state(f);
    expect(before.unlocks).toHaveLength(1);
    const at = NOW + HOUR_MS; vi.setSystemTime(at);
    const ended = await f.end(f.coach, "first");
    expect(ended).toEqual({ ok: true, at, count: 2, sessionId: f.sessionId });

    const after = await state(f);
    expect(after.session).toMatchObject({ state: "closed", closedAt: at, closeReason: "coach_ended", needsReview: false, scheduledEnd: NOW + 2 * HOUR_MS, effectiveEnd: NOW + 2 * HOUR_MS, revision: 2 });
    expect(after.intervals.map(row => ({ outAt: row.outAt, reason: row.closeReason, by: row.closedBy }))).toEqual([0, 1].map(() => ({ outAt: at, reason: "coach_ended", by: f.ids.coach.user })));
    expect(after.locks.filter(lock => lock.sessionId !== undefined)).toEqual([]);
    expect(after.unlocks).toEqual([]);
    expect(after.report).toMatchObject({ sessionState: "closed", sessionRevision: 2, reportGeneration: before.report!.reportGeneration + 1 });

    // A retry gives the same answer; a new request, a clock-in and a second opening are refused.
    vi.setSystemTime(at + MIN);
    expect(await f.end(f.coach, "first")).toEqual(ended);
    expect(await f.end(f.coach, "again")).toEqual({ ok: false, code: "FINISHED" });
    expect(await f.coach.mutation(api.timeclock.clockGroup, { sessionId: f.sessionId, mode: "in", expectedRevision: 2, expected: [{ studentId: f.ids.students[2], intervalId: null }], key: "synthetic-late-in-01" })).toMatchObject({ ok: false, code: "FINISHED" });
    expect(await f.coach.mutation(api.timeclock.openOccurrence, { occurrenceId: after.session!.occurrenceId, key: "synthetic-reopen-01" })).toMatchObject({ ok: false, code: "FINISHED" });

    // The close scheduled when the event opened finds nothing to do.
    vi.setSystemTime(NOW + 2 * HOUR_MS);
    await f.t.mutation(internal.timeclock.scheduledClose, { sessionId: f.sessionId, expectedRevision: 1, expectedEnd: NOW + 2 * HOUR_MS });
    const later = await state(f);
    expect({ session: later.session, intervals: later.intervals }).toEqual({ session: after.session, intervals: after.intervals });
  });

  it.each([
    { name: "a Mentor", who: "mentor" as const, change: {}, code: "COACH_ONLY" },
    { name: "a Travel Lead", who: "travelLead" as const, change: {}, code: "COACH_ONLY" },
    { name: "a wrong PIN", who: "coach" as const, change: { pin: "wrong" }, code: "PIN_INVALID" },
    { name: "an outdated screen", who: "coach" as const, change: { expectedRevision: 7 }, code: "STALE_SESSION" },
  ])("refuses $name and changes nothing", async ({ who, change, code }) => {
    const f = await meeting();
    const before = await state(f);
    expect(await f.end(f[who], "refused", change)).toMatchObject({ ok: false, code });
    expect(await state(f)).toEqual(before);
    if (code === "COACH_ONLY") {
      const receipts = await f.t.run(ctx => ctx.db.query("timeclockCommands").take(20));
      expect(receipts.filter(row => row.actorId === f.ids[who].user)).toEqual([]);
    }
  });

  it("is refused before the scheduled start and allowed from it", async () => {
    const f = await fixture();
    const start = NOW + 3 * HOUR_MS;
    const sessionId = (await open(f, f.coach, "early-open", { start, end: start + HOUR_MS })).sessionId!;
    const end = (key: string) => f.coach.mutation(api.timeclock.endEvent, { sessionId, expectedRevision: 1, pin: PIN, key: `synthetic-end-${key}` });
    const read = () => state({ ...f, sessionId });
    const before = await read();
    vi.setSystemTime(start - 1);
    expect(await end("before-start")).toEqual({ ok: false, code: "NOT_STARTED" });
    expect(await read()).toEqual(before);
    vi.setSystemTime(start);
    expect(await end("at-start")).toMatchObject({ ok: true, at: start, count: 0 });
  });

  it("records once who ended it, also when nobody was clocked in", async () => {
    const f = await meeting();
    for (const i of [0, 1]) expect(await clock(f, f.sessionId, i, "out")).toMatchObject({ ok: true });
    const at = NOW + HOUR_MS; vi.setSystemTime(at);
    await f.end(f.coach, "wrong-pin", { pin: "wrong" });
    expect((await state(f)).audit).toEqual([]);
    expect(await f.end(f.coach, "audited")).toMatchObject({ ok: true, count: 0 });
    await f.end(f.coach, "audited");
    await f.end(f.coach, "audited-again");
    const rows = (await state(f)).audit;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: f.ids.coach.user, action: "eventEnded", at });
    expect(JSON.parse(rows[0].beforeJson!)).toEqual({ revision: 1, effectiveEnd: NOW + 2 * HOUR_MS });
    expect(JSON.parse(rows[0].afterJson!)).toEqual({ closedAt: at, clockedOut: 0 });
  });

  // Scheduled 5 to 8 PM, ended by the Coach at 6 PM.
  it.each([
    { name: "an 8 PM clock-out at 6:05 PM", now: 65 * MIN, outAt: 3 * HOUR_MS, expected: { ok: false, code: "INVALID_TIME" } },
    { name: "a 6 PM clock-out at 6:05 PM", now: 65 * MIN, outAt: HOUR_MS, expected: { ok: true } },
    { name: "an 8 PM clock-out at 8 PM", now: 3 * HOUR_MS, outAt: 3 * HOUR_MS, expected: { ok: true } },
    { name: "a clock-out after the original end", now: 4 * HOUR_MS, outAt: 3 * HOUR_MS + 1, expected: { ok: false, code: "INVALID_TIME" } },
  ])("a correction to $name: $expected", async ({ now, outAt, expected }) => {
    const f = await meeting(3);
    vi.setSystemTime(NOW + HOUR_MS);
    expect(await f.end(f.coach, "correct")).toMatchObject({ ok: true });
    vi.setSystemTime(NOW + now);
    expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId: f.sessionId, studentId: f.ids.students[2], kind: "add", inAt: NOW, outAt: NOW + outAt, reason: "Synthetic correction", key: "synthetic-correct-01" })).toMatchObject(expected);
  });

  it("counts wrong PINs toward the PIN limit", async () => {
    const f = await meeting();
    for (let i = 0; i < 5; i++) expect(await f.end(f.coach, `wrong-${i}`, { pin: "wrong" })).toMatchObject({ ok: false });
    expect(await f.end(f.coach, "right")).toEqual({ ok: false, code: "PIN_RATE_LIMITED" });
  });

  it("works while a season change is in progress", async () => {
    const f = await meeting();
    await f.t.run(ctx => ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.ids.season, targetName: "Next", targetCompetitionYear: 2027, targetStartDate: "2027-01-01", targetEndDate: "2027-12-31", state: "draining", open: true, revision: 0, createdBy: f.ids.coach.user, updatedBy: f.ids.coach.user, createdAt: 1, updatedAt: 1, idempotencyKey: "k", requestHash: "h" }));
    expect(await f.coach.mutation(api.timeclock.extend, { sessionId: f.sessionId, halfHours: 1, expectedRevision: 1, pin: PIN, key: "synthetic-extend-01" })).toEqual({ ok: false, code: "SEASON_TRANSITION" });
    expect(await f.end(f.coach, "season")).toMatchObject({ ok: true, count: 2 });
  });

  it("is offered only to a Coach whose console has an open event selected", async () => {
    const f = await meeting();
    const offered = async (who: Operator, profileId = PROFILE) => (await who.query(api.timeclock.consoleStatus, { profileId })).canEndEvent;
    expect(await offered(f.coach)).toBe(true);
    expect(await offered(f.mentor)).toBeUndefined();
    expect(await offered(f.travelLead)).toBeUndefined();
    expect(await offered(f.coach, "synthetic-profile-0002")).toBeUndefined();
    expect(await f.end(f.coach, "offer")).toMatchObject({ ok: true });
    expect(await offered(f.coach)).toBeUndefined();
  });

  it("its receipt is deleted after 7 days once the event is closed, and a late retry ends nothing", async () => {
    const f = await meeting();
    // A refused attempt leaves a receipt that must stay while the event is open.
    await f.end(f.coach, "stale", { expectedRevision: 7 });
    const kinds = () => f.t.run(async ctx => (await ctx.db.query("timeclockCommands").take(50)).map(row => JSON.parse(row.fingerprint)[0]).filter(kind => kind === "end").length);
    const purge = () => f.t.mutation(internal.timeclock.purgeCommandReceipts, { cutoff: NOW + COMMAND_RECEIPT_RETENTION_MS });
    await purge();
    expect(await kinds()).toBe(1);
    expect(await f.end(f.coach, "done")).toMatchObject({ ok: true });
    await purge();
    expect(await kinds()).toBe(0);
    expect(await f.end(f.coach, "done")).toEqual({ ok: false, code: "FINISHED" });
  });

  it("does not mark students early in the month report, except one who left well before it", async () => {
    const f = await meeting();
    vi.setSystemTime(NOW + 30 * MIN);
    expect(await clock(f, f.sessionId, 1, "out")).toMatchObject({ ok: true });
    vi.setSystemTime(NOW + 70 * MIN);
    expect(await f.end(f.coach, "report")).toMatchObject({ ok: true, count: 1 });
    const row = async (index: number) => (await f.coach.query(api.attendanceReport.month, { studentId: f.ids.students[index], year: 2026, month: 11 })).events[0];
    // Stayed until the Coach ended it: 70 minutes, so it counts as attended, and the scheduled end shown is unchanged.
    expect(await row(0)).toMatchObject({ status: "present", early: false, minutes: 70, countsAsAttended: true, scheduledEnd: NOW + 2 * HOUR_MS });
    expect(await row(1)).toMatchObject({ status: "early", early: true, minutes: 30, countsAsAttended: false });
  });

  it("does not mark a student early who left at the scheduled end of an extended event", async () => {
    const f = await meeting();
    expect(await f.coach.mutation(api.timeclock.extend, { sessionId: f.sessionId, halfHours: 4, expectedRevision: 1, pin: PIN, key: "synthetic-extend-02" })).toMatchObject({ ok: true, revision: 2 });
    vi.setSystemTime(NOW + 2 * HOUR_MS);
    expect(await clock(f, f.sessionId, 0, "out")).toMatchObject({ ok: true });
    vi.setSystemTime(NOW + 3 * HOUR_MS);
    expect(await f.end(f.coach, "extended", { expectedRevision: 2 })).toMatchObject({ ok: true, count: 1 });
    const report = await f.coach.query(api.attendanceReport.month, { studentId: f.ids.students[0], year: 2026, month: 11 });
    expect(report.events[0]).toMatchObject({ status: "present", early: false, minutes: 120 });
  });
});
