import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { env, httpAction, type ActionCtx } from "./_generated/server";
import {
  ASSISTANT_API_PREFIX, ASSISTANT_OPERATION_NAMES, ASSISTANT_OPERATIONS, ASSISTANT_TOKEN_PREFIX, isSensitiveOperation, levelAllows, operationNeedsApproval,
  type AssistantErrorBody, type AssistantErrorCode, type AssistantOperationInfo, type AssistantWhoami,
} from "../shared/assistant-keys";
import { tokenHash } from "./lib/invitationIdentity";
import { ASSISTANT_KEYS_OFF, assistantKeysEnabled } from "./lib/assistantOpKit";
import { assistantRefs } from "./lib/assistantRefs";

/** The HTTP contract is documented at the top of shared/assistant-keys.ts. */

const STATUS: Record<AssistantErrorCode, number> = { bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, rejected: 422, rate_limited: 429, server_error: 500, disabled: 503, paused: 403 };
const MAX_BODY_CHARS = 20_000;
const TOKEN_PATTERN = new RegExp(`^${ASSISTANT_TOKEN_PREFIX}[0-9a-f]{64}$`);

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders } });
}

function errorResponse(code: AssistantErrorCode, message: string, nextStep: string, retryAfterMs?: number) {
  const body: AssistantErrorBody = { error: { code, message, nextStep, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) } };
  return json(STATUS[code], body, retryAfterMs === undefined ? {} : { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });
}

/** Turns an error from the app into the JSON error shape. App refusals keep their own plain-language message. */
function fromError(error: unknown) {
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (data && typeof data === "object" && "code" in data && typeof data.code === "string" && data.code in STATUS) {
      const detail = data as { code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number };
      return errorResponse(detail.code, detail.message, detail.nextStep, detail.retryAfterMs);
    }
    if (typeof data === "string") {
      if (/changed since/i.test(data)) return errorResponse("conflict", data, "Read the record again to get its latest state, then try again.");
      return errorResponse("rejected", data, "Nothing was changed. Fix what the message describes, or ask the Coach to do it in Venom Status.");
    }
  }
  console.error("Assistant API request failed", error instanceof Error ? error.name : typeof error);
  return errorResponse("server_error", "Venom Status couldn't finish this request.", "Try again in a minute. If it keeps happening, tell the Coach.");
}

/**
 * The error response for a failed call. A call refused after the key was accepted (401, 403 or 422) is counted on the key
 * for the repeated-refusals alert; counting never changes the answer the caller gets.
 */
async function refused(ctx: ActionCtx, keyId: Id<"assistantKeys"> | null, error: unknown) {
  const response = fromError(error);
  if (keyId && (response.status === 401 || response.status === 403 || response.status === 422)) {
    try { await ctx.runMutation(assistantRefs.recordRefusal, { keyId }); } catch { /* the count is best effort */ }
  }
  return response;
}

/** Finds the key for a request: the Authorization header must be `Bearer vsk_<64 hex>`. Only the token's SHA-256 is looked up. */
async function authorize(ctx: ActionCtx, request: Request) {
  // The server switch is checked first, before the key is even read.
  if (!assistantKeysEnabled()) throw new ConvexError({ code: "disabled", message: ASSISTANT_KEYS_OFF, nextStep: "Ask the person who set up Venom Status to turn assistant keys on. Nothing was changed." });
  const header = request.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!TOKEN_PATTERN.test(token)) {
    throw new ConvexError({ code: "unauthorized", message: "This request has no valid assistant key.", nextStep: "Send the header Authorization: Bearer <your assistant key>. A Coach can create a key in Venom Status." });
  }
  return await ctx.runMutation(assistantRefs.authorizeRequest, { tokenHash: await tokenHash(token) });
}

export const whoami = httpAction(async (ctx, request) => {
  try {
    const key = await authorize(ctx, request);
    const body: AssistantWhoami = { keyName: key.keyName, keyPrefix: key.keyPrefix, coachName: key.coachName, scopes: key.scopes, confirmationMode: key.confirmationMode, createdAt: key.createdAt, expiresAt: key.expiresAt, lastUsedAt: key.lastUsedAt, deployment: env.CONVEX_CLOUD_URL ?? "" };
    return json(200, body);
  } catch (error) { return fromError(error); }
});

export const operations = httpAction(async (ctx, request) => {
  try {
    const key = await authorize(ctx, request);
    const list: AssistantOperationInfo[] = ASSISTANT_OPERATION_NAMES.flatMap(name => {
      const op = ASSISTANT_OPERATIONS[name];
      if (!levelAllows(key.scopes[op.category], op.access)) return [];
      return [{ name, category: op.category, access: op.access, label: op.label, description: op.description, args: op.args, sensitive: isSensitiveOperation(name), approval: op.access === "write" ? (operationNeedsApproval(key.confirmationMode, name) ? "required" as const : "notRequired" as const) : null }];
    });
    return json(200, { operations: list });
  } catch (error) { return fromError(error); }
});

export const run = httpAction(async (ctx, request) => {
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return errorResponse("bad_request", "The request body is too large.", `Send at most ${MAX_BODY_CHARS} characters.`);
    body = JSON.parse(text);
  } catch {
    return errorResponse("bad_request", "The request body isn't valid JSON.", "Send a JSON object like { \"operation\": \"roster.list\", \"args\": {} }.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("bad_request", "The request body must be a JSON object.", "Send { \"operation\": \"...\", \"args\": { ... }, \"dryRun\": false }.");
  const { operation, args, dryRun } = body as Record<string, unknown>;
  if (typeof operation !== "string") return errorResponse("bad_request", "The request has no operation.", "Set \"operation\" to a name from GET /assistant/v1/operations.");
  if (dryRun !== undefined && typeof dryRun !== "boolean") return errorResponse("bad_request", "dryRun must be true or false.", "Send dryRun: true to preview a change without making it.");
  let keyId: Id<"assistantKeys"> | null = null;
  try {
    const key = await authorize(ctx, request);
    keyId = key.keyId;
    const op = Object.prototype.hasOwnProperty.call(ASSISTANT_OPERATIONS, operation) ? ASSISTANT_OPERATIONS[operation as keyof typeof ASSISTANT_OPERATIONS] : null;
    if (op?.access === "read") {
      if (dryRun) return errorResponse("bad_request", `"${operation}" only reads data, so it has no preview.`, "Send it without dryRun.");
      const read = await ctx.runQuery(assistantRefs.runRead, { keyId: key.keyId, operation, args: args ?? {}, now: Date.now() });
      // Recorded only after the scope and argument checks passed and data came back.
      await ctx.runMutation(assistantRefs.recordRead, { keyId: key.keyId, operation, auditArgs: read.auditArgs });
      return json(200, { status: "done", operation, result: read.result });
    }
    // Unknown names go here too, and are refused there with a plain-language 404. Known changes are counted first, in their
    // own step, so a request that is then refused still counts toward the key's hourly limit.
    if (op) await ctx.runMutation(assistantRefs.chargeWrite, { keyId: key.keyId, operation, args: args ?? {}, dryRun: dryRun ?? false });
    return json(200, await ctx.runMutation(assistantRefs.runWrite, { keyId: key.keyId, operation, args: args ?? {}, dryRun: dryRun ?? false }));
  } catch (error) { return await refused(ctx, keyId, error); }
});

export const requestStatus = httpAction(async (ctx, request) => {
  let keyId: Id<"assistantKeys"> | null = null;
  try {
    const key = await authorize(ctx, request);
    keyId = key.keyId;
    const requestId = new URL(request.url).pathname.slice(`${ASSISTANT_API_PREFIX}/requests/`.length);
    if (!requestId || requestId.includes("/")) return errorResponse("not_found", "That request path isn't valid.", "Use GET /assistant/v1/requests/<requestId>.");
    return json(200, await ctx.runQuery(assistantRefs.requestStatus, { keyId: key.keyId as Id<"assistantKeys">, requestId, now: Date.now() }));
  } catch (error) { return await refused(ctx, keyId, error); }
});
