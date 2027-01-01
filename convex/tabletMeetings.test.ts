/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as core from "./lib/createEventCore";
import { HOUR_MS } from "./lib/timeclock";
import { advanceTimeclockSeasonBoundary } from "./lib/timeclockTransition";

// A meeting started on VenomTime is also an event in Venom Status (owner go-ahead December 30, 2026). All data is synthetic.
const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000, DAY = 24 * HOUR_MS;
// Tuesday, a Required weekday, 5:30 PM in Chicago.
const NOW = Date.parse("2026-11-10T17:30:00-06:00"), END = NOW + 2 * HOUR_MS;
const TITLE = "Synthetic shop night", PIN = "synthetic-test-pin-3190", PAGE = { paginationOpts: { numItems: 50, cursor: null } };

let fetched: string[] = [];
beforeEach(() => { fetched = []; vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW); vi.stubEnv("TIMECLOCK_OPERATOR_PIN", PIN); vi.stubGlobal("fetch", (url: unknown) => { fetched.push(String(url)); return Promise.reject(new Error("No network in tests.")); }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: Doc<"appUsers">["role"]) => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead: false, financialEdit: false, active: true, ...(role === "mentor" ? { subteams: ["Build"] } : {}) }) };
    };
    const coach = await account("coach", "coach"), mentor = await account("mentor", "mentor"), ann = await account("ann", "student"), ben = await account("ben", "student"), parent = await account("parent", "parent"), benParent = await account("benparent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const student = (name: string, user: Id<"appUsers">, subteam: string) => ctx.db.insert("students", { seasonId: season, userId: user, legalName: `${name} Synthetic`, preferredName: name, firstName: name, lastName: "Synthetic", structuredNameReviewed: true, email: `${name}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    const annId = await student("Ann", ann.user, "Build"), benId = await student("Ben", ben.user, "Programming");
    for (const [parentUserId, studentId] of [[parent.user, annId], [benParent.user, benId]] as const) await ctx.db.insert("familyLinks", { parentUserId, studentId, seasonId: season, active: true, createdBy: coach.user });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: coach.user, updatedAt: 0 });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    return { coach, mentor, ann, ben, parent, benParent, season, annId, benId };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor), ann: as(ids.ann), ben: as(ids.ben), parent: as(ids.parent), benParent: as(ids.benParent) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
let keys = 0;
const key = () => `synthetic-key-${++keys}`;
const start = async (f: Fixture, args: { title?: string; subteams?: string[]; key?: string; showInApp?: boolean; pin?: string } = {}) => {
  const made = await f.mentor.mutation(api.timeclock.createUnscheduled, { title: TITLE, durationMs: 2 * HOUR_MS, key: key(), showInApp: true, pin: PIN, ...args });
  expect(made).toMatchObject({ ok: true });
  return { sessionId: made.sessionId!, occurrenceId: made.occurrenceId! };
};
const rows = (f: Fixture) => f.t.run(async ctx => ({ events: await ctx.db.query("events").take(20), occurrences: await ctx.db.query("timeclockOccurrences").take(20), sessions: await ctx.db.query("timeclockSessions").take(20) }));
const theEvent = async (f: Fixture) => { const { events } = await rows(f); expect(events).toHaveLength(1); return events[0]; };
const session = async (f: Fixture, id: Id<"timeclockSessions">) => (await f.t.run(ctx => ctx.db.get(id)))!;
const notices = (f: Fixture) => f.t.run(ctx => ctx.db.query("notifications").take(50));
const clockIn = async (f: Fixture, sessionId: Id<"timeclockSessions">, studentId: Id<"students">) => expect(await f.mentor.mutation(api.timeclock.clockGroup, { sessionId, mode: "in", expectedRevision: (await session(f, sessionId)).revision, expected: [{ studentId, intervalId: null }], key: key() })).toMatchObject({ ok: true });
const settle = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
const update = async (f: Fixture, change: { name?: string; startsAt?: number; endsAt?: number; cancelled?: boolean }) => { const event = await theEvent(f); return await f.coach.mutation(api.eventCalendar.update, { eventId: event._id, expectedRevision: event.calendarRevision ?? 0, ...change }); };
/** The attendance a family and the subteam report read. */
const attendance = async (f: Fixture) => ({
  build: (await f.coach.query(api.subteamAttendance.student, { studentId: f.ids.annId })).groups,
  programming: (await f.coach.query(api.subteamAttendance.student, { studentId: f.ids.benId })).groups,
  meetings: (await f.coach.query(api.subteamAttendance.meetings, PAGE)).page.map(({ sessionId: _, hasEvent: _event, eventFollows: _follows, ...row }) => row),
  summaries: await f.t.run(async ctx => (await ctx.db.query("timeclockAttendanceSummaries").take(20)).map(({ _id, _creationTime, sessionId: _session, ...row }) => row)),
});

describe("starting a meeting on VenomTime", () => {
  // The first leaves subteams out, as a tablet does for the whole team.
  it.each([
    [undefined, "everyone", []], [[], "everyone", []], [["CAD", "Build"], "subteams", ["Build", "CAD"]],
  ] as const)("for %j makes one plain Team event for the same people on the same row", async (subteams, audienceKind, audienceSubteams) => {
    const f = await fixture();
    const { sessionId, occurrenceId } = await start(f, subteams ? { subteams: [...subteams] } : {});
    const { events, occurrences } = await rows(f);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ name: TITLE, type: "Team", startsAt: NOW, endsAt: END, importedFrom: "tablet", audienceKind, audienceSubteams, mandatory: false, feeCents: 0, permissionRequired: false, travel: "None", transportEnabled: false, archived: false });
    for (const field of ["createdBy", "calendarChoice", "calendarSyncState", "countsRequired", "isOutreach"]) expect(events[0]).not.toHaveProperty(field);
    expect(occurrences).toMatchObject([{ _id: occurrenceId, source: "manual", eventId: events[0]._id, title: TITLE, revision: 1 }]);
    expect(await session(f, sessionId)).toMatchObject({ state: "open", requiredOverride: false, effectiveEnd: END, revision: 1 });
    // The safety check that runs with every Team Calendar refresh finds nothing to correct.
    await f.t.mutation(internal.timeclock.alignUpcomingEvents, { from: NOW, cursor: null });
    expect((await rows(f)).occurrences).toEqual(occurrences);
  });

  it("shows it to the people it is for, on the lists they already use", async () => {
    const f = await fixture();
    await start(f, { subteams: ["Build"] });
    const names = async (who: Fixture["ann"]) => (await who.query(api.app.listEvents, {})).map(row => [row.event.name, row.event.importedFrom]);
    for (const who of [f.ann, f.parent, f.coach, f.mentor]) expect(await names(who)).toEqual([[TITLE, "tablet"]]);
    expect(await names(f.ben)).toEqual([]);
    expect(await f.mentor.query(api.timeclock.todayEvents, { asOf: NOW })).toMatchObject([{ shownInApp: true }]);
    expect(await f.mentor.query(api.timeclock.consoleStatus, { profileId: "synthetic-profile-1" })).toMatchObject({ startsShowInApp: true });
  });

  it("a retry returns the first meeting and makes no second event, also after its receipt is gone", async () => {
    const f = await fixture();
    const args = { key: key(), subteams: ["Build"] }, first = await start(f, args);
    expect(await start(f, args)).toEqual(first);
    await f.t.run(async ctx => { for (const row of await ctx.db.query("timeclockCommands").take(10)) await ctx.db.delete(row._id); });
    expect(await start(f, args)).toEqual(first);
    const after = await rows(f);
    expect([after.events.length, after.occurrences.length, after.sessions.length]).toEqual([1, 1, 1]);
  });

  it.each(["Notes at https://example.invalid/x", "www.example.invalid night", "Join example.org tonight", "Form forms.example/abc", "synthetic.test/a?b=1", "Notes ｅｘａｍｐｌｅ．ｏｒｇ"])("a title with a web address (%s) starts the meeting on VenomTime only", async title => {
    const f = await fixture();
    const { sessionId } = await start(f, { title });
    expect((await session(f, sessionId)).state).toBe("open");
    expect((await rows(f)).events).toEqual([]);
    expect(await f.mentor.query(api.timeclock.todayEvents, { asOf: NOW })).toMatchObject([{ title, shownInApp: false }]);
  });

  it.each(["Q&A 7.5", "Drive/Build", "Build 3.5/4", "Dr. Lee / CAD", "Node.js lesson"])("an ordinary name (%s) makes the event", async title => {
    const f = await fixture();
    await start(f, { title });
    expect((await theEvent(f)).name).toBe(title);
  });

  it("characters nobody sees are taken out of the name, and don't hide a web address", async () => {
    const f = await fixture();
    await start(f, { title: " Synthetic\u202E shop\u200B  night\u2069 " });
    const { events, occurrences } = await rows(f);
    expect([events[0].name, occurrences[0].title]).toEqual([TITLE, TITLE]);
    await start(f, { title: "Join exam\u200Bple.o\u00ADrg" });
    expect((await rows(f)).events).toHaveLength(1);
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "\u200B\u202E ", durationMs: HOUR_MS, key: key(), showInApp: true, pin: PIN })).toEqual({ ok: false, code: "INVALID_WINDOW" });
  });

  it.each([[undefined, "PIN_REQUIRED"], ["", "PIN_REQUIRED"], ["wrong-pin", "PIN_INVALID"]])("showing the name to families takes the PIN: with %j nothing starts, and the same key works with the right one", async (pin, code) => {
    const f = await fixture(), args = { title: TITLE, durationMs: HOUR_MS, key: key(), showInApp: true };
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { ...args, ...(pin === undefined ? {} : { pin }) })).toEqual({ ok: false, code });
    const none = await rows(f);
    expect([none.events, none.occurrences, none.sessions]).toEqual([[], [], []]);
    const first = await f.mentor.mutation(api.timeclock.createUnscheduled, { ...args, pin: PIN });
    expect(first.ok).toBe(true);
    // A retry is asked for the PIN too, and then gets the first meeting.
    expect((await f.mentor.mutation(api.timeclock.createUnscheduled, args)).code).toBe("PIN_REQUIRED");
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { ...args, pin: PIN })).toEqual(first);
    expect((await rows(f)).events).toHaveLength(1);
  });

  it("a tablet page from before starts its meeting without a PIN and without an event, and its key still finds that meeting", async () => {
    const f = await fixture(), old = { title: TITLE, durationMs: 2 * HOUR_MS, key: key() };
    const first = await f.mentor.mutation(api.timeclock.createUnscheduled, old);
    expect(first.ok).toBe(true);
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, old)).toEqual(first);
    // The page was reloaded in between and sends the new arguments with the old key.
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { ...old, showInApp: true, pin: PIN })).toEqual(first);
    const after = await rows(f);
    expect([after.events, after.occurrences.length, after.sessions.length]).toEqual([[], 1, 1]);
  });

  it("starts, and leaves nothing half made, when the event can't be created", async () => {
    const f = await fixture();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = core.createTabletEvent;
    vi.spyOn(core, "createTabletEvent").mockImplementation(async (...args) => { await real(...args); throw new Error("Synthetic failure"); });
    const { sessionId } = await start(f);
    const after = await rows(f);
    expect(after.events).toEqual([]);
    expect(after.occurrences[0]).not.toHaveProperty("eventId");
    await clockIn(f, sessionId, f.ids.annId);
    await settle(f);
    expect((await session(f, sessionId)).state).toBe("closed");
  });
});

describe("it asks nobody for anything", () => {
  it("no sign-up on Home, no notice or reminder through the next day, and nothing sent to Google", async () => {
    const f = await fixture();
    await start(f);
    const home = await f.ann.query(api.studentHome.summary, { asOfDay: "2026-11-10" });
    expect(home.openSignups).toEqual([]);
    expect(home.whatsLeft.filter(item => item.eventId)).toEqual([]);
    const mentorHome = await f.mentor.query(api.mentorHome.mentorHome, { asOf: NOW });
    expect([mentorHome.signUpAvailable, mentorHome.joinable]).toEqual([[], []]);
    vi.setSystemTime(NOW + 1);
    await expect(f.ann.mutation(api.participation.signUp, { eventId: (await theEvent(f))._id })).rejects.toThrow("Signup for this event has closed");
    for (let hour = 0; hour <= 30; hour++) {
      vi.setSystemTime(NOW + hour * HOUR_MS);
      await f.t.mutation(internal.notificationReminders.hourly, {});
      await f.t.mutation(internal.notificationDigest.hourly, {});
      await f.t.mutation(internal.volunteerNotices.hourly, {});
    }
    await settle(f);
    const event = await theEvent(f);
    // Season-wide reminders (set-up) may go out meanwhile; nothing may be about this meeting.
    expect((await notices(f)).filter(row => JSON.stringify(row).includes(event._id) || JSON.stringify(row).includes(TITLE))).toEqual([]);
    expect(fetched).toEqual([]);
    expect(event.archived).toBe(true);
  });

  it("is listed for sign-up only after a Coach removes the closed deadline", async () => {
    const f = await fixture();
    await start(f);
    await f.coach.mutation(api.eventOperations.updateSettings, { eventId: (await theEvent(f))._id, signupClosesAt: null });
    expect((await f.ann.query(api.studentHome.summary, { asOfDay: "2026-11-10" })).openSignups).toMatchObject([{ name: TITLE }]);
  });

  it("a new sign-up deadline opens sign-up, and saving the first one again doesn't", async () => {
    const f = await fixture();
    vi.setSystemTime(NOW + 12_345);
    await start(f);
    await update(f, { startsAt: NOW + 2 * DAY, endsAt: END + 2 * DAY });
    const eventId = (await theEvent(f))._id;
    const asked = async () => [
      (await f.ann.query(api.studentHome.summary, { asOfDay: "2026-11-10" })).openSignups.length === 1,
      (await f.mentor.query(api.mentorHome.mentorHome, { asOf: NOW + MIN })).signUpAvailable.length === 1,
      !("asksForSignups" in (await f.ann.query(api.app.listEvents, {}))[0].event),
    ];
    // The settings form saves the deadline it shows, by the minute.
    await f.coach.mutation(api.eventOperations.updateSettings, { eventId, signupClosesAt: NOW });
    expect(await asked()).toEqual([false, false, false]);
    await f.coach.mutation(api.eventOperations.updateSettings, { eventId, signupClosesAt: NOW + DAY });
    expect(await asked()).toEqual([true, true, true]);
    expect(await f.ann.mutation(api.participation.signUp, { eventId })).toBe("confirmed");
  });

  it("every screen is told it asks for no sign-ups, until a Coach opens them, and other events say nothing new", async () => {
    const f = await fixture();
    await start(f);
    // Coach Home lists only events still to start, so the meeting's event is moved to the next day.
    await update(f, { startsAt: NOW + DAY, endsAt: END + DAY });
    const tablet = (await theEvent(f))._id;
    // The same event without the tablet mark is an ordinary Team meeting.
    const plain = await f.t.run(async ctx => {
      const { _id, _creationTime, importedFrom: _from, ...event } = (await ctx.db.get(tablet))!;
      return await ctx.db.insert("events", event);
    });
    const shown = async (eventId: Id<"events">) => {
      const listed = async (who: Fixture["ann"]) => (await who.query(api.app.listEvents, {})).find(row => row.event._id === eventId)!.event;
      const opened = async (who: Fixture["ann"]) => (await who.query(api.app.eventDetail, { eventId, studentId: f.ids.annId })).event;
      const agenda = (home: { agenda?: { event: { _id: Id<"events"> } }[] }) => home.agenda!.find(row => row.event._id === eventId)!.event;
      return {
        family: [
          await listed(f.ann), await listed(f.parent), await opened(f.ann), await opened(f.parent), agenda(await f.ann.query(api.studentHome.summary, { asOfDay: "2026-11-10" })),
          agenda(await f.parent.query(api.studentHome.parentSummary, { studentId: f.ids.annId, asOfDay: "2026-11-10", asOf: NOW })),
        ] as object[],
        staff: [
          (await f.coach.query(api.coachHome.summary, { asOf: NOW })).comingUp.find(row => row.eventId === eventId)!, (await f.mentor.query(api.mentorMeetings.view, { eventId, asOf: NOW })).meeting,
        ] as object[],
      };
    };
    const check = (rows: object[], tabletMark: boolean, closed: boolean) => {
      for (const row of rows) {
        expect("importedFrom" in row ? row.importedFrom : undefined).toBe(tabletMark ? "tablet" : undefined);
        expect("asksForSignups" in row ? row.asksForSignups : "absent").toBe(closed ? false : "absent");
      }
    };
    const closed = await shown(tablet), ordinary = await shown(plain);
    check([...closed.family, ...closed.staff], true, true);
    check([...ordinary.family, ...ordinary.staff], false, false);
    // Families get no other new field.
    closed.family.forEach((row, i) => expect(Object.keys(row).filter(name => !(name in ordinary.family[i])).sort()).toEqual(["asksForSignups", "importedFrom"]));
    await f.coach.mutation(api.eventOperations.updateSettings, { eventId: tablet, signupClosesAt: null });
    const open = await shown(tablet);
    check([...open.family, ...open.staff], true, false);
  });

  it("can't be added to Team Calendar or connected to an entry there", async () => {
    const f = await fixture();
    await start(f);
    const eventId = (await theEvent(f))._id;
    for (const calendarChoice of [{ kind: "create" as const }, { kind: "link" as const, eventId: "syntheticentry01" }]) await expect(f.coach.mutation(api.eventCalendar.connect, { eventId, calendarChoice })).rejects.toThrow("was started on VenomTime");
    expect(await f.coach.query(api.eventCalendar.status, { eventId })).toMatchObject({ state: "unlinked", canConnect: false });
    expect(await f.t.run(ctx => ctx.db.query("eventCalendarClaims").take(5))).toEqual([]);
  });
});

describe("attendance is what it was before the event existed", () => {
  it.each([undefined, ["Build"]])("the same visits to a meeting for %j count the same with and without its event", async subteams => {
    const results = [];
    for (const withEvent of [true, false]) {
      vi.setSystemTime(NOW);
      const f = await fixture();
      const { sessionId } = await start(f, subteams ? { subteams } : {});
      if (!withEvent) await f.t.run(async ctx => {
        for (const row of await ctx.db.query("timeclockOccurrences").take(5)) await ctx.db.patch(row._id, { eventId: undefined });
        for (const event of await ctx.db.query("events").take(5)) await ctx.db.delete(event._id);
      });
      await clockIn(f, sessionId, f.ids.annId);
      await settle(f);
      // Ben is in neither the meeting nor its groups: what his own report lists stays the same too.
      const month = await f.ben.query(api.attendanceReport.month, { year: 2026, month: 11 });
      const before = { ...await attendance(f), listed: month.events.map(event => event.title) };
      if (!subteams) await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required: true });
      await settle(f);
      results.push({ before, after: await attendance(f) });
    }
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (name, inner) => ["studentId", "seasonId", "occurrenceId", "updatedAt"].includes(name) ? undefined : inner));
    expect(plain(results[0])).toEqual(plain(results[1]));
  });
});

describe("who reads the name in attendance", () => {
  const seen = async (f: Fixture) => {
    const names = async (who: Fixture["ann"], studentId: Id<"students">) => {
      const month = (await who.query(api.attendanceReport.month, { studentId, year: 2026, month: 11 })).events.map(event => event.title);
      const home = (await who.query(api.dashboardReports.attendanceSessions, { studentId, kind: "other", paginationOpts: { numItems: 10, cursor: null } })).page.map(row => row.title);
      expect(home).toEqual(month);
      return month.length === 1;
    };
    return { ann: await names(f.ann, f.ids.annId), annParent: await names(f.parent, f.ids.annId), ben: await names(f.ben, f.ids.benId), benParent: await names(f.benParent, f.ids.benId) };
  };
  const everyone = { ann: true, annParent: true, ben: true, benParent: true }, buildOnly = { ...everyone, ben: false, benParent: false };

  it.each([["with an event", TITLE], ["without one", "Notes at www.example.invalid"]])("a meeting %s: Build only shows to Build students and their parents, before and after a correction", async (_, title) => {
    const f = await fixture();
    const { sessionId } = await start(f, { title, subteams: ["Build"] });
    await clockIn(f, sessionId, f.ids.annId);
    await settle(f);
    const correct = async (subteams: string[]) => { await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId, subteams }); await settle(f); };
    expect(await seen(f)).toEqual(buildOnly);
    const counted = await attendance(f);
    await correct([]);
    expect(await seen(f)).toEqual(everyone);
    await correct(["Build"]);
    expect(await seen(f)).toEqual(buildOnly);
    expect((await attendance(f)).build).toEqual(counted.build);
    expect((await attendance(f)).programming).toEqual(counted.programming);
  });

  it.each([["with an event", TITLE], ["without one", "Notes at www.example.invalid"]])("a student from another subteam who came to a meeting %s keeps it", async (_, title) => {
    const f = await fixture();
    const { sessionId } = await start(f, { title, subteams: ["Build"] });
    await clockIn(f, sessionId, f.ids.benId);
    await settle(f);
    expect(await seen(f)).toEqual(everyone);
    expect((await f.ben.query(api.attendanceReport.month, { year: 2026, month: 11 })).events[0].intervals).toHaveLength(1);
  });

  it("a meeting for the whole team from a tablet page of before stays listed for everyone", async () => {
    const f = await fixture();
    await start(f, { showInApp: undefined, pin: undefined });
    await settle(f);
    expect(await seen(f)).toEqual(everyone);
  });
});

describe("who the meeting was for is corrected", () => {
  it("the event follows while nobody changed it, both ways, and also after it ended", async () => {
    const f = await fixture();
    const { sessionId } = await start(f);
    const correct = async (subteams: string[]) => {
      expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page[0]).toMatchObject({ hasEvent: true, eventFollows: true });
      return await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId, subteams });
    };
    await correct(["Build"]);
    expect(await theEvent(f)).toMatchObject({ audienceKind: "subteams", audienceSubteams: ["Build"] });
    await settle(f);
    await correct([]);
    expect(await theEvent(f)).toMatchObject({ audienceKind: "everyone", audienceSubteams: [], archived: true });
  });

  it.each<[string, (f: Fixture, eventId: Id<"events">) => Promise<unknown>]>([
    ["an edit", f => update(f, { name: "Renamed night" })],
    ["a setting", (f, eventId) => f.coach.mutation(api.eventOperations.updateSettings, { eventId, capacity: 10 })],
    ["something to bring", (f, eventId) => f.coach.mutation(api.eventOperations.saveRequirement, { eventId, label: "Safety glasses" })],
    ["a sign-up", (f, eventId) => f.t.run(ctx => ctx.db.insert("participants", { eventId, studentId: f.ids.benId, status: "confirmed", createdAt: 1, updatedAt: 1 }))],
  ])("after %s the event keeps its audience and the attendance correction still works", async (_, touch) => {
    const f = await fixture();
    const { sessionId } = await start(f);
    await touch(f, (await theEvent(f))._id);
    const [row] = (await f.coach.query(api.subteamAttendance.meetings, PAGE)).page;
    expect(row.hasEvent).toBe(true);
    expect(row).not.toHaveProperty("eventFollows");
    expect(await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId, subteams: ["Build"] })).toEqual({ changed: true, subteams: ["Build"] });
    expect((await session(f, sessionId)).subteams).toEqual(["Build"]);
    expect(await theEvent(f)).toMatchObject({ audienceKind: "everyone", audienceSubteams: [] });
  });

  it.each(["never made", "deleted", "of another season"])("a meeting whose event is %s doesn't say it has one", async how => {
    const f = await fixture();
    await start(f, how === "never made" ? { title: "Notes at www.example.invalid" } : {});
    if (how !== "never made") await f.t.run(async ctx => {
      const event = (await ctx.db.query("events").first())!;
      if (how === "deleted") return await ctx.db.delete(event._id);
      const { _id, _creationTime, ...season } = (await ctx.db.get(f.ids.season))!;
      await ctx.db.patch(event._id, { seasonId: await ctx.db.insert("seasons", { ...season, status: "archived" }) });
    });
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page[0]).not.toHaveProperty("hasEvent");
  });
});

describe("changing the event while its meeting runs", () => {
  const open = async (f: Fixture, sessionId: Id<"timeclockSessions">) => {
    const visit = (await f.t.run(ctx => ctx.db.query("timeclockIntervals").first()))!;
    expect(visit.outAt).toBeUndefined();
    expect(await session(f, sessionId)).toMatchObject({ state: "open", scheduledStart: NOW, effectiveEnd: END, revision: 1 });
  };
  it.each([["canceling it", { cancelled: true }], ["an earlier end", { endsAt: NOW + HOUR_MS }], ["another day", { startsAt: NOW + 7 * DAY, endsAt: END + 7 * DAY }]])("%s clocks nobody out and ends nothing", async (_, change) => {
    const f = await fixture();
    const { sessionId } = await start(f);
    await clockIn(f, sessionId, f.ids.annId);
    vi.setSystemTime(NOW + 10 * MIN);
    await update(f, change);
    await open(f, sessionId);
    expect((await rows(f)).occurrences).toHaveLength(1);
    await f.t.mutation(internal.timeclock.alignUpcomingEvents, { from: Date.now(), cursor: null });
    await open(f, sessionId);
    // It still ends at its own planned end.
    await f.t.mutation(internal.timeclock.scheduledClose, { sessionId, expectedRevision: 1, expectedEnd: END });
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closedAt: END });
  });

  it("editing the event after the meeting ended early changes only the meeting's name", async () => {
    const f = await fixture();
    const { sessionId, occurrenceId } = await start(f);
    await f.t.run(ctx => ctx.db.patch(sessionId, { state: "closed", closedAt: NOW + MIN, closeReason: "event_ended" }));
    const before = await f.t.run(async ctx => [await ctx.db.get(sessionId), await ctx.db.get(occurrenceId)]);
    vi.setSystemTime(NOW + 10 * MIN);
    await update(f, { name: "Renamed night", endsAt: END + HOUR_MS });
    expect(await f.t.run(async ctx => [await ctx.db.get(sessionId), await ctx.db.get(occurrenceId)])).toEqual([before[0], { ...before[1], title: "Renamed night", renamedInApp: true }]);
  });

  // A name typed at the tablet can be taken back after the meeting, and the meeting counts as it did.
  it.each([
    ["Bad build name", "Shop night", false], ["Bad name", "Outreach build day", false], ["Bad outreach name", "Shop night", false], ["Bad name", "Outreach build day", true],
  ])("renaming “%s” to “%s” when it is over reaches attendance and changes nothing it counts as (Required: %s)", async (title, name, required) => {
    const f = await fixture();
    const { sessionId } = await start(f, { title });
    await clockIn(f, sessionId, f.ids.annId);
    await settle(f);
    if (required) await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required });
    await settle(f);
    const counted = async () => {
      const month = await f.ann.query(api.attendanceReport.month, { year: 2026, month: 11 });
      return { names: month.events.map(event => event.title), month: { ...month, events: month.events.map(({ title: _, ...event }) => event) }, breakdown: await f.ann.query(api.dashboardReports.attendanceBreakdown, { studentId: f.ids.annId }) };
    };
    const before = await counted();
    // The event is in Past events by now.
    expect((await theEvent(f)).archived).toBe(true);
    await update(f, { name });
    await settle(f);
    const after = await counted();
    expect([before.names, after.names]).toEqual([[title], [name]]);
    expect({ ...after, names: [] }).toEqual({ ...before, names: [] });
    expect((await notices(f)).filter(row => JSON.stringify(row).includes(name))).toEqual([]);
  });

  it("only the name of a past meeting started on VenomTime can be changed, and only by a Coach", async () => {
    const f = await fixture();
    await start(f);
    await settle(f);
    const event = await theEvent(f), name = "Renamed night";
    for (const change of [{ endsAt: END + HOUR_MS }, { cancelled: true }, { name, startsAt: NOW + DAY, endsAt: END + DAY }]) await expect(update(f, change)).rejects.toThrow("only its title can be changed");
    await f.t.run(ctx => ctx.db.patch(f.ids.mentor.user, { travelLead: true }));
    await expect(f.mentor.mutation(api.eventCalendar.update, { eventId: event._id, expectedRevision: 0, name })).rejects.toThrow("no longer active");
    await f.t.run(ctx => ctx.db.patch(event._id, { importedFrom: undefined }));
    await expect(update(f, { name })).rejects.toThrow("no longer active");
    expect((await theEvent(f)).name).toBe(TITLE);
  });
});

describe("changing season", () => {
  it("starts nothing, and makes no event, while the season is closing", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.ids.season, targetName: "Next", targetCompetitionYear: 2028, targetStartDate: "2027-09-01", targetEndDate: "2028-08-31", state: "draining", open: true, revision: 1, createdBy: f.ids.coach.user, updatedBy: f.ids.coach.user, createdAt: 0, updatedAt: 0, idempotencyKey: "synthetic-transition", requestHash: "test" }));
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { title: TITLE, durationMs: HOUR_MS, key: key() })).toEqual({ ok: false, code: "SEASON_TRANSITION" });
    const after = await rows(f);
    expect([after.events, after.occurrences, after.sessions]).toEqual([[], [], []]);
  });

  it("keeps the event, its row and its attendance in the season they belong to", async () => {
    const f = await fixture();
    await start(f);
    await settle(f);
    const { season, coach } = f.ids;
    const next = await f.t.run(ctx => ctx.db.insert("seasons", { name: "Next", year: 2028, status: "archived", startsAt: NOW, permissionVersion: "test", createdBy: coach.user }));
    await f.t.run(ctx => advanceTimeclockSeasonBoundary(ctx, season, next, null, NOW - DAY));
    const after = await rows(f);
    expect([after.events[0].seasonId, after.occurrences[0].seasonId, after.sessions[0].seasonId]).toEqual([season, season, season]);
  });
});
