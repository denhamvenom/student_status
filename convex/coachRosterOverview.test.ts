/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import schema from "./schema";
import { countRequirements, matchesRequirement, type RequirementKey } from "../src/features/roster-bulk/roster-requirements";
import { chunkStudentIds } from "../src/lib/rosterLoad";

const modules = import.meta.glob("./**/*.ts");
const overview = makeFunctionReference<"query">("coachRoster:overview");
const directory = makeFunctionReference<"query">("coachRoster:directory");
const list = makeFunctionReference<"query">("coachRoster:list");
const rowsByIds = makeFunctionReference<"query">("coachRoster:rowsByIds");
const ASOF = 100;

type Light = { studentId: string; connected: boolean };
type Enriched = Parameters<typeof countRequirements>[0][number] & { studentId: string };

/** Synthetic Team: a mix of connected, archived, travel and unfinished-profile students. */
async function fixture(count: number) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const make = async (role: "coach" | "mentor" | "student", n: number) => {
      const auth = await ctx.db.insert("users", { email: `overview-${role}-${n}@example.invalid` });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, name: `Synthetic ${role} ${n}`, email: `overview-${role}-${n}@example.invalid`, role, active: true, travelLead: false, financialEdit: false });
      return { auth, user };
    };
    const coach = await make("coach", 0);
    const mentor = await make("mentor", 0);
    const student = await make("student", 0);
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
    return { coach, mentor, student, students };
  });
  return { t, ids, coach: t.withIdentity({ subject: `${ids.coach.auth}|session` }) };
}

async function pageAll(run: (cursor: string | null) => Promise<{ page: Light[]; isDone: boolean; continueCursor: string }>) {
  const rows: Light[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await run(cursor);
    rows.push(...page.page);
    if (page.isDone) return rows;
    cursor = page.continueCursor;
  }
}

describe("Team roster overview", () => {
  it.each([[true], [false]])("lists the same students and fields as the paged directory (active: %s)", async active => {
    const f = await fixture(30);
    const old = await pageAll(cursor => f.coach.query(directory, { active, paginationOpts: { numItems: 7, cursor } }));
    const all = await f.coach.query(overview, { active, paginationOpts: { numItems: 500, cursor: null } });
    expect(all.isDone).toBe(true);
    expect(all.page.length).toBeGreaterThan(0);
    expect(all.page).toEqual(old);
    expect(all.page[0]).not.toHaveProperty("email");
  });

  it.each([
    ["signed out", () => undefined],
    ["a Mentor", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.mentor.auth}|session` })],
    ["a Student", (f: Awaited<ReturnType<typeof fixture>>) => f.t.withIdentity({ subject: `${f.ids.student.auth}|session` })],
  ])("refuses %s, like coachRoster.list and rowsByIds", async (_, who) => {
    const f = await fixture(3);
    const viewer = who(f) ?? f.t;
    await expect(viewer.query(overview, { paginationOpts: { numItems: 20, cursor: null } })).rejects.toThrow();
    await expect(viewer.query(list, { paginationOpts: { numItems: 20, cursor: null }, asOf: ASOF })).rejects.toThrow();
    await expect(viewer.query(rowsByIds, { studentIds: [f.ids.students[0]], asOf: ASOF })).rejects.toThrow();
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

describe("Team roster: enriched rows in chunks of 20 give the table and chips the same rows as paging `list`", () => {
  it.each([
    ["all connections", "all"],
    ["connected only", "connected"],
    ["not connected only", "unconnected"],
  ] as const)("50 students (45 active), %s", async (_, connection) => {
    const f = await fixture(50);
    const light = (await f.coach.query(overview, { active: true, paginationOpts: { numItems: 500, cursor: null } })).page as Light[];
    const chunks = chunkStudentIds(light.map(row => row.studentId));
    expect(chunks.map(chunk => chunk.length)).toEqual([20, 20, 5]);
    const byChunks = (await Promise.all(chunks.map(studentIds => f.coach.query(rowsByIds, { studentIds, asOf: ASOF })))).flat() as Enriched[];
    const byPaging: Enriched[] = [];
    for (let cursor: string | null = null;;) {
      const page: { page: Enriched[]; isDone: boolean; continueCursor: string } = await f.coach.query(list, { active: true, connection: "all", asOf: ASOF, paginationOpts: { numItems: 20, cursor } });
      byPaging.push(...page.page);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(byChunks).toEqual(byPaging);

    // Counts the way the screen takes them: over the students that pass the connection filter.
    const shown = new Set(light.filter(row => connection === "all" || row.connected === (connection === "connected")).map(row => row.studentId));
    const counts = countRequirements(byChunks.filter(row => shown.has(row.studentId)));
    const expected = Object.fromEntries((["attention", "first", "permission", "balance", "missing"] as RequirementKey[]).map(key => [key, byPaging.filter(row => shown.has(row.studentId) && matchesRequirement(row, key)).length]));
    expect(counts).toEqual(expected);
    // A fixture where every count is zero would prove nothing (balance and permission stay zero here: they need a ready finance account and open signing).
    expect(counts.first).toBeGreaterThan(0);
    expect(counts.missing).toBeGreaterThan(0);
  });
});
