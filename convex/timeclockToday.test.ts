/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest as convexTest } from "../testUtils";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { addDaysToDateKey, chicagoDateKey, chicagoDayBounds } from "./lib/timeclock";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const authCoach = await ctx.db.insert("users", { email: "synthetic-coach@example.org", name: "Coach" });
    const coach = await ctx.db.insert("appUsers", { authUserId: authCoach, email: "synthetic-coach@example.org", name: "Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "test", createdBy: coach });
    return { authCoach, coach, season };
  });
  const base = { seasonId: ids.season, source: "manual" as const, cancelled: false, observedAt: 0, revision: 1, needsReview: false };
  const timed = (t2: typeof t, title: string, start: number, end: number, extra: Partial<Doc<"timeclockOccurrences">> = {}) =>
    t2.run(ctx => ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `timed-${title}`, title, allDay: false, scheduledStart: start, scheduledEnd: end, ...extra }));
  const allDay = (t2: typeof t, title: string, startDate: string, endDate: string, extra: Partial<Doc<"timeclockOccurrences">> = {}) =>
    t2.run(ctx => ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `allday-${title}`, title, allDay: true, allDayStartDate: startDate, allDayEndDate: endDate, ...extra }));
  const open = (t2: typeof t, occurrenceId: Id<"timeclockOccurrences">, start: number, end: number, effectiveEnd: number) =>
    t2.run(ctx => ctx.db.insert("timeclockSessions", { seasonId: ids.season, occurrenceId, state: "open", scheduledStart: start, scheduledEnd: end, effectiveEnd, extensionMs: 0, revision: 1, openedAt: start, openedBy: ids.coach, needsReview: false }));
  return { t, ids, base, timed, allDay, open, coach: t.withIdentity({ subject: `${ids.authCoach}|test` }) };
}

/** The selection the query made before the bounded windows: whole-season open-ended ranges. Kept only to prove equivalence. */
async function oldSelection(ctx: MutationCtx, seasonId: Id<"seasons">, asOf: number) {
  const day = chicagoDayBounds(asOf);
  const dateKey = chicagoDateKey(asOf);
  const timed = await ctx.db.query("timeclockOccurrences").withIndex("by_seasonId_and_scheduledEnd", q => q.eq("seasonId", seasonId).gt("scheduledEnd", day.start)).take(501);
  const allDay = await ctx.db.query("timeclockOccurrences").withIndex("by_seasonId_and_allDayStartDate", q => q.eq("seasonId", seasonId).gt("allDayStartDate", "").lte("allDayStartDate", dateKey)).take(501);
  const openSessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", seasonId).eq("state", "open")).take(101);
  expect(timed.length).toBeLessThanOrEqual(500);
  expect(allDay.length).toBeLessThanOrEqual(500);
  const picked = new Set<Id<"timeclockOccurrences">>();
  for (const o of timed) if (!o.allDay && (o.scheduledStart ?? Number.POSITIVE_INFINITY) < day.end) picked.add(o._id);
  for (const o of allDay) if (o.allDay && (o.allDayEndDate ?? "") > dateKey) picked.add(o._id);
  for (const s of openSessions) if (await ctx.db.get(s.occurrenceId)) picked.add(s.occurrenceId);
  return [...picked];
}

/** A small calendar with an event on each side of every boundary the windows and filters care about, for one asOf. */
async function seedBoundaryCalendar(f: Awaited<ReturnType<typeof fixture>>, asOf: number) {
  const day = chicagoDayBounds(asOf);
  const key = chicagoDateKey(asOf);
  const d = (days: number) => addDaysToDateKey(key, days);
  await f.timed(f.t, "ends-at-day-start", day.start - 2 * HOUR, day.start);
  await f.timed(f.t, "ends-1ms-into-day", day.start - 2 * HOUR, day.start + 1);
  await f.timed(f.t, "starts-at-day-start", day.start, day.start + HOUR);
  await f.timed(f.t, "starts-1ms-before-day-end", day.end - 1, day.end + HOUR);
  await f.timed(f.t, "starts-at-day-end", day.end, day.end + HOUR);
  await f.timed(f.t, "multi-day-trip", day.start - 5 * DAY, day.end + 3 * DAY);
  await f.timed(f.t, "old", day.start - 20 * DAY, day.start - 19 * DAY);
  await f.timed(f.t, "cancelled-today", day.start + 3 * HOUR, day.start + 4 * HOUR, { cancelled: true });
  await f.t.run(ctx => ctx.db.insert("timeclockOccurrences", { ...f.base, sourceKey: "cancelled-bare", title: "cancelled-bare", allDay: false, cancelled: true }));
  await f.allDay(f.t, "ends-today", d(-3), key);
  await f.allDay(f.t, "ends-tomorrow", d(-3), d(1));
  await f.allDay(f.t, "starts-today", key, d(1));
  await f.allDay(f.t, "starts-tomorrow", d(1), d(2));
  await f.allDay(f.t, "long-90-days", d(-90), d(1));
  await f.allDay(f.t, "past-year", d(-200), d(-199));
  await f.t.run(ctx => ctx.db.insert("timeclockOccurrences", { ...f.base, sourceKey: "allday-no-end", title: "allday-no-end", allDay: true, allDayStartDate: d(-1) }));
  const oldOpen = await f.timed(f.t, "old-but-open", day.start - 3 * DAY, day.start - 3 * DAY + 2 * HOUR);
  await f.open(f.t, oldOpen, day.start - 3 * DAY, day.start - 3 * DAY + 2 * HOUR, asOf + HOUR);
}

async function expectSameAsOld(f: Awaited<ReturnType<typeof fixture>>, asOf: number) {
  const expected = await f.t.run(ctx => oldSelection(ctx, f.ids.season, asOf));
  const rows = await f.coach.query(api.timeclock.todayEvents, { asOf });
  expect(new Set(rows.map(r => r.occurrenceId))).toEqual(new Set(expected));
  expect(rows.length).toBe(expected.length);
  return rows;
}

describe("todayEvents reads only what can overlap today", () => {
  it("returns exactly today's rows from a large season without throwing", async () => {
    const f = await fixture();
    const asOf = Date.parse("2026-12-17T12:00:00Z");
    const day = chicagoDayBounds(asOf);
    const key = chicagoDateKey(asOf);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Noise that must not be read or returned: 600 timed events from tomorrow on, 300 timed events a few days ago,
    // 300 timed events long ago, 300 recent all-day events that already ended, and 400 old all-day events.
    await f.t.run(async ctx => {
      const base = { ...f.base };
      for (let i = 0; i < 600; i++) await ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `future-${i}`, title: `Future ${i}`, allDay: false, scheduledStart: day.end + i * HOUR, scheduledEnd: day.end + i * HOUR + HOUR });
      for (let i = 0; i < 300; i++) await ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `recent-${i}`, title: `Recent ${i}`, allDay: false, scheduledStart: day.start - 5 * DAY + i * 60_000, scheduledEnd: day.start - 5 * DAY + i * 60_000 + HOUR });
      for (let i = 0; i < 300; i++) await ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `ancient-${i}`, title: `Ancient ${i}`, allDay: false, scheduledStart: day.start - 60 * DAY + i * 60_000, scheduledEnd: day.start - 60 * DAY + i * 60_000 + HOUR });
      for (let i = 0; i < 300; i++) await ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `ad-recent-${i}`, title: `AD recent ${i}`, allDay: true, allDayStartDate: addDaysToDateKey(key, -(i % 60) - 5), allDayEndDate: addDaysToDateKey(key, -(i % 60) - 4) });
      for (let i = 0; i < 400; i++) await ctx.db.insert("timeclockOccurrences", { ...base, sourceKey: `ad-old-${i}`, title: `AD old ${i}`, allDay: true, allDayStartDate: addDaysToDateKey(key, -150 - (i % 100)), allDayEndDate: addDaysToDateKey(key, -149 - (i % 100)) });
    });
    const later = await f.timed(f.t, "Later", day.start + 9 * HOUR, day.start + 10 * HOUR);
    const earlier = await f.timed(f.t, "Earlier", day.start + 2 * HOUR, day.start + 3 * HOUR);
    const overnight = await f.timed(f.t, "Overnight", day.start - 3 * HOUR, day.start + 8 * HOUR);
    const cancelled = await f.timed(f.t, "Cancelled", day.start + 4 * HOUR, day.start + 5 * HOUR, { cancelled: true });
    const trip = await f.allDay(f.t, "AllDay multi", addDaysToDateKey(key, -2), addDaysToDateKey(key, 2));
    const single = await f.allDay(f.t, "AllDay single", key, addDaysToDateKey(key, 1));
    const oldOpen = await f.timed(f.t, "Open from 3 days ago", day.start - 3 * DAY, day.start - 3 * DAY + 2 * HOUR);
    const session = await f.open(f.t, oldOpen, day.start - 3 * DAY, day.start - 3 * DAY + 2 * HOUR, asOf + HOUR);

    const rows = await f.coach.query(api.timeclock.todayEvents, { asOf });
    expect(rows.map(r => r.occurrenceId)).toEqual([trip, single, oldOpen, overnight, earlier, cancelled, later]);
    expect(rows.map(r => [r.state, r.available])).toEqual([
      ["unopened", true], ["unopened", true], ["open", true], ["unopened", true], ["unopened", false], ["cancelled", false], ["unopened", true],
    ]);
    expect(rows[2].sessionId).toBe(session);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns with counts only and keeps today's rows when a window is over its cap", async () => {
    const f = await fixture();
    const asOf = Date.parse("2026-12-17T12:00:00Z");
    const day = chicagoDayBounds(asOf);
    const key = chicagoDateKey(asOf);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await f.t.run(async ctx => {
      for (let i = 0; i < 520; i++) await ctx.db.insert("timeclockOccurrences", { ...f.base, sourceKey: `ad-${i}`, title: `Secret title ${i}`, allDay: true, allDayStartDate: addDaysToDateKey(key, -10), allDayEndDate: addDaysToDateKey(key, -9) });
      for (let i = 0; i < 520; i++) await ctx.db.insert("timeclockOccurrences", { ...f.base, sourceKey: `past-${i}`, title: `Secret past ${i}`, allDay: false, scheduledStart: day.start - 2 * DAY + i * 60_000, scheduledEnd: day.start - 2 * DAY + i * 60_000 + HOUR });
    });
    const single = await f.allDay(f.t, "Today all-day", key, addDaysToDateKey(key, 1));
    const overnight = await f.timed(f.t, "Overnight", day.start - HOUR, day.start + HOUR);
    const rows = await f.coach.query(api.timeclock.todayEvents, { asOf });
    expect(rows.map(r => r.occurrenceId)).toEqual([single, overnight]);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("todayEvents");
    expect(message).not.toContain("Secret");
  });

  it("matches the previous whole-season selection on a small calendar at day boundaries", async () => {
    const f = await fixture();
    const noon = Date.parse("2026-12-17T12:00:00Z");
    const day = chicagoDayBounds(noon);
    await seedBoundaryCalendar(f, noon);
    for (const asOf of [noon, day.start, day.end - 1]) await expectSameAsOld(f, asOf);
    const rows = await f.coach.query(api.timeclock.todayEvents, { asOf: noon });
    const titles = rows.map(r => r.title);
    expect(titles).toEqual(expect.arrayContaining(["ends-1ms-into-day", "starts-at-day-start", "starts-1ms-before-day-end", "multi-day-trip", "ends-tomorrow", "starts-today", "long-90-days", "old-but-open"]));
    expect(titles).not.toEqual(expect.arrayContaining(["ends-at-day-start"]));
    expect(titles).not.toEqual(expect.arrayContaining(["starts-at-day-end"]));
  });

  it.each([["spring forward (23-hour day)", "2027-03-14T18:00:00Z"], ["fall back (25-hour day)", "2027-11-07T18:00:00Z"]])("matches the previous selection on a Chicago %s", async (_label, iso) => {
    const f = await fixture();
    const asOf = Date.parse(iso);
    const day = chicagoDayBounds(asOf);
    expect([23 * HOUR, 25 * HOUR]).toContain(day.end - day.start);
    await seedBoundaryCalendar(f, asOf);
    for (const at of [asOf, day.start, day.end - 1]) await expectSameAsOld(f, at);
  });
});
