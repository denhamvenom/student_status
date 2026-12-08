import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import {
  ASSISTANT_OPERATION_NAMES, ASSISTANT_OPERATIONS, ASSISTANT_TOKEN_PREFIX, isSensitiveOperation, levelAllows, operationNeedsApproval,
  type AssistantErrorBody, type AssistantErrorCode, type AssistantOperationInfo, type AssistantWhoami,
} from "../../shared/assistant-keys";
import { tokenHash } from "./invitationIdentity";
import { ASSISTANT_KEYS_OFF, assistantError, assistantKeysEnabled } from "./assistantOpKit";
import { withLocalTimes } from "./assistantTimes";
import { assistantRefs, type AuthorizedKey, type RequestStatusResult, type RunWriteResult } from "./assistantRefs";

/**
 * The one path every assistant call takes, for the REST API (convex/assistantHttp.ts) and the MCP endpoint
 * (convex/assistantMcp.ts). Scopes, approval, pause, alerts, rate limits, audit and the server switch are all enforced
 * by the internal functions in convex/assistantKeys.ts; this file only orders the calls and shapes errors.
 */

export const ASSISTANT_ERROR_STATUS: Record<AssistantErrorCode, number> = { bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, rejected: 422, rate_limited: 429, server_error: 500, disabled: 503, paused: 403 };
export const ASSISTANT_KEY_PATTERN = new RegExp(`^${ASSISTANT_TOKEN_PREFIX}[0-9a-f]{64}$`);
export const ASSISTANT_OFF_NEXT_STEP = "Ask the person who set up Venom Status to turn assistant keys on. Nothing was changed.";

/** The server switch, checked before any key or token is read. */
export function requireAssistantSwitch() {
  if (!assistantKeysEnabled()) throw assistantError("disabled", ASSISTANT_KEYS_OFF, ASSISTANT_OFF_NEXT_STEP);
}

/** The Bearer value from the Authorization header, or "". */
export function bearerToken(request: Request) {
  const header = request.headers.get("Authorization") ?? "";
  return /^Bearer /i.test(header) ? header.slice("Bearer ".length).trim() : "";
}

/** Authorizes a `vsk_` assistant key. Only the token's SHA-256 is looked up. */
export async function authorizeAssistantKey(ctx: ActionCtx, token: string): Promise<AuthorizedKey> {
  requireAssistantSwitch();
  if (!ASSISTANT_KEY_PATTERN.test(token)) {
    throw assistantError("unauthorized", "This request has no valid assistant key.", "Send the header Authorization: Bearer <your assistant key>. A Coach can create a key in Venom Status.");
  }
  return await ctx.runMutation(assistantRefs.authorizeRequest, { tokenHash: await tokenHash(token) });
}

export type AssistantErrorInfo = { status: number; body: AssistantErrorBody };

/** Turns an error from the app into the JSON error shape. App refusals keep their own plain-language message. */
export function assistantErrorInfo(error: unknown): AssistantErrorInfo {
  const make = (code: AssistantErrorCode, message: string, nextStep: string, retryAfterMs?: number): AssistantErrorInfo => ({
    status: ASSISTANT_ERROR_STATUS[code], body: { error: { code, message, nextStep, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) } },
  });
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (data && typeof data === "object" && "code" in data && typeof data.code === "string" && data.code in ASSISTANT_ERROR_STATUS) {
      const detail = data as { code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number };
      return make(detail.code, detail.message, detail.nextStep, detail.retryAfterMs);
    }
    if (typeof data === "string") {
      if (/changed since/i.test(data)) return make("conflict", data, "Read the record again to get its latest state, then try again.");
      return make("rejected", data, "Nothing was changed. Fix what the message describes, or ask the Coach to do it in Venom Status.");
    }
  }
  console.error("Assistant request failed", error instanceof Error ? error.name : typeof error);
  return make("server_error", "Venom Status couldn't finish this request.", "Try again in a minute. If it keeps happening, tell the Coach.");
}

/**
 * Counts a call refused after the key was accepted (401, 403 or 422) for the repeated-refusals alert. Counting never
 * changes the answer the caller gets.
 */
export async function noteRefusal(ctx: ActionCtx, keyId: Id<"assistantKeys"> | null, status: number) {
  if (!keyId || (status !== 401 && status !== 403 && status !== 422)) return;
  try { await ctx.runMutation(assistantRefs.recordRefusal, { keyId }); } catch { /* the count is best effort */ }
}

export function assistantWhoami(key: AuthorizedKey): AssistantWhoami {
  return { keyName: key.keyName, keyPrefix: key.keyPrefix, coachName: key.coachName, scopes: key.scopes, confirmationMode: key.confirmationMode, createdAt: key.createdAt, expiresAt: key.expiresAt, lastUsedAt: key.lastUsedAt, deployment: env.CONVEX_CLOUD_URL ?? "" };
}

/** Only the operations this key's scopes allow, each with its approval hint. */
export function assistantOperationsFor(key: AuthorizedKey): AssistantOperationInfo[] {
  return ASSISTANT_OPERATION_NAMES.flatMap(name => {
    const op = ASSISTANT_OPERATIONS[name];
    if (op.category !== "requests" && !levelAllows(key.scopes[op.category], op.access)) return [];
    return [{ name, category: op.category, access: op.access, label: op.label, description: op.description, args: op.args, sensitive: isSensitiveOperation(name), approval: op.access === "write" ? (operationNeedsApproval(key.confirmationMode, name) ? "required" as const : "notRequired" as const) : null }];
  });
}

/**
 * What the caller asked for. "any" is the REST API (reads, or writes with dryRun); the MCP tools each allow one kind:
 * "read" (look_up), "preview" (preview_change, a dry run) and "change" (make_change).
 */
export type AssistantRunMode = "any" | "read" | "preview" | "change";
export type AssistantRunResult = { status: "done"; operation: string; result: unknown } | RunWriteResult;

/** Runs one operation. Throws the app's ConvexError on refusal; use assistantErrorInfo and noteRefusal on it. */
export async function runAssistantOperation(ctx: ActionCtx, key: AuthorizedKey, input: { operation: string; args: unknown; dryRun: boolean; mode: AssistantRunMode }): Promise<AssistantRunResult> {
  const { operation, dryRun, mode } = input;
  const args = input.args ?? {};
  const op = Object.prototype.hasOwnProperty.call(ASSISTANT_OPERATIONS, operation) ? ASSISTANT_OPERATIONS[operation as keyof typeof ASSISTANT_OPERATIONS] : null;
  if (op?.access === "read") {
    if (mode === "preview" || mode === "change") throw assistantError("bad_request", `"${operation}" only reads data, so there is nothing to preview or change.`, "Use look_up for it.");
    if (dryRun) throw assistantError("bad_request", `"${operation}" only reads data, so it has no preview.`, "Send it without dryRun.");
    const read = await ctx.runQuery(assistantRefs.runRead, { keyId: key.keyId, operation, args, now: Date.now() });
    // Recorded only after the scope and argument checks passed and data came back.
    await ctx.runMutation(assistantRefs.recordRead, { keyId: key.keyId, operation, auditArgs: read.auditArgs });
    return { status: "done", operation, result: withLocalTimes(read.result) };
  }
  if (mode === "read") {
    // Unknown names are refused by runRead with the same plain-language 404 as the REST API.
    if (!op) await ctx.runQuery(assistantRefs.runRead, { keyId: key.keyId, operation, args, now: Date.now() });
    throw assistantError("bad_request", `"${operation}" changes data, so look_up can't run it.`, "Use preview_change to see what it would do, then make_change to ask for it.");
  }
  // Unknown names go here too, and are refused there with a plain-language 404. Known changes are counted first, in their
  // own step, so a request that is then refused still counts toward the key's hourly limit.
  if (op) await ctx.runMutation(assistantRefs.chargeWrite, { keyId: key.keyId, operation, args, dryRun });
  return withLocalTimes(await ctx.runMutation(assistantRefs.runWrite, { keyId: key.keyId, operation, args, dryRun }));
}

/** A request's status; only the key that made it can see it. */
export async function assistantRequestStatus(ctx: ActionCtx, key: AuthorizedKey, requestId: string): Promise<RequestStatusResult> {
  return withLocalTimes(await ctx.runQuery(assistantRefs.requestStatus, { keyId: key.keyId, requestId, now: Date.now() }));
}
