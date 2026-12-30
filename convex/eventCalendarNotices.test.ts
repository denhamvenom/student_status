/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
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
  const google = async (change: { place?: string; start?: number; end?: number; cancelled?: boolean }, calendarEventId = "synthetic") => {
    const event = (await t.run(ctx => ctx.db.query("events").withIndex("by_calendarEventId", q => q.eq("calendarEventId", calendarEventId)).unique()))!;
    const start = change.start ?? event.startsAt, cancelled = change.cancelled ?? false;
    const item = await t.mutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: calendarEventId, title: event.name, location: change.place ?? event.destination, ...(cancelled ? {} : { start, end: change.end ?? start + 2 * HOUR }), allDay: false, recurring: false, cancelled, etag: `e${++version}`, providerUpdatedAt: version, description: "" });
    if (item) await t.mutation(internal.eventCalendar.sendDeferredSeriesNotices, { items: [item] });
  };
  /** Moves the clock, running what was scheduled on the way. */
  const until = async (ms: number) => { vi.advanceTimersByTime(ms - Date.now()); await t.finishInProgressScheduledFunctions(); };
  const sent = async (user = ids.parent) => (await t.run(ctx => ctx.db.query("notifications").take(1000))).filter(row => row.userId === user);
  const rows = () => t.run(ctx => ctx.db.query("googleNotices").take(10));
  const jobs = () => t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.includes("sendHeldNotice") && job.state.kind === "pending").length);
  const addSeries = () => t.run(ctx => ctx.db.insert("eventSeries", { seasonId: ids.season, createdBy: ids.coach, createdAt: 1, name: "Synthetic series", status: "active", origin: "created", template: { type: "Team", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false }, localStartTime: "09:00", durationMinutes: 120, weekdays: [6], intervalWeeks: 1, startDate: "2026-11-14", timeZone: "America/Chicago", templateRevision: 1 }));
  /** The student's form, signed and accepted. */
  const signedForm = (event = eventId) => t.run(ctx => ctx.db.insert("permissionCoverage", { seasonId: ids.season, studentId: ids.student, eventId: event, state: "accepted", revision: 1, updatedAt: 1, updatedBy: ids.coach }));
  return { jobs, addSeries, signedForm, t, ids, eventId, addEvent, google, until, sent, rows };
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
    expect(await f.jobs()).toBeGreaterThan(0);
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
    const seriesId = await f.addSeries();
    const first = await f.addEvent("meeting1", { seriesId, seriesOccurrenceKey: "2026-11-14" }), second = await f.addEvent("meeting2", { seriesId, seriesOccurrenceKey: "2026-11-21", startsAt: START + 7 * DAY, endsAt: START + 7 * DAY + 2 * HOUR });
    await f.google({ place: "Gym" }, "meeting2");
    await f.until(noon(15)); await f.google({ place: "Gym" }, "meeting1");
    await f.until(noon(30)); await f.google({ place: "Library" }, "meeting2");
    // Another event is not held back by the series.
    await f.google({ place: "Gym" });
    await f.until(noon(60));
    expect((await f.sent()).map(row => row.url)).toEqual([second, f.eventId, first].map(id => `/events/${id}`));
  });

  const isNight = (ms: number) => { const hour = Number(new Date(ms).toLocaleString("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" })); return hour < 6 || hour >= 22; };
  type Google = Awaited<ReturnType<typeof fixture>>["google"];
  const flip = (google: Google, i: number) => google({ start: i % 2 ? START : Date.now() + 30 * MIN });
  const TEN_PM = at("22:00");
  it.each<[string, number, Partial<Doc<"events">>, (google: Google, i: number) => Promise<void>, number, number]>([
    // Noon, three at once, then each hour from 1:45 PM to 9:45 PM and from 6 AM to 11 AM.
    ["a time moved in and out of the next hour, from noon", NOON, {}, flip, 19, 0],
    // Three at once from 10 PM, then each hour from 6 AM to 9 PM.
    ["a time moved in and out of the next hour, from 10 PM", TEN_PM, {}, flip, 19, 3],
    // Each hour from noon to 9 PM and from 6 AM to 11 AM.
    ["the place of a trip already under way", NOON, { startsAt: NOON - DAY, endsAt: NOON + 3 * DAY }, (google, i) => google({ place: `Place ${i}`, end: NOON + 3 * DAY }), 16, 0],
  ])("a change at every check for 24 hours: %s", async (_name, from, over, change, total, night) => {
    const f = await fixture(over);
    vi.setSystemTime(from);
    for (let i = 0; i < 96; i++) {
      await f.until(from + i * 15 * MIN);
      await change(f.google, i);
    }
    await f.until(from + DAY - 1);
    for (const person of [f.ids.parent, f.ids.user]) {
      const times = (await f.sent(person)).map(row => row.createdAt);
      expect([times.length, times.filter(isNight).length]).toEqual([total, night]);
    }
    for (let hour = 0; hour <= 48; hour++) await f.until(from + DAY + hour * HOUR);
    expect([await f.rows(), await f.jobs()]).toEqual([[], 0]);
  });

  it("counts immediate notices over 24 hours, past the hourly clean-up", async () => {
    const f = await fixture({ startsAt: ELEVEN_PM + HOUR, endsAt: ELEVEN_PM + 3 * HOUR });
    const wait = async (ms: number) => { for (const until = Date.now() + ms; Date.now() < until;) await f.until(Date.now() + 15 * MIN); };
    vi.setSystemTime(ELEVEN_PM);
    const soon = () => f.google({ start: Date.now() + 30 * MIN });
    for (let i = 0; i < 3; i++) { await soon(); await wait(90 * MIN); }
    expect(await f.sent()).toHaveLength(3);
    expect(await f.rows()).toMatchObject([{ held: [], soonAt: [ELEVEN_PM, ELEVEN_PM + 90 * MIN, ELEVEN_PM + 180 * MIN] }]);
    await soon();
    expect(await f.sent()).toHaveLength(3);
    // The first one is over 24 hours old.
    await wait(ELEVEN_PM + DAY - Date.now());
    const before = (await f.sent()).length;
    await soon();
    expect(await f.sent()).toHaveLength(before + 1);
    await wait(2 * DAY);
    expect([await f.rows(), await f.jobs()]).toEqual([[], 0]);
  });

  it.each<[string, Partial<Doc<"events">>, "accepted" | "pending" | null, number]>([
    ["asks Parents once to sign the reset form", { permissionRequired: true }, null, 1],
    ["sends nothing when it was signed again before 6 AM", { permissionRequired: true }, "pending", 0],
    ["sends nothing when no form is needed", {}, null, 0],
  ])("a change undone overnight: %s", async (_name, over, signedAgain, told) => {
    const f = await fixture(over);
    const form = await f.signedForm();
    vi.setSystemTime(TEN_PM + 10 * MIN);
    await f.google({ place: "Gym" });
    await f.until(TEN_PM + 25 * MIN);
    await f.google({ place: "Lab" });
    if (signedAgain) await f.t.run(ctx => ctx.db.patch(form, { state: signedAgain, signatureRequestedAt: undefined }));
    await f.until(SIX_AM - 1);
    expect(await f.sent()).toEqual([]);
    await f.until(SIX_AM);
    expect(await f.sent()).toMatchObject(Array(told).fill({ title: "Permission form needs attention", body: "A permission form needs a new signature. Open Forms for details.", url: "/forms" }));
    expect(await f.sent()).toHaveLength(told);
    expect(await f.sent(f.ids.user)).toEqual([]);
    await f.until(SIX_AM + HOUR);
    expect([await f.rows(), await f.jobs()]).toEqual([[], 0]);
  });

  it("asks Parents for a new signature each time a canceled event is restored on Team Calendar, once per reset", async () => {
    const f = await fixture({ permissionRequired: true });
    const form = await f.signedForm();
    const asked = async () => (await f.sent()).filter(row => row.url === "/forms").length;
    const cancelAndRestore = async () => { await f.google({ cancelled: true }); await f.until(Date.now() + 2 * HOUR); await f.google({}); await f.until(Date.now() + 2 * HOUR); };
    await cancelAndRestore();
    expect(await asked()).toBe(1);
    // Still unsigned: the same reset is not told again.
    await cancelAndRestore();
    expect(await asked()).toBe(1);
    // Signed again, then reset a second time.
    await f.t.run(ctx => ctx.db.patch(form, { state: "accepted", signatureRequestedAt: undefined }));
    vi.setSystemTime(at("12:00", "2026-11-12"));
    await cancelAndRestore();
    expect(await asked()).toBe(2);
    expect((await f.sent(f.ids.user)).filter(row => row.url === "/forms")).toEqual([]);
  });

  it("doesn't ask Parents a second time at 6 AM when a Coach already restored the event in Venom Status", async () => {
    const f = await fixture({ permissionRequired: true, calendarEtag: "e0" });
    await f.signedForm();
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ cancelled: true });
    const auth = await f.t.run(async ctx => (await ctx.db.get(f.ids.coach))!.authUserId);
    const revision = (await f.t.run(ctx => ctx.db.get(f.eventId)))!.calendarRevision;
    vi.stubGlobal("fetch", () => Promise.reject(new Error("No network in tests.")));
    await f.t.withIdentity({ subject: `${auth}|test` }).mutation(api.eventCalendar.update, { eventId: f.eventId, expectedRevision: revision, cancelled: false });
    const asked = async () => (await f.sent()).filter(row => row.url === "/forms").length;
    expect(await asked()).toBe(1);
    await f.until(SIX_AM + HOUR);
    expect(await asked()).toBe(1);
    vi.unstubAllGlobals();
  });

  it("asks each Parent once when several meetings of a series are restored together", async () => {
    const f = await fixture({ permissionRequired: true });
    const seriesId = await f.addSeries();
    const meetings = [await f.addEvent("meeting1", { seriesId, seriesOccurrenceKey: "2026-11-14" }), await f.addEvent("meeting2", { seriesId, seriesOccurrenceKey: "2026-11-21", startsAt: START + 7 * DAY, endsAt: START + 7 * DAY + 2 * HOUR })];
    // A second family is only on the second meeting.
    const other = await f.t.run(async ctx => {
      const { _id, _creationTime, userId: _userId, ...student } = (await ctx.db.get(f.ids.student))!;
      const parent = await ctx.db.insert("appUsers", { authUserId: await ctx.db.insert("users", { email: "other@example.invalid" }), name: "other", email: "other@example.invalid", role: "parent", travelLead: false, financialEdit: false, active: true });
      const studentId = await ctx.db.insert("students", { ...student, email: "other-student@example.invalid" });
      await ctx.db.insert("familyLinks", { parentUserId: parent, studentId, seasonId: f.ids.season, active: true, createdBy: f.ids.coach });
      await ctx.db.insert("participants", { eventId: meetings[1], studentId, status: "confirmed", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("permissionCoverage", { seasonId: f.ids.season, studentId, eventId: meetings[1], state: "accepted", revision: 1, updatedAt: 1, updatedBy: f.ids.coach });
      return parent;
    });
    for (const meeting of meetings) await f.signedForm(meeting);
    for (const id of ["meeting1", "meeting2"]) await f.google({ cancelled: true }, id);
    await f.until(NOON + 3 * HOUR);
    vi.setSystemTime(ELEVEN_PM);
    for (const id of ["meeting1", "meeting2"]) await f.google({}, id);
    await f.until(SIX_AM + 3 * HOUR);
    for (const parent of [f.ids.parent, other]) expect((await f.sent(parent)).filter(row => row.url === "/forms")).toHaveLength(1);
  });

  it("tells a series' reset form an hour after a schedule notice, and not a form reset by a change already told", async () => {
    const f = await fixture({ permissionRequired: true });
    const seriesId = await f.addSeries();
    const undone = await f.addEvent("meeting1", { seriesId, seriesOccurrenceKey: "2026-11-14" });
    await f.addEvent("meeting2", { seriesId, seriesOccurrenceKey: "2026-11-21", startsAt: START + 7 * DAY, endsAt: START + 7 * DAY + 2 * HOUR });
    await f.signedForm(undone);
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ place: "Gym" }, "meeting1"); await f.google({ place: "Lab" }, "meeting1"); await f.google({ place: "Gym" }, "meeting2");
    await f.until(SIX_AM);
    expect((await f.sent()).map(row => row.title)).toEqual(["Schedule changed: Synthetic trip"]);
    await f.until(SIX_AM + HOUR);
    expect((await f.sent()).map(row => row.url).slice(1)).toEqual(["/forms"]);
    // The form is still unsigned, but its Parents were told.
    await f.until(SIX_AM + 90 * MIN); await f.google({ place: "Gym" }, "meeting1"); await f.google({ place: "Lab" }, "meeting1");
    await f.until(SIX_AM + 3 * HOUR);
    expect(await f.sent()).toHaveLength(2);
    expect([await f.rows(), await f.jobs()]).toEqual([[], 0]);
  });

  it("keeps a series' other held changes when one of its meetings is told at once", async () => {
    const f = await fixture();
    const seriesId = await f.addSeries();
    const early = await f.addEvent("meeting1", { seriesId, seriesOccurrenceKey: "2026-11-12", startsAt: SIX_AM - HOUR, endsAt: SIX_AM + HOUR });
    const later = await f.addEvent("meeting2", { seriesId, seriesOccurrenceKey: "2026-11-14" });
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ place: "Gym" }, "meeting2");
    await f.until(ELEVEN_PM + 15 * MIN); await f.google({ place: "Library" }, "meeting2");
    await f.until(SIX_AM - 90 * MIN); await f.google({ place: "Gym" }, "meeting1");
    expect((await f.sent()).map(row => row.url)).toEqual([`/events/${early}`]);
    expect(await f.rows()).toMatchObject([{ dueAt: SIX_AM, held: [{ eventId: later, destination: "Lab" }] }]);
    await f.until(SIX_AM);
    expect(await f.sent()).toMatchObject([{}, { url: `/events/${later}`, body: expect.stringContaining("at Library.") }]);
  });

  it("sends no held notice once another season is active", async () => {
    const f = await fixture();
    vi.setSystemTime(ELEVEN_PM);
    await f.google({ place: "Gym" });
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.season, { status: "archived" });
      await ctx.db.insert("seasons", { name: "Synthetic next", year: 2028, status: "active", startsAt: 0, permissionVersion: "test", createdBy: f.ids.coach });
    });
    await f.until(SIX_AM);
    expect(await f.sent()).toEqual([]);
    expect([await f.rows(), await f.jobs()]).toEqual([[], 0]);
  });
});
