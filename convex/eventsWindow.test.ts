/// <reference types="vite/client" />
// Efficiency plan P1-5: Student Home and the Student and Parent Events list read events by a 60-day window on the browser's day
// (by start time, so events under way count), page beyond it ("Show more events") with fixed page bounds, keep every later
// one-off event on Home, and keep app.listEvents' visibility rules. Synthetic data only.
import { describe, expect, it } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { EVENT_WINDOW_DAYS } from "./lib/eventVisibility";
import { WINDOW_DAYS as SERIES_WINDOW_DAYS } from "./lib/seriesGenerate";

const modules = import.meta.glob("./**/*.ts");
const DAY = "2026-10-27";
const NOW = Date.parse(`${DAY}T12:00:00.000Z`); // the day's asOf (noon UTC)
const DAY_MS = 86_400_000;
const HOUR = 3_600_000;
const WINDOW_END = NOW + 60 * DAY_MS;
const SEASON_START = Date.parse("2026-08-01T05:00:00Z");

type EventFields = Partial<Omit<Doc<"events">, "_id" | "_creationTime" | "seasonId">>;
type Row = { event: { _id: Id<"events"> }; participation: string | null };
type PageArgs = { asOfDay: string; studentId?: Id<"students">; after?: number; through?: number };

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"]) => {
      const email = `${key}@example.invalid`;
      const authUserId = await ctx.db.insert("users", { email });
      const appUserId = await ctx.db.insert("appUsers", { authUserId, email, name: `Synthetic ${key}`, role, travelLead: false, financialEdit: false, active: true });
      return { authUserId, appUserId };
    };
    const coach = await account("window-coach", "coach");
    const mentor = await account("window-mentor", "mentor");
    const parent = await account("window-parent", "parent");
    const codeUser = await account("window-code", "student");
    const buildUser = await account("window-build", "student");
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, status: "active", startsAt: SEASON_START, permissionVersion: "DRAFT", createdBy: coach.appUserId });
    const student = (userId: Id<"appUsers">, name: string, subteam: string) => ctx.db.insert("students", { seasonId: season, userId, legalName: `${name} Example`, preferredName: name, email: `${name.toLowerCase()}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    const code = await student(codeUser.appUserId, "Riley", "Programming");
    const build = await student(buildUser.appUserId, "Jordan", "Build");
    await ctx.db.insert("familyLinks", { parentUserId: parent.appUserId, studentId: code, seasonId: season, active: true, createdBy: coach.appUserId });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 1, unresolved: 0, updatedAt: 0, generation: 1, startedBy: coach.appUserId });
    const series = await ctx.db.insert("eventSeries", {
      seasonId: season, createdBy: coach.appUserId, createdAt: 1, name: "Daily build", status: "active", origin: "created",
      template: { type: "Team", destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false },
      localStartTime: "06:00", durationMinutes: 120, weekdays: [0, 1, 2, 3, 4, 5, 6], intervalWeeks: 1, startDate: DAY, timeZone: "America/Chicago", templateRevision: 1,
    });
    return { season, code, build, series, parent: parent.appUserId, coach: coach.appUserId, auth: { coach: coach.authUserId, mentor: mentor.authUserId, parent: parent.authUserId, code: codeUser.authUserId, build: buildUser.authUserId } };
  });
  const as = (authUserId: Id<"users">) => t.withIdentity({ subject: `${authUserId}|session` });
  const insert = (ctx: MutationCtx, name: string, startsAt: number, fields: EventFields = {}) => ctx.db.insert("events", { seasonId: ids.season, name, type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...fields });
  /**
   * One event a day, `count` days from day `from` (day 0 is DAY). Days 0–59 start inside the window, day 60 on after it.
   * `meetings` makes them a repeating series' meetings (the frequent events); otherwise they are one-off events.
   */
  const daily = (from: number, count: number, options: { meetings?: boolean } = {}) => t.run(async ctx => {
    const created: Id<"events">[] = [];
    for (let day = from; day < from + count; day++) created.push(await insert(ctx, `Event day ${day}`, NOW + day * DAY_MS + HOUR, options.meetings ? { seriesId: ids.series, seriesOccurrenceKey: `day-${day}` } : {}));
    return created;
  });
  return { t, ids, insert, daily, coach: as(ids.auth.coach), mentor: as(ids.auth.mentor), parent: as(ids.auth.parent), code: as(ids.auth.code), build: as(ids.auth.build) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Viewer = Fixture["code"];

function measure<T>(who: Viewer, run: (ctx: Parameters<Parameters<Viewer["run"]>[0]>[0]) => Promise<T>) {
  return who.run(async ctx => {
    const result = await run(ctx);
    const metrics = await ctx.meta.getTransactionMetrics();
    return { result, documentsRead: metrics.documentsRead.used };
  });
}

/**
 * The arguments the Events list sends for its loaded pages (src/features/events-list/useFamilyEventPages.ts familyPageArgs):
 * page i starts after afters[i - 1] and, once a later page exists, ends at afters[i].
 */
function pageArgs(afters: readonly number[], base: PageArgs = { asOfDay: DAY }): PageArgs[] {
  return [undefined, ...afters].map((after, index) => ({ ...base, ...(after === undefined ? {} : { after }), ...(index < afters.length ? { through: afters[index] } : {}) }));
}

/** Presses "Show more events" until the end, as the Events list does, and returns every page with its read count. */
async function allPages(who: Viewer, base: PageArgs = { asOfDay: DAY }) {
  const afters: number[] = [];
  for (let step = 0; step < 20; step++) {
    const last = await who.query(api.app.familyEventsPage, pageArgs(afters, base).at(-1)!);
    if (last.nextAfter === null) break;
    afters.push(last.nextAfter);
  }
  const pages = [];
  for (const args of pageArgs(afters, base)) {
    const sample = await measure(who, ctx => ctx.runQuery(api.app.familyEventsPage, args));
    pages.push({ ...sample.result, documentsRead: sample.documentsRead });
  }
  return { pages, afters };
}
const eventIds = (rows: Row[]) => rows.map(row => row.event._id);

describe("Student Home reads a 60-day window", () => {
  it("never meets a repeating meeting after the window (meetings are generated only 56 days ahead)", () => {
    expect(SERIES_WINDOW_DAYS).toBeLessThan(EVENT_WINDOW_DAYS);
  });

  it("reads the same documents with 100 or 250 days of meetings and keeps a later one-off Competition", async () => {
    const f = await fixture();
    const meetings = await f.daily(0, 100, { meetings: true });
    const state = await f.t.run(ctx => f.insert(ctx, "State championship", NOW + 150 * DAY_MS, { type: "Competition" }));
    const home = () => measure(f.code, ctx => ctx.runQuery(api.studentHome.summary, { asOfDay: DAY }));
    const at100 = await home();
    await f.daily(100, 150, { meetings: true });
    const at250 = await home();
    expect(at250.documentsRead).toBe(at100.documentsRead);
    // 60 meetings in the window plus the later Competition, a participation lookup each, and account and season reads.
    expect(at250.documentsRead).toBeLessThanOrEqual(61 * 2 + 25);
    expect(eventIds(at250.result.agenda ?? [])).toEqual([...meetings.slice(0, 60), state]);
    expect(at250.result.competitions.map(row => row.eventId)).toEqual([state]);
    expect(at250.result.eventsCut).toBeUndefined();
  });

  // Fails on e39d05f: the window ended at day 60 by end time, so an event under way or ending after day 60 was missing.
  it("keeps events under way and events that start in the window but end after it, on Home and the first Events page", async () => {
    const f = await fixture();
    const [underWay, crossing, later] = await f.t.run(async ctx => [
      await f.insert(ctx, "Fundraiser drive", NOW - DAY_MS, { type: "Fundraiser", endsAt: NOW + 90 * DAY_MS }),
      await f.insert(ctx, "Day 59 trip", NOW + 59 * DAY_MS, { endsAt: NOW + 61 * DAY_MS }),
      await f.insert(ctx, "Day 61 meeting", NOW + 61 * DAY_MS, { seriesId: f.ids.series, seriesOccurrenceKey: "day-61" }),
    ]);
    const home = await f.code.query(api.studentHome.summary, { asOfDay: DAY });
    expect(eventIds(home.agenda ?? [])).toEqual([underWay, crossing]);
    const first = await f.code.query(api.app.familyEventsPage, { asOfDay: DAY });
    expect(eventIds(first.rows)).toEqual([underWay, crossing]);
    expect(first.nextAfter).toBe(WINDOW_END);
    expect(eventIds((await f.code.query(api.app.familyEventsPage, { asOfDay: DAY, after: WINDOW_END })).rows)).toEqual([later]);
  });

  // Fails on e39d05f: after the window Home read only Competitions.
  it.each(["Team", "Outreach", "Fundraiser", "Competition"] as const)("keeps what a Student must act on for a later one-off %s event", async type => {
    const f = await fixture();
    const at = (day: number) => NOW + day * DAY_MS;
    const made = await f.t.run(async ctx => {
      const open = await f.insert(ctx, `Open ${type}`, at(90), { type, signupClosesAt: at(30) });
      const pending = await f.insert(ctx, `Pending ${type}`, at(95), { type, signupMode: "approval" });
      const going = await f.insert(ctx, `Overnight ${type}`, at(100), { type, overnight: true, roomingEnabled: true, roomDeadline: at(40) });
      await ctx.db.insert("participants", { eventId: pending, studentId: f.ids.code, status: "pending", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("participants", { eventId: going, studentId: f.ids.code, status: "confirmed", createdAt: 1, updatedAt: 1 });
      return { open, pending, going };
    });
    const home = await f.code.query(api.studentHome.summary, { asOfDay: DAY });
    expect(home.openSignups.map(row => row.eventId)).toEqual([made.open]);
    expect(home.whatsLeft.filter(item => item.eventId === made.pending).map(item => item.kind)).toEqual(["signupApproval"]);
    expect(home.roomChoices.map(room => [room.eventId, room.roomDeadline])).toEqual([[made.going, at(40)]]);
    // Next up: nothing in the next 60 days, so the agenda still holds the later events the Student is on.
    expect((home.agenda ?? []).filter(row => row.participation === "confirmed" || row.participation === "pending").map(row => row.event._id)).toEqual([made.pending, made.going]);
  });

  it("reads at most 100 later one-off events and then says Home shows only some", async () => {
    const f = await fixture();
    await f.daily(60, 101);
    const sample = await measure(f.code, ctx => ctx.runQuery(api.studentHome.summary, { asOfDay: DAY }));
    expect(sample.result.eventsCut).toBe(true);
    expect(sample.result.agenda).toHaveLength(100);
    expect(sample.documentsRead).toBeLessThanOrEqual(101 * 2 + 25);
  });

  it("reads Parent Home's agenda from the same events", async () => {
    const f = await fixture();
    const meetings = await f.daily(0, 250, { meetings: true });
    const args = { studentId: f.ids.code, asOfDay: DAY, asOf: NOW };
    const sample = await f.parent.query(api.studentHome.parentSummary, args);
    expect(eventIds(sample.agenda ?? [])).toEqual(meetings.slice(0, 60));
    expect(sample.agenda?.every(row => row.participation === null)).toBe(true);
    // Staff opening a Parent Home view get no agenda (their Home is a different screen).
    expect((await f.coach.query(api.studentHome.parentSummary, args)).agenda).toBeUndefined();
  });

  it("says so when more events start in the window than Home reads", async () => {
    const f = await fixture();
    // 205 meetings in the window: the 200 soonest are read; the later one-off read after them skips meetings.
    await f.t.run(async ctx => { for (let index = 0; index < 205; index++) await f.insert(ctx, `Busy ${index}`, NOW + HOUR + index * 60_000, { seriesId: f.ids.series, seriesOccurrenceKey: `busy-${index}` }); });
    const home = await f.code.query(api.studentHome.summary, { asOfDay: DAY });
    expect(home.eventsCut).toBe(true);
    expect(home.agenda).toHaveLength(200);
  });

  // Fails on e39d05f: a browser day long before the season moved the window before every event.
  it("treats an implausible browser day as the nearest plausible one", async () => {
    const f = await fixture();
    const early = await f.t.run(ctx => f.insert(ctx, "First meeting", SEASON_START + 10 * DAY_MS));
    for (const asOfDay of ["1970-01-02", "2026-08-01"]) {
      expect(eventIds((await f.code.query(api.studentHome.summary, { asOfDay })).agenda ?? [])).toEqual([early]);
      expect(eventIds((await f.code.query(api.app.familyEventsPage, { asOfDay })).rows)).toEqual([early]);
    }
  });
});

describe("Student and Parent Events list pages", () => {
  it("reaches event 250 with Show more events, each page reading only its own events", async () => {
    const f = await fixture();
    const events = await f.daily(0, 250);
    const { pages } = await allPages(f.code);
    expect(pages[0].rows).toHaveLength(60);
    expect(pages[0].nextAfter).toBe(WINDOW_END);
    expect(pages.slice(1).map(page => page.rows.length)).toEqual([50, 50, 50, 40]);
    expect(pages.flatMap(page => eventIds(page.rows))).toEqual(events);
    expect(pages.some(page => page.cut)).toBe(false);
    // Per page: its events (plus one look past the page), a lookup each, and the viewer's own reads.
    for (const page of pages) expect(page.documentsRead).toBeLessThanOrEqual(page.rows.length * 2 + 10);
  });

  // Fails on e39d05f: pages had no fixed end (no `through`), so an event added to page 2 pushed another off every page.
  it("lists every event exactly once after events are added to or moved into an open page", async () => {
    const f = await fixture();
    const events = await f.daily(0, 160);
    const afters: number[] = [];
    for (let step = 0; step < 2; step++) afters.push((await f.code.query(api.app.familyEventsPage, pageArgs(afters).at(-1)!)).nextAfter!);
    const listed = async () => (await Promise.all(pageArgs(afters).map(args => f.code.query(api.app.familyEventsPage, args)))).flatMap(page => eventIds(page.rows));
    expect(await listed()).toEqual(events.slice(0, 160));
    // While the three pages are open, a Coach adds an event inside page 2 and moves one from page 3 into page 2.
    const added = await f.t.run(ctx => f.insert(ctx, "Added mid-page", NOW + 75 * DAY_MS + 2 * HOUR));
    await f.t.run(ctx => ctx.db.patch(events[150], { startsAt: NOW + 70 * DAY_MS + 2 * HOUR }));
    const after = await listed();
    expect(after.length).toBe(new Set(after).size);
    expect([...after].sort()).toEqual([...events, added].sort());
  });

  it("says so when a loaded page no longer fits its events", async () => {
    const f = await fixture();
    await f.daily(60, 60);
    const nextAfter = (await f.code.query(api.app.familyEventsPage, { asOfDay: DAY, after: WINDOW_END })).nextAfter!;
    await f.t.run(async ctx => { for (let index = 0; index < 205; index++) await f.insert(ctx, `Crowded ${index}`, WINDOW_END + DAY_MS + index * 60_000); });
    const fixed = await f.code.query(api.app.familyEventsPage, { asOfDay: DAY, after: WINDOW_END, through: nextAfter });
    expect(fixed.cut).toBe(true);
  });

  it("keeps events that start at the same moment together across a page break", async () => {
    const f = await fixture();
    const created = await f.t.run(async ctx => {
      const rows: Id<"events">[] = [];
      for (let index = 0; index < 45; index++) rows.push(await f.insert(ctx, `Later ${index}`, WINDOW_END + (index + 1) * DAY_MS));
      // Ten events start at the same moment where the second page fills up.
      for (let index = 0; index < 10; index++) rows.push(await f.insert(ctx, `Same start ${index}`, WINDOW_END + 46 * DAY_MS, { endsAt: WINDOW_END + 46 * DAY_MS + (index + 1) * HOUR }));
      for (let index = 0; index < 15; index++) rows.push(await f.insert(ctx, `Last ${index}`, WINDOW_END + (47 + index) * DAY_MS));
      return rows;
    });
    const { pages } = await allPages(f.code);
    expect(pages.map(page => page.rows.length)).toEqual([0, 55, 15]);
    const listed = pages.flatMap(page => eventIds(page.rows));
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...created].sort());
  });

  it("gives a Parent the chosen student's signup on each row, so the list needs no separate per-student query", async () => {
    const f = await fixture();
    const [first, second, later] = await f.daily(0, 3);
    await f.t.run(async ctx => {
      await ctx.db.insert("participants", { eventId: first, studentId: f.ids.code, status: "confirmed", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("participants", { eventId: second, studentId: f.ids.code, status: "waitlist", createdAt: 1, updatedAt: 1 });
    });
    const page = await f.parent.query(api.app.familyEventsPage, { asOfDay: DAY, studentId: f.ids.code });
    expect(page.rows.map(row => [row.event._id, row.participation])).toEqual([[first, "confirmed"], [second, "waitlist"], [later, null]]);
    expect((await f.code.query(api.app.familyEventsPage, { asOfDay: DAY })).rows.map(row => row.participation)).toEqual(["confirmed", "waitlist", null]);
  });

  it.each([
    ["a student who is not linked", async () => {}],
    ["a linked student who left the team", async (f: Fixture) => { await f.t.run(ctx => ctx.db.patch(f.ids.code, { active: false })); }],
    ["a linked student from another season", async (f: Fixture) => { await f.t.run(async ctx => ctx.db.patch(f.ids.code, { seasonId: await ctx.db.insert("seasons", { name: "Synthetic 2025–26", year: 2026, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: f.ids.coach }) })); }],
    ["a student whose link was turned off", async (f: Fixture) => { await f.t.run(async ctx => { const link = await ctx.db.query("familyLinks").withIndex("by_parentUserId_and_studentId", q => q.eq("parentUserId", f.ids.parent).eq("studentId", f.ids.code)).unique(); await ctx.db.patch(link!._id, { active: false }); }); }],
  ] as const)("refuses a Parent asking for %s", async (label, prepare) => {
    const f = await fixture();
    await prepare(f);
    const studentId = label === "a student who is not linked" ? f.ids.build : f.ids.code;
    await expect(f.parent.query(api.app.familyEventsPage, { asOfDay: DAY, studentId })).rejects.toThrow();
  });

  it.each([
    ["Coach", "coach"],
    ["Mentor", "mentor"],
  ] as const)("is refused to a %s (staff keep app.listEvents)", async (_label, who) => {
    const f = await fixture();
    await expect(f[who].query(api.app.familyEventsPage, { asOfDay: DAY })).rejects.toThrow("Students and Parents");
  });

  it.each([
    ["a day that is not a date", { asOfDay: "2026-02-30" }],
    ["a page that ends before it starts", { asOfDay: DAY, after: WINDOW_END, through: WINDOW_END }],
  ] as const)("refuses %s", async (_label, args) => {
    const f = await fixture();
    await expect(f.code.query(api.app.familyEventsPage, args)).rejects.toThrow("Reload the page");
  });
});

describe("visibility rules are unchanged", () => {
  it("shows each Student and the Parent exactly the events app.listEvents shows, on the Events list and on Home", async () => {
    const f = await fixture();
    const at = (day: number) => NOW + day * DAY_MS;
    const made = await f.t.run(async ctx => {
      const e = {
        legacy: await f.insert(ctx, "Legacy open", at(1)),
        everyone: await f.insert(ctx, "Everyone", at(2), { audienceKind: "everyone" }),
        programming: await f.insert(ctx, "Programming only", at(3), { audienceKind: "subteams", audienceSubteams: ["Programming"] }),
        buildOnly: await f.insert(ctx, "Build only", at(4), { audienceKind: "subteams", audienceSubteams: ["Build"] }),
        listedCode: await f.insert(ctx, "Listed Riley", at(5), { audienceKind: "students" }),
        mentorsOnly: await f.insert(ctx, "Mentors only", at(6), { audienceKind: "mentorsOnly" }),
        assignedOn: await f.insert(ctx, "Assigned, on it", at(7), { signupMode: "assigned", assignmentScope: "selected" }),
        assignedOff: await f.insert(ctx, "Assigned, not on it", at(8), { signupMode: "assigned", assignmentScope: "selected" }),
        withdrewTargeted: await f.insert(ctx, "Withdrew from a Build event", at(9), { audienceKind: "subteams", audienceSubteams: ["Build"] }),
        cancelled: await f.insert(ctx, "Canceled everyone", at(10), { audienceKind: "everyone", cancelled: true }),
      };
      await ctx.db.insert("eventAudienceStudents", { eventId: e.listedCode, studentId: f.ids.code });
      await ctx.db.insert("participants", { eventId: e.assignedOn, studentId: f.ids.code, status: "confirmed", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("participants", { eventId: e.withdrewTargeted, studentId: f.ids.code, status: "withdrawn", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("participants", { eventId: e.assignedOff, studentId: f.ids.build, status: "confirmed", createdAt: 1, updatedAt: 1 });
      return e;
    });
    const sorted = (list: Id<"events">[]) => [...list].sort();
    const cases: { who: Viewer; expected: Id<"events">[]; home: (() => Promise<{ agenda?: Row[] }>) | null }[] = [
      { who: f.code, expected: [made.legacy, made.everyone, made.programming, made.listedCode, made.assignedOn, made.withdrewTargeted, made.cancelled], home: () => f.code.query(api.studentHome.summary, { asOfDay: DAY }) },
      { who: f.build, expected: [made.legacy, made.everyone, made.buildOnly, made.assignedOff, made.withdrewTargeted, made.cancelled], home: () => f.build.query(api.studentHome.summary, { asOfDay: DAY }) },
      // The Parent rule has no assigned-event exclusion: a legacy assigned event shows to Parents (unchanged).
      { who: f.parent, expected: [made.legacy, made.everyone, made.programming, made.listedCode, made.assignedOn, made.assignedOff, made.withdrewTargeted, made.cancelled], home: () => f.parent.query(api.studentHome.parentSummary, { studentId: f.ids.code, asOfDay: DAY, asOf: NOW }) },
    ];
    for (const { who, expected, home } of cases) {
      const listed = await who.query(api.app.listEvents, {});
      expect(sorted(eventIds(listed))).toEqual(sorted(expected));
      expect(sorted(eventIds((await who.query(api.app.familyEventsPage, { asOfDay: DAY })).rows))).toEqual(sorted(expected));
      // Home's agenda drops canceled events (Next up never shows them) but otherwise follows the same rule.
      if (home) expect(sorted(eventIds((await home()).agenda ?? []))).toEqual(sorted(expected.filter(id => id !== made.cancelled)));
    }
    // Withdrawn rows stay visible with their status, as before.
    const own = (await f.code.query(api.app.familyEventsPage, { asOfDay: DAY })).rows;
    expect(own.find(row => row.event._id === made.withdrewTargeted)?.participation).toBe("withdrawn");
  });
});
