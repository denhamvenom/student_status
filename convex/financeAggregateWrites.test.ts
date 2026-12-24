/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { financeMetrics, financeNamespace, reportAggregate, type FinanceMetric } from "./lib/reportAggregates";
import { refreshStudentFinance } from "./lib/financeSummaries";
import { ensureFinancialAccount } from "./lib/financialSources";

const modules = import.meta.glob("./**/*.ts");
const SEASON_START = Date.UTC(2026, 8, 1);

afterEach(() => vi.restoreAllMocks());

async function fixture(studentCount: number) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "aggregate-coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, email: "aggregate-coach@example.invalid", name: "Synthetic Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026", year: 2026, status: "active", startsAt: SEASON_START, permissionVersion: "DRAFT", createdBy: coach });
    const other = await ctx.db.insert("seasons", { name: "Synthetic 2027", year: 2027, status: "archived", startsAt: SEASON_START + 365 * 86_400_000, permissionVersion: "DRAFT", createdBy: coach });
    const students: Id<"students">[] = [];
    for (let index = 0; index < studentCount; index++) {
      const studentId = await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic ${index}`, preferredName: `Synthetic ${index}`, email: `aggregate-${index}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
      await ensureFinancialAccount(ctx, studentId);
      await refreshStudentFinance(ctx, studentId);
      students.push(studentId);
    }
    return { season, other, students };
  });
  return { t, ids };
}

type AccountChange = { transferredInCents?: number; knownRaisedCents?: number; travelShareCents?: number; chargedCents?: number; unknownGrossSourceCount?: number };
async function changeAccount(t: Awaited<ReturnType<typeof fixture>>["t"], studentId: Id<"students">, change: AccountChange) {
  await t.run(async ctx => {
    const account = await ctx.db.query("financialAccounts").withIndex("by_studentId", q => q.eq("studentId", studentId)).unique();
    await ctx.db.patch(account!._id, change);
  });
}

/** Runs the refreshes in one transaction and reports which aggregate entries they wrote and how many documents the transaction wrote. */
async function measureRefresh(t: Awaited<ReturnType<typeof fixture>>["t"], studentIds: Id<"students">[], rewriteAggregates = false) {
  const written: string[] = [];
  const insert = reportAggregate.replaceOrInsert.bind(reportAggregate);
  const remove = reportAggregate.deleteIfExists.bind(reportAggregate);
  vi.spyOn(reportAggregate, "replaceOrInsert").mockImplementation(async (ctx, ...rest) => { written.push(`write:${rest[1].namespace}:${rest[0].id}`); return insert(ctx, ...rest); });
  vi.spyOn(reportAggregate, "deleteIfExists").mockImplementation(async (ctx, ...rest) => { written.push(`delete:${rest[0].namespace}:${rest[0].id}`); return remove(ctx, ...rest); });
  const documentsWritten = await t.run(async ctx => {
    for (const studentId of studentIds) await refreshStudentFinance(ctx, studentId, undefined, { rewriteAggregates });
    return (await ctx.meta.getTransactionMetrics()).documentsWritten.used;
  });
  vi.restoreAllMocks();
  return { written, documentsWritten };
}

async function aggregateSums(t: Awaited<ReturnType<typeof fixture>>["t"], seasonId: Id<"seasons">) {
  return t.run(async ctx => Object.fromEntries(await Promise.all(financeMetrics.map(async metric => [metric, await reportAggregate.sum(ctx, { namespace: financeNamespace(seasonId, metric) })] as const))) as Record<FinanceMetric, number>);
}

/** The summaries are authoritative: aggregate sums must equal the sum of the stored summaries. */
async function summarySums(t: Awaited<ReturnType<typeof fixture>>["t"], seasonId: Id<"seasons">) {
  return t.run(async ctx => {
    const rows = await ctx.db.query("studentFinanceSummaries").withIndex("by_seasonId", q => q.eq("seasonId", seasonId)).collect();
    const sums = Object.fromEntries(financeMetrics.map(metric => [metric, 0])) as Record<FinanceMetric, number>;
    for (const row of rows) {
      for (const metric of financeMetrics) sums[metric] += metric === "unknownRaisedAccounts" ? (row.raisedComplete === true ? 0 : 1) : (row[metric] ?? 0);
    }
    return sums;
  });
}

describe("finance aggregate writes", () => {
  it("writes nothing when a refresh finds no change", async () => {
    const f = await fixture(1);
    const sample = await measureRefresh(f.t, f.ids.students);
    expect(sample.written).toEqual([]);
    expect(sample.documentsWritten).toBe(0);
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
  });

  it("rewrites all 10 entries on the rebuild path and recreates a deleted one, while a normal refresh still writes 0", async () => {
    const f = await fixture(2);
    const [studentId] = f.ids.students;
    const lost = financeNamespace(f.ids.season, "paidCents");
    await f.t.run(ctx => reportAggregate.deleteIfExists(ctx, { namespace: lost, key: 0, id: studentId }));
    expect(await f.t.run(ctx => reportAggregate.count(ctx, { namespace: lost }))).toBe(1);
    expect((await measureRefresh(f.t, [studentId])).written).toEqual([]);
    expect(await f.t.run(ctx => reportAggregate.count(ctx, { namespace: lost }))).toBe(1);
    const rebuild = await measureRefresh(f.t, [studentId], true);
    expect(rebuild.written.sort()).toEqual(financeMetrics.map(metric => `write:${financeNamespace(f.ids.season, metric)}:${studentId}`).sort());
    expect(await f.t.run(ctx => reportAggregate.count(ctx, { namespace: lost }))).toBe(2);
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
  });

  it.each<[string, AccountChange, FinanceMetric[]]>([
    ["a transfer-in", { transferredInCents: 700 }, ["transferredInCents"]],
    ["raised money", { knownRaisedCents: 1200 }, ["knownRaisedCents"]],
    ["a travel share", { travelShareCents: 300 }, ["travelShareCents"]],
    ["a charge", { chargedCents: 2500 }, ["chargedCents", "dueCents"]],
    ["an unknown raised source", { unknownGrossSourceCount: 1 }, ["unknownRaisedAccounts"]],
  ])("writes only the changed metrics for %s", async (_name, change, expected) => {
    const f = await fixture(2);
    await changeAccount(f.t, f.ids.students[0], change);
    const sample = await measureRefresh(f.t, f.ids.students);
    expect(sample.written.sort()).toEqual(expected.map(metric => `write:${financeNamespace(f.ids.season, metric)}:${f.ids.students[0]}`).sort());
    expect(sample.documentsWritten).toBeGreaterThan(0);
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
  });

  it("writes every metric for a first insert", async () => {
    const f = await fixture(0);
    const studentId = await f.t.run(async ctx => {
      const id = await ctx.db.insert("students", { seasonId: f.ids.season, legalName: "Synthetic new", preferredName: "Synthetic new", email: "aggregate-new@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
      await ensureFinancialAccount(ctx, id);
      return id;
    });
    const sample = await measureRefresh(f.t, [studentId]);
    expect(sample.written.sort()).toEqual(financeMetrics.map(metric => `write:${financeNamespace(f.ids.season, metric)}:${studentId}`).sort());
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
  });

  it("moves every metric when the season changes", async () => {
    const f = await fixture(2);
    const [moving] = f.ids.students;
    await changeAccount(f.t, moving, { chargedCents: 4000, transferredInCents: 900 });
    await f.t.run(async ctx => {
      const account = await ctx.db.query("financialAccounts").withIndex("by_studentId", q => q.eq("studentId", moving)).unique();
      await ctx.db.patch(account!._id, { seasonId: f.ids.other });
    });
    const sample = await measureRefresh(f.t, [moving]);
    expect(sample.written.filter(entry => entry.startsWith("delete:")).sort()).toEqual(financeMetrics.map(metric => `delete:${financeNamespace(f.ids.season, metric)}:${moving}`).sort());
    expect(sample.written.filter(entry => entry.startsWith("write:")).sort()).toEqual(financeMetrics.map(metric => `write:${financeNamespace(f.ids.other, metric)}:${moving}`).sort());
    expect(await aggregateSums(f.t, f.ids.other)).toEqual(await summarySums(f.t, f.ids.other));
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
    expect((await aggregateSums(f.t, f.ids.other)).chargedCents).toBe(4000);
  });

  it("writes only for the students that changed in a bulk page of 20", async () => {
    const f = await fixture(20);
    const changed = [f.ids.students[2], f.ids.students[9], f.ids.students[17]];
    for (const studentId of changed) await changeAccount(f.t, studentId, { knownRaisedCents: 500 });
    const sample = await measureRefresh(f.t, f.ids.students);
    expect(sample.written.sort()).toEqual(changed.map(studentId => `write:${financeNamespace(f.ids.season, "knownRaisedCents")}:${studentId}`).sort());
    expect(await aggregateSums(f.t, f.ids.season)).toEqual(await summarySums(f.t, f.ids.season));
    expect((await aggregateSums(f.t, f.ids.season)).knownRaisedCents).toBe(1500);
  });
});
