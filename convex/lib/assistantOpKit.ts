import { ConvexError } from "convex/values";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AssistantErrorCode, AssistantPreview, AssistantScopes } from "../../shared/assistant-keys";
import type { AppUser } from "./access";

/**
 * Shared pieces for assistant operations (convex/lib/assistantOperations.ts and the assistant*Ops.ts groups it combines).
 * Text here is shown to a Coach on the approval card, so it uses the app's own words.
 */

/** An error the HTTP layer turns into `{ error: { code, message, nextStep } }`. */
export function assistantError(code: AssistantErrorCode, message: string, nextStep: string, retryAfterMs?: number): ConvexError<{ code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number }> {
  return new ConvexError({ code, message, nextStep, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
}

export type Args = Record<string, unknown>;
export type ReadContext = { ctx: QueryCtx; actor: AppUser; args: Args; scopes: AssistantScopes; now: number };
export type ReadOperation = { run: (input: ReadContext) => Promise<unknown> };

/**
 * A change an assistant key may ask for. To add one:
 *   1. Describe it in ASSISTANT_OPERATIONS (shared/assistant-keys.ts): category, "write", label, args.
 *   2. Give it a registry entry. `run` calls the same exported helper the app's own mutation calls, with the key's
 *      Coach as the actor (export a `somethingFor(ctx, actor, args)` from the module), so the app's permission checks
 *      and business rules apply unchanged. Never re-implement them here.
 *   3. `preview` builds, from the current records, the one sentence the Coach approves and one line per affected item.
 *      Read names, amounts and current values from the database; quote assistant-sent text only as content (a message).
 *   4. `fingerprint` captures every record the change depends on that the preview doesn't show (revisions, statuses).
 * At approval both are rebuilt; if either differs from what the Coach saw, nothing runs and the Coach is told why.
 * Before a request is stored (or previewed), `run` is also tried once and rolled back, so a change the app would refuse
 * is refused to the assistant right away with the app's own message (see trialWrite in convex/assistantKeys.ts).
 */
export type WriteOperation = {
  preview: (ctx: QueryCtx, actor: AppUser, args: Args) => Promise<AssistantPreview>;
  fingerprint: (ctx: QueryCtx, args: Args) => Promise<string>;
  run: (ctx: MutationCtx, actor: AppUser, args: Args) => Promise<unknown>;
};

export function pageOptions(args: Args, max = 50): PaginationOptions {
  const limit = typeof args.limit === "number" ? Math.min(args.limit, max) : 25;
  return { numItems: limit, cursor: typeof args.cursor === "string" ? args.cursor : null };
}
export function page<T, U>(result: Pick<PaginationResult<T>, "page" | "isDone" | "continueCursor">, map: (item: T) => U) {
  return { items: result.page.map(map), nextCursor: result.isDone ? null : result.continueCursor };
}

/** The name the app shows a Coach for a student (the roster's own rule). */
export function nameOf(student: Doc<"students"> | null) {
  return student ? student.legalName || student.preferredName || "Unnamed student" : "A student who is no longer on the roster";
}
export async function studentName(ctx: QueryCtx, studentId: Id<"students">) {
  return nameOf(await ctx.db.get(studentId));
}

export const when = (time: number) => new Date(time).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });
export const day = (time: number) => new Date(time).toLocaleDateString("en-US", { timeZone: "America/Chicago", dateStyle: "medium" });
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** Money as the app shows it: $1,234.56. */
export const dollars = (cents: number) => `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Basis points as a percent: 6000 → 60%, 3333 → 33.33%. */
export const percent = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

/** The app's retry key for a change an assistant made: kept apart from keys the app's own forms make. */
export const appRequestKey = (args: Args) => `assistant:${String(args.requestKey)}`;
