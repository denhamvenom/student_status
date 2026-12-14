import type { Id } from "./_generated/dataModel";
import { httpAction, type ActionCtx } from "./_generated/server";
import { ASSISTANT_API_PREFIX, type AssistantErrorCode } from "../shared/assistant-keys";
import {
  ASSISTANT_ERROR_STATUS, assistantErrorInfo, assistantOperationsFor, assistantRequestStatus, assistantWhoami, authorizeAssistantKey, bearerToken, noteRefusal, runAssistantOperation,
} from "./lib/assistantRun";

/** The HTTP contract is documented at the top of shared/assistant-keys.ts. The shared run path is convex/lib/assistantRun.ts. */

const MAX_BODY_CHARS = 20_000;

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders } });
}

function errorResponse(code: AssistantErrorCode, message: string, nextStep: string) {
  return json(ASSISTANT_ERROR_STATUS[code], { error: { code, message, nextStep } });
}

function fromError(error: unknown) {
  const { status, body } = assistantErrorInfo(error);
  const retryAfterMs = body.error.retryAfterMs;
  return json(status, body, retryAfterMs === undefined ? {} : { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });
}

/** The error response for a failed call; refusals after the key was accepted are counted for the repeated-refusals alert. */
async function refused(ctx: ActionCtx, keyId: Id<"assistantKeys"> | null, error: unknown) {
  const response = fromError(error);
  await noteRefusal(ctx, keyId, response.status);
  return response;
}

export const whoami = httpAction(async (ctx, request) => {
  try {
    return json(200, assistantWhoami(await authorizeAssistantKey(ctx, bearerToken(request))));
  } catch (error) { return fromError(error); }
});

export const operations = httpAction(async (ctx, request) => {
  try {
    return json(200, { operations: assistantOperationsFor(await authorizeAssistantKey(ctx, bearerToken(request))) });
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
    const key = await authorizeAssistantKey(ctx, bearerToken(request));
    keyId = key.keyId;
    return json(200, await runAssistantOperation(ctx, key, { operation, args, dryRun: dryRun ?? false, mode: "any" }));
  } catch (error) { return await refused(ctx, keyId, error); }
});

export const requestStatus = httpAction(async (ctx, request) => {
  let keyId: Id<"assistantKeys"> | null = null;
  try {
    const key = await authorizeAssistantKey(ctx, bearerToken(request));
    keyId = key.keyId;
    const requestId = new URL(request.url).pathname.slice(`${ASSISTANT_API_PREFIX}/requests/`.length);
    if (!requestId || requestId.includes("/")) return errorResponse("not_found", "That request path isn't valid.", "Use GET /assistant/v1/requests/<requestId>.");
    return json(200, await assistantRequestStatus(ctx, key, requestId));
  } catch (error) { return await refused(ctx, keyId, error); }
});
