/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { ensureFinancialAccount, financialAccount } from "./lib/financialSources";
import { moneyTabs } from "./sheetKinds/money";
import { emptyAssistantScopes } from "../shared/assistant-keys";

const modules = import.meta.glob("./**/*.ts");
const create = makeFunctionReference<"mutation">("fundraisers:create");
const addTeam = makeFunctionReference<"mutation">("fundraisers:addTeamAmounts");
const removeTeam = makeFunctionReference<"mutation">("fundraisers:removeTeamAmount");
const teamLines = makeFunctionReference<"query">("fundraisers:teamLines");
const workspace = makeFunctionReference<"query">("fundraisers:workspace");
const createCharge = makeFunctionReference<"mutation">("finance:createCharge");
const teamMoneyPage = makeFunctionReference<"query">("sheetData/money:teamMoneyPage");

const LINES = [{ label: "Entergy", amountCents: 101_000 }, { label: "Mentor", amountCents: 10_500, note: "Cash at the booth" }];

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const person = async (key: string, role: "coach" | "mentor" | "parent", travelLead = false, financialEdit = false) => {
      const user = await ctx.db.insert("users", { email: `${key}@example.invalid` });
      const app = await ctx.db.insert("appUsers", { authUserId: user, email: `${key}@example.invalid`, name: `Synthetic ${key}`, role, active: true, travelLead, financialEdit });
      return { user, app };
    };
    const people = { coach: await person("coach", "coach"), lead: await person("lead", "mentor", true, true), leadNoMoney: await person("leadnomoney", "mentor", true, false), mentor: await person("mentor", "mentor"), parent: await person("parent", "parent") };
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: people.coach.app });
    const student = await ctx.db.insert("students", { seasonId: season, legalName: "Ava Synthetic", preferredName: "Ava", email: "ava@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
    await ensureFinancialAccount(ctx, student);
    return { people, season, student };
  });
  const as = (key: keyof typeof ids.people) => t.withIdentity({ subject: `${ids.people[key].user}|session` });
  const fundraiserId = await as("coach").mutation(create, { name: "Freezer Raffle", teamBps: 4000, studentBps: 6000, idempotencyKey: "team-money-fundraiser" }) as Id<"fundraisers">;
  const fundraiser = () => t.run(ctx => ctx.db.get(fundraiserId)) as Promise<Doc<"fundraisers">>;
  const add = async (who: keyof typeof ids.people, lines = LINES, key = "team-add-0001", reason = "Sponsor checks, week 1") => as(who).mutation(addTeam, { fundraiserId, expectedRevision: (await fundraiser()).revision, lines, reason, idempotencyKey: key }) as Promise<Id<"fundraiserTeamLines">[]>;
  /** What student money looks like: account, ledger, fee payment and per-student totals. */
  const studentMoney = () => t.run(async ctx => ({ account: await financialAccount(ctx, ids.student), ledger: await ctx.db.query("ledgerEntries").take(50), charges: await ctx.db.query("charges").take(50), totals: await ctx.db.query("fundraiserStudentTotals").take(50) }));
  return { t, ids, as, fundraiserId, fundraiser, add, studentMoney };
}

describe("team money on a fundraiser", () => {
  it("counts in Raised and Team share, keeps removed lines as history, and never touches student money", async () => {
    const f = await fixture();
    await f.as("coach").mutation(createCharge, { studentId: f.ids.student, label: "Synthetic shirt fee", amountCents: 2_500, idempotencyKey: "team-money-fee" });
    const before = await f.studentMoney();
    const added = await f.add("coach");
    expect(added).toHaveLength(2);
    expect(await f.studentMoney()).toEqual(before);
    expect(before.charges[0].appliedCents).toBe(0);
    expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 111_500, revision: 1 });
    expect((await f.as("coach").query(workspace, { fundraiserId: f.fundraiserId })).totals).toEqual({ grossCents: 111_500, teamCents: 111_500, travelCreditCents: 0, memberCount: 0, teamMoneyCents: 111_500 });

    const listed = await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId });
    expect(listed.totalCents).toBe(111_500);
    expect(listed.lines.map((line: Doc<"fundraiserTeamLines">) => [line.label, line.amountCents, line.note ?? null])).toEqual(expect.arrayContaining([["Entergy", 101_000, null], ["Mentor", 10_500, "Cash at the booth"]]));

    const line = listed.lines.find((row: Doc<"fundraiserTeamLines">) => row.label === "Entergy")!;
    await f.as("lead").mutation(removeTeam, { lineId: line._id, reason: "Entered under the wrong sponsor" });
    expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 10_500, revision: 2 });
    const after = await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId });
    expect(after.totalCents).toBe(10_500);
    expect(after.lines.find((row: Doc<"fundraiserTeamLines">) => row._id === line._id)).toMatchObject({ removeReason: "Entered under the wrong sponsor", removedByName: "Synthetic lead" });
    expect((await f.as("coach").query(workspace, { fundraiserId: f.fundraiserId })).totals).toMatchObject({ grossCents: 10_500, teamCents: 10_500, teamMoneyCents: 10_500 });
    // Correct = remove + add again; the removed line stays in history next to the new one.
    await f.add("coach", [{ label: "Entergy", amountCents: 100_000 }], "team-add-0002", "Corrected the Entergy amount");
    expect((await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId })).lines).toHaveLength(3);
    expect(await f.studentMoney()).toEqual(before);
    const audits = (await f.t.run(ctx => ctx.db.query("audit").take(100))).filter(row => row.action === "addTeamMoney" || row.action === "removeTeamMoney");
    expect(audits.map(row => row.action)).toEqual(["addTeamMoney", "removeTeamMoney", "addTeamMoney"]);
    expect(audits[0].afterJson).toContain("Entergy");
  });

  it("repeats an add with the same key without adding twice, and refuses changed details or a stale page", async () => {
    const f = await fixture();
    const first = await f.add("coach");
    expect(await f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: LINES, reason: "Sponsor checks, week 1", idempotencyKey: "team-add-0001" })).toEqual(first);
    expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 111_500, revision: 1 });
    await expect(f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: [{ label: "Entergy", amountCents: 5 }], reason: "Sponsor checks, week 1", idempotencyKey: "team-add-0001" })).rejects.toThrow("already submitted with different details");
    await expect(f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: LINES, reason: "Sponsor checks, week 1", idempotencyKey: "team-add-0002" })).rejects.toThrow("changed since you opened it");
  });

  it("treats a retry as the same request whatever order the lines come in, and refuses a different set of lines", async () => {
    const f = await fixture();
    const lines = [{ label: "A", amountCents: 100 }, { label: "A", amountCents: 100 }, { label: "B", amountCents: 200 }];
    const first = await f.add("coach", lines, "team-multi-0001");
    const again = (changed: typeof lines) => f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: changed, reason: "Sponsor checks, week 1", idempotencyKey: "team-multi-0001" });
    expect([...await again([lines[2], lines[0], lines[1]])].sort()).toEqual([...first].sort());
    // Same size and every line also appears in the original, but the counts differ.
    await expect(again([lines[0], lines[2], lines[2]])).rejects.toThrow("already submitted with different details");
  });

  it("returns the recorded lines for a retry even while season fees are updating, but refuses new additions", async () => {
    const f = await fixture();
    const first = await f.add("coach");
    await f.t.run(ctx => ctx.db.insert("seasonFinanceControls", { seasonId: f.ids.season, revision: 1, state: "draining", updatedAt: 0 }));
    expect(await f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: LINES, reason: "Sponsor checks, week 1", idempotencyKey: "team-add-0001" })).toEqual(first);
    await expect(f.add("coach", [{ label: "Bake sale", amountCents: 500 }], "team-add-0002")).rejects.toThrow("Season fees are updating");
  });

  it("records 'Added: name' when no reason is given, refuses a too-short one, and gives a bad key its own message", async () => {
    const f = await fixture();
    const args = { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: [{ label: "Entergy", amountCents: 100 }] };
    await expect(f.as("coach").mutation(addTeam, { ...args, reason: "short", idempotencyKey: "team-reason-0001" })).rejects.toThrow("at least 8 characters, or leave it empty");
    await expect(f.as("coach").mutation(addTeam, { ...args, idempotencyKey: "k" })).rejects.toThrow("couldn't be sent safely");
    await f.as("coach").mutation(addTeam, { ...args, idempotencyKey: "team-reason-0002" });
    const listed = await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId });
    expect(listed.lines[0].reason).toBe("Added: Entergy");
  });

  it("shows Coaches and Travel Leads only a minimized line, never keys or raw ids", async () => {
    const f = await fixture();
    await f.add("coach", [LINES[1]]);
    const [line] = (await f.as("lead").query(teamLines, { fundraiserId: f.fundraiserId })).lines;
    expect(Object.keys(line).sort()).toEqual(["_id", "amountCents", "assistantApproval", "assistantKeyName", "label", "note", "reason", "recordedAt", "recordedByName", "removeReason", "removedAssistantApproval", "removedAssistantKeyName", "removedAt", "removedByName"]);
    expect(line).toMatchObject({ label: "Mentor", note: "Cash at the booth", recordedByName: "Synthetic coach", assistantKeyName: null, assistantApproval: null, removedAt: null });
  });

  // History names the connection as it was called when the change was made. A line stores that name; how it was approved is on the audit row written with it.
  it.each([
    ["approved inside the assistant", "assistant"],
    ["approved by the Coach in Venom Status", "coach"],
    ["made right away (not sensitive)", "auto"],
  ] as const)("a line added through a connection %s says so, and a Coach's own line says nothing", async (_label, approval) => {
    const f = await fixture();
    await f.add("coach", [LINES[1]], "team-add-human");
    const [human] = (await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId })).lines;
    const keyId = await f.t.run(ctx => ctx.db.insert("assistantKeys", { coachId: f.ids.people.coach.app, name: "Duet", prefix: "vsk_synthetic", scopes: emptyAssistantScopes(), confirmationMode: "assistant", createdAt: 1, expiresAt: Date.now() + 1e9 }));
    const at = Date.now() + 5_000;
    await f.t.run(async ctx => {
      await ctx.db.insert("fundraiserTeamLines", { fundraiserId: f.fundraiserId, seasonId: f.ids.season, label: "Sponsor", amountCents: 2_000, reason: "Added: Sponsor", recordedBy: f.ids.people.coach.app, recordedAt: at, idempotencyKey: "team-add-duet", viaAssistantKeyName: "Duet" });
      await ctx.db.insert("audit", { actorId: f.ids.people.coach.app, entity: "fundraisers", entityId: f.fundraiserId, action: "addTeamMoney", at, assistantKeyId: keyId, assistantKeyName: "Duet", assistantApproval: approval });
    });
    const { lines } = await f.as("coach").query(teamLines, { fundraiserId: f.fundraiserId });
    const stamped = lines.find((line: { label: string }) => line.label === "Sponsor");
    expect(stamped).toMatchObject({ recordedByName: "Synthetic coach", assistantKeyName: "Duet", assistantApproval: approval });
    expect(JSON.stringify(lines)).not.toContain(keyId);
    expect(lines.find((line: { _id: string }) => line._id === human._id)).toMatchObject({ assistantKeyName: null, assistantApproval: null });
  });

  it.each([
    ["closed", /closed, so team money can't change/],
    ["posting", /still posting for this fundraiser/],
    ["failed", /stopped and needs a Coach's review/],
    ["held", /stopped and needs a Coach's review/],
  ] as const)("refuses adding and removing while the fundraiser is %s", async (state, message) => {
    const f = await fixture();
    const [lineId] = await f.add("coach");
    await f.t.run(ctx => ctx.db.patch(f.fundraiserId, { state }));
    const revision = (await f.fundraiser()).revision;
    await expect(f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: revision, lines: LINES, reason: "Sponsor checks, week 2", idempotencyKey: "team-add-0003" })).rejects.toThrow(message);
    await expect(f.as("coach").mutation(removeTeam, { lineId, reason: "Entered by mistake" })).rejects.toThrow(message);
    expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 111_500, revision });
  });

  it.each([
    ["coach", true, true], ["lead", true, true], ["leadNoMoney", true, false], ["mentor", false, false], ["parent", false, false],
  ] as const)("%s: can see team money = %s, can change it = %s", async (who, canSee, canChange) => {
    const f = await fixture();
    const [lineId] = await f.add("coach");
    const see = f.as(who).query(teamLines, { fundraiserId: f.fundraiserId });
    if (canSee) expect((await see).totalCents).toBe(111_500); else await expect(see).rejects.toThrow("Only a Coach or Travel Lead can see fundraisers");
    const revision = (await f.fundraiser()).revision;
    const adding = f.as(who).mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: revision, lines: [{ label: "Bake sale", amountCents: 2_000 }], reason: "Bake sale cash", idempotencyKey: `team-${who}-add` });
    const removing = f.as(who).mutation(removeTeam, { lineId, reason: "Entered by mistake" });
    if (canChange) { await adding; await removing; expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 12_500 }); }
    else { await expect(adding).rejects.toThrow(); await expect(removing).rejects.toThrow(); expect(await f.fundraiser()).toMatchObject({ teamOnlyCents: 111_500 }); }
  });

  it.each([
    ["no lines", { lines: [] }],
    ["21 lines", { lines: Array.from({ length: 21 }, (_, i) => ({ label: `Sponsor ${i}`, amountCents: 100 })) }],
    ["an empty name", { lines: [{ label: "   ", amountCents: 100 }] }],
    ["a name over 100 characters", { lines: [{ label: "x".repeat(101), amountCents: 100 }] }],
    ["a zero amount", { lines: [{ label: "Entergy", amountCents: 0 }] }],
    ["a fractional amount", { lines: [{ label: "Entergy", amountCents: 10.5 }] }],
    ["a short reason", { reason: "short" }],
  ])("refuses %s and records nothing", async (_name, change) => {
    const f = await fixture();
    await expect(f.as("coach").mutation(addTeam, { fundraiserId: f.fundraiserId, expectedRevision: 0, lines: LINES, reason: "Sponsor checks, week 1", idempotencyKey: "team-bad-0001", ...change })).rejects.toThrow();
    expect(await f.fundraiser()).toMatchObject({ revision: 0 });
    expect(await f.t.run(ctx => ctx.db.query("fundraiserTeamLines").take(5))).toHaveLength(0);
  });

  it("refuses removing a line twice or without a reason", async () => {
    const f = await fixture();
    const [lineId] = await f.add("coach");
    await expect(f.as("coach").mutation(removeTeam, { lineId, reason: "short" })).rejects.toThrow("at least 8 characters");
    await f.as("coach").mutation(removeTeam, { lineId, reason: "Entered by mistake" });
    await expect(f.as("coach").mutation(removeTeam, { lineId, reason: "Entered by mistake" })).rejects.toThrow("already removed");
  });
});

describe("Money export: Team money section", () => {
  it("lists active lines with their own total and leaves the student tables unchanged", async () => {
    const f = await fixture();
    const [, mentorLine] = await f.add("coach");
    const rows = (await f.t.query(teamMoneyPage, { seasonId: f.ids.season, cursor: null })).rows as { fundraiser: string; label: string; amountCents: number; note: string }[];
    expect(rows).toHaveLength(2);
    await f.as("coach").mutation(removeTeam, { lineId: mentorLine, reason: "Entered by mistake" });
    const kept = (await f.t.query(teamMoneyPage, { seasonId: f.ids.season, cursor: null })).rows as typeof rows;
    expect(kept.length).toBe(1);
    const tabs = moneyTabs({ balances: [], fees: [], fundraising: [], teamMoney: rows });
    expect(tabs.map(tab => tab.title)).toEqual(["Balances", "Fees", "Fundraising", "Team money"]);
    expect(tabs[3].rows).toEqual([["Fundraiser", "Name", "Amount", "Note"], ["Freezer Raffle", "Entergy", 1010, ""], ["Freezer Raffle", "Mentor", 105, "Cash at the booth"], ["Total", "", 1115, ""]]);
    expect(tabs[2].rows).toEqual([["Student", "Fundraiser", "Raised", "Team share", "Fundraising credit"], ["Total", "", 0, 0, 0]]);
  });
});
