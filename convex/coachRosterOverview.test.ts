/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import schema from "./schema";
import { countRequirements } from "../src/features/roster-bulk/roster-requirements";
import { chunkStudentIds } from "../src/lib/rosterLoad";

const modules = import.meta.glob("./**/*.ts");
const overview = makeFunctionReference<"query">("coachRoster:overview");
const rowsByIds = makeFunctionReference<"query">("coachRoster:rowsByIds");
const detail = makeFunctionReference<"query">("coachRoster:detail");
const ASOF = 100;

type Light = { studentId: string; connected: boolean };
type Enriched = Parameters<typeof countRequirements>[0][number] & { studentId: string };

/** Synthetic Team: a mix of connected, archived, travel and unfinished-profile students. */
async function fixture(count: number) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const make = async (role: "coach" | "mentor" | "student" | "parent", n: number, active = true) => {
      const auth = await ctx.db.insert("users", { email: `overview-${role}-${n}@example.invalid` });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, name: `Synthetic ${role} ${n}`, email: `overview-${role}-${n}@example.invalid`, role, active, travelLead: false, financialEdit: false });
      return { auth, user };
    };
    const coach = await make("coach", 0);
    const mentor = await make("mentor", 0);
    const student = await make("student", 0);
    const parent = await make("parent", 0);
    // A Coach account that was turned off: the role alone would be allowed.
    const inactive = await make("coach", 1, false);
    const season = await ctx.db.insert("seasons", { name: "Synthetic overview", year: 2027, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.user });
    await ctx.db.insert("events", { seasonId: season, name: "Synthetic event", type: "Team", startsAt: 500, endsAt: 600, destination: "Synthetic", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: false, permissionRequired: false, firstRequired: false, archived: false });
    const students: string[] = [];
    for (let index = 0; index < count; index++) {
      const linked = index % 3 === 0 ? (await make("student", index + 1)).user : undefined;
      const studentId = await ctx.db.insert("students", {
        seasonId: season, legalName: `Synthetic ${index} Family${index % 7}`, preferredName: `Student ${index}`, email: `overview-student-${index}@example.invalid`,
        subteam: ["Mechanical", "Software", "CAD", ""][index % 4], active: index % 9 !== 8, travelTeam: index % 5 === 0, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" },
        ...(linked ? { userId: linked } : {}), ...(index % 2 === 0 ? { profileCompletedAt: 1, shirtSize: "M" } : {}),
      });
      students.push(studentId);
    }
    return { coach, mentor, student, parent, inactive, students };
  });
  return { t, ids, coach: t.withIdentity({ subject: `${ids.coach.auth}|session` }) };
}

describe("Team roster overview", () => {
  it.each([[true], [false]])("lists every student of the season with the light fields only, in one page (active: %s)", async active => {
    const f = await fixture(30);
    const all = await f.coach.query(overview, { active, paginationOpts: { numItems: 500, cursor: null } });
    expect(all.isDone).toBe(true);
    // The fixture's own rules: every ninth student is archived, every third has a sign-in, every fifth travels.
    const expected = f.ids.students.map((studentId, index) => ({
      studentId, name: `Synthetic ${index} Family${index % 7}`, lastName: `Family${index % 7}`, subteam: ["Mechanical", "Software", "CAD", ""][index % 4],
      travelTeam: index % 5 === 0, active: index % 9 !== 8, connected: index % 3 === 0, grade: null, secondarySubteam: null, leadership: false,
    })).filter(row => row.active === active);
    expect(expected.length).toBeGreaterThan(0);
    expect(all.page).toEqual(expected);
  });

  it.each([
    ["signed out", () => undefined],
    ["a Mentor", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.mentor.auth}|session` })],
    ["a Student", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.student.auth}|session` })],
    ["a Parent", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.parent.auth}|session` })],
    ["an inactive account", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.inactive.auth}|session` })],
  ])("refuses %s the roster pages, rows and student record", async (_, who) => {
    const f = await fixture(3);
    const viewer = who(f) ?? f.t;
    await expect(viewer.query(overview, { paginationOpts: { numItems: 20, cursor: null } })).rejects.toThrow();
    await expect(viewer.query(rowsByIds, { studentIds: [f.ids.students[0]], asOf: ASOF })).rejects.toThrow();
    await expect(viewer.query(detail, { studentId: f.ids.students[0], asOf: ASOF })).rejects.toThrow();
  });

  it.each([[0], [501]])("refuses a page of %s students", async numItems => {
    const f = await fixture(1);
    await expect(f.coach.query(overview, { paginationOpts: { numItems, cursor: null } })).rejects.toThrow();
  });

  it("reads two documents per student and nothing that grows with the season's events", async () => {
    const reads = async (count: number) => {
      const f = await fixture(count);
      return f.coach.run(async ctx => {
        const result = await ctx.runQuery(overview, { paginationOpts: { numItems: 500, cursor: null } });
        const metrics = await ctx.meta.getTransactionMetrics();
        return { rows: result.page.length, documentsRead: metrics.documentsRead.used };
      });
    };
    const small = await reads(10);
    const large = await reads(60);
    // Every ninth student is archived, so the active page is shorter than the Team.
    expect(small.rows).toBe(9);
    expect(large.rows).toBe(54);
    // The student row and its setup draft, plus a fixed handful for the sign-in and the season.
    expect(large.documentsRead - small.documentsRead).toBeLessThanOrEqual(2 * (54 - 9));
    expect(large.documentsRead).toBeLessThanOrEqual(2 * 54 + 12);
  });
});

describe("Team roster: enriched rows in chunks of 20 give the table and chips every student once", () => {
  it.each([
    ["all connections", "all", 45],
    ["connected only", "connected", 17],
    ["not connected only", "unconnected", 28],
  ] as const)("50 students (45 active), %s", async (_, connection, total) => {
    const f = await fixture(50);
    const light = (await f.coach.query(overview, { active: true, paginationOpts: { numItems: 500, cursor: null } })).page as Light[];
    const chunks = chunkStudentIds(light.map(row => row.studentId));
    expect(chunks.map(chunk => chunk.length)).toEqual([20, 20, 5]);
    const byChunks = (await Promise.all(chunks.map(studentIds => f.coach.query(rowsByIds, { studentIds, asOf: ASOF })))).flat() as (Enriched & { account: { linkage: string } })[];
    expect(byChunks.map(row => row.studentId)).toEqual(light.map(row => row.studentId));
    expect(byChunks.filter(row => row.account.linkage === "linked").map(row => row.studentId)).toEqual(light.filter(row => row.connected).map(row => row.studentId));

    // Counts the way the screen takes them: over the students that pass the connection filter.
    const shown = new Set(light.filter(row => connection === "all" || row.connected === (connection === "connected")).map(row => row.studentId));
    expect(shown.size).toBe(total);
    // Nobody here is registered with FIRST or has a complete profile. "Attention" needs an event the student is on, and
    // permission and balance need open signing and a ready finance account, so those stay zero.
    expect(countRequirements(byChunks.filter(row => shown.has(row.studentId)))).toEqual({ attention: 0, first: total, permission: 0, balance: 0, missing: total });
  });
});
