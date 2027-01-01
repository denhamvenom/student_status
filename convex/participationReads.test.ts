/// <reference types="vite/client" />
// A student's participation history grows by one row per Whole Team meeting. These tests give a student hundreds of rows on
// archived meetings (created first, as a long season does) and check every screen still shows the current events, with no
// throw and no silent cut, and reads that follow the current events rather than the history.
import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { confirmedForShownStudents, SHOWN_STUDENTS_TOO_BIG } from "./lib/studentParticipation";

const modules = import.meta.glob("./**/*.ts");
const DAY = "2026-10-27";
const NOW = Date.parse("2026-10-27T17:00:00Z");
const HOUR = 3_600_000;
const teamReportRows = makeFunctionReference<"query">("teamReports:list");
const mentorList = makeFunctionReference<"query">("teamReports:mentorList");

type EventFields = Partial<Omit<Doc<"events">, "_id" | "_creationTime" | "seasonId">>;

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"], extra: Partial<Doc<"appUsers">> = {}) => {
      const email = `${key}@example.invalid`;
      const authUserId = await ctx.db.insert("users", { email });
      const appUserId = await ctx.db.insert("appUsers", { authUserId, email, name: `Synthetic ${key}`, role, travelLead: false, financialEdit: false, active: true, ...extra });
      return { authUserId, appUserId };
    };
    const coach = await account("history-coach", "coach");
    const mentor = await account("history-mentor", "mentor", { subteams: ["Programming"] });
    const studentUser = await account("history-student", "student");
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, status: "active", startsAt: Date.parse("2026-08-01T05:00:00Z"), permissionVersion: "DRAFT", createdBy: coach.appUserId });
    const student = await ctx.db.insert("students", { seasonId: season, userId: studentUser.appUserId, legalName: "Riley Quinn Example", preferredName: "Riley", email: "history-student@example.invalid", subteam: "Programming", active: true, travelTeam: true, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    return { season, student, auth: { coach: coach.authUserId, mentor: mentor.authUserId, student: studentUser.authUserId } };
  });
  const as = (authUserId: Id<"users">) => t.withIdentity({ subject: `${authUserId}|session` });
  const insertEvent = (ctx: MutationCtx, name: string, startsAt: number, fields: EventFields = {}) => ctx.db.insert("events", { seasonId: ids.season, name, type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic venue", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...fields });
  const join = (ctx: MutationCtx, eventId: Id<"events">, status: Doc<"participants">["status"] = "confirmed") => ctx.db.insert("participants", { eventId, studentId: ids.student, status, createdAt: 1, updatedAt: 1 });
  /** Whole Team meetings the student was confirmed for, already archived (past), created before anything current. */
  const pastMeetings = (count: number) => t.run(async ctx => {
    for (let index = 0; index < count; index++) await join(ctx, await insertEvent(ctx, `Past meeting ${index}`, NOW - (count - index) * 24 * HOUR, { archived: true, assignmentScope: "wholeTeam", signupMode: "assigned" }));
  });
  return { t, ids, insertEvent, join, pastMeetings, coach: as(ids.auth.coach), mentor: as(ids.auth.mentor), student: as(ids.auth.student) };
}

/** Runs one query as this identity and returns its result with the transaction's read metrics. */
function measure<T>(who: ReturnType<Awaited<ReturnType<typeof fixture>>["t"]["withIdentity"]>, run: (ctx: Parameters<Parameters<typeof who.run>[0]>[0]) => Promise<T>) {
  return who.run(async ctx => {
    const result = await run(ctx);
    const metrics = await ctx.meta.getTransactionMetrics();
    return { result, documentsRead: metrics.documentsRead.used, databaseQueries: metrics.databaseQueries.used };
  });
}

describe("student participation reads with a long meeting history", () => {
  it("permission page: 600 rows, mostly past meetings, shows exactly the 15 upcoming confirmed events without throwing", async () => {
    const f = await fixture();
    await f.pastMeetings(585);
    const upcoming = await f.t.run(async ctx => {
      const ids: Id<"events">[] = [];
      for (let index = 0; index < 15; index++) {
        const eventId = await f.insertEvent(ctx, `Trip ${index}`, NOW + (15 - index) * 24 * HOUR, { type: "Competition", permissionRequired: true });
        await f.join(ctx, eventId); ids.push(eventId);
      }
      // Current events that must stay off the permission page: not confirmed, cancelled, or still enrolling.
      await f.join(ctx, await f.insertEvent(ctx, "Waitlisted trip", NOW + HOUR, { permissionRequired: true }), "waitlist");
      await f.join(ctx, await f.insertEvent(ctx, "Withdrawn trip", NOW + HOUR, { permissionRequired: true }), "withdrawn");
      await f.join(ctx, await f.insertEvent(ctx, "Cancelled trip", NOW + HOUR, { permissionRequired: true, cancelled: true }));
      await f.join(ctx, await f.insertEvent(ctx, "Enrolling meeting", NOW + HOUR, { assignmentScope: "wholeTeam", enrollmentState: "running" }));
      return ids;
    });
    const sample = await measure(f.coach, ctx => ctx.runQuery(api.permissions.workspace, { studentId: f.ids.student }));
    const byStart = [...upcoming].reverse();
    expect(sample.result.events.map(event => event.eventId)).toEqual(byStart);
    expect(sample.result.coverage.map(row => [row.eventId, row.state])).toEqual(byStart.map(eventId => [eventId, "required"]));
    // 19 current events + 19 point lookups + 15 coverage reads + access and form setup; the 585 past meetings are never read.
    expect(sample.documentsRead).toBeLessThanOrEqual(15 * 5 + 15);
  });

  it("Add a fee: 250 Whole Team meeting rows plus fee events lists every confirmed current event", async () => {
    const f = await fixture();
    await f.pastMeetings(230);
    const expected = await f.t.run(async ctx => {
      const ids: Id<"events">[] = [];
      for (let index = 0; index < 20; index++) {
        const eventId = await f.insertEvent(ctx, `Upcoming meeting ${index}`, NOW + (index + 1) * 24 * HOUR, { assignmentScope: "wholeTeam", signupMode: "assigned" });
        await f.join(ctx, eventId); ids.push(eventId);
      }
      for (let index = 0; index < 5; index++) {
        const eventId = await f.insertEvent(ctx, `Fee event ${index}`, NOW + (30 + index) * 24 * HOUR, { type: "Competition", feeCents: 12_500 });
        await f.join(ctx, eventId); ids.push(eventId);
      }
      await f.join(ctx, await f.insertEvent(ctx, "Waitlisted fee event", NOW + 40 * 24 * HOUR, { feeCents: 5_000 }), "waitlist");
      return ids;
    });
    const signedUp = await f.coach.query(api.finance.signedUpEventIds, { studentId: f.ids.student });
    expect([...signedUp].sort()).toEqual([...expected].sort());
  });

  it("Student Home: a confirmed current event is not offered as an open sign-up after 250 past meetings", async () => {
    const f = await fixture();
    await f.pastMeetings(250);
    await f.t.run(async ctx => {
      await f.join(ctx, await f.insertEvent(ctx, "Already confirmed", NOW + 3 * 24 * HOUR));
      await f.insertEvent(ctx, "Not signed up", NOW + 4 * 24 * HOUR);
    });
    const home = await f.student.query(api.studentHome.summary, { asOfDay: DAY });
    expect(home.openSignups.map(row => row.name)).toEqual(["Not signed up"]);
  });

  it("Mentor reports list a student's current confirmed events after 250 past meetings", async () => {
    const f = await fixture();
    await f.pastMeetings(250);
    await f.t.run(async ctx => {
      await f.join(ctx, await f.insertEvent(ctx, "Kickoff build", NOW + 2 * 24 * HOUR));
      await f.join(ctx, await f.insertEvent(ctx, "Regional", NOW + 9 * 24 * HOUR, { type: "Competition" }));
      await f.join(ctx, await f.insertEvent(ctx, "Waitlisted outreach", NOW + 5 * 24 * HOUR, { type: "Outreach" }), "waitlist");
    });
    const mentorView = await f.mentor.query(mentorList, { allSubteams: false }) as { rows: { events: string[] }[] };
    expect(mentorView.rows.map(row => row.events)).toEqual([["Kickoff build", "Regional"]]);
    const coachView = await f.coach.query(api.app.mentorReport, {}) as { events: { name: string }[] }[];
    expect(coachView.map(row => row.events.map(event => event.name))).toEqual([["Kickoff build", "Regional"]]);
  });

  it("team report rows skip the participation read when the season has too many events to count", async () => {
    const f = await fixture();
    await f.pastMeetings(250);
    await f.t.run(async ctx => { for (let index = 0; index < 1001; index++) await f.insertEvent(ctx, `Current ${index}`, NOW + (index + 1) * HOUR); });
    const sample = await measure(f.coach, ctx => ctx.runQuery(teamReportRows, { paginationOpts: { cursor: null, numItems: 10 }, asOf: NOW }) as Promise<{ page: { eventsCount: number | null }[]; eventsCoverage: string }>);
    expect(sample.result.eventsCoverage).toBe("unknown");
    expect(sample.result.page.map(row => row.eventsCount)).toEqual([null]);
    // The 1,001 events that show the count is unknown, and none of the student's 250 participation rows.
    expect(sample.documentsRead).toBeLessThanOrEqual(1_001 + 20);
  });

  it("team report rows count the student's non-withdrawn sign-ups on the season's current events", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await f.join(ctx, await f.insertEvent(ctx, "Past meeting", NOW - 24 * HOUR, { archived: true }));
      await f.join(ctx, await f.insertEvent(ctx, "Confirmed", NOW + 24 * HOUR));
      await f.join(ctx, await f.insertEvent(ctx, "Waitlisted", NOW + 2 * 24 * HOUR), "waitlist");
      await f.join(ctx, await f.insertEvent(ctx, "Withdrawn", NOW + 3 * 24 * HOUR), "withdrawn");
      await f.insertEvent(ctx, "Not signed up", NOW + 4 * 24 * HOUR);
    });
    const report = await f.coach.query(teamReportRows, { paginationOpts: { cursor: null, numItems: 10 }, asOf: NOW }) as { page: { eventsCount: number | null }[]; eventsCoverage: string };
    expect(report.eventsCoverage).toBe("complete");
    expect(report.page.map(row => row.eventsCount)).toEqual([2]);
  });
});

describe("Mentor student report sign-up reads do not grow with the roster", () => {
  /** Adds `count` active students on `subteam`, each confirmed on every given event. */
  const addRoster = (f: Awaited<ReturnType<typeof fixture>>, count: number, subteam: string, events: Id<"events">[]) => f.t.run(async ctx => {
    for (let index = 0; index < count; index++) {
      const studentId = await ctx.db.insert("students", { seasonId: f.ids.season, legalName: `${subteam} student ${index}`, preferredName: `${subteam} ${String(index).padStart(3, "0")}`, email: `${subteam.toLowerCase()}-${index}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
      for (const eventId of events) await ctx.db.insert("participants", { eventId, studentId, status: "confirmed", createdAt: 1, updatedAt: 1 });
    }
  });
  /** Whole Team events the fixture's own student (Riley, Programming) is confirmed on. */
  const wholeTeamEvents = (f: Awaited<ReturnType<typeof fixture>>, count: number) => f.t.run(async ctx => {
    const ids: Id<"events">[] = [];
    for (let index = 0; index < count; index++) {
      const eventId = await f.insertEvent(ctx, `Meeting ${String(index).padStart(3, "0")}`, NOW + (index + 1) * 24 * HOUR, { assignmentScope: "wholeTeam", signupMode: "assigned" });
      await f.join(ctx, eventId); ids.push(eventId);
    }
    return ids;
  });
  type MentorReport = { rows: { events: string[] }[] };

  it("at the 2,000 lookup bound (40 shown students x 50 events), 20 more students elsewhere add only their own student reads", async () => {
    const f = await fixture();
    const events = await wholeTeamEvents(f, 50);
    await addRoster(f, 39, "Programming", events);
    const before = await measure(f.mentor, ctx => ctx.runQuery(mentorList, { allSubteams: false }) as Promise<MentorReport>);
    expect(before.result.rows).toHaveLength(40);
    expect(before.result.rows.every(row => row.events.length === 50)).toBe(true);
    // 2,000 sign-up lookups plus 40 students, 50 events and the viewer and season.
    expect(before.documentsRead).toBeLessThanOrEqual(2_000 + 40 + 50 + 10);
    await addRoster(f, 20, "Mechanical", events);
    const after = await measure(f.mentor, ctx => ctx.runQuery(mentorList, { allSubteams: false }) as Promise<MentorReport>);
    expect(after.result).toEqual(before.result);
    // Before this fix each listed event read every confirmed student: 50 x 20 = 1,000 more documents here.
    expect(after.documentsRead - before.documentsRead).toBe(20);
  }, 30_000);

  it("above the lookup bound (40 x 51) reads each shown student's own sign-ups and still lists every event", async () => {
    const f = await fixture();
    const events = await wholeTeamEvents(f, 51);
    await addRoster(f, 39, "Programming", events);
    const report = await f.mentor.query(mentorList, { allSubteams: false }) as MentorReport;
    expect(report.rows).toHaveLength(40);
    expect(report.rows.every(row => row.events.length === 51)).toBe(true);
  });

  it("refuses in plain words, instead of hitting Convex's read limit, when the sign-ups do not fit what is left", async () => {
    const f = await fixture();
    const events = await wholeTeamEvents(f, 51);
    await addRoster(f, 39, "Programming", events);
    const shown = await f.t.run(ctx => ctx.db.query("students").take(40));
    const listed = await f.t.run(async ctx => (await Promise.all(events.map(id => ctx.db.get(id)))).flatMap(event => event ? [event] : []));
    // 51 events x 40 confirmed = 2,040 sign-ups; leave room for only 2,000.
    await expect(f.t.run(ctx => confirmedForShownStudents(ctx, listed, shown, 2_000))).rejects.toThrow(SHOWN_STUDENTS_TOO_BIG);
    expect(await f.t.run(async ctx => (await confirmedForShownStudents(ctx, listed, shown, 2_040)).size)).toBe(51);
  });
});
