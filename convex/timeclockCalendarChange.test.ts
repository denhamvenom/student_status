/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { HOUR_MS, MAX_EVENT_MS } from "./lib/timeclock";

// Owner decision December 28, 2026: a Team Calendar change never ends or shortens a running meeting, and Coaches are told.
const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000, DAY = 24 * HOUR_MS;
// Tuesday November 10, 2026 in Chicago, a Required weekday. All data is synthetic.
const START = Date.parse("2026-11-10T17:00:00-06:00"), NOW = START + 30 * MIN, END = START + 2 * HOUR_MS;
const PIN = "synthetic-test-pin-2201";
const KEY = "synthetic-entry", TITLE = "Synthetic “shop” night";
let oldPin: string | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW);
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
    const account = async (name: string, role: "coach" | "mentor", active = true) => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead: role === "mentor", financialEdit: false, active }) };
    };
    const coach = await account("coach", "coach"), coach2 = await account("coach-two", "coach"), mentor = await account("mentor", "mentor");
    await account("former-coach", "coach", false);
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const student = await ctx.db.insert("students", { seasonId: season, legalName: "Synthetic Student", preferredName: "Synthetic", firstName: "Synthetic", lastName: "Student", structuredNameReviewed: true, email: "s@example.invalid", subteam: "Test", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    await ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "synthetic", timezone: "America/Chicago", generation: 1 });
    return { coach, coach2, mentor, season, student };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

type Entry = { title?: string; start?: number; end?: number; days?: [string, string]; cancelled?: boolean; generation?: number };
/** What one refresh reads for the entry; a tombstone has neither title nor time. */
const google = (f: Fixture, { title = TITLE, start, end, days, cancelled = false, generation = 1 }: Entry) => f.t.mutation(internal.timeclock.applyCalendarOccurrence, {
  sourceKey: KEY, title, allDay: !!days, scheduledStart: start, scheduledEnd: end, ...(days ? { allDayStartDate: days[0], allDayEndDate: days[1] } : {}), cancelled, observedAt: Date.now(), generation,
});
const tombstone = (f: Fixture) => google(f, { title: "Untitled event", cancelled: true });
/** A full refresh that no longer lists the entry. */
const missing = async (f: Fixture) => {
  const generation = await f.t.run(async ctx => {
    const sync = (await ctx.db.query("timeclockCalendarSync").first())!;
    await ctx.db.patch(sync._id, { generation: sync.generation + 1 });
    return sync.generation + 1;
  });
  await f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation, cursor: null, windowStart: Date.now() - 60 * DAY });
};

/** Opens the entry on a tablet and clocks the student in at NOW. */
async function running(f: Fixture, entry: Entry = { start: START, end: END }) {
  const occurrenceId = await google(f, entry);
  const opened = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, ...(entry.days ? { allDayEnd: END } : {}), key: "synthetic-open-0001" });
  expect(opened).toMatchObject({ ok: true, existing: false });
  const sessionId = opened.sessionId!;
  expect(await f.mentor.mutation(api.timeclock.clockGroup, { sessionId, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.student, intervalId: null }], key: "synthetic-in-0001" })).toMatchObject({ ok: true });
  return { occurrenceId, sessionId };
}
const session = async (f: Fixture, id: Id<"timeclockSessions">) => (await f.t.run(ctx => ctx.db.get(id)))!;
const visits = (f: Fixture, id: Id<"timeclockSessions">) => f.t.run(ctx => ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", id)).take(10));
const notices = (f: Fixture) => f.t.run(ctx => ctx.db.query("notifications").take(50));
const today = (f: Fixture, asOf = Date.now()) => f.mentor.query(api.timeclock.todayEvents, { asOf });
const november = (f: Fixture, month = 11) => f.coach.query(api.attendanceReport.month, { year: 2026, month, studentId: f.ids.student });
const plain = (text: string) => text.replace(/\s/g, " ");

type Change = [name: string, apply: (f: Fixture) => Promise<unknown>, kind: "removed" | "changed", occurrence: Record<string, unknown>];
const CHANGES: Change[] = [
  ["a cancellation", tombstone, "removed", { cancelled: true, scheduledStart: START, scheduledEnd: END }],
  ["missing from a full refresh", missing, "removed", { cancelled: true, scheduledStart: START, scheduledEnd: END }],
  ["an end moved to the past", f => google(f, { start: START, end: START + 10 * MIN }), "changed", { cancelled: false, scheduledEnd: START + 10 * MIN }],
  ["an earlier end still ahead", f => google(f, { start: START, end: NOW + 10 * MIN }), "changed", { cancelled: false, scheduledEnd: NOW + 10 * MIN }],
  ["another day", f => google(f, { start: START + DAY, end: END + DAY }), "changed", { cancelled: false, scheduledStart: START + DAY, scheduledEnd: END + DAY }],
  ["a start later than now, with a later end", f => google(f, { start: NOW + 15 * MIN, end: END + HOUR_MS }), "changed", { cancelled: false, scheduledStart: NOW + 15 * MIN }],
  ["an end past the longest event", f => google(f, { start: START, end: START + MAX_EVENT_MS + MIN }), "changed", { cancelled: false, scheduledEnd: START + MAX_EVENT_MS + MIN }],
  ["an all-day entry instead", f => google(f, { days: ["2026-11-10", "2026-11-11"] }), "changed", { cancelled: false, allDay: true }],
];
const NOTICE = {
  removed: "“Synthetic 'shop' night” was removed from Team Calendar while it was running. Clocks keep running until 7:00 PM. To stop it sooner, open VenomTime and select End event.",
  changed: "The time of “Synthetic 'shop' night” changed on Team Calendar while it was running. Clocks keep running until 7:00 PM. To stop it sooner, open VenomTime and select End event.",
};

describe("a Team Calendar change while the meeting runs", () => {
  it.each(CHANGES)("%s leaves the clocks running to the planned end, tells each Coach once and counts once", async (_name, apply, kind, occurrence) => {
    const f = await fixture();
    const { occurrenceId, sessionId } = await running(f);
    const before = await session(f, sessionId);
    await apply(f);
    expect(await session(f, sessionId)).toEqual(before);
    expect((await visits(f, sessionId)).map(row => row.outAt)).toEqual([undefined]);
    // What Google says is still recorded, with its revision.
    expect(await f.t.run(ctx => ctx.db.get(occurrenceId))).toMatchObject({ ...occurrence, revision: 2 });
    expect(await f.t.run(ctx => ctx.db.query("timeclockScheduleRevisions").take(5))).toEqual([expect.objectContaining({ occurrenceId, sessionId, revision: 2, cause: kind === "removed" ? "cancellation" : "calendar" })]);

    // Later refreshes that see the same thing, or the same kind of change again, send nothing more.
    await apply(f);
    if (kind === "removed") { await google(f, { start: START, end: END, generation: (await f.t.run(ctx => ctx.db.query("timeclockCalendarSync").first()))!.generation }); await missing(f); }
    const sent = await notices(f);
    expect(sent.map(row => row.userId).sort()).toEqual([f.ids.coach.user, f.ids.coach2.user].sort());
    for (const row of sent) expect({ ...row, body: plain(row.body) }).toMatchObject({ title: "Meeting still running", body: NOTICE[kind], url: "/attendance", category: "staff" });

    // It stays on today's list, and a second tablet joins the same meeting.
    expect(await today(f)).toEqual([expect.objectContaining({ occurrenceId, sessionId, state: "open", available: true, scheduledStart: START, scheduledEnd: END, effectiveEnd: END, needsReview: false })]);
    expect(await f.coach.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "synthetic-open-0002" })).toEqual({ ok: true, sessionId, existing: true });

    // The close scheduled when it opened still runs, at the planned end.
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closeReason: "effective_end", closedAt: END, needsReview: false, scheduledStart: START, scheduledEnd: END });
    expect(await visits(f, sessionId)).toEqual([expect.objectContaining({ inAt: NOW, outAt: END, closeReason: "effective_end" })]);
    expect(await today(f, END + MIN)).toEqual([expect.objectContaining({ sessionId, state: "closed", available: false, scheduledStart: START })]);
    // On the day the entry moved to, the meeting already held is not listed again.
    expect(await today(f, END + DAY)).toEqual([]);
    const report = await november(f);
    expect(report.events).toEqual([expect.objectContaining({ scheduledStart: START, scheduledEnd: END, sessionState: "closed", minutes: 90 })]);
    expect(report.summary).toMatchObject({ requiredHeld: 1, requiredAttended: 1 });
  });

  it("keeps clocking out, clocking in, extending and End event working after a cancellation", async () => {
    const f = await fixture();
    const { occurrenceId, sessionId } = await running(f);
    await tombstone(f);
    const [visit] = await visits(f, sessionId);
    const tap = (mode: "in" | "out", intervalId: Id<"timeclockIntervals"> | null, key: string) => f.mentor.mutation(api.timeclock.clockGroup, { sessionId, mode, expectedRevision: 1, expected: [{ studentId: f.ids.student, intervalId }], key });
    expect(await tap("out", visit._id, "synthetic-out-0001")).toMatchObject({ ok: true });
    expect(await tap("in", null, "synthetic-in-0002")).toMatchObject({ ok: true });
    expect(await f.mentor.mutation(api.timeclock.extend, { sessionId, halfHours: 2, expectedRevision: 1, pin: PIN, key: "synthetic-extend-01" })).toMatchObject({ ok: true, effectiveEnd: END + HOUR_MS });
    expect((await today(f))[0]).toMatchObject({ state: "open", available: true, effectiveEnd: END + HOUR_MS });
    vi.setSystemTime(END + 10 * MIN);
    expect(await f.coach.mutation(api.timeclock.endEvent, { sessionId, expectedRevision: 2, pin: PIN, key: "synthetic-end-0001" })).toMatchObject({ ok: true, count: 1 });
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closeReason: "coach_ended", needsReview: false });
    expect(await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "synthetic-open-0003" })).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });

  it("keeps an extension, and says when the extended meeting ends", async () => {
    const f = await fixture();
    const { sessionId } = await running(f);
    expect(await f.mentor.mutation(api.timeclock.extend, { sessionId, halfHours: 3, expectedRevision: 1, pin: PIN, key: "synthetic-extend-02" })).toMatchObject({ ok: true });
    await google(f, { start: START, end: NOW + MIN });
    expect(plain((await notices(f))[0].body)).toContain("until 8:30 PM.");
    // Past the planned end but inside the extension, a cancellation still doesn't close it.
    vi.setSystemTime(END + HOUR_MS);
    await tombstone(f);
    expect(await session(f, sessionId)).toMatchObject({ state: "open", effectiveEnd: END + 90 * MIN });
    expect(await notices(f)).toHaveLength(4); // one of each kind for two Coaches
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closedAt: END + 90 * MIN, needsReview: false });
  });

  it.each([["the same start, without a notice", START, 0], ["a start that also moved, still before now, and says the new end", START + 10 * MIN, 2], ["a start moved to the day before", START - 20 * HOUR_MS, 2]])("follows a later end with its extension and keeps its own start: %s", async (_name, start, told) => {
    const f = await fixture();
    const { sessionId } = await running(f);
    await f.mentor.mutation(api.timeclock.extend, { sessionId, halfHours: 1, expectedRevision: 1, pin: PIN, key: "synthetic-extend-03" });
    await google(f, { start, end: END + HOUR_MS });
    expect(await session(f, sessionId)).toMatchObject({ state: "open", scheduledStart: START, scheduledEnd: END + HOUR_MS, effectiveEnd: END + 90 * MIN, revision: 3 });
    const sent = await notices(f);
    expect(sent).toHaveLength(told);
    for (const row of sent) expect(plain(row.body)).toBe(NOTICE.changed.replace("7:00 PM", "8:30 PM"));
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closedAt: END + 90 * MIN });
  });

  it("measures the longest event from the meeting's own start, however the entry's start moves", async () => {
    const f = await fixture();
    const { sessionId } = await running(f);
    await google(f, { start: START + 20 * MIN, end: START + MAX_EVENT_MS + MIN });
    expect(await session(f, sessionId)).toMatchObject({ scheduledStart: START, scheduledEnd: END, effectiveEnd: END });
    await google(f, { start: START + 20 * MIN, end: START + MAX_EVENT_MS });
    expect(await session(f, sessionId)).toMatchObject({ scheduledStart: START, effectiveEnd: START + MAX_EVENT_MS });
  });

  it.each<[string, (f: Fixture) => Promise<unknown>, string]>([
    ["removed", tombstone, "was removed from Team Calendar while it was running."], ["changed", f => google(f, { start: START, end: END - 30 * MIN }), "changed on Team Calendar while it was running."],
  ])("says End event works once a meeting opened early has started: %s", async (_name, apply, what) => {
    const f = await fixture();
    vi.setSystemTime(START - 15 * MIN);
    const occurrenceId = await google(f, { start: START, end: END });
    await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "synthetic-open-early" });
    await apply(f);
    const sent = await notices(f);
    expect(sent).toHaveLength(2);
    expect(plain(sent[0].body)).toContain(what);
    expect(plain(sent[0].body)).toMatch(/until 7:00 PM\. To stop it sooner, open VenomTime and select End event once it starts at 5:00 PM\.$/);
  });

  it("follows a later end for a meeting opened before its start", async () => {
    const f = await fixture();
    vi.setSystemTime(START - 15 * MIN);
    const occurrenceId = await google(f, { start: START, end: END });
    const { sessionId } = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "synthetic-open-early" });
    await google(f, { start: START, end: END + HOUR_MS });
    expect(await session(f, sessionId!)).toMatchObject({ scheduledStart: START, effectiveEnd: END + HOUR_MS });
    expect(await notices(f)).toEqual([]);
  });

  it.each<[string, (f: Fixture) => Promise<unknown>, number]>([
    ["a cancellation", tombstone, 2],
    ["missing from a full refresh", missing, 2],
    ["dates that no longer cover today", f => google(f, { days: ["2026-11-12", "2026-11-13"] }), 2],
    ["one more day", f => google(f, { days: ["2026-11-10", "2026-11-12"] }), 0],
    ["a time, then a later end", async f => { await google(f, { start: START, end: END }); await google(f, { start: START, end: END + HOUR_MS }); }, 2],
    ["a time, all day again, then a later end", async f => { await google(f, { start: START, end: END }); await google(f, { days: ["2026-11-10", "2026-11-11"] }); await google(f, { start: START, end: END + HOUR_MS }); }, 2],
  ])("an all-day entry's meeting keeps the window its operator chose: %s", async (_name, apply, told) => {
    const f = await fixture();
    const { sessionId } = await running(f, { days: ["2026-11-10", "2026-11-11"] });
    const before = await session(f, sessionId);
    await apply(f);
    expect(await session(f, sessionId)).toEqual(before);
    expect(await notices(f)).toHaveLength(told);
    expect(await today(f)).toEqual([expect.objectContaining({ sessionId, state: "open", available: true })]);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closedAt: END, needsReview: false });
  });

  it.each<[string, (f: Fixture) => Promise<unknown>]>([["a cancellation", tombstone], ["missing from a full refresh", missing]])("%s found after the planned end closes the meeting at that end, without a notice", async (_name, apply) => {
    const f = await fixture();
    const { sessionId } = await running(f);
    vi.setSystemTime(END + 5 * MIN);
    await apply(f);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closeReason: "effective_end", closedAt: END, needsReview: false });
    expect(await notices(f)).toEqual([]);
  });

  it.each<[string, Entry, number]>([
    ["a timed meeting only on the day it was held", { start: START, end: END }, 0],
    ["one opened from an all-day entry on that entry's days", { days: ["2026-11-10", "2026-11-11"] }, 1],
  ])("after its entry becomes all-day on a later day, lists %s", async (_name, entry, later) => {
    const f = await fixture();
    const { sessionId } = await running(f, entry);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    await google(f, { days: ["2026-11-11", "2026-11-12"] });
    expect(await today(f, END + MIN)).toEqual([expect.objectContaining({ sessionId, state: "closed" })]);
    expect(await today(f, END + DAY)).toHaveLength(later);
  });

  it("an outdated refresh can't mark an unreadable entry as seen", async () => {
    const f = await fixture();
    const occurrenceId = await google(f, { start: START, end: END });
    await f.t.run(async ctx => { await ctx.db.patch((await ctx.db.query("timeclockCalendarSync").first())!._id, { generation: 2 }); });
    const keep = (generation: number) => f.t.mutation(internal.timeclock.keepUnreadableOccurrence, { sourceKey: KEY, generation });
    await expect(keep(1)).rejects.toThrow("superseded");
    expect((await f.t.run(ctx => ctx.db.get(occurrenceId)))?.lastSeenGeneration).toBe(1);
    await keep(2);
    expect((await f.t.run(ctx => ctx.db.get(occurrenceId)))?.lastSeenGeneration).toBe(2);
  });

  it("lists a meeting once when its entry moved to another month", async () => {
    const f = await fixture();
    const { sessionId } = await running(f);
    const start = Date.parse("2026-12-08T17:00:00-06:00");
    await google(f, { start, end: start + 2 * HOUR_MS });
    // A team event everyone can see claims the entry, so an unheld entry would be listed.
    await f.t.run(async ctx => {
      const eventId = await ctx.db.insert("events", { seasonId: f.ids.season, name: TITLE, type: "Team", startsAt: start, endsAt: start + 2 * HOUR_MS, destination: "School", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: KEY, eventId });
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await november(f)).events.map(row => row.key)).toEqual([sessionId]);
    expect((await november(f, 12)).events).toEqual([]);
  });
});

describe("a meeting started on the tablet", () => {
  // Tuesday before kickoff, and Monday from kickoff.
  it.each([["a Tuesday", NOW], ["a Monday in build season", Date.parse("2027-01-11T17:30:00-06:00")]])("on %s starts Not required, and a Coach can make it Required", async (_day, at) => {
    vi.setSystemTime(at);
    const f = await fixture();
    const made = await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "Synthetic extra session", durationMs: HOUR_MS, key: "synthetic-create-01" });
    const required = async () => (await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: { numItems: 5, cursor: null } })).page.map(row => row.required);
    expect(await required()).toEqual([false]);
    await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [made.sessionId!], required: true });
    expect(await required()).toEqual([true]);
  });
});
