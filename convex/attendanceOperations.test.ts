/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { createTest as convexTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    async function account(name: string, role: "coach" | "mentor" | "student" | "parent", active = true, travelLead = false) {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      const id = await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, active, travelLead, financialEdit: false });
      return { auth, id };
    }
    const coach = await account("workspace-coach", "coach");
    const mentor = await account("workspace-mentor", "mentor");
    const lead = await account("workspace-lead", "mentor", true, true);
    const studentUser = await account("workspace-student", "student");
    const parent = await account("workspace-parent", "parent");
    const inactive = await account("workspace-inactive", "coach", false);
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.id });
    const oldSeason = await ctx.db.insert("seasons", { name: "Archived", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.id });
    async function studentRow(name: string, seasonId: typeof season, active = true) {
      return ctx.db.insert("students", { seasonId, legalName: name, preferredName: name, email: `${name.toLowerCase().replaceAll(" ", "-")}@example.invalid`, subteam: "Private Subteam", active, travelTeam: false, roomCategoryLocked: false, allergies: { state: "reported", text: "PRIVATE HEALTH" }, medications: { state: "unknown" } });
    }
    const alpha = await studentRow("Alpha Student", season);
    const inactiveStudent = await studentRow("Inactive Student", season, false);
    const old = await studentRow("Archived Student", oldSeason);
    async function sessionRow(title: string, seasonId: typeof season, start: number) {
      const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId, source: "manual", sourceKey: title, title, allDay: false, scheduledStart: start, scheduledEnd: start + 1000, cancelled: false, observedAt: start, revision: 1, needsReview: false });
      return ctx.db.insert("timeclockSessions", { occurrenceId, seasonId, state: "open", scheduledStart: start, scheduledEnd: start + 1000, effectiveEnd: start + 1000, extensionMs: 0, revision: 1, openedAt: start, openedBy: coach.id, needsReview: false });
    }
    const older = await sessionRow("Active older event", season, 1000);
    const newer = await sessionRow("Active newer event", season, 2000);
    const archivedSession = await sessionRow("PRIVATE archived event", oldSeason, 3000);
    return { coach, mentor, lead, studentUser, parent, inactive, season, oldSeason, alpha, inactiveStudent, old, older, newer, archivedSession };
  });
  const as = (account: typeof ids.coach) => t.withIdentity({ subject: `${account.auth}|session` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor), lead: as(ids.lead), student: as(ids.studentUser), parent: as(ids.parent), inactive: as(ids.inactive) };
}

const firstPage = { numItems: 25, cursor: null };

describe("Coach attendance workspace selectors", () => {
  it("denies Mentor, Travel Lead, student, parent, inactive Coach, and unauthenticated requests", async () => {
    const f = await fixture();
    for (const denied of [f.mentor, f.lead, f.student, f.parent, f.inactive, f.t]) {
      await expect(denied.query(api.attendanceOperations.students, {})).rejects.toThrow();
      await expect(denied.query(api.attendanceOperations.sessions, { paginationOpts: firstPage })).rejects.toThrow();
    }
    expect(await f.coach.query(api.attendanceOperations.students, {})).toBeTruthy();
    expect(await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: firstPage })).toBeTruthy();
  });

  it("returns only current-season students and meetings with the declared minimized fields", async () => {
    const f = await fixture();
    const students = await f.coach.query(api.attendanceOperations.students, {});
    const sessions = await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: firstPage });
    expect(students.map(student => student.studentId)).toEqual([f.ids.alpha, f.ids.inactiveStudent]);
    expect(students.find(student => student.studentId === f.ids.inactiveStudent)?.active).toBe(false);
    expect(sessions.page.map(session => session.sessionId)).toEqual([f.ids.newer, f.ids.older]);
    expect(sessions.page.map(session => session.title)).toEqual(["Active newer event", "Active older event"]);
    expect(Object.keys(students[0]).sort()).toEqual(["active", "name", "studentId"]);
    expect(Object.keys(sessions.page[0]).sort()).toEqual(["effectiveEnd", "needsReview", "neverRequired", "oneWay", "outreach", "required", "scheduledEnd", "scheduledStart", "sessionId", "state", "title"]);
    const text = JSON.stringify({ students, sessions });
    expect(text).not.toContain("PRIVATE HEALTH");
    expect(text).not.toContain("Private Subteam");
    expect(text).not.toContain("Archived Student");
    expect(text).not.toContain("PRIVATE archived event");
  });

  it("fails closed instead of truncating the student list above the limit, while the meetings query itself still answers", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let index = 0; index < 499; index++) await ctx.db.insert("students", { seasonId: f.ids.season, legalName: `Synthetic ${index}`, preferredName: `Synthetic ${index}`, email: `synthetic-${index}@example.invalid`, subteam: "A", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    });
    await expect(f.coach.query(api.attendanceOperations.students, {})).rejects.toThrow("Too many students");
    expect((await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: firstPage })).page).toHaveLength(2);
  });

  it("pages all 520 meetings newest first, each exactly once, with equal start times in a stable order across a page boundary", async () => {
    const f = await fixture();
    // Starts 10_000 + 10n for n = 0..516, except n = 492, which is replaced by two meetings with the same start.
    // Newest first, that start ranks 24th, so the pair straddles the 25-row page boundary. 516 + 2 + 2 fixture meetings = 520.
    const tieStart = 10_000 + 492 * 10;
    const inserted = await f.t.run(async ctx => {
      const made: { id: string; start: number }[] = [];
      async function add(key: string, start: number) {
        const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: key, title: key, allDay: false, scheduledStart: start, scheduledEnd: start + 5, cancelled: false, observedAt: start, revision: 1, needsReview: false });
        made.push({ id: await ctx.db.insert("timeclockSessions", { occurrenceId, seasonId: f.ids.season, state: "closed", scheduledStart: start, scheduledEnd: start + 5, effectiveEnd: start + 5, extensionMs: 0, revision: 1, openedAt: start, openedBy: f.ids.coach.id, needsReview: false }), start });
      }
      for (let index = 0; index < 517; index++) if (index !== 492) await add(`bulk-${index}`, 10_000 + index * 10);
      await add("tie-first-created", tieStart);
      await add("tie-second-created", tieStart);
      return made;
    });
    // Newest start first; for equal starts the index orders by creation time, newest first.
    const expected = [
      ...inserted.map((row, order) => ({ ...row, order })).sort((a, b) => b.start - a.start || b.order - a.order).map(row => row.id),
      f.ids.newer,
      f.ids.older,
    ];
    expect(expected).toHaveLength(520);
    const tieRank = expected.indexOf(inserted[inserted.length - 1].id);
    expect([tieRank, tieRank + 1]).toEqual([24, 25]); // second-created first, so the pair really crosses the boundary

    const seen: string[] = [];
    let cursor: string | null = null;
    let firstPageDocs = 0;
    for (let pages = 0; pages < 30; pages++) {
      const current: string | null = cursor;
      const step: { page: { page: { sessionId: string }[]; isDone: boolean; continueCursor: string }; documentsRead: number } = await f.coach.run(async ctx => {
        const page = await ctx.runQuery(api.attendanceOperations.sessions, { paginationOpts: { numItems: 25, cursor: current } });
        const metrics = await ctx.meta.getTransactionMetrics();
        return { page, documentsRead: metrics.documentsRead.used };
      });
      expect(step.documentsRead).toBeLessThanOrEqual(75);
      if (pages === 0) firstPageDocs = step.documentsRead;
      seen.push(...step.page.page.map(s => s.sessionId));
      if (step.page.isDone) break;
      cursor = step.page.continueCursor;
    }
    expect(firstPageDocs).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(520);
    expect(seen).toEqual(expected);
  });
});

describe("marking meetings Required", () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const written = (f: Fixture) => f.t.run(async ctx => ({
    sessions: await ctx.db.query("timeclockSessions").take(50),
    reports: await ctx.db.query("timeclockSessionReportStates").take(50),
    audits: await ctx.db.query("audit").take(50),
  }));

  it("marks an open meeting once, records who did it, and leaves its times and revision alone", async () => {
    const f = await fixture();
    const before = await f.t.run(ctx => ctx.db.get(f.ids.older));
    const result = await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [f.ids.older, f.ids.older], required: true });
    expect(result).toEqual({ changedSessionIds: [f.ids.older] });
    expect(await f.t.run(ctx => ctx.db.get(f.ids.older))).toEqual({ ...before, requiredOverride: true });
    const { audits } = await written(f);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: f.ids.coach.id, entity: "timeclockSession", entityId: f.ids.older, action: "setRequired", beforeJson: '{"required":false}', afterJson: '{"required":true}' });
    const { page } = await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: firstPage });
    expect(page.map(row => [row.sessionId, row.required, row.outreach])).toEqual([[f.ids.newer, false, false], [f.ids.older, true, false]]);
  });

  it.each([
    { name: "a meeting that is already not Required", patch: {}, required: false },
    { name: "a meeting that is already Required", patch: { requiredOverride: true }, required: true },
    { name: "an Outreach meeting marked not Required", patch: { outreachOverride: true }, required: false },
  ])("changes nothing for $name", async ({ patch, required }) => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.ids.older, patch));
    const before = await written(f);
    expect(await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [f.ids.older], required })).toEqual({ changedSessionIds: [] });
    expect(await written(f)).toEqual(before);
  });

  type Refusal = {
    name: string;
    message: string;
    as?: (f: Fixture) => Fixture["coach"];
    arrange?: (f: Fixture) => Promise<unknown>;
    ids?: (f: Fixture) => Id<"timeclockSessions">[] | Promise<Id<"timeclockSessions">[]>;
  };
  const meetingsUpTo = (f: Fixture, count: number) => f.t.run(async ctx => {
    const source = (await ctx.db.get(f.ids.older))!;
    const { _id, _creationTime, ...row } = source;
    void _creationTime;
    const ids = [_id, f.ids.newer];
    while (ids.length < count) ids.push(await ctx.db.insert("timeclockSessions", row));
    return ids;
  });

  it("takes 7 meetings in one change", async () => {
    const f = await fixture();
    const sessionIds = await meetingsUpTo(f, 7);
    expect(await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds, required: true })).toEqual({ changedSessionIds: sessionIds });
  });

  it.each([
    { kind: "canceled", patch: { state: "cancelled" as const }, rest: "was canceled, so it never counts." },
    { kind: "Outreach", patch: { outreachOverride: true }, rest: "is an Outreach meeting, and Outreach is never Required." },
  ])("keeps a $kind meeting's calendar title inside its quotes and on one line", async ({ patch, rest }) => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.patch((await ctx.db.get(f.ids.older))!.occurrenceId, { title: 'Snow "day".\nAll meetings were' });
      await ctx.db.patch(f.ids.older, patch);
    });
    await expect(f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [f.ids.older], required: true })).rejects.toThrow(`“Snow 'day'. All meetings were” ${rest}`);
  });

  it.each<Refusal>([
    { name: "a Mentor", as: f => f.mentor, message: "permission" },
    { name: "a Travel Lead", as: f => f.lead, message: "permission" },
    { name: "a Student", as: f => f.student, message: "permission" },
    { name: "a Parent", as: f => f.parent, message: "permission" },
    { name: "another season's meeting", ids: f => [f.ids.archivedSession], message: "isn't in this season" },
    { name: "a list with one meeting from another season", ids: f => [f.ids.newer, f.ids.older, f.ids.archivedSession], message: "isn't in this season" },
    { name: "a list with one meeting that no longer exists", arrange: f => f.t.run(ctx => ctx.db.delete(f.ids.older)), ids: f => [f.ids.newer, f.ids.older], message: "isn't in this season" },
    { name: "a list with one canceled meeting", arrange: f => f.t.run(ctx => ctx.db.patch(f.ids.older, { state: "cancelled" })), ids: f => [f.ids.newer, f.ids.older], message: "was canceled" },
    { name: "a list with one Outreach meeting", arrange: f => f.t.run(ctx => ctx.db.patch(f.ids.older, { outreachOverride: true })), ids: f => [f.ids.newer, f.ids.older], message: "Outreach is never Required" },
    { name: "an empty list", ids: () => [], message: "Choose at least one meeting" },
    { name: "8 meetings", ids: f => meetingsUpTo(f, 8), message: "Choose up to 7" },
    { name: "a meeting that lost its event details", arrange: f => f.t.run(async ctx => ctx.db.delete((await ctx.db.get(f.ids.older))!.occurrenceId)), message: 'The meeting shown as "Unavailable event" has lost its event details, so nothing was changed. Leave it out and try again.' },
    { name: "a season change", arrange: f => f.t.run(ctx => ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.ids.season, targetName: "Next", targetCompetitionYear: 2027, targetStartDate: "2027-01-01", targetEndDate: "2027-12-31", state: "draining", open: true, revision: 1, createdBy: f.ids.coach.id, updatedBy: f.ids.coach.id, createdAt: 1, updatedAt: 1, idempotencyKey: "synthetic-transition", requestHash: "test" })), message: "The season is being updated, so attendance and calendar changes are paused. Clock-out still works. Try again after the season change is finished." },
  ])("refuses $name and writes nothing", async ({ as, arrange, ids, message }) => {
    const f = await fixture();
    await arrange?.(f);
    const sessionIds = ids ? await ids(f) : [f.ids.older];
    const before = await written(f);
    await expect((as?.(f) ?? f.coach).mutation(api.attendanceOperations.setRequired, { sessionIds, required: true })).rejects.toThrow(message);
    expect(await written(f)).toEqual(before);
  });
});
