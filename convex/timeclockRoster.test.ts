/// <reference types="vite/client" />
import rateLimiter from "@convex-dev/rate-limiter/test";
import { describe, expect, it } from "vitest";
import { createTest as convexTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { clockRowFor } from "../apps/timeclock/src/tapFlow";

const modules = import.meta.glob("./**/*.ts");
async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t, "rateLimiter");
  const ids = await t.run(async ctx => {
    async function user(role: "coach" | "mentor" | "student" | "parent", active = true) {
      const auth = await ctx.db.insert("users", { email: `${role}-${active}@example.invalid` });
      const id = await ctx.db.insert("appUsers", { authUserId: auth, email: `${role}-${active}@example.invalid`, name: "Synthetic", role, active, travelLead: role !== "coach", financialEdit: false });
      return { auth, id };
    }
    const coach = await user("coach"), mentor = await user("mentor"), student = await user("student"), parent = await user("parent"), inactive = await user("mentor", false);
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.id });
    const archived = await ctx.db.insert("seasons", { name: "Archived", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.id });
    async function studentRow(firstName: string, lastName: string, subteam: string, reviewed = true, seasonId = season, active = true) {
      return ctx.db.insert("students", { seasonId, legalName: `${firstName} ${lastName}`, firstName, lastName, structuredNameReviewed: reviewed, preferredName: firstName, email: "synthetic@example.invalid", subteam, active, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    }
    const z = await studentRow("Zoe", "Zebra", "Build");
    await studentRow("Alex", "Adams", "Build");
    await studentRow("Alex", "Avery", "Code");
    await studentRow("Sam", "Stone", "Build");
    await studentRow("Sam", "Smith", "Build");
    const unreviewed = await studentRow("Legacy", "Uncertain", "", false);
    await studentRow("Past", "Person", "", true, archived);
    await studentRow("Inactive", "Person", "", true, season, false);
    return { coach, mentor, student, parent, inactive, unreviewed, z, season, archived };
  });
  const as = (id: typeof ids.coach) => t.withIdentity({ subject: `${id.auth}|test` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor), student: as(ids.student), parent: as(ids.parent), inactive: as(ids.inactive) };
}

async function sessionFixture(f: Awaited<ReturnType<typeof fixture>>) {
  return await f.t.run(async ctx => {
    const start = Date.now() - 60_000;
    const end = start + 2 * 60 * 60_000;
    const first = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: "roster-first", title: "First", allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    const second = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: "roster-second", title: "Second", allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    const base = { seasonId: f.ids.season, state: "open" as const, scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: f.ids.coach.id, needsReview: false };
    const a = await ctx.db.insert("timeclockSessions", { ...base, occurrenceId: first });
    const b = await ctx.db.insert("timeclockSessions", { ...base, occurrenceId: second });
    return { a, b };
  });
}

/** One student's live status, read as the kiosk reads it: a student without a row has no activity. */
async function statusOf(f: Awaited<ReturnType<typeof fixture>>, sessionId: Id<"timeclockSessions">, studentId: Id<"students">) {
  const { students } = await f.coach.query(api.timeclockRoster.clockActivity, { sessionId });
  return clockRowFor(new Map(students.map(row => [row.studentId, row])), studentId);
}

describe("Timeclock roster and attendance boundary", () => {
  it("returns surname-sorted minimized names and only uses subteam for duplicates", async () => {
    const f = await fixture();
    const roster = await f.mentor.query(api.timeclockRoster.list, {});
    expect(roster.unreviewedCount).toBe(1);
    expect(roster.students.map(s => s.displayName)).toEqual(["Alex A.", "Alex A.", "Sam S.", "Sam S.", "Zoe Z."]);
    expect(roster.students.map(s => s.subteam)).toEqual(["Build", "Code", "Build", "Build", null]);
    expect(roster.students.map(s => s.collision)).toEqual([false, false, true, true, false]);
    expect(Object.keys(roster.students[0]).sort()).toEqual(["collision", "displayName", "studentId", "subteam"]);
    for (const denied of [f.student, f.parent, f.inactive, f.t]) await expect(denied.query(api.timeclockRoster.list, {})).rejects.toThrow();
  });
  it("requires an explicit Coach name review and keeps it auditable", async () => {
    const f = await fixture();
    const args = { studentId: f.ids.unreviewed, firstName: "Legacy", lastName: "Reviewed", reason: "Synthetic review against source" };
    await expect(f.mentor.query(api.timeclockRoster.namesForReview, {})).rejects.toThrow("Coach-only");
    await expect(f.mentor.mutation(api.timeclockRoster.reviewNames, args)).rejects.toThrow("Coach-only");
    await expect(f.coach.mutation(api.timeclockRoster.reviewNames, { ...args, reason: " " })).rejects.toThrow();
    await f.coach.mutation(api.timeclockRoster.reviewNames, args);
    expect((await f.mentor.query(api.timeclockRoster.list, {})).unreviewedCount).toBe(0);
    const auditRows = await f.t.run(ctx => ctx.db.query("audit").take(2));
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].action).toBe("reviewStructuredName");
  });
  it("exposes minimized clock status only to active operators in the active season", async () => {
    const f = await fixture();
    const sessions = await sessionFixture(f);
    expect(await f.mentor.query(api.timeclockRoster.clockActivity, { sessionId: sessions.a })).toEqual({ sessionId: sessions.a, state: "open", revision: 1, students: [] });
    expect((await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessions.a, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.z, intervalId: null }], key: "roster-minimized-001" })).ok).toBe(true);
    const status = await f.mentor.query(api.timeclockRoster.clockActivity, { sessionId: sessions.a });
    expect(status.students.map(s => s.studentId)).toEqual([f.ids.z]);
    expect(Object.keys(status.students[0]).sort()).toEqual(["activeIntervalId", "activeSessionId", "hasConflict", "status", "studentId"]);
    expect(JSON.stringify(status)).not.toContain("synthetic@example.invalid");
    for (const denied of [f.student, f.parent, f.inactive, f.t]) await expect(denied.query(api.timeclockRoster.clockActivity, { sessionId: sessions.a })).rejects.toThrow();
    const archivedSession = await f.t.run(async ctx => {
      const occurrence = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.archived, source: "manual", sourceKey: "roster-archived", title: "Archive", allDay: false, scheduledStart: 0, scheduledEnd: 1000, cancelled: false, observedAt: 0, revision: 1, needsReview: false });
      return await ctx.db.insert("timeclockSessions", { occurrenceId: occurrence, seasonId: f.ids.archived, state: "closed", scheduledStart: 0, scheduledEnd: 1000, effectiveEnd: 1000, extensionMs: 0, revision: 2, openedAt: 0, openedBy: f.ids.coach.id, closedAt: 1000, needsReview: false });
    });
    await expect(f.coach.query(api.timeclockRoster.clockActivity, { sessionId: archivedSession })).rejects.toThrow("active season");
  });

  it("distinguishes selected activity, prior checkout, and another event conflict", async () => {
    const f = await fixture();
    const sessions = await sessionFixture(f);
    const row = () => statusOf(f, sessions.a, f.ids.z);
    expect((await row()).status).toBe("no_activity");
    expect((await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessions.a, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.z, intervalId: null }], key: "roster-clock-in-001" })).ok).toBe(true);
    const inside = await row();
    expect(inside).toMatchObject({ status: "in", activeSessionId: sessions.a, hasConflict: false });
    expect(inside.activeIntervalId).not.toBeNull();
    expect((await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessions.a, mode: "out", expectedRevision: 1, expected: [{ studentId: f.ids.z, intervalId: inside.activeIntervalId }], key: "roster-clock-out-01" })).ok).toBe(true);
    expect(await row()).toMatchObject({ status: "out", activeSessionId: null, activeIntervalId: null, hasConflict: false });
    expect((await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessions.b, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.z, intervalId: null }], key: "roster-other-in-001" })).ok).toBe(true);
    expect(await row()).toMatchObject({ status: "out", activeSessionId: sessions.b, hasConflict: true });
    const conflict = await row();
    const oldPin = process.env.TIMECLOCK_OPERATOR_PIN;
    process.env.TIMECLOCK_OPERATOR_PIN = "synthetic-roster-pin";
    try {
      expect((await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessions.a, mode: "transfer", expectedRevision: 1, expected: [{ studentId: f.ids.z, intervalId: conflict.activeIntervalId }], pin: "synthetic-roster-pin", key: "roster-transfer-01" })).ok).toBe(true);
    } finally { if (oldPin === undefined) delete process.env.TIMECLOCK_OPERATOR_PIN; else process.env.TIMECLOCK_OPERATOR_PIN = oldPin; }
    expect(await row()).toMatchObject({ status: "in", activeSessionId: sessions.a, hasConflict: false });
    expect(await statusOf(f, sessions.b, f.ids.z)).toMatchObject({ status: "out", activeSessionId: sessions.a, hasConflict: true });
  });

  it("ignores stale pointers and closed sessions as active conflicts", async () => {
    const f = await fixture();
    const sessions = await sessionFixture(f);
    const interval = await f.t.run(async ctx => {
      const id = await ctx.db.insert("timeclockIntervals", { sessionId: sessions.a, studentId: f.ids.z, inAt: 10, outAt: 20, openedBy: f.ids.coach.id, openCommandKey: "synthetic", scheduleRevision: 1 });
      await ctx.db.insert("timeclockStudentLocks", { studentId: f.ids.z, sessionId: sessions.a, intervalId: id });
      return id;
    });
    const row = () => statusOf(f, sessions.a, f.ids.z);
    expect(await row()).toMatchObject({ status: "out", activeSessionId: null, activeIntervalId: null, hasConflict: false });
    await f.t.run(async ctx => { await ctx.db.patch(interval, { outAt: undefined }); await ctx.db.patch(sessions.a, { state: "closed", closedAt: 30 }); });
    expect(await row()).toMatchObject({ status: "out", activeSessionId: null, activeIntervalId: null, hasConflict: false });
  });

  it("rejects locks pointing at another student's visit, and the roster drops students who stop being eligible", async () => {
    const f = await fixture();
    const sessions = await sessionFixture(f);
    // The kiosk shows activity only for students on `timeclockRoster.list`, so eligibility is checked there.
    const roster = async () => (await f.coach.query(api.timeclockRoster.list, {})).students.map(s => s.studentId);
    const other = (await roster()).find(id => id !== f.ids.z)!;
    await f.t.run(async ctx => {
      const intervalId = await ctx.db.insert("timeclockIntervals", { sessionId: sessions.a, studentId: other, inAt: 10, openedBy: f.ids.coach.id, openCommandKey: "wrong-owner", scheduleRevision: 1 });
      await ctx.db.insert("timeclockStudentLocks", { studentId: f.ids.z, sessionId: sessions.a, intervalId });
    });
    expect(await statusOf(f, sessions.a, f.ids.z)).toMatchObject({ status: "no_activity", activeSessionId: null, activeIntervalId: null, hasConflict: false });
    expect(await roster()).toContain(f.ids.z);
    await f.t.run(ctx => ctx.db.patch(f.ids.z, { active: false }));
    expect(await roster()).not.toContain(f.ids.z);
    await f.t.run(ctx => ctx.db.patch(f.ids.z, { active: true, structuredNameReviewed: false }));
    expect(await roster()).not.toContain(f.ids.z);
    await f.coach.mutation(api.timeclockRoster.reviewNames, { studentId: f.ids.z, firstName: "Zoe", lastName: "Zebra", reason: "Synthetic review" });
    expect(await roster()).toContain(f.ids.z);
    expect((await statusOf(f, sessions.a, f.ids.z)).status).toBe("no_activity");
    await f.t.run(ctx => ctx.db.patch(f.ids.z, { seasonId: f.ids.archived }));
    expect(await roster()).not.toContain(f.ids.z);
  });

  it("keeps corrected attendance separate from operational clock status", async () => {
    const f = await fixture();
    const sessions = await sessionFixture(f);
    await f.t.run(async ctx => {
      await ctx.db.patch(sessions.a, { state: "closed", closedAt: Date.now() });
      await ctx.db.insert("timeclockCorrections", { sessionId: sessions.a, studentId: f.ids.z, kind: "add", inAt: 10, outAt: 70, reason: "Synthetic missing visit", actorId: f.ids.coach.id, at: 80, commandKey: "synthetic-correction" });
    });
    expect(await statusOf(f, sessions.a, f.ids.z)).toMatchObject({ status: "no_activity", activeSessionId: null, activeIntervalId: null, hasConflict: false });
  });
});

it.each([
  { size: 12, history: 0, mode: "selected" },
  { size: 100, history: 50, mode: "selected" },
  { size: 100, history: 50, mode: "other" },
  { size: 100, history: 0, mode: "cold" },
])("measures bounded clock status reads: $size students / $history visits / $mode", async ({ size, history, mode }) => {
  const f = await fixture();
  const sessions = await sessionFixture(f);
  await f.t.run(async ctx => {
    const template = (await ctx.db.get(f.ids.z))!;
    const { _id: ignoredId, _creationTime: ignoredTime, ...fields } = template;
    void ignoredId; void ignoredTime;
    const students = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", f.ids.season)).take(501);
    for (const s of students) await ctx.db.patch(s._id, { active: false });
    for (let i = 0; i < size; i++) {
      const studentId = await ctx.db.insert("students", fields);
      for (let j = 0; j < history; j++) await ctx.db.insert("timeclockIntervals", { studentId, sessionId: sessions.a, inAt: j * 100, outAt: j * 100 + 50, openedBy: f.ids.coach.id, openCommandKey: `past-${i}-${j}`, scheduleRevision: 1 });
      if (mode !== "cold") {
        const sessionId = mode === "other" ? sessions.b : sessions.a;
        const intervalId = await ctx.db.insert("timeclockIntervals", { studentId, sessionId, inAt: 100000, openedBy: f.ids.coach.id, openCommandKey: `active-${i}`, scheduleRevision: 1 });
        await ctx.db.insert("timeclockStudentLocks", { studentId, sessionId, intervalId });
      }
    }
  });
  const sample = await f.coach.run(async ctx => {
    const result = await ctx.runQuery(api.timeclockRoster.clockActivity, { sessionId: sessions.a });
    const metrics = await ctx.meta.getTransactionMetrics();
    return { count: result.students.length, documentsRead: metrics.documentsRead.used, bytesRead: metrics.bytesRead.used, databaseQueries: metrics.databaseQueries.used };
  });
  // Only students with activity come back. One document per latest visit and per active lock (plus the visit itself when the
  // lock is in another event), whatever the number of past visits.
  const listed = mode === "cold" ? 0 : size;
  expect(sample.count).toBe(listed);
  expect(sample.documentsRead).toBeLessThanOrEqual(3 * size + 12);
  expect(sample.databaseQueries).toBeLessThanOrEqual(3 * size + 8);
  console.info("clockActivity synthetic", { size, history, mode, ...sample });
  await f.t.run(async ctx => {
    const locks = await ctx.db.query("timeclockStudentLocks").withIndex("by_sessionId", q => q.eq("sessionId", mode === "other" ? sessions.b : sessions.a)).take(501);
    for (const lock of locks) await ctx.db.patch(lock._id, { intervalId: undefined, sessionId: undefined });
  });
  const checkedOut = await f.coach.run(async ctx => {
    const result = await ctx.runQuery(api.timeclockRoster.clockActivity, { sessionId: sessions.a });
    const metrics = await ctx.meta.getTransactionMetrics();
    return { count: result.students.length, allOut: result.students.every(s => s.status === "out"), documentsRead: metrics.documentsRead.used, bytesRead: metrics.bytesRead.used, databaseQueries: metrics.databaseQueries.used };
  });
  // With the locks cleared, the selected event's visits (in "other" mode, its history) still list each student, as "out".
  expect(checkedOut.count).toBe(listed);
  expect(checkedOut.allOut).toBe(true);
  expect(checkedOut.documentsRead).toBeLessThanOrEqual(size + 12);
  expect(checkedOut.databaseQueries).toBeLessThanOrEqual(3 * size + 8);
  console.info("clockActivity checked out synthetic", { size, history, mode, ...checkedOut });
}, 20_000);
