/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

// Team Calendar is checked every 15 minutes: families get at most one notice an hour per event or series, and none at night.
const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (time: string, day = "2026-11-11") => Date.parse(`${day}T${time}:00-06:00`);
// Wednesday noon in Chicago; the event is on Saturday. All data is synthetic.
const NOON = at("12:00"), ELEVEN_PM = at("23:00"), SIX_AM = at("06:00", "2026-11-12"), START = at("09:00", "2026-11-14");

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOON }); });
afterEach(() => { vi.useRealTimers(); });

async function fixture(over: Partial<Doc<"events">> = {}) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "student" | "parent") => await ctx.db.insert("appUsers", { authUserId: await ctx.db.insert("users", { email: `${name}@example.invalid` }), name, email: `${name}@example.invalid`, role, travelLead: false, financialEdit: false, active: true });
    const coach = await account("coach", "coach"), user = await account("student", "student"), parent = await account("parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: 0, permissionVersion: "test", createdBy: coach });
    const student = await ctx.db.insert("students", { seasonId: season, userId: user, legalName: "Synthetic Student", preferredName: "Synthetic", email: "student@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("familyLinks", { parentUserId: parent, studentId: student, seasonId: season, active: true, createdBy: coach });
    return { coach, user, parent, season, student };
  });
  const addEvent = (calendarEventId: string, more: Partial<Doc<"events">> = {}) => t.run(async ctx => {
    const id = await ctx.db.insert("events", { seasonId: ids.season, name: "Synthetic trip", type: "Team", startsAt: START, endsAt: START + 2 * HOUR, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, calendarChoice: "link", calendarEventId, calendarSyncState: "synced", calendarRevision: 1, calendarActorId: ids.coach, ...over, ...more });
    await ctx.db.insert("eventCalendarClaims", { calendarEventId, eventId: id });
    await ctx.db.insert("participants", { eventId: id, studentId: ids.student, status: "confirmed", createdAt: 1, updatedAt: 1 });
    return id;
  });
  const eventId = await addEvent("synthetic");
  let version = 1;
  /** One check of Team Calendar that finds `change`. */
  const google = async (change: { place?: string; start?: number; cancelled?: boolean }, calendarEventId = "synthetic") => {
    const event = (await t.run(ctx => ctx.db.query("events").withIndex("by_calendarEventId", q => q.eq("calendarEventId", calendarEventId)).unique()))!;
    const start = change.start ?? event.startsAt, cancelled = change.cancelled ?? false;
    const item = await t.mutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: calendarEventId, title: event.name, location: change.place ?? event.destination, ...(cancelled ? {} : { start, end: start + 2 * HOUR }), allDay: false, recurring: false, cancelled, etag: `e${++version}`, providerUpdatedAt: version, description: "" });
    if (item) await t.mutation(internal.eventCalendar.sendDeferredSeriesNotices, { items: [item] });
  };
  /** Moves the clock, running what was scheduled on the way. */
  const until = async (ms: number) => { vi.advanceTimersByTime(ms - Date.now()); await t.finishInProgressScheduledFunctions(); };
  const sent = async () => (await t.run(ctx => ctx.db.query("notifications").take(100))).filter(row => row.userId === ids.parent);
  const rows = () => t.run(ctx => ctx.db.query("googleNotices").take(10));
  return { t, ids, eventId, addEvent, google, until, sent, rows };
}
const noon = (minutes: number) => NOON + minutes * MIN;

describe("notices for changes found on Team Calendar", () => {
  it("sends the first at once, holds the rest for an hour, then sends one with the final details and cleans up", async () => {
    const f = await fixture();
    await f.google({ place: "Gym" });
    expect(await f.sent()).toMatchObject([{ urgent: true, body: expect.stringContaining("at Gym.") }]);
    await f.until(noon(15)); await f.google({ place: "Library" });
    await f.until(noon(30)); await f.google({ start: START + HOUR });
    await f.until(noon(59));
    expect(await f.sent()).toHaveLength(1);
    expect((await f.rows())).toMatchObject([{ dueAt: noon(60), held: [{ destination: "Gym", startsAt: START }] }]);
    await f.until(noon(60));
    expect(await f.sent()).toMatchObject([{}, { title: "Schedule changed: Synthetic trip", body: expect.stringMatching(/10:00.AM at Library\./) }]);
    await f.until(noon(120));
    expect(await f.rows()).toEqual([]);
    await f.google({ place: "Annex" });
    expect(await f.sent()).toHaveLength(3);
  });

  it("sends nothing for a held change that was undone", async () => {
    const f = await fixture();
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ place: "Gym" });
    await f.google({ place: "Lab" });
    expect(await f.rows()).toEqual([]);
    await f.google({ cancelled: true });
    await f.google({ cancelled: false });
    await f.until(SIX_AM + DAY);
    expect(await f.sent()).toEqual([]);
    expect(await f.rows()).toEqual([]);
  });

  it.each([
    ["5:59 AM", at("05:59"), at("06:00")], ["6:00 AM", at("06:00"), null], ["9:59 PM", at("21:59"), null], ["10:00 PM", at("22:00"), SIX_AM],
  ])("found at %s", async (_name, now, dueAt) => {
    const f = await fixture();
    vi.setSystemTime(now);
    await f.google({ place: "Gym" });
    expect(await f.sent()).toHaveLength(dueAt === null ? 1 : 0);
    if (dueAt === null) return;
    await f.until(dueAt - 1);
    expect(await f.sent()).toEqual([]);
    await f.until(dueAt);
    expect(await f.sent()).toHaveLength(1);
  });

  it("holds until morning when the hour after the last notice ends at night", async () => {
    const f = await fixture();
    vi.setSystemTime(at("21:30"));
    await f.google({ place: "Gym" });
    await f.until(at("21:45")); await f.google({ place: "Library" });
    await f.until(SIX_AM - 1);
    expect(await f.sent()).toHaveLength(1);
    await f.until(SIX_AM);
    expect(await f.sent()).toHaveLength(2);
  });

  const FIVE_AM = SIX_AM - HOUR;
  it.each([
    ["starts before the notice would go out", FIVE_AM, { place: "Gym" }], ["moved to before then", START, { start: FIVE_AM }],
    ["moved away from before then", FIVE_AM, { start: START }], ["canceled", FIVE_AM, { cancelled: true }],
  ])("tells people at once at night about an event that %s", async (_name, startsAt, change) => {
    const f = await fixture({ startsAt, endsAt: startsAt + 2 * HOUR });
    vi.setSystemTime(ELEVEN_PM);
    await f.google(change);
    expect(await f.sent()).toHaveLength(1);
  });

  it.each([["canceled", false, "Canceled: Synthetic trip"], ["back on", true, "Back on: Synthetic trip"]])("a held notice still says an event is %s", async (_name, cancelled, title) => {
    const f = await fixture({ cancelled });
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ cancelled: !cancelled });
    await f.until(SIX_AM);
    expect(await f.sent()).toMatchObject([{ title }]);
  });

  it("changes the event, its permission forms and its volunteer time slots at once, and only the notice waits", async () => {
    const f = await fixture({ permissionRequired: true });
    const { coverage, slot } = await f.t.run(async ctx => {
      const job = await ctx.db.insert("volunteerJobs", { seasonId: f.ids.season, kind: "eventJob", eventId: f.eventId, title: "Synthetic job", capacity: 2, createdBy: f.ids.coach, createdAt: 1 });
      return {
        slot: await ctx.db.insert("volunteerSlots", { jobId: job, seasonId: f.ids.season, eventId: f.eventId, kind: "time", allDay: false, capacity: 2, filled: 0, startsAt: START, endsAt: START + HOUR }),
        coverage: await ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId: f.ids.student, eventId: f.eventId, state: "accepted", revision: 1, updatedAt: 1, updatedBy: f.ids.coach }),
      };
    });
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ start: START + HOUR });
    const saved = () => f.t.run(async ctx => [(await ctx.db.get(f.eventId))!.startsAt, (await ctx.db.get(slot))!.startsAt, (await ctx.db.get(coverage))!.state]);
    expect(await saved()).toEqual([START + HOUR, START + HOUR, "required"]);
    expect(await f.sent()).toEqual([]);
    await f.until(SIX_AM);
    expect(await f.sent()).toMatchObject([{ url: "/forms", body: expect.stringContaining("needs a new signature") }]);
    expect(await saved()).toEqual([START + HOUR, START + HOUR, "required"]);
  });

  it.each<[string, (ctx: { db: { delete: (id: Id<"events">) => Promise<void>; patch: (id: Id<"events">, value: Partial<Doc<"events">>) => Promise<void> } }, id: Id<"events">) => Promise<void>]>([
    ["deleted", (ctx, id) => ctx.db.delete(id)], ["archived", (ctx, id) => ctx.db.patch(id, { archived: true })], ["finished", (ctx, id) => ctx.db.patch(id, { startsAt: NOON, endsAt: NOON + HOUR })],
  ])("sends nothing for an event %s meanwhile", async (_name, gone) => {
    const f = await fixture();
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ place: "Gym" });
    await f.t.run(ctx => gone(ctx, f.eventId));
    await f.until(SIX_AM);
    expect(await f.sent()).toEqual([]);
    expect(await f.rows()).toEqual([]);
  });

  it("counts a series as one, and tells the first of its meetings that still differs", async () => {
    const f = await fixture();
    const [first, second] = await (async () => {
      const seriesId = await f.t.run(ctx => ctx.db.insert("eventSeries", { seasonId: f.ids.season, createdBy: f.ids.coach, createdAt: 1, name: "Synthetic series", status: "active", origin: "created", template: { type: "Team", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false }, localStartTime: "09:00", durationMinutes: 120, weekdays: [6], intervalWeeks: 1, startDate: "2026-11-14", timeZone: "America/Chicago", templateRevision: 1 }));
      return [await f.addEvent("meeting1", { seriesId, seriesOccurrenceKey: "2026-11-14" }), await f.addEvent("meeting2", { seriesId, seriesOccurrenceKey: "2026-11-21", startsAt: START + 7 * DAY, endsAt: START + 7 * DAY + 2 * HOUR })];
    })();
    await f.google({ place: "Gym" }, "meeting2");
    await f.until(noon(15)); await f.google({ place: "Gym" }, "meeting1");
    await f.until(noon(30)); await f.google({ place: "Library" }, "meeting2");
    // Another event is not held back by the series.
    await f.google({ place: "Gym" });
    await f.until(noon(60));
    expect((await f.sent()).map(row => row.url)).toEqual([second, f.eventId, first].map(id => `/events/${id}`));
  });
});
