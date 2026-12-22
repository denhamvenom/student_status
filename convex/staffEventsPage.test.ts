/// <reference types="vite/client" />
// Efficiency plan P2-10b: the Coach and Travel Lead Events list reads a 60-day window and pages beyond it
// (app.staffEventsPage), with the same rows as app.listEvents for each role. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const DAY = "2026-10-27";
const NOW = Date.parse(`${DAY}T12:00:00.000Z`); // the browser day's asOf (noon UTC)
const DAY_MS = 86_400_000;
const HOUR = 3_600_000;
const WINDOW_END = NOW + 60 * DAY_MS;
const SEASON_START = Date.parse("2026-09-01T05:00:00Z");

type EventFields = Partial<Omit<Doc<"events">, "_id" | "_creationTime" | "seasonId">>;
type Row = { event: { _id: Id<"events"> }; createdBy?: { name: string; roleLabel: string } | null };
type PageArgs = { asOfDay: string; after?: number; through?: number };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"], travelLead = false) => {
      const email = `${key}@example.invalid`;
      const authUserId = await ctx.db.insert("users", { email });
      const appUserId = await ctx.db.insert("appUsers", { authUserId, email, name: `Synthetic ${key}`, role, travelLead, financialEdit: false, active: true });
      return { authUserId, appUserId };
    };
    const coach = await account("staff-coach", "coach");
    const travel = await account("staff-travel", "mentor", true);
    const mentor = await account("staff-mentor", "mentor");
    const student = await account("staff-student", "student");
    const parent = await account("staff-parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, status: "active", startsAt: SEASON_START, permissionVersion: "DRAFT", createdBy: coach.appUserId });
    const series = await ctx.db.insert("eventSeries", {
      seasonId: season, createdBy: mentor.appUserId, createdAt: 1, name: "Mentor night", status: "active", origin: "created",
      template: { type: "Team", destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false },
      localStartTime: "18:00", durationMinutes: 60, weekdays: [1], intervalWeeks: 1, startDate: DAY, timeZone: "America/Chicago", templateRevision: 1,
    });
    return { season, series, coach, travel, mentor, student, parent };
  });
  const as = (authUserId: Id<"users">) => t.withIdentity({ subject: `${authUserId}|session` });
  const insert = (ctx: MutationCtx, name: string, startsAt: number, fields: EventFields = {}) => ctx.db.insert("events", { seasonId: ids.season, name, type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, createdBy: ids.coach.appUserId, ...fields });
  /** One event a day, `count` days from day `from` (day 0 is DAY). Days 0–59 start inside the window. */
  const daily = (from: number, count: number) => t.run(async ctx => {
    const created: Id<"events">[] = [];
    for (let day = from; day < from + count; day++) created.push(await insert(ctx, `Event day ${day}`, NOW + day * DAY_MS + HOUR));
    return created;
  });
  return { t, ids, insert, daily, coach: as(ids.coach.authUserId), travel: as(ids.travel.authUserId), mentor: as(ids.mentor.authUserId), student: as(ids.student.authUserId), parent: as(ids.parent.authUserId) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Viewer = Fixture["coach"];

function measure<T>(who: Viewer, run: (ctx: Parameters<Parameters<Viewer["run"]>[0]>[0]) => Promise<T>) {
  return who.run(async ctx => {
    const result = await run(ctx);
    return { result, documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used };
  });
}

/** The arguments the staff Events list sends for its loaded pages (src/features/events-list/useEventPages.ts eventPageArgs). */
function pageArgs(afters: readonly number[]): PageArgs[] {
  return [undefined, ...afters].map((after, index) => ({ asOfDay: DAY, ...(after === undefined ? {} : { after }), ...(index < afters.length ? { through: afters[index] } : {}) }));
}

/** Presses "Show more events" until the end, as the Events list does, and returns every page with its read count. */
async function allPages(who: Viewer) {
  const afters: number[] = [];
  for (let step = 0; step < 20; step++) {
    const last = await who.query(api.app.staffEventsPage, pageArgs(afters).at(-1)!);
    if (last.nextAfter === null) break;
    afters.push(last.nextAfter);
  }
  const pages = [];
  for (const args of pageArgs(afters)) {
    const sample = await measure(who, ctx => ctx.runQuery(api.app.staffEventsPage, args));
    pages.push({ ...sample.result, documentsRead: sample.documentsRead });
  }
  return pages;
}

describe("staff Events list pages", () => {
  it("reads the window, not the season, on the first page and reaches all 300 events with Show more events", async () => {
    const f = await fixture();
    const events = await f.daily(0, 300);
    const before = await measure(f.coach, ctx => ctx.runQuery(api.app.listEvents, {}));
    const pages = await allPages(f.coach);
    expect(pages[0].rows).toHaveLength(60);
    expect(pages[0].nextAfter).toBe(WINDOW_END);
    expect(pages.slice(1).map(page => page.rows.length)).toEqual([50, 50, 50, 50, 40]);
    expect(pages.flatMap(page => page.rows.map(row => row.event._id))).toEqual(events);
    expect(pages.some(page => page.cut)).toBe(false);
    // Before: the old list read 200 events and silently dropped the other 100. After: the first page reads its 60 events, one look
    // past the window, and the one creator (read once), whatever the season's size.
    expect(before.result).toHaveLength(200);
    expect(before.documentsRead).toBeGreaterThanOrEqual(200);
    expect(pages[0].documentsRead).toBeLessThanOrEqual(60 + 1 + 10);
    for (const page of pages) expect(page.documentsRead).toBeLessThanOrEqual(page.rows.length + 10);
    // The first page does not grow when the season does.
    await f.daily(300, 100);
    const grown = await measure(f.coach, ctx => ctx.runQuery(api.app.staffEventsPage, { asOfDay: DAY }));
    expect(grown.documentsRead).toBe(pages[0].documentsRead);
  });

  it.each(["coach", "travel", "mentor"] as const)("gives a %s the rows app.listEvents gives, page by page", async who => {
    const f = await fixture();
    const created = await f.t.run(async ctx => {
      const made: Id<"events">[] = [];
      // Events with a creator of each kind, one in a Mentor's series (no createdBy of its own), one under way, one canceled.
      made.push(await f.insert(ctx, "Under way", NOW - DAY_MS, { endsAt: NOW + 30 * DAY_MS }));
      made.push(await f.insert(ctx, "By a Mentor", NOW + 1 * DAY_MS, { createdBy: f.ids.mentor.appUserId }));
      made.push(await f.insert(ctx, "By a Travel Lead", NOW + 2 * DAY_MS, { createdBy: f.ids.travel.appUserId }));
      made.push(await f.insert(ctx, "Series meeting", NOW + 3 * DAY_MS, { createdBy: undefined, seriesId: f.ids.series, seriesOccurrenceKey: "k1" }));
      made.push(await f.insert(ctx, "No creator", NOW + 4 * DAY_MS, { createdBy: undefined }));
      made.push(await f.insert(ctx, "Canceled", NOW + 5 * DAY_MS, { cancelled: true, onsite: true, mediaSupportRequested: true }));
      for (let day = 6; day < 130; day += 3) made.push(await f.insert(ctx, `Later ${day}`, NOW + day * DAY_MS));
      // An ended event the archive sweep moved is on neither list.
      await f.insert(ctx, "Archived", NOW + 7 * DAY_MS, { archived: true });
      return made;
    });
    const viewer = f[who];
    const listed = await viewer.query(api.app.listEvents, {});
    const paged = (await allPages(viewer)).flatMap(page => page.rows as Row[]);
    expect(paged).toEqual(listed);
    expect(paged.map(row => row.event._id)).toEqual(created);
    if (who === "mentor") expect(paged.every(row => !("createdBy" in row))).toBe(true);
    else expect(paged.every(row => "createdBy" in row)).toBe(true);
    if (who === "coach") expect(paged.find(row => row.event._id === created[3])).toMatchObject({ createdBy: { name: "Synthetic staff-mentor", roleLabel: "Mentor" } });
  });

  // The same staff-only access as app.listEvents: Students and Parents have their own list.
  it.each(["student", "parent"] as const)("is refused to a %s", async who => {
    const f = await fixture();
    await expect(f[who].query(api.app.staffEventsPage, { asOfDay: DAY })).rejects.toThrow("staff");
  });

  // A Mentor's rows are an exact list of keys: no fee, no creator, no Calendar state, whichever query they come from.
  it.each(["listEvents", "staffEventsPage"] as const)("gives a Mentor only the minimized event from app.%s", async name => {
    const f = await fixture();
    await f.t.run(ctx => f.insert(ctx, "Synced event", NOW + DAY_MS, { feeCents: 4500, calendarEventId: "synthetic-calendar-id", calendarSyncState: "synced", calendarEtag: "synthetic-etag", calendarRevision: 3, onsite: true }));
    const rows = name === "listEvents" ? await f.mentor.query(api.app.listEvents, {}) : (await f.mentor.query(api.app.staffEventsPage, { asOfDay: DAY })).rows;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["event", "participation"]);
    expect(Object.keys(rows[0].event).sort()).toEqual(["_id", "cancelled", "destination", "endsAt", "enrollmentState", "locationType", "mediaSupportRequested", "name", "onsite", "startsAt", "type"]);
  });

  /** A Parent with a staff grant, in a session where they chose to act as `acting` (or chose nothing). */
  async function parentWithGrant(f: Fixture, grant: "mentor" | "travelLead", acting: "mentor" | "travelLead" | null) {
    const ids = await f.t.run(async ctx => {
      const email = "staff-grant@example.invalid";
      const userId = await ctx.db.insert("users", { email });
      const appUserId = await ctx.db.insert("appUsers", { authUserId: userId, email, name: "Synthetic staff-grant", role: "parent", parentStaffAccess: grant, travelLead: false, financialEdit: false, active: true });
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: NOW + DAY_MS });
      if (acting) await ctx.db.insert("operatingRoles", { sessionId, userId: appUserId, role: acting, accessRevision: 0 });
      return { userId, sessionId };
    });
    return f.t.withIdentity({ subject: `${ids.userId}|${ids.sessionId}` });
  }

  it.each([
    ["a Mentor grant acting as Mentor", "mentor", "mentor", false],
    ["a Travel Lead grant acting as Mentor", "travelLead", "mentor", false],
    ["a Travel Lead grant acting as Travel Lead", "travelLead", "travelLead", true],
  ] as const)("gives a Parent with %s the rows of that role", async (_label, grant, acting, full) => {
    const f = await fixture();
    await f.t.run(ctx => f.insert(ctx, "Team night", NOW + DAY_MS, { feeCents: 4500 }));
    const viewer = await parentWithGrant(f, grant, acting);
    const [row] = (await viewer.query(api.app.staffEventsPage, { asOfDay: DAY })).rows;
    expect("createdBy" in row).toBe(full);
    expect("feeCents" in row.event).toBe(full);
  });

  it("is refused to a Parent with a staff grant and no role chosen", async () => {
    const f = await fixture();
    const viewer = await parentWithGrant(f, "travelLead", null);
    await expect(viewer.query(api.app.staffEventsPage, { asOfDay: DAY })).rejects.toThrow("staff");
  });

  it.each(["coach", "travel", "mentor"] as const)("is refused to a deactivated %s account", async who => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.ids[who].appUserId, { active: false }));
    await expect(f[who].query(api.app.staffEventsPage, { asOfDay: DAY })).rejects.toThrow("inactive");
  });

  it("refuses a signed-out caller", async () => {
    const f = await fixture();
    await expect(f.t.query(api.app.staffEventsPage, { asOfDay: DAY })).rejects.toThrow();
  });

  it.each([
    ["a day that is not a date", { asOfDay: "2026-02-30" }],
    ["a page that ends before it starts", { asOfDay: DAY, after: WINDOW_END, through: WINDOW_END }],
  ] as const)("refuses %s", async (_label, args) => {
    const f = await fixture();
    await expect(f.coach.query(api.app.staffEventsPage, args)).rejects.toThrow("Reload the page");
  });

  it("lists every event exactly once after events are added to or moved into an open page", async () => {
    const f = await fixture();
    const events = await f.daily(0, 160);
    const afters: number[] = [];
    for (let step = 0; step < 2; step++) afters.push((await f.coach.query(api.app.staffEventsPage, pageArgs(afters).at(-1)!)).nextAfter!);
    const listed = async () => (await Promise.all(pageArgs(afters).map(args => f.coach.query(api.app.staffEventsPage, args)))).flatMap(page => page.rows.map(row => row.event._id));
    expect(await listed()).toEqual(events);
    const added = await f.t.run(ctx => f.insert(ctx, "Added mid-page", NOW + 75 * DAY_MS + 2 * HOUR));
    await f.t.run(ctx => ctx.db.patch(events[150], { startsAt: NOW + 70 * DAY_MS + 2 * HOUR }));
    const after = await listed();
    expect(after.length).toBe(new Set(after).size);
    expect([...after].sort()).toEqual([...events, added].sort());
  });
});
