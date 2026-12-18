/// <reference types="vite/client" />
// Efficiency plan P1-5: Student Home and the Student and Parent Events list read events by a 60-day window on the browser's day,
// page beyond it ("Show more events"), and keep app.listEvents' visibility rules. Synthetic data only.
import { describe, expect, it } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const DAY = "2026-10-27";
const NOW = Date.parse(`${DAY}T12:00:00.000Z`); // the day's asOf (noon UTC)
const DAY_MS = 86_400_000;
const HOUR = 3_600_000;
const WINDOW_END = NOW + 60 * DAY_MS;

type EventFields = Partial<Omit<Doc<"events">, "_id" | "_creationTime" | "seasonId">>;
type Row = { event: { _id: Id<"events"> }; participation: string | null };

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
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, status: "active", startsAt: Date.parse("2026-08-01T05:00:00Z"), permissionVersion: "DRAFT", createdBy: coach.appUserId });
    const student = (userId: Id<"appUsers">, name: string, subteam: string) => ctx.db.insert("students", { seasonId: season, userId, legalName: `${name} Example`, preferredName: name, email: `${name.toLowerCase()}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    const code = await student(codeUser.appUserId, "Riley", "Programming");
    const build = await student(buildUser.appUserId, "Jordan", "Build");
    await ctx.db.insert("familyLinks", { parentUserId: parent.appUserId, studentId: code, seasonId: season, active: true, createdBy: coach.appUserId });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 1, unresolved: 0, updatedAt: 0, generation: 1, startedBy: coach.appUserId });
    return { season, code, build, auth: { coach: coach.authUserId, mentor: mentor.authUserId, parent: parent.authUserId, code: codeUser.authUserId, build: buildUser.authUserId } };
  });
  const as = (authUserId: Id<"users">) => t.withIdentity({ subject: `${authUserId}|session` });
  const insert = (ctx: MutationCtx, name: string, startsAt: number, fields: EventFields = {}) => ctx.db.insert("events", { seasonId: ids.season, name, type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...fields });
  /** One meeting a day, `count` days from day `from` (day 0 is DAY). Days 0–59 end inside the window, day 60 on after it. */
  const daily = (from: number, count: number) => t.run(async ctx => {
    const created: Id<"events">[] = [];
    for (let day = from; day < from + count; day++) created.push(await insert(ctx, `Meeting day ${day}`, NOW + day * DAY_MS + HOUR));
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

/** Follows "Show more events" from the first page to the end, as the Events list does. */
async function allPages(who: Viewer, args: { studentId?: Id<"students"> } = {}) {
  const pages: { rows: Row[]; nextAfter: number | null; cut: boolean; documentsRead: number }[] = [];
  let after: number | undefined;
  for (let page = 0; page < 20; page++) {
    const sample = await measure(who, ctx => ctx.runQuery(api.app.familyEventsPage, { asOfDay: DAY, ...args, ...(after === undefined ? {} : { after }) }));
    pages.push({ ...sample.result, documentsRead: sample.documentsRead });
    if (sample.result.nextAfter === null) break;
    after = sample.result.nextAfter;
  }
  return pages;
}
const eventIds = (rows: Row[]) => rows.map(row => row.event._id);

describe("Student Home reads a 60-day window", () => {
  // Fails on the base branch: Home read the first 200 current events, so 250 events cost more than 100 (and it had no agenda).
  it("reads the same documents with 100 or 250 future events and shows only the window's events on the agenda", async () => {
    const f = await fixture();
    const meetings = await f.daily(0, 100);
    // A Competition after the window stays on Home: the countdown and its signup still need it.
    const state = await f.t.run(ctx => f.insert(ctx, "State championship", NOW + 150 * DAY_MS, { type: "Competition" }));
    const home = () => measure(f.code, ctx => ctx.runQuery(api.studentHome.summary, { asOfDay: DAY }));
    const at100 = await home();
    await f.daily(100, 150);
    const at250 = await home();
    expect(at250.documentsRead).toBe(at100.documentsRead);
    // 60 meetings in the window plus the later Competition, a participation lookup each, and account and season reads.
    expect(at250.documentsRead).toBeLessThanOrEqual(61 * 2 + 25);
    expect(eventIds(at250.result.agenda ?? [])).toEqual([...meetings.slice(0, 60), state]);
    expect(at250.result.competitions.map(row => row.eventId)).toEqual([state]);
    expect(at250.result.openSignups).toHaveLength(61);
    expect(at250.result.eventsCut).toBeUndefined();
  });

  it("reads Parent Home's agenda from the same window", async () => {
    const f = await fixture();
    const meetings = await f.daily(0, 250);
    const args = { studentId: f.ids.code, asOfDay: DAY, asOf: NOW };
    const sample = await measure(f.parent, ctx => ctx.runQuery(api.studentHome.parentSummary, args));
    expect(eventIds(sample.result.agenda ?? [])).toEqual(meetings.slice(0, 60));
    expect(sample.result.agenda?.every(row => row.participation === null)).toBe(true);
    // Staff opening a Parent Home view get no agenda (their Home is a different screen).
    expect((await f.coach.query(api.studentHome.parentSummary, args)).agenda).toBeUndefined();
  });

  it("says so when more events end in the window than Home reads", async () => {
    const f = await fixture();
    await f.t.run(async ctx => { for (let index = 0; index < 205; index++) await f.insert(ctx, `Busy ${index}`, NOW + HOUR + index * 60_000); });
    const home = await f.code.query(api.studentHome.summary, { asOfDay: DAY });
    expect(home.eventsCut).toBe(true);
    expect(home.agenda).toHaveLength(200);
  });
});

describe("Student and Parent Events list pages", () => {
  // Fails on the base branch: there was no paged list, and app.listEvents stops at 200 events.
  it("reaches event 250 with Show more events, each page reading only its own events", async () => {
    const f = await fixture();
    const meetings = await f.daily(0, 250);
    const pages = await allPages(f.code);
    expect(pages[0].rows).toHaveLength(60);
    expect(pages[0].nextAfter).toBe(WINDOW_END);
    expect(pages.slice(1).map(page => page.rows.length)).toEqual([50, 50, 50, 40]);
    expect(pages.flatMap(page => eventIds(page.rows))).toEqual(meetings);
    expect(pages.some(page => page.cut)).toBe(false);
    // Per page: its events (plus one look past the window on the first page), a lookup each, and the viewer's own reads.
    for (const page of pages) expect(page.documentsRead).toBeLessThanOrEqual(page.rows.length * 2 + 10);
  });

  it("keeps events that end at the same moment together across a page break", async () => {
    const f = await fixture();
    const created = await f.t.run(async ctx => {
      const rows: Id<"events">[] = [];
      for (let index = 0; index < 45; index++) rows.push(await f.insert(ctx, `Later ${index}`, WINDOW_END + (index + 1) * DAY_MS));
      // Ten events end at the same moment where the second page fills up.
      for (let index = 0; index < 10; index++) rows.push(await f.insert(ctx, `Same end ${index}`, WINDOW_END + 46 * DAY_MS, { startsAt: WINDOW_END + 46 * DAY_MS - index * 60_000, endsAt: WINDOW_END + 46 * DAY_MS + 2 * HOUR }));
      for (let index = 0; index < 15; index++) rows.push(await f.insert(ctx, `Last ${index}`, WINDOW_END + (47 + index) * DAY_MS));
      return rows;
    });
    const pages = await allPages(f.code);
    expect(pages.map(page => page.rows.length)).toEqual([0, 55, 15]);
    const listed = pages.flatMap(page => eventIds(page.rows));
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...created].sort());
  });

  it("gives a Parent the chosen student's signup on each row, so the list needs no studentDashboard", async () => {
    const f = await fixture();
    const [first, second, later] = await f.daily(0, 3);
    await f.t.run(async ctx => {
      await ctx.db.insert("participants", { eventId: first, studentId: f.ids.code, status: "confirmed", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("participants", { eventId: second, studentId: f.ids.code, status: "waitlist", createdAt: 1, updatedAt: 1 });
    });
    const page = await f.parent.query(api.app.familyEventsPage, { asOfDay: DAY, studentId: f.ids.code });
    expect(page.rows.map(row => [row.event._id, row.participation])).toEqual([[first, "confirmed"], [second, "waitlist"], [later, null]]);
    // The Student's own list has the same statuses; a Parent cannot ask for a student who is not linked.
    expect((await f.code.query(api.app.familyEventsPage, { asOfDay: DAY })).rows.map(row => row.participation)).toEqual(["confirmed", "waitlist", null]);
    await expect(f.parent.query(api.app.familyEventsPage, { asOfDay: DAY, studentId: f.ids.build })).rejects.toThrow();
  });

  it.each([
    ["Coach", "coach"],
    ["Mentor", "mentor"],
  ] as const)("is refused to a %s (staff keep app.listEvents)", async (_label, who) => {
    const f = await fixture();
    await expect(f[who].query(api.app.familyEventsPage, { asOfDay: DAY })).rejects.toThrow("Students and Parents");
  });

  it("refuses a day that is not a date", async () => {
    const f = await fixture();
    await expect(f.code.query(api.app.familyEventsPage, { asOfDay: "2026-02-30" })).rejects.toThrow("Reload the page");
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
