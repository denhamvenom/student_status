import { publicErrorResult } from './lib/publicErrors';
import { requireSeasonFinanceReady, seasonFinanceControl } from "./lib/seasonFinance";
import { makeFunctionReference, paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { PaginationOptions } from "convex/server";
import type { AppUser } from "./lib/access";
import schema from "./schema";
import { activeSeason, audit, viewer, isCoachOrTravelLead } from "./lib/access";
import { fundraisingCapabilities, fundraisingSplit } from "./lib/fundraisingMath";
import { tokenHash } from "./lib/invitationIdentity";
import { financialAccount } from "./lib/financialSources";
import { availableOriginalFundraiserCredit, readFundraiserAggregates } from "./lib/reportAggregates";
import { assistantJobFields, assistantRunMarker } from "./lib/assistantAudit";
import { assistantStamp, assistantStampFields, auditStamps, withoutAssistantKeyId } from "./lib/assistantHistory";

const capabilities = v.object({ canCreate: v.boolean(), canChangePolicy: v.boolean(), canPost: v.boolean() });
const totals = v.object({ grossCents: v.number(), teamCents: v.number(), travelCreditCents: v.number(), memberCount: v.number(), teamMoneyCents: v.number() });
const studentRow = v.object({ studentId: v.id("students"), name: v.string(), grossCents: v.number(), teamCents: v.number(), travelCreditCents: v.number(), rowRevision: v.number(), financialRevision: v.union(v.number(), v.null()), financialState: v.union(v.literal("ready"), v.literal("updating")) });
const command = v.object({ studentId: v.id("students"), grossCents: v.number(), expectedRowRevision: v.number(), expectedFinancialRevision: v.number() });
const previewRow = v.object({ studentId: v.id("students"), grossCents: v.number(), teamCents: v.number(), travelCreditCents: v.number(), grossDeltaCents: v.number(), teamDeltaCents: v.number(), travelDeltaCents: v.number(), expectedRowRevision: v.number(), expectedFinancialRevision: v.union(v.number(), v.null()), availableOriginalCents: v.number(), requiredReductionCents: v.number(), state: v.union(v.literal("ready"), v.literal("hold"), v.literal("updating")), message: v.union(v.string(), v.null()) });

async function authorized(ctx: QueryCtx | MutationCtx) {
  return authorizedActor(await viewer(ctx));
}
function authorizedActor(actor: AppUser) {
  if (!isCoachOrTravelLead(actor)) throw new ConvexError("Only a Coach or Travel Lead can see fundraisers.");
  return actor;
}

async function currentFundraiser(ctx: QueryCtx | MutationCtx, id: Id<"fundraisers">) {
  const fundraiser = await ctx.db.get(id); const season = await activeSeason(ctx);
  if (!fundraiser || fundraiser.seasonId !== season._id) throw new ConvexError("This fundraiser isn't in the current season. Reload to see the latest.");
  return fundraiser;
}

export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(schema.doc("fundraisers")), isDone: v.boolean(), continueCursor: v.string(), capabilities }),
  handler: async (ctx, args) => publicErrorResult(await listFundraisersFor(ctx, await viewer(ctx), args.paginationOpts)),
});

/** A page of this season's fundraisers, newest change first (Money, Fundraisers), for this actor. */
export async function listFundraisersFor(ctx: QueryCtx, actor: AppUser, paginationOpts: PaginationOptions) {
  authorizedActor(actor); const season = await activeSeason(ctx);
  if (!Number.isSafeInteger(paginationOpts.numItems) || paginationOpts.numItems < 1 || paginationOpts.numItems > 30) throw new ConvexError("Request at most 30 fundraisers per page.");
  const page = await ctx.db.query("fundraisers").withIndex("by_seasonId_and_updatedAt", q => q.eq("seasonId", season._id)).order("desc").paginate({ ...paginationOpts, maximumRowsRead: 31 });
  if (page.page.length > 30) throw new ConvexError("This list couldn't load. Reload the page to try again.");
  return { page: page.page, isDone: page.isDone, continueCursor: page.continueCursor, capabilities: fundraisingCapabilities(actor) };
}

/**
 * Fundraisers whose name contains every word of `terms` (lower case), newest change first, for this actor. A bounded read of the
 * season's fundraisers (at most 100), paged by position: `offset` is how many matches to skip.
 */
export async function searchFundraisersFor(ctx: QueryCtx, actor: AppUser, terms: string[], offset: number, limit: number) {
  authorizedActor(actor); const season = await activeSeason(ctx);
  const rows = await ctx.db.query("fundraisers").withIndex("by_seasonId_and_updatedAt", q => q.eq("seasonId", season._id)).order("desc").take(100);
  const matches = rows.filter(row => terms.every(term => row.nameKey.includes(term)));
  return { page: matches.slice(offset, offset + limit), hasMore: matches.length > offset + limit };
}

export const create = mutation({
  args: { name: v.string(), teamBps: v.number(), studentBps: v.number(), idempotencyKey: v.string() }, returns: v.id("fundraisers"),
  handler: async (ctx, args) => {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    return await createFundraiserFor(ctx, await authorized(ctx), args);
  },
});

/** Creates a fundraiser as this actor (the signed-in viewer, or an assistant key's Coach). */
export async function createFundraiserFor(ctx: MutationCtx, actor: AppUser, args: { name: string; teamBps: number; studentBps: number; idempotencyKey: string }): Promise<Id<"fundraisers">> {
  {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    authorizedActor(actor);
    if (!fundraisingCapabilities(actor).canCreate) throw new ConvexError("Only a Coach can create a fundraiser.");
    const season = await activeSeason(ctx); const name = args.name.trim();
    if (!name || name.length > 150 || args.idempotencyKey.length < 8 || args.idempotencyKey.length > 150) throw new ConvexError("Enter a fundraiser name.");
    fundraisingSplit(0, args.studentBps, args.teamBps);
    const hash = await tokenHash(JSON.stringify([season._id, name, args.teamBps, args.studentBps]));
    const existing = await ctx.db.query("fundraisers").withIndex("by_createdBy_and_creationIdempotencyKey", q => q.eq("createdBy", actor._id).eq("creationIdempotencyKey", args.idempotencyKey)).unique();
    if (existing) {
      if (existing.creationHash !== hash) throw new ConvexError("This was already submitted with different details. Reload to see the latest, then try again.");
      return existing._id;
    }
    const nameKey = name.toLocaleLowerCase("en-US");
    if (await ctx.db.query("fundraisers").withIndex("by_seasonId_and_nameKey", q => q.eq("seasonId", season._id).eq("nameKey", nameKey)).first()) throw new ConvexError("A fundraiser with this name already exists in this season.");
    const now = Date.now();
    const id = await ctx.db.insert("fundraisers", { seasonId: season._id, name, nameKey, teamBps: args.teamBps, studentBps: args.studentBps, state: "draft", revision: 0, createdBy: actor._id, createdAt: now, updatedAt: now, creationIdempotencyKey: args.idempotencyKey, creationHash: hash });
    await audit(ctx, actor, "fundraisers", id, "create", null, { name, teamBps: args.teamBps, studentBps: args.studentBps });
    return id;
  }
}

export const workspace = query({
  args: { fundraiserId: v.id("fundraisers") },
  returns: v.object({ fundraiser: schema.doc("fundraisers"), capabilities, totals, job: v.union(schema.doc("fundraiserPostingJobs"), v.null()) }),
  handler: async (ctx, args) => publicErrorResult(await fundraiserWorkspaceFor(ctx, await viewer(ctx), args.fundraiserId)),
});

/** One current-season fundraiser with its totals and latest posting, for this actor. */
export async function fundraiserWorkspaceFor(ctx: QueryCtx, actor: AppUser, fundraiserId: Id<"fundraisers">) {
  authorizedActor(actor); const fundraiser = await currentFundraiser(ctx, fundraiserId);
  const job = fundraiser.postingJobId ? await ctx.db.get(fundraiser.postingJobId) : null;
  const maintenance = await seasonFinanceControl(ctx, fundraiser.seasonId);
  const currentCapabilities = fundraisingCapabilities(actor);
  if (maintenance && maintenance.state !== "ready") { currentCapabilities.canCreate = false; currentCapabilities.canPost = false; currentCapabilities.canChangePolicy = false; }
  // Team money counts in Raised and Team share; teamMoneyCents says how much of both it is.
  const aggregates = await readFundraiserAggregates(ctx, fundraiser._id); const teamMoneyCents = fundraiser.teamOnlyCents ?? 0;
  return { fundraiser, capabilities: currentCapabilities, totals: { ...aggregates, grossCents: aggregates.grossCents + teamMoneyCents, teamCents: aggregates.teamCents + teamMoneyCents, teamMoneyCents }, job: job ? withoutAssistantKeyId(job) : null };
}

const TEAM_LINE_CAP = 100;
/**
 * Whether an audit row is the one for this team money line: rows written now name their line(s) (lineId, lineIds); older rows name none
 * and are matched by action and time alone.
 */
function auditNamesLine(lineId: Id<"fundraiserTeamLines">) {
  return (row: { afterJson?: string }) => {
    try {
      const after = JSON.parse(row.afterJson ?? "null") as { lineId?: string; lineIds?: string[] } | null;
      const named = after?.lineIds ?? (after?.lineId ? [after.lineId] : null);
      return named === null || named.includes(lineId);
    } catch { return true; }
  };
}
const teamLine = v.object({ label: v.string(), amountCents: v.number(), note: v.optional(v.string()) });
const teamLineRow = v.object({
  _id: v.id("fundraiserTeamLines"), label: v.string(), amountCents: v.number(), note: v.union(v.string(), v.null()), reason: v.string(), recordedAt: v.number(), recordedByName: v.string(),
  ...assistantStampFields, removedAt: v.union(v.number(), v.null()), removedByName: v.union(v.string(), v.null()), removeReason: v.union(v.string(), v.null()),
  // Set when the line was removed through an assistant connection: its name then, and how that removal was approved.
  removedAssistantKeyName: assistantStampFields.assistantKeyName, removedAssistantApproval: assistantStampFields.assistantApproval,
});

/** Plain next-step message when a fundraiser's state does not allow team money to change; null when it does. */
export function teamMoneyStateProblem(state: Doc<"fundraisers">["state"]) {
  if (state === "closed") return "This fundraiser is closed, so team money can't change. Ask a Coach if something needs to be corrected.";
  if (state === "posting") return "Amounts are still posting for this fundraiser. Wait for posting to finish, then try again.";
  if (state === "failed" || state === "held") return "Posting for this fundraiser stopped and needs a Coach's review. Resolve that first, then try again.";
  return null;
}
function requireTeamMoneyEditor(actor: AppUser) {
  authorizedActor(actor);
  if (!fundraisingCapabilities(actor).canPost) throw new ConvexError("Only a Coach or a Travel Lead with Money editing access can change team money.");
}
const lineSortKey = (line: { label: string; amountCents: number; note?: string; reason: string }) => JSON.stringify([line.label, line.amountCents, line.note ?? "", line.reason]);
const cleanLine = (line: { label: string; amountCents: number; note?: string }) => ({ label: line.label.trim(), amountCents: line.amountCents, ...(line.note?.trim() ? { note: line.note.trim() } : {}) });

export const teamLines = query({
  args: { fundraiserId: v.id("fundraisers") },
  returns: v.object({ lines: v.array(teamLineRow), totalCents: v.number() }),
  handler: async (ctx, args) => publicErrorResult(await fundraiserTeamLinesFor(ctx, await viewer(ctx), args.fundraiserId)),
});

/** A fundraiser's team money lines (newest first, removed ones kept as history) and the total still counted, for this actor. At most 100 lines. */
export async function fundraiserTeamLinesFor(ctx: QueryCtx, actor: AppUser, fundraiserId: Id<"fundraisers">) {
  authorizedActor(actor); const fundraiser = await currentFundraiser(ctx, fundraiserId);
  const rows = await ctx.db.query("fundraiserTeamLines").withIndex("by_fundraiserId", q => q.eq("fundraiserId", fundraiser._id)).order("desc").take(TEAM_LINE_CAP);
  const names = new Map<Id<"appUsers">, string>();
  const nameOf = async (id: Id<"appUsers">) => { if (!names.has(id)) names.set(id, (await ctx.db.get(id))?.name ?? "Unavailable person"); return names.get(id)!; };
  const lines = [];
  // The line stores the connection's name; how it was approved is on the audit row written with it (same run, so the same time).
  const picked = await auditStamps(ctx, "fundraisers", fundraiser._id);
  for (const row of rows) {
    const added = picked({ actions: ["addTeamMoney"], at: row.recordedAt, match: auditNamesLine(row._id) });
    const removed = row.removedAt === undefined ? assistantStamp(null) : picked({ actions: ["removeTeamMoney"], at: row.removedAt, match: auditNamesLine(row._id) });
    lines.push({
      _id: row._id, label: row.label, amountCents: row.amountCents, note: row.note ?? null, reason: row.reason, recordedAt: row.recordedAt, recordedByName: await nameOf(row.recordedBy),
      assistantKeyName: row.viaAssistantKeyName ?? null, assistantApproval: row.viaAssistantKeyName && added.assistantKeyName === row.viaAssistantKeyName ? added.assistantApproval : null,
      removedAt: row.removedAt ?? null, removedByName: row.removedBy ? await nameOf(row.removedBy) : null, removeReason: row.removeReason ?? null,
      removedAssistantKeyName: removed.assistantKeyName, removedAssistantApproval: removed.assistantApproval,
    });
  }
  return { lines, totalCents: fundraiser.teamOnlyCents ?? 0 };
}

export const addTeamAmounts = mutation({
  args: { fundraiserId: v.id("fundraisers"), expectedRevision: v.number(), lines: v.array(teamLine), reason: v.optional(v.string()), idempotencyKey: v.string() }, returns: v.array(v.id("fundraiserTeamLines")),
  handler: async (ctx, args) => await addTeamAmountsFor(ctx, await authorized(ctx), args),
});

/**
 * Adds team money lines to a fundraiser as this actor (the signed-in viewer, or an assistant key's Coach). Student balances are never touched.
 * A reason is optional here; without one each line records "Added: {name}". Sent again with the same key, the lines already recorded are returned.
 */
export async function addTeamAmountsFor(ctx: MutationCtx, actor: AppUser, args: { fundraiserId: Id<"fundraisers">; expectedRevision: number; lines: { label: string; amountCents: number; note?: string }[]; reason?: string; idempotencyKey: string }): Promise<Id<"fundraiserTeamLines">[]> {
  requireTeamMoneyEditor(actor);
  const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
  const lines = args.lines.map(cleanLine); const given = (args.reason ?? "").trim();
  const effective = lines.map(line => ({ ...line, reason: given || `Added: ${line.label}` }));
  const existing = await ctx.db.query("fundraiserTeamLines").withIndex("by_fundraiserId", q => q.eq("fundraiserId", fundraiser._id)).take(TEAM_LINE_CAP + 1);
  // A safe retry returns what was recorded, even while the season's money is being updated.
  const replay = existing.filter(row => row.recordedBy === actor._id && row.idempotencyKey === args.idempotencyKey);
  if (replay.length) {
    const stored = replay.map(lineSortKey).sort(), asked = effective.map(lineSortKey).sort();
    if (stored.length !== asked.length || stored.some((key, index) => key !== asked[index])) throw new ConvexError("This was already submitted with different details. Reload to see the latest, then try again.");
    return replay.map(row => row._id);
  }
  await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
  if (args.idempotencyKey.length < 8 || args.idempotencyKey.length > 150) throw new ConvexError("This request couldn't be sent safely. Reload the page and try again.");
  if (!lines.length || lines.length > 20) throw new ConvexError("Add between one and 20 team money lines at a time.");
  if (lines.some(line => !line.label || line.label.length > 100 || !Number.isSafeInteger(line.amountCents) || line.amountCents < 1 || line.amountCents > 100_000_000 || (line.note?.length ?? 0) > 500)) throw new ConvexError("Give each line a name of 1 to 100 characters and an amount above $0.00 (at most $1,000,000.00). A note can be up to 500 characters.");
  if (given && (given.length < 8 || given.length > 1000)) throw new ConvexError("A reason needs at least 8 characters, or leave it empty.");
  const problem = teamMoneyStateProblem(fundraiser.state);
  if (problem) throw new ConvexError(problem);
  if (fundraiser.revision !== args.expectedRevision) throw new ConvexError("This fundraiser changed since you opened it. Reload to see the latest, then try again.");
  if (existing.length + lines.length > TEAM_LINE_CAP) throw new ConvexError(`A fundraiser can hold ${TEAM_LINE_CAP} team money lines, including removed ones. Ask a Coach how to record more.`);
  const now = Date.now(); const ids: Id<"fundraiserTeamLines">[] = [];
  const marker = assistantRunMarker(ctx);
  const via = marker ? { viaAssistantKeyName: marker.keyName, viaAssistantKeyId: marker.keyId } : {};
  for (const line of effective) ids.push(await ctx.db.insert("fundraiserTeamLines", { fundraiserId: fundraiser._id, seasonId: fundraiser.seasonId, ...line, recordedBy: actor._id, recordedAt: now, idempotencyKey: args.idempotencyKey, ...via }));
  const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
  await ctx.db.patch(fundraiser._id, { teamOnlyCents: (fundraiser.teamOnlyCents ?? 0) + total, revision: fundraiser.revision + 1, updatedAt: now });
  await audit(ctx, actor, "fundraisers", fundraiser._id, "addTeamMoney", { teamOnlyCents: fundraiser.teamOnlyCents ?? 0 }, { teamOnlyCents: (fundraiser.teamOnlyCents ?? 0) + total, lines: lines.map(line => ({ label: line.label, amountCents: line.amountCents })), lineIds: ids }, given || effective.map(line => line.reason).join("; ").slice(0, 1000));
  return ids;
}

export const removeTeamAmount = mutation({
  args: { lineId: v.id("fundraiserTeamLines"), reason: v.string() }, returns: v.null(),
  handler: async (ctx, args) => { await removeTeamAmountFor(ctx, await authorized(ctx), args); return null; },
});

/** Removes one team money line as this actor. The line stays in history with who removed it and why. To correct a line, remove it and add it again. */
export async function removeTeamAmountFor(ctx: MutationCtx, actor: AppUser, args: { lineId: Id<"fundraiserTeamLines">; reason: string }): Promise<void> {
  await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
  requireTeamMoneyEditor(actor);
  const line = await ctx.db.get(args.lineId);
  if (!line) throw new ConvexError("This team money line isn't in the current season. Reload to see the latest.");
  const fundraiser = await currentFundraiser(ctx, line.fundraiserId);
  const reason = args.reason.trim();
  if (reason.length < 8 || reason.length > 1000) throw new ConvexError("Enter a reason of at least 8 characters.");
  if (line.removedAt !== undefined) throw new ConvexError("This line was already removed. Reload to see the latest.");
  const problem = teamMoneyStateProblem(fundraiser.state);
  if (problem) throw new ConvexError(problem);
  const now = Date.now(); const before = fundraiser.teamOnlyCents ?? 0;
  await ctx.db.patch(line._id, { removedAt: now, removedBy: actor._id, removeReason: reason });
  await ctx.db.patch(fundraiser._id, { teamOnlyCents: before - line.amountCents, revision: fundraiser.revision + 1, updatedAt: now });
  await audit(ctx, actor, "fundraisers", fundraiser._id, "removeTeamMoney", { teamOnlyCents: before, label: line.label, amountCents: line.amountCents }, { teamOnlyCents: before - line.amountCents, lineId: line._id }, reason);
}

export const students = query({
  args: { fundraiserId: v.id("fundraisers"), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(studentRow), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, args) => publicErrorResult(await fundraiserStudentsFor(ctx, await viewer(ctx), args.fundraiserId, args.paginationOpts)),
});

/** A page of active students with what is posted for them on one fundraiser, for this actor. */
export async function fundraiserStudentsFor(ctx: QueryCtx, actor: AppUser, fundraiserId: Id<"fundraisers">, paginationOpts: PaginationOptions) {
  {
    authorizedActor(actor); const fundraiser = await currentFundraiser(ctx, fundraiserId);
    if (!Number.isSafeInteger(paginationOpts.numItems) || paginationOpts.numItems < 1 || paginationOpts.numItems > 30) throw new ConvexError("Request at most 30 students per page.");
    const page = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", fundraiser.seasonId)).paginate({ ...paginationOpts, maximumRowsRead: 31 });
    if (page.page.length > 30) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const rows = [];
    for (const student of page.page) {
      if (!student.active) continue;
      const row = await ctx.db.query("fundraiserStudentTotals").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", fundraiser._id).eq("studentId", student._id)).unique();
      const account = await financialAccount(ctx, student._id);
      rows.push({ studentId: student._id, name: student.legalName || student.preferredName, grossCents: row?.grossCents ?? 0, teamCents: row?.teamCents ?? 0, travelCreditCents: row?.travelCreditCents ?? 0, rowRevision: row?.revision ?? 0, financialRevision: account?.state === "ready" && account.allocationSourceVersion === 1 ? account.revision : null, financialState: account?.state === "ready" && account.allocationSourceVersion === 1 ? "ready" as const : "updating" as const });
    }
    return { page: rows, isDone: page.isDone, continueCursor: page.continueCursor };
  }
}

export const preview = query({
  args: { fundraiserId: v.id("fundraisers"), expectedRevision: v.number(), rows: v.array(v.object({ studentId: v.id("students"), grossCents: v.number() })) },
  returns: v.object({ fundraiserRevision: v.number(), rows: v.array(previewRow) }),
  handler: async (ctx, args) => {
    const actor = await authorized(ctx);
    if (!fundraisingCapabilities(actor).canPost) throw new ConvexError("Only a Coach or a Travel Lead with Money editing access can do this.");
    const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (fundraiser.revision !== args.expectedRevision || ["posting", "failed", "held", "closed"].includes(fundraiser.state)) throw new ConvexError("This fundraiser changed or is still posting amounts. Reload, then review the amounts again.");
    if (!args.rows.length || args.rows.length > 20 || new Set(args.rows.map(r => r.studentId)).size !== args.rows.length) throw new ConvexError("Review up to 20 students at a time.");
    const rows = [];
    for (const input of args.rows) rows.push(await previewFundraiserRow(ctx, fundraiser, input));
    return publicErrorResult({ fundraiserRevision: fundraiser.revision, rows });
  },
});

/** What posting one student's gross total would do: the split, the change from what is posted now, and whether it can post. */
export async function previewFundraiserRow(ctx: QueryCtx, fundraiser: Doc<"fundraisers">, input: { studentId: Id<"students">; grossCents: number }) {
  const student = await ctx.db.get(input.studentId);
  if (!student?.active || student.seasonId !== fundraiser.seasonId) throw new ConvexError("Choose an active student in the current season.");
  const split = fundraisingSplit(input.grossCents, fundraiser.studentBps, fundraiser.teamBps);
  const previous = await ctx.db.query("fundraiserStudentTotals").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", fundraiser._id).eq("studentId", student._id)).unique();
  const account = await financialAccount(ctx, student._id);
  const available = account?.state === "ready" ? await availableOriginalFundraiserCredit(ctx, student._id, account.generation, fundraiser._id) : 0;
  const required = Math.max(0, (previous?.travelCreditCents ?? 0) - split.travelCreditCents);
  const state = account?.state !== "ready" || account?.allocationSourceVersion !== 1 ? "updating" as const : required > available ? "hold" as const : "ready" as const;
  return { studentId: student._id, ...split, grossDeltaCents: split.grossCents - (previous?.grossCents ?? 0), teamDeltaCents: split.teamCents - (previous?.teamCents ?? 0), travelDeltaCents: split.travelCreditCents - (previous?.travelCreditCents ?? 0), expectedRowRevision: previous?.revision ?? 0, expectedFinancialRevision: account?.state === "ready" && account.allocationSourceVersion === 1 ? account.revision : null, availableOriginalCents: available, requiredReductionCents: required, state, message: state === "updating" ? "This student's money records are still updating. Wait a moment, then review again." : state === "hold" ? "This student's Fundraising credit was already spent or moved, so it can't be lowered yet. Balances have not changed. A Coach needs to sort it out." : null };
}

export const post = mutation({
  args: { fundraiserId: v.id("fundraisers"), expectedRevision: v.number(), rows: v.array(command), reason: v.string(), idempotencyKey: v.string() }, returns: v.id("fundraiserPostingJobs"),
  handler: async (ctx, args) => {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    return await postFundraiserTotalsFor(ctx, await authorized(ctx), args);
  },
});

type PostCommand = { studentId: Id<"students">; grossCents: number; expectedRowRevision: number; expectedFinancialRevision: number };
/** Starts posting gross totals as this actor; the background posting job applies each row (fundraiserPosting.ts). */
export async function postFundraiserTotalsFor(ctx: MutationCtx, actor: AppUser, args: { fundraiserId: Id<"fundraisers">; expectedRevision: number; rows: PostCommand[]; reason: string; idempotencyKey: string }): Promise<Id<"fundraiserPostingJobs">> {
  {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    authorizedActor(actor);
    if (!fundraisingCapabilities(actor).canPost) throw new ConvexError("Only a Coach or a Travel Lead with Money editing access can do this.");
    const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (!args.rows.length || args.rows.length > 500 || new Set(args.rows.map(r => r.studentId)).size !== args.rows.length || args.reason.trim().length < 8 || args.reason.length > 1000 || args.idempotencyKey.length < 8 || args.idempotencyKey.length > 150) throw new ConvexError("Enter each student's amount once and a reason of at least eight characters.");
    for (const row of args.rows) {
      fundraisingSplit(row.grossCents, fundraiser.studentBps, fundraiser.teamBps);
      if (!Number.isSafeInteger(row.expectedRowRevision) || row.expectedRowRevision < 0 || !Number.isSafeInteger(row.expectedFinancialRevision) || row.expectedFinancialRevision < 0) throw new ConvexError("Review the amounts again before posting.");
    }
    const hash = await tokenHash(JSON.stringify([args.fundraiserId, args.expectedRevision, args.rows, args.reason.trim()]));
    const existing = await ctx.db.query("fundraiserPostingJobs").withIndex("by_originalActorId_and_idempotencyKey", q => q.eq("originalActorId", actor._id).eq("idempotencyKey", args.idempotencyKey)).unique();
    if (existing) { if (existing.operationHash !== hash) throw new ConvexError("This was already submitted with different details. Reload to see the latest, then try again."); return existing._id; }
    if (fundraiser.revision !== args.expectedRevision || ["posting", "failed", "held", "closed"].includes(fundraiser.state)) throw new ConvexError("This fundraiser changed or is still posting amounts. Reload, then review before posting.");
    for (const input of args.rows) {
      const student = await ctx.db.get(input.studentId);
      if (!student?.active || student.seasonId !== fundraiser.seasonId) throw new ConvexError("Choose only active students in the current season, then post again.");
    }
    const now = Date.now();
    const jobId = await ctx.db.insert("fundraiserPostingJobs", { requiredFinancialProjectionVersion: 4, ...assistantJobFields(ctx), fundraiserId: fundraiser._id, actorId: actor._id, originalActorId: actor._id, state: "running", cursor: null, processed: 0, committed: 0, held: 0, idempotencyKey: args.idempotencyKey, operationHash: hash, reason: args.reason.trim(), createdAt: now, updatedAt: now });
    for (const row of args.rows) await ctx.db.insert("fundraiserPostingRows", { jobId, ...row, state: "pending" });
    await ctx.db.patch(fundraiser._id, { state: "posting", revision: fundraiser.revision + 1, postingJobId: jobId, updatedAt: now });
    await audit(ctx, actor, "fundraisers", fundraiser._id, "startPosting", { revision: fundraiser.revision }, { jobId, rows: args.rows.length }, args.reason.trim());
    await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("fundraiserPosting:run"), { jobId });
    return jobId;
  }
}

export const updatePolicy = mutation({
  args: { fundraiserId: v.id("fundraisers"), expectedRevision: v.number(), teamBps: v.number(), studentBps: v.number(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    const actor = await authorized(ctx); const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (!fundraisingCapabilities(actor).canChangePolicy) throw new ConvexError("Only a Coach can change the fundraiser split.");
    if (fundraiser.state !== "draft" || fundraiser.revision !== args.expectedRevision || fundraiser.postingJobId) throw new ConvexError("This split was already used to post amounts, so it can't change. Reload to see the latest.");
    if (args.reason.trim().length < 8 || args.reason.length > 1000) throw new ConvexError("Provide a reason of at least eight characters.");
    fundraisingSplit(0, args.studentBps, args.teamBps);
    await ctx.db.patch(fundraiser._id, { teamBps: args.teamBps, studentBps: args.studentBps, revision: fundraiser.revision + 1, updatedAt: Date.now() });
    await audit(ctx, actor, "fundraisers", fundraiser._id, "updateSplit", { teamBps: fundraiser.teamBps, studentBps: fundraiser.studentBps }, { teamBps: args.teamBps, studentBps: args.studentBps }, args.reason.trim());
    return null;
  },
});

// Held rows of the fundraiser's posting job, each with how much more than the student's current
// recorded total the held amount would have been. A job has at most 500 rows, so this stays bounded.
async function notCreditedRows(ctx: QueryCtx | MutationCtx, fundraiser: { _id: Id<"fundraisers">; postingJobId?: Id<"fundraiserPostingJobs"> }) {
  if (!fundraiser.postingJobId) return [];
  const jobId = fundraiser.postingJobId;
  const rows = await ctx.db.query("fundraiserPostingRows").withIndex("by_jobId", q => q.eq("jobId", jobId)).take(501);
  if (rows.length > 500) throw new ConvexError("This list is too long to show here. Contact the person who set up Venom Status for your team.");
  const held = [];
  for (const row of rows.filter(r => r.state === "held")) {
    const current = await ctx.db.query("fundraiserStudentTotals").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", fundraiser._id).eq("studentId", row.studentId)).unique();
    const currentCents = current?.grossCents ?? 0;
    held.push({ row, currentCents, notCreditedCents: Math.max(0, row.grossCents - currentCents) });
  }
  return held;
}
const sumNotCredited = (held: { notCreditedCents: number }[]) => held.reduce((sum, item) => sum + item.notCreditedCents, 0);

export const heldStudents = query({
  args: { fundraiserId: v.id("fundraisers"), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(v.object({ studentId: v.id("students"), name: v.string(), grossCents: v.number(), currentCents: v.number(), notCreditedCents: v.number(), message: v.string() })), isDone: v.boolean(), continueCursor: v.string(), totalStudents: v.number(), totalCents: v.number() }),
  handler: async (ctx, args) => {
    const actor = await authorized(ctx); const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (!fundraisingCapabilities(actor).canChangePolicy) throw new ConvexError("Only a Coach can see the students who were not credited.");
    if (fundraiser.state !== "held") throw new ConvexError("No students are waiting on this fundraiser. Reload to see the latest.");
    const size = args.paginationOpts.numItems;
    if (!Number.isSafeInteger(size) || size < 1 || size > 30) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const held = await notCreditedRows(ctx, fundraiser);
    const start = args.paginationOpts.cursor === null ? 0 : Number(args.paginationOpts.cursor);
    if (!Number.isSafeInteger(start) || start < 0) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const named = [];
    for (const { row, currentCents, notCreditedCents } of held.slice(start, start + size)) {
      const student = await ctx.db.get(row.studentId);
      named.push({ studentId: row.studentId, name: student?.legalName || student?.preferredName || "Unavailable student", grossCents: row.grossCents, currentCents, notCreditedCents, message: row.message ?? "This student's amount was not posted." });
    }
    const end = start + named.length;
    return publicErrorResult({ page: named, isDone: end >= held.length, continueCursor: String(end), totalStudents: held.length, totalCents: sumNotCredited(held) });
  },
});

export const close = mutation({
  args: { fundraiserId: v.id("fundraisers"), expectedRevision: v.number(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireSeasonFinanceReady(ctx, (await activeSeason(ctx))._id);
    const actor = await authorized(ctx); const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (!fundraisingCapabilities(actor).canChangePolicy) throw new ConvexError("Only a Coach can close a fundraiser.");
    if (fundraiser.state === "failed") throw new ConvexError("Posting stopped for this fundraiser. Try posting again before closing it.");
    if (fundraiser.revision !== args.expectedRevision || ["posting", "closed"].includes(fundraiser.state)) throw new ConvexError("This fundraiser changed or is still posting amounts. Reload and let posting finish, then close it.");
    if (args.reason.trim().length < 8 || args.reason.length > 1000) throw new ConvexError("Provide a reason of at least 8 characters.");
    // Held amounts stay on record as not credited; nothing is posted, deleted or moved.
    const notCredited = fundraiser.state === "held" ? await notCreditedRows(ctx, fundraiser) : [];
    await ctx.db.patch(fundraiser._id, { state: "closed", revision: fundraiser.revision + 1, updatedAt: Date.now() });
    await audit(ctx, actor, "fundraisers", fundraiser._id, "close", { state: fundraiser.state }, { state: "closed", ...(fundraiser.state === "held" ? { notCreditedStudents: notCredited.length, notCreditedCents: sumNotCredited(notCredited) } : {}) }, args.reason.trim());
    return null;
  },
});

export const history = query({
  args: { fundraiserId: v.id("fundraisers"), studentId: v.id("students"), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(schema.doc("fundraiserAmountRevisions").extend({ recordState: v.union(v.literal("committed"), v.literal("processing"), v.literal("failed"), v.literal("held")) })), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, args) => {
    await authorized(ctx); const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    const student = await ctx.db.get(args.studentId);
    if (!student || student.seasonId !== fundraiser.seasonId) throw new ConvexError("This student isn't in the current season. Reload and choose a current student.");
    if (!Number.isSafeInteger(args.paginationOpts.numItems) || args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 30) throw new ConvexError("Request at most 30 history rows per page.");
    const page = await ctx.db.query("fundraiserAmountRevisions").withIndex("by_fundraiserId_and_studentId", q => q.eq("fundraiserId", fundraiser._id).eq("studentId", student._id)).order("desc").paginate({ ...args.paginationOpts, maximumRowsRead: 31 });
    if (page.page.length > 30) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const records = [];
    for (const revision of page.page) {
      const row = await ctx.db.get(revision.rowId); const job = await ctx.db.get(revision.jobId);
      const recordState = row?.state === "committed" && row.revisionId === revision._id ? "committed" as const : job?.state === "failed" ? "failed" as const : row?.state === "held" ? "held" as const : "processing" as const;
      records.push({ ...revision, recordState });
    }
    return publicErrorResult({ page: records, isDone: page.isDone, continueCursor: page.continueCursor });
  },
});

export const jobs = query({
  args: { fundraiserId: v.id("fundraisers"), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(schema.doc("fundraiserPostingJobs").omit("assistantKeyId", "assistantKeyName", "assistantApproval").extend({ actorName: v.string(), ...assistantStampFields })), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, args) => {
    await authorized(ctx); const fundraiser = await currentFundraiser(ctx, args.fundraiserId);
    if (!Number.isSafeInteger(args.paginationOpts.numItems) || args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 30) throw new ConvexError("Request at most 30 posting jobs per page.");
    const page = await ctx.db.query("fundraiserPostingJobs").withIndex("by_fundraiserId", q => q.eq("fundraiserId", fundraiser._id)).order("desc").paginate({ ...args.paginationOpts, maximumRowsRead: 31 });
    if (page.page.length > 30) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const named = [];
    for (const job of page.page) { const actor = await ctx.db.get(job.actorId); named.push({ ...withoutAssistantKeyId(job), actorName: actor?.name ?? "Unavailable operator", ...assistantStamp(job) }); }
    return publicErrorResult({ page: named, isDone: page.isDone, continueCursor: page.continueCursor });
  },
});
