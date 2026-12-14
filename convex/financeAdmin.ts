import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import { activeSeason, viewer, isCoachOrTravelLead } from "./lib/access";
import { feeMaintenanceProjection, feeMaintenanceValidator } from "./lib/seasonFinance";
import { financeRow } from "./lib/financeRow";
import { paymentEditDetail } from "./lib/financeChanges";
import { assistantStamp, assistantStampFields, assistantStampFromAudit, NO_ASSISTANT_STAMP, type AssistantStamp } from "./lib/assistantHistory";
import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";

const nullable = v.union(v.number(), v.null());
const row = v.object({ studentId: v.id("students"), name: v.string(), active: v.boolean(), state: v.union(v.literal("ready"), v.literal("updating"), v.literal("failed"), v.literal("uninitialized")), chargedCents: nullable, personalAppliedCents: nullable, fundraisingAppliedCents: nullable, dueCents: nullable, fundraisingAvailableCents: nullable, personalAvailableCents: nullable, generation: nullable, financialRevision: nullable, updatedAt: nullable, canRecord: v.boolean(), canView: v.boolean(), canRebuild: v.boolean() });

export const students = query({
  args: { paginationOpts: paginationOptsValidator, active: v.optional(v.boolean()) }, returns: paginationResultValidator(row).extend({ seasonId: v.id("seasons"), maintenance: feeMaintenanceValidator }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); const readable = isCoachOrTravelLead(actor);
    if (!readable) throw new ConvexError("Only a Coach or Travel Lead can see team money.");
    const season = await activeSeason(ctx); const maintenance = await feeMaintenanceProjection(ctx, season._id); const opts = boundedFinancePage(args.paginationOpts);
    const result = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", args.active ?? true)).paginate(opts);
    if (result.page.length > 20) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const page = await Promise.all(result.page.map(async student => {
      const { account, ...projection } = await financeRow(ctx, student._id);
      const writable = !maintenance || maintenance.state === "ready";
      return { studentId: student._id, name: student.legalName || student.preferredName, active: student.active, ...projection, canRecord: projection.state === "ready" && writable && student.active && (actor.role === "coach" || actor.financialEdit), canView: student.active, canRebuild: actor.role === "coach" && (!maintenance || ["ready", "failed"].includes(maintenance.state)) && (!account || ["ready", "failed", "uninitialized"].includes(account.state) && !account.operationJobId && !account.allocationJobId && !account.fundraiserJobId) };
    }));
    return { ...result, page, seasonId: season._id, maintenance };
  },
});

const change = v.object({ feeDefinitionId: v.union(v.id("feeDefinitions"), v.null()), feeLabel: v.union(v.string(), v.null()), changeId: v.id("financeChangeEvents"), studentId: v.union(v.id("students"), v.null()), studentName: v.union(v.string(), v.null()), actorName: v.string(), occurredAt: v.number(), kind: v.string(), state: v.union(v.literal("committed"), v.literal("progress")), meaning: v.union(v.literal("receipt"), v.literal("obligation"), v.literal("applied"), v.literal("personalAvailable"), v.literal("fundraisingAvailable"), v.literal("grossRaised"), v.literal("priority")), beforeCents: nullable, afterCents: nullable, deltaCents: nullable, reason: v.string(), sourceKind: v.union(v.literal("payment"), v.literal("fundraiser"), v.null()), sourceType: v.string(), sourceId: v.string(), historical: v.boolean(), detail: v.optional(v.union(v.string(), v.null())), ...assistantStampFields });

/**
 * Whether an assistant connection made this change, from wherever its source recorded it: a fee correction or fundraiser posting
 * carries it on its background job; a payment or a new fee on the audit row written with it. Money that moved as a follow-on
 * (paying open fees first, releasing money) and changes nobody could make through an assistant say nothing extra.
 */
async function financeChangeStamp(ctx: QueryCtx, item: Doc<"financeChangeEvents">): Promise<AssistantStamp> {
  const postingStamp = async (revisionId: Doc<"fundraiserAmountRevisions">["_id"] | undefined) => {
    const revision = revisionId ? await ctx.db.get(revisionId) : null;
    return assistantStamp(revision ? await ctx.db.get(revision.jobId) : null);
  };
  if (item.sourceType === "chargeRevision") {
    const revisionId = ctx.db.normalizeId("chargeRevisions", item.sourceId);
    const revision = revisionId ? await ctx.db.get(revisionId) : null;
    return assistantStamp(revision?.jobId ? await ctx.db.get(revision.jobId) : null);
  }
  if (item.sourceType === "fundraiserRevision") return postingStamp(ctx.db.normalizeId("fundraiserAmountRevisions", item.sourceId) ?? undefined);
  if (item.sourceType !== "ledger") return NO_ASSISTANT_STAMP;
  const entryId = ctx.db.normalizeId("ledgerEntries", item.sourceId);
  const entry = entryId ? await ctx.db.get(entryId) : null;
  if (!entry) return NO_ASSISTANT_STAMP;
  if (entry.kind === "payment") return assistantStampFromAudit(ctx, "ledgerEntries", entry._id, { actions: ["recordPayment"], at: entry.recordedAt });
  if (entry.kind === "charge" && entry.chargeId) return assistantStampFromAudit(ctx, "charges", entry.chargeId, { actions: ["create"], at: entry.recordedAt });
  if (entry.kind === "fundraiser") return postingStamp(entry.fundraiserRevisionId);
  return NO_ASSISTANT_STAMP;
}

export const recentChanges = query({
  args: { paginationOpts: paginationOptsValidator }, returns: paginationResultValidator(change).extend({ seasonId: v.id("seasons"), coverage: v.object({ state: v.union(v.literal("updating"), v.literal("ready"), v.literal("failed")), startedAt: nullable, completedAt: nullable }) }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); if (!isCoachOrTravelLead(actor)) throw new ConvexError("Only a Coach or Travel Lead can see team money.");
    const season = await activeSeason(ctx); const result = await ctx.db.query("financeChangeEvents").withIndex("by_seasonId_and_occurredAt", q => q.eq("seasonId", season._id)).order("desc").paginate(boundedFinancePage(args.paginationOpts));
    if (result.page.length > 20) throw new ConvexError("This list couldn't load. Reload the page to try again.");
    const coverage = await ctx.db.query("financeChangeBackfills").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).unique();
    const page = await Promise.all(result.page.map(async item => {
      const [student, actor, fee] = await Promise.all([item.studentId ? ctx.db.get(item.studentId) : null, ctx.db.get(item.actorId), item.feeDefinitionId ? ctx.db.get(item.feeDefinitionId) : null]);
      let detail: string | null = null;
      const editId = item.kind === "paymentEdit" && item.sourceKey.startsWith("paymentEdit:") ? ctx.db.normalizeId("paymentEdits", item.sourceKey.slice("paymentEdit:".length)) : null;
      const edit = editId ? await ctx.db.get(editId) : null;
      if (edit) {
        const moved = edit.before.studentId !== edit.after.studentId ? await ctx.db.get(edit.after.studentId) : null;
        detail = paymentEditDetail(edit.before, edit.after, () => moved?.legalName || moved?.preferredName || "another student");
      }
      return { detail, feeDefinitionId: item.feeDefinitionId ?? null, feeLabel: item.feeDefinitionId ? fee?.label ?? "Fee definition unavailable" : null, changeId: item._id, studentId: item.studentId ?? null, studentName: student?.legalName || student?.preferredName || (item.studentId ? "Archived student" : null), actorName: actor?.name ?? "Archived account", occurredAt: item.occurredAt, kind: item.kind, state: item.state, meaning: item.meaning, beforeCents: item.beforeCents, afterCents: item.afterCents, deltaCents: item.deltaCents, reason: item.reason, sourceKind: item.sourceKind ?? null, sourceType: item.sourceType, sourceId: item.sourceId, historical: item.historical, ...await financeChangeStamp(ctx, item) };
    }));
    return { ...result, page, seasonId: season._id, coverage: { state: coverage?.state === "complete" ? "ready" as const : coverage?.state === "failed" ? "failed" as const : "updating" as const, startedAt: coverage?.startedAt ?? null, completedAt: coverage?.completedAt ?? null } };
  },
});

type Options = { numItems: number; cursor: string | null; maximumRowsRead?: number };
export function boundedFinancePage<T extends Options>(opts: T): T {
  if (!Number.isSafeInteger(opts.numItems) || opts.numItems < 1 || opts.numItems > 20 || opts.maximumRowsRead !== undefined && (!Number.isSafeInteger(opts.maximumRowsRead) || opts.maximumRowsRead < 1)) throw new ConvexError("This list couldn't load. Reload the page to try again.");
  return { ...opts, maximumRowsRead: Math.min(opts.maximumRowsRead ?? 21, 21) };
}

export const status = query({
  args: {}, returns: v.object({ seasonId: v.id("seasons"), maintenance: feeMaintenanceValidator, coverage: v.object({ state: v.union(v.literal("updating"), v.literal("ready"), v.literal("failed")), startedAt: nullable, completedAt: nullable }), canPrepareHistory: v.boolean(), canEdit: v.boolean() }),
  handler: async ctx => {
    const actor = await viewer(ctx); if (!isCoachOrTravelLead(actor)) throw new ConvexError("Only a Coach or Travel Lead can see team money.");
    const season = await activeSeason(ctx);
    const coverage = await ctx.db.query("financeChangeBackfills").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).unique();
    return { seasonId: season._id, maintenance: await feeMaintenanceProjection(ctx, season._id), coverage: { state: coverage?.state === "complete" ? "ready" as const : coverage?.state === "failed" ? "failed" as const : "updating" as const, startedAt: coverage?.startedAt ?? null, completedAt: coverage?.completedAt ?? null }, canPrepareHistory: actor.role === "coach" && coverage?.state !== "running" && coverage?.state !== "complete", canEdit: actor.role === "coach" || (actor.role === "mentor" && actor.travelLead && actor.financialEdit) };
  },
});
