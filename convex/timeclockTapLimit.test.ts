/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest as convexTest } from "../testUtils";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000;
const PIN = "synthetic-test-pin-4417";
// Tuesday October 6, 2026, 6-8 PM Chicago. All data is synthetic.
const START = Date.UTC(2026, 9, 6, 23, 0);
const END = START + 120 * MIN;
const NOW = START + 110 * MIN;
const LIMIT = 100;
const HISTORY = 500;

let oldPin: string | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  oldPin = process.env.TIMECLOCK_OPERATOR_PIN; process.env.TIMECLOCK_OPERATOR_PIN = PIN;
});
afterEach(() => {
  vi.useRealTimers();
  if (oldPin === undefined) delete process.env.TIMECLOCK_OPERATOR_PIN; else process.env.TIMECLOCK_OPERATOR_PIN = oldPin;
});

type SessionId = Id<"timeclockSessions">;
type StudentId = Id<"students">;

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const authCoach = await ctx.db.insert("users", { email: "synthetic-coach@example.org", name: "Coach" });
    const coachId = await ctx.db.insert("appUsers", { authUserId: authCoach, email: "synthetic-coach@example.org", name: "Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: Date.UTC(2026, 8, 1, 5), permissionVersion: "test", createdBy: coachId });
    const student = (n: string) => ctx.db.insert("students", { seasonId: season, legalName: `Synthetic ${n}`, preferredName: n, firstName: "Synthetic", lastName: n, structuredNameReviewed: true, email: `${n}@example.org`, subteam: "Test", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    const session = async (n: string) => {
      const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: season, source: "manual", sourceKey: n, title: `Synthetic ${n}`, allDay: false, scheduledStart: START, scheduledEnd: END, cancelled: false, observedAt: START, revision: 1, needsReview: false });
      return await ctx.db.insert("timeclockSessions", { occurrenceId, seasonId: season, state: "open", scheduledStart: START, scheduledEnd: END, effectiveEnd: END, extensionMs: 0, revision: 1, openedAt: START, openedBy: coachId, needsReview: false });
    };
    return { authCoach, coachId, busy: await student("Busy"), other: await student("Other"), meeting: await session("meeting"), second: await session("second") };
  });
  const coach = t.withIdentity({ subject: `${ids.authCoach}|test` });
  /** Finished 30-second visits, one per minute from the start of the meeting. */
  const seedVisits = (sessionId: SessionId, studentId: StudentId, count: number) => t.run(async ctx => {
    for (let i = 0; i < count; i++) await ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt: START + i * MIN, outAt: START + i * MIN + MIN / 2, openedBy: ids.coachId, closedBy: ids.coachId, closeReason: "operator", openCommandKey: `synthetic-seed-${i}`, scheduleRevision: 1 });
  });
  const visits = (sessionId: SessionId, studentId: StudentId) => t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", sessionId).eq("studentId", studentId)).collect());
  /** One request built from the live preview, as the kiosk builds it. */
  const clock = async (sessionId: SessionId, mode: "in" | "out" | "transfer", studentIds: StudentId[], key: string, pin?: string) => {
    const preview = await coach.query(api.timeclock.previewGroup, { sessionId, studentIds });
    if (!preview.ok) throw new Error(preview.code);
    const args = { sessionId, mode, expectedRevision: preview.sessionRevision, expected: preview.expected, pin, key };
    return { args, result: await coach.mutation(api.timeclock.clockGroup, args) };
  };
  return { t, ids, coach, seedVisits, visits, clock };
}

const refused = (studentId: StudentId) => ({ ok: false, code: "CLOCK_IN_LIMIT", studentId, limit: LIMIT });

describe("at most 100 clock-ins per student per meeting", () => {
  it("accepts the 100th clock-in and its clock-out, then refuses the 101st and replays that result", async () => {
    const f = await fixture(); const { meeting, busy } = f.ids;
    await f.seedVisits(meeting, busy, LIMIT - 1);
    expect((await f.clock(meeting, "in", [busy], "synthetic-in-0100")).result).toMatchObject({ ok: true, count: 1 });
    expect((await f.clock(meeting, "out", [busy], "synthetic-out-0100")).result).toMatchObject({ ok: true, count: 1 });
    const before = await f.visits(meeting, busy);
    expect(before).toHaveLength(LIMIT);
    expect(before.every(row => row.outAt !== undefined)).toBe(true);

    const next = await f.clock(meeting, "in", [busy], "synthetic-in-0101");
    expect(next.result).toEqual(refused(busy));
    expect(await f.coach.mutation(api.timeclock.clockGroup, next.args)).toEqual(next.result);
    expect(await f.visits(meeting, busy)).toEqual(before);
  });

  it("lets Clock out all finish the 100th clock-in", async () => {
    const f = await fixture(); const { meeting, busy } = f.ids;
    await f.seedVisits(meeting, busy, LIMIT - 1);
    await f.clock(meeting, "in", [busy], "synthetic-in-0100");
    expect(await f.coach.mutation(api.timeclock.clockOutAll, { sessionId: meeting, expectedRevision: 1, key: "synthetic-out-all-1" })).toMatchObject({ ok: true, count: 1 });
  });

  it("refuses a transfer into the full meeting and keeps the source clock-in open", async () => {
    const f = await fixture(); const { meeting, second, busy } = f.ids;
    await f.seedVisits(meeting, busy, LIMIT);
    // The limit is per meeting: the same student still clocks in at the second one.
    expect((await f.clock(second, "in", [busy], "synthetic-in-second")).result).toMatchObject({ ok: true });
    expect((await f.clock(meeting, "transfer", [busy], "synthetic-transfer-1", PIN)).result).toEqual(refused(busy));
    const source = await f.visits(second, busy);
    expect(source).toHaveLength(1);
    expect(source[0].outAt).toBeUndefined();
    expect(await f.visits(meeting, busy)).toHaveLength(LIMIT);
    expect((await f.clock(second, "out", [busy], "synthetic-out-second")).result).toMatchObject({ ok: true });
  });

  it("changes nobody in a group with one student at the limit, and does not limit the other student", async () => {
    const f = await fixture(); const { meeting, busy, other } = f.ids;
    await f.seedVisits(meeting, busy, LIMIT);
    expect((await f.clock(meeting, "in", [other, busy], "synthetic-group-01", PIN)).result).toEqual(refused(busy));
    expect(await f.visits(meeting, other)).toHaveLength(0);
    expect(await f.visits(meeting, busy)).toHaveLength(LIMIT);
    expect((await f.clock(meeting, "in", [other], "synthetic-in-other")).result).toMatchObject({ ok: true });
  });
});

describe("at most 500 corrections per student per meeting", () => {
  it("saves the 500th correction and refuses the 501st", async () => {
    const f = await fixture(); const { meeting, busy, coachId } = f.ids;
    await f.t.run(async ctx => {
      await ctx.db.patch(meeting, { state: "closed", closedAt: NOW, effectiveEnd: NOW });
      const originalIntervalId = await ctx.db.insert("timeclockIntervals", { sessionId: meeting, studentId: busy, inAt: START, outAt: START + 60 * MIN, openedBy: coachId, openCommandKey: "synthetic-seed", scheduleRevision: 1 });
      for (let i = 0; i < HISTORY - 1; i++) await ctx.db.insert("timeclockCorrections", { sessionId: meeting, studentId: busy, originalIntervalId, kind: "replace", inAt: START, outAt: START + 60 * MIN, reason: "Synthetic correction", actorId: coachId, at: START + i, commandKey: `synthetic-fix-${i}` });
    });
    const add = { sessionId: meeting, studentId: busy, kind: "add" as const, inAt: START + 70 * MIN, outAt: START + 80 * MIN, reason: "Synthetic missing visit" };
    expect(await f.coach.mutation(api.timeclock.correctInterval, { ...add, key: "synthetic-fix-0500" })).toMatchObject({ ok: true });
    expect(await f.coach.mutation(api.timeclock.correctInterval, { ...add, inAt: START + 90 * MIN, outAt: START + 100 * MIN, key: "synthetic-fix-0501" })).toEqual({ ok: false, code: "HISTORY_LIMIT" });
    // All 500 corrections are listed.
    expect((await f.coach.query(api.timeclock.correctionEvidence, { sessionId: meeting, studentId: busy })).corrections).toHaveLength(HISTORY);
  });
});
