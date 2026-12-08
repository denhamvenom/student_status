import { v } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import type { AssistantApprovalKind } from "../../shared/assistant-keys";
import { assistantApprovalValidator } from "./assistantKeyValidators";

/**
 * The one backend projection of "this change was made through an assistant connection" for history screens.
 * It carries only the connection's name as it was when the change was made and how the change was approved,
 * never the key id. Every history query that names who made a change spreads `assistantStampFields` into its
 * return validator and fills it with one of the helpers below. The wording lives in src/lib/assistant-history.ts.
 */
export type AssistantStamp = { assistantKeyName: string | null; assistantApproval: AssistantApprovalKind | null };

export const assistantStampFields = {
  assistantKeyName: v.union(v.string(), v.null()),
  assistantApproval: v.union(assistantApprovalValidator, v.null()),
};

export const NO_ASSISTANT_STAMP: AssistantStamp = { assistantKeyName: null, assistantApproval: null };

type Stored = { assistantKeyName?: string | null; assistantApproval?: string | null };
const APPROVALS: readonly string[] = ["coach", "assistant", "auto"];

/** The stamp stored on a row (an audit row or a background job). A row with no connection name, or an unknown approval value, says nothing extra. */
export function assistantStamp(row: Stored | null | undefined): AssistantStamp {
  const name = row?.assistantKeyName?.trim();
  if (!name) return NO_ASSISTANT_STAMP;
  const approval = row?.assistantApproval;
  return { assistantKeyName: name, assistantApproval: approval && APPROVALS.includes(approval) ? approval as AssistantApprovalKind : null };
}

/**
 * The stamp of the audit row for one record. `actions` limits which audit actions count; `at` picks the row written closest to that
 * moment (a change and its audit row are written by the same function run, so they share a time). A matching human row means no stamp.
 */
export async function assistantStampFromAudit(ctx: Pick<QueryCtx, "db">, entity: string, entityId: string, options: AuditPick = {}): Promise<AssistantStamp> {
  return (await auditStamps(ctx, entity, entityId))(options);
}

type AuditPick = { actions?: readonly string[]; at?: number };

/** Reads one record's audit rows once and returns a picker, for screens that list many changes to the same record. */
export async function auditStamps(ctx: Pick<QueryCtx, "db">, entity: string, entityId: string): Promise<(options?: AuditPick) => AssistantStamp> {
  const rows = await ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", entity).eq("entityId", entityId)).take(200);
  return (options = {}) => {
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (options.actions && !options.actions.includes(row.action)) continue;
      if (!best || (options.at !== undefined && Math.abs(row.at - options.at) < Math.abs(best.at - options.at))) best = row;
    }
    return assistantStamp(best);
  };
}

/** A job row (fee correction, fundraiser posting, Edit students) already carries the stamp its worker copies onto its own audit rows: use `assistantStamp(job)`. For a client, the stamp fields stay and the key id never leaves the server. */
export function withoutAssistantKeyId<T extends { assistantKeyId?: unknown }>(job: T): Omit<T, "assistantKeyId"> {
  const { assistantKeyId: _keyId, ...rest } = job;
  return rest;
}
