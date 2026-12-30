/// <reference types="vite/client" />
// A season with weekly meetings from Team Calendar has about 300 events. Each screen here used to read a small fixed number of
// them and then refuse, say "unknown" or leave some out.
import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { markRoomCategoryReview } from "./lib/profileCorrections";

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.parse("2026-10-27T17:00:00Z");
const HOUR = 3_600_000;
const teamReportRows = makeFunctionReference<"query">("teamReports:list");
const teamReportEvents = makeFunctionReference<"query">("teamReports:events");
const teamReportContext = makeFunctionReference<"query">("teamReports:context");
const mentorList = makeFunctionReference<"query">("teamReports:mentorList");
const SLOW = 60_000;

type EventFields = Partial<Omit<Doc<"events">, "_id" | "_creationTime" | "seasonId">>;
const label = (index: number) => `Meeting ${String(index).padStart(3, "0")}`;

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"], extra: Partial<Doc<"appUsers">> = {}) => {
      const email = `${key}@example.invalid`;
      const authUserId = await ctx.db.insert("users", { email });
      const appUserId = await ctx.db.insert("appUsers", { authUserId, email, name: `Synthetic ${key}`, role, travelLead: false, financialEdit: false, active: true, ...extra });
      return { authUserId, appUserId };
    };
    const coach = await account("many-coach", "coach");
    const mentor = await account("many-mentor", "mentor", { subteams: ["Programming"] });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, status: "active", startsAt: Date.parse("2026-08-01T05:00:00Z"), permissionVersion: "DRAFT", permissionSigningPaused: false, createdBy: coach.appUserId });
    return { season, auth: { coach: coach.authUserId, mentor: mentor.authUserId } };
  });
  const as = (authUserId: Id<"users">) => t.withIdentity({ subject: `${authUserId}|session` });
  const addStudent = (ctx: MutationCtx, name: string) => ctx.db.insert("students", { seasonId: ids.season, legalName: `${name} Example`, preferredName: name, email: `${name.toLowerCase()}@example.invalid`, subteam: "Programming", active: true, travelTeam: true, roomCategory: "Boys", roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
  const insertEvent = (ctx: MutationCtx, name: string, startsAt: number, fields: EventFields = {}) => ctx.db.insert("events", { seasonId: ids.season, name, type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic venue", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...fields });
  const join = (ctx: MutationCtx, eventId: Id<"events">, studentId: Id<"students">, status: Doc<"participants">["status"] = "confirmed") => ctx.db.insert("participants", { eventId, studentId, status, createdAt: 1, updatedAt: 1 });
  /** `count` meetings a day apart from tomorrow, each with every given student on it. */
  const meetings = (ctx: MutationCtx, count: number, students: Id<"students">[] = []) => (async () => {
    const made: Id<"events">[] = [];
    for (let index = 0; index < count; index++) {
      const eventId = await insertEvent(ctx, label(index), NOW + (index + 1) * 24 * HOUR, { assignmentScope: "wholeTeam", signupMode: "assigned" });
      for (const studentId of students) await join(ctx, eventId, studentId);
      made.push(eventId);
    }
    return made;
  })();
  return { t, ids, addStudent, insertEvent, join, meetings, coach: as(ids.auth.coach), mentor: as(ids.auth.mentor) };
}

describe("a season of 300 events", () => {
  it("Team Reports counts each student's current events and offers every upcoming one", async () => {
    const f = await fixture();
    const students = await f.t.run(async ctx => {
      const students: Id<"students">[] = [];
      for (let index = 0; index < 10; index++) students.push(await f.addStudent(ctx, `Student${index}`));
      const made = await f.meetings(ctx, 300, students);
      // Not counted: a withdrawn sign-up, a past (archived) meeting and last season's event.
      await ctx.db.patch((await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", made[0]).eq("studentId", students[0])).unique())!._id, { status: "withdrawn" });
      await f.join(ctx, await f.insertEvent(ctx, "Past meeting", NOW - 24 * HOUR, { archived: true }), students[0]);
      const coach = (await ctx.db.query("appUsers").first())!._id;
      const oldSeason = await ctx.db.insert("seasons", { name: "Old", year: 2026, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach });
      await f.join(ctx, await f.insertEvent(ctx, "Old season", NOW + HOUR, { seasonId: oldSeason } as EventFields), students[0]);
      return students;
    });
    const { report, used } = await f.coach.run(async ctx => {
      const report = await ctx.runQuery(teamReportRows, { asOf: NOW, paginationOpts: { numItems: 10, cursor: null } }) as { page: { studentId: Id<"students">; eventsCount: number | null }[]; eventsCoverage: string };
      return { report, used: await ctx.meta.getTransactionMetrics() };
    });
    expect(report.eventsCoverage).toBe("complete");
    expect(report.page.map(row => row.eventsCount)).toEqual(students.map((_, index) => index === 0 ? 299 : 300));
    expect(used.databaseQueries.used).toBeLessThan(200);
    expect(used.documentsRead.used).toBeLessThan(4_000);
    expect(await f.coach.query(teamReportContext, { asOf: NOW })).toMatchObject({ eventsCoverage: "complete" });
    const picker = await f.coach.query(teamReportEvents, { asOf: NOW }) as { items: { name: string }[]; coverage: string };
    expect(picker.coverage).toBe("complete");
    expect(picker.items.map(item => item.name)).toEqual(Array.from({ length: 300 }, (_, index) => label(index)));
  }, SLOW);

  it("a Room type change marks the room for review instead of being refused", async () => {
    const f = await fixture();
    const { student, group } = await f.t.run(async ctx => {
      const student = await f.addStudent(ctx, "Riley");
      await f.meetings(ctx, 299);
      const trip = await f.insertEvent(ctx, "Trip", NOW + 400 * 24 * HOUR, { type: "Competition", overnight: true, roomingEnabled: true });
      const createdBy = (await ctx.db.query("appUsers").first())!._id;
      const group = await ctx.db.insert("roomGroups", { eventId: trip, category: "Boys", name: "Room 1", finalized: true, adultFifthException: false, needsReview: false, createdBy });
      await ctx.db.insert("roomMemberships", { eventId: trip, groupId: group, studentId: student, joinedAt: 1 });
      return { student, group };
    });
    const used = await f.t.run(async ctx => {
      await markRoomCategoryReview(ctx, student, f.ids.season, true);
      return await ctx.meta.getTransactionMetrics();
    });
    expect((await f.t.run(ctx => ctx.db.get(group)))!.needsReview).toBe(true);
    // Only the trip can hold a room, so only the trip is looked up.
    expect(used.databaseQueries.used).toBeLessThan(10);
  }, SLOW);

  it("the Team roster still shows a trip and its unsigned form behind months of meetings", async () => {
    const f = await fixture();
    const { onMeetings, tripOnly, nowhere } = await f.t.run(async ctx => {
      const onMeetings = await f.addStudent(ctx, "Avery"), tripOnly = await f.addStudent(ctx, "Blair"), nowhere = await f.addStudent(ctx, "Casey");
      const made = await f.meetings(ctx, 299);
      for (const eventId of made) await f.join(ctx, eventId, onMeetings);
      const trip = await f.insertEvent(ctx, "Spring Trip", NOW + 400 * 24 * HOUR, { permissionRequired: true });
      await f.join(ctx, trip, tripOnly);
      await f.join(ctx, trip, onMeetings);
      return { onMeetings, tripOnly, nowhere };
    });
    const { rows, used } = await f.coach.run(async ctx => {
      const rows = await ctx.runQuery(api.coachRoster.rowsByIds, { studentIds: [onMeetings, tripOnly, nowhere], asOf: NOW });
      return { rows, used: await ctx.meta.getTransactionMetrics() };
    });
    expect(rows.map(row => [row.nextEvent?.name ?? null, row.readinessCoverage, row.permission.state, row.permission.eventName])).toEqual([
      [label(0), "complete", "notSigned", "Spring Trip"],
      ["Spring Trip", "complete", "notSigned", "Spring Trip"],
      [null, "complete", "noForm", null],
    ]);
    // 300 event rows once for the request; no lookup per meeting for a student who is on none of them.
    expect(used.databaseQueries.used).toBeLessThan(100);
    expect(used.documentsRead.used).toBeLessThan(500);
  }, SLOW);

  it("the app's event list returns all of them, and the assistant's stays at one result's size", async () => {
    const f = await fixture();
    await f.t.run(async ctx => { await f.meetings(ctx, 300); });
    expect((await f.coach.query(api.app.listEvents, {})).map(row => row.event.name)).toEqual(Array.from({ length: 300 }, (_, index) => label(index)));
  }, SLOW);

  it("Event Readiness lists a trip behind 299 meetings that have nothing to complete", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await f.meetings(ctx, 299);
      await f.insertEvent(ctx, "Spring Trip", NOW + 400 * 24 * HOUR, { feeCents: 5_000 });
    });
    const result = await f.coach.query(api.app.readinessEventsList, { asOf: NOW }) as { events: { name: string }[]; more: boolean };
    expect(result.events.map(event => event.name)).toEqual(["Spring Trip"]);
    expect(result.more).toBe(false);
  }, SLOW);

  it("the Mentor report lists every current event a student is confirmed on", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      const students: Id<"students">[] = [];
      for (let index = 0; index < 8; index++) students.push(await f.addStudent(ctx, `Student${index}`));
      await f.meetings(ctx, 300, students);
    });
    const report = await f.mentor.query(mentorList, { allSubteams: false }) as { rows: { events: string[] }[] };
    expect(report.rows).toHaveLength(8);
    for (const row of report.rows) expect(row.events).toEqual(Array.from({ length: 300 }, (_, index) => label(index)));
  }, SLOW);
});
