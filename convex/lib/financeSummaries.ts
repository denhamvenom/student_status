import { updateFinanceAggregate } from "./reportAggregates";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { cents, ensureFinancialAccount, financialAccount, verifyAppliedSources } from "./financialSources";

export const FINANCE_SUMMARY_VERSION = 4 as const;
export type FinanceSnapshot = { entries: Doc<"ledgerEntries">[]; charges: Doc<"charges">[] };

/** Committed projection totals are constant-time, independent of lifetime ledger length. */
export async function calculateStudentFinance(ctx: MutationCtx | QueryCtx, studentId: Id<"students">, _snapshot?: FinanceSnapshot) {
  void _snapshot;
  const account = await financialAccount(ctx, studentId);
  if (!account || account.state === "rebuilding" || account.state === "uninitialized" || account.state === "failed" && !account.allocationJobId && !account.operationJobId && !account.fundraiserJobId) throw new Error("Financial records require preparation before totals are available.");
  if (account.allocationSourceVersion === 1) verifyAppliedSources(account);
  const projection = {
    studentId, seasonId: account.seasonId, chargedCents: account.chargedCents, paidCents: account.paidCents,
    dueCents: cents(account.chargedCents - account.paidCents), personalAvailableCents: account.personalAvailableCents,
    fundraisingAvailableCents: account.fundraisingAvailableCents,
    travelBalanceCents: cents(account.personalAvailableCents + account.fundraisingAvailableCents),
    travelShareCents: account.travelShareCents, transferredInCents: account.transferredInCents,
    knownRaisedCents: account.knownRaisedCents, raisedComplete: account.unknownGrossSourceCount === 0,
    personalAppliedCents: account.allocationSourceVersion === 1 ? account.personalAppliedCents : undefined,
    fundraisingAppliedCents: account.allocationSourceVersion === 1 ? account.fundraisingAppliedCents : undefined,
    financialGeneration: account.generation, financialRevision: account.revision,
    updatedAt: account.lastFinancialChangeAt ?? account.lastLedgerAt, version: account.allocationSourceVersion === 1 ? FINANCE_SUMMARY_VERSION : 3 as const,
  };
  for (const value of [projection.chargedCents, projection.paidCents, projection.personalAvailableCents, projection.fundraisingAvailableCents, projection.travelShareCents, projection.transferredInCents, projection.knownRaisedCents]) cents(value);
  return projection;
}

/** True when every field the projection writes already holds the same value, so the patch and aggregate update can be skipped. */
function sameStoredFields(previous: Doc<"studentFinanceSummaries">, projection: Awaited<ReturnType<typeof calculateStudentFinance>>) {
  const stored: Record<string, unknown> = previous;
  return Object.entries(projection).every(([key, value]) => stored[key] === value);
}

/** `rewriteAggregates` (the Coach report rebuild only) rewrites all finance aggregate entries even when the summary is unchanged, repairing a missing or wrong one. */
export async function refreshStudentFinance(ctx: MutationCtx, studentId: Id<"students">, snapshot?: FinanceSnapshot, options: { rewriteAggregates?: boolean } = {}) {
  if (!await financialAccount(ctx, studentId)) await ensureFinancialAccount(ctx, studentId);
  const projection = await calculateStudentFinance(ctx, studentId, snapshot);
  const previous = await ctx.db.query("studentFinanceSummaries").withIndex("by_studentId", q => q.eq("studentId", studentId)).unique();
  const unchanged = previous !== null && sameStoredFields(previous, projection);
  if (unchanged && !options.rewriteAggregates) return projection;
  if (previous && !unchanged) await ctx.db.patch(previous._id, projection);
  else if (!previous) await ctx.db.insert("studentFinanceSummaries", projection);
  await updateFinanceAggregate(ctx, previous, projection, { rewriteAll: options.rewriteAggregates });
  return projection;
}
