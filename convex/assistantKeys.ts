import { RateLimiter, MINUTE, HOUR } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  ASSISTANT_BACKGROUND_OPERATIONS, ASSISTANT_CATEGORIES, ASSISTANT_CONNECTOR_RECONNECT, ASSISTANT_EXPIRY_DAYS, ASSISTANT_LIFETIME_DAYS, ASSISTANT_EXPIRY_REMINDER_DAYS, ASSISTANT_KEY_NAME_MAX, ASSISTANT_KEYS_PATH, ASSISTANT_KEYS_PER_COACH,
  ASSISTANT_MAX_LEVEL, ASSISTANT_OPERATIONS, ASSISTANT_PREVIEW_MAX_LINES, ASSISTANT_PREVIEW_NOTE_MAX, ASSISTANT_REQUEST_TTL_MS, ASSISTANT_TOKEN_PREFIX, ASSISTANT_TOKEN_VISIBLE_LENGTH, ASSISTANT_CATEGORY_INFO, DAY_MS,
  effectiveConfirmationMode, effectiveScopes, isAssistantOperationName, isSensitiveOperation, levelAllows, levelWithinMax, operationNeedsApproval,
  type AssistantApprovalKind, type AssistantArgsSpec, type AssistantOperationName, type AssistantPreview, type AssistantScopes, type StoredAssistantScopes,
} from "../shared/assistant-keys";
import { audit, requireRole, viewer, type AppUser } from "./lib/access";
import { markAssistantRun } from "./lib/assistantAudit";
import { assistantCategoryValidator, assistantExpiryValidator, assistantLifetimeValidator, assistantModeValidator, assistantRequestStatusValidator, assistantScopesOutValidator, assistantScopesValidator } from "./lib/assistantKeyValidators";
import { assistantError, isReadOperation, parseAssistantArgs, readOperation, writeOperation, type WriteOperation } from "./lib/assistantOperations";
import { ASSISTANT_KEYS_OFF, assistantKeysEnabled } from "./lib/assistantOpKit";
import { newToken, tokenHash } from "./lib/invitationIdentity";
import { requireMaintenanceAccess } from "./lib/maintenanceAccess";
import { requireDeveloperAccountAllowed } from "./lib/developerSignIn";
import { notifyUsers } from "./lib/notify";
import { assistantRefs } from "./lib/assistantRefs";
import { checkKeyUsage, countRead, countRefusal, noteUseAfterQuiet } from "./lib/assistantAlerts";

type Ctx = QueryCtx | MutationCtx;
type Key = Doc<"assistantKeys">;
type Request = Doc<"assistantRequests">;

/**
 * Per-key limits: requests of any kind; changes (run right away or sent for approval); and previews. Changes and previews
 * are counted before anything is checked or tried, and a large list or a repeating-meeting change costs more (requestCost).
 */
const limiter = new RateLimiter(components.rateLimiter, {
  assistantRequest: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  assistantWrite: { kind: "token bucket", rate: 30, period: HOUR, capacity: 10 },
  assistantPreview: { kind: "token bucket", rate: 60, period: HOUR, capacity: 20 },
  // Keep in step with BUCKET_CAPACITY below: a request never costs more than a full bucket.
});
/** Most requests one key may have waiting for approval at once. */
const PENDING_PER_KEY = 20;
/** lastUsedAt is refreshed at most this often, so a busy bot doesn't rewrite its key on every request. */
const LAST_USED_GRANULARITY_MS = MINUTE;
const SWEEP_BATCH = 100;
/** Items in a request's longest list that cost one more rate-limit token (100 fundraiser rows cost 5). */
const ITEMS_PER_TOKEN = 25;
/** Recent activity shown per key. */
const ACTIVITY_LIMIT = 20;

// ---------- Key and Coach validity (fails closed) ----------

function requireAssistantKeysOn() {
  if (!assistantKeysEnabled()) throw assistantError("disabled", ASSISTANT_KEYS_OFF, "Ask the person who set up Venom Status to turn assistant keys on. Nothing was changed.");
}

/** The key's Coach, if the key still works at `now`; otherwise a plain-language 401 (or 503 while keys are turned off). */
export async function liveKey(ctx: Ctx, key: Key | null, now: number): Promise<{ key: Key; coach: AppUser }> {
  requireAssistantKeysOn();
  if (!key) throw assistantError("unauthorized", "This assistant key isn't recognized on this Venom Status deployment.", "Check that the key was copied in full and belongs to this deployment (a development key works only on development). A Coach can create a new key in Venom Status.");
  if (key.revokedAt !== undefined) throw assistantError("unauthorized", `The assistant key "${key.name}" was revoked.`, "Ask the Coach who owns it for a new key.");
  if (key.expiresAt <= now) throw assistantError("unauthorized", `The assistant key "${key.name}" has expired.`, "The Coach who owns it can renew it in Venom Status.");
  if (key.pausedAt !== undefined) throw assistantError("paused", "This key is paused.", "A Coach can resume it on Admin → Assistant keys.");
  const coach = await ctx.db.get(key.coachId);
  if (!coach || !coach.active || coach.role !== "coach") throw assistantError("unauthorized", `The account that owns the assistant key "${key.name}" is no longer an active Coach, so the key doesn't work.`, "Ask a current Coach to create a new key.");
  try {
    requireMaintenanceAccess(coach.email);
    requireDeveloperAccountAllowed(coach.email);
  } catch {
    throw assistantError("unauthorized", "The Coach who owns this assistant key can't sign in to this deployment right now, so the key doesn't work.", "Try again later, or ask a Coach to check the key in Venom Status.");
  }
  return { key, coach };
}

async function keyByHash(ctx: Ctx, hash: string) {
  return await ctx.db.query("assistantKeys").withIndex("by_tokenHash", q => q.eq("tokenHash", hash)).unique();
}

function requireScope(key: Key, operation: AssistantOperationName, needed: "read" | "write") {
  const { category } = ASSISTANT_OPERATIONS[operation];
  // The connection's own requests are readable with any key or connection, whatever areas it was given. Nothing there can be changed.
  if (category === "requests") {
    if (needed === "read") return;
    throw assistantError("forbidden", "This can't be changed with an assistant key.", "Make this change in Venom Status yourself.");
  }
  if (needed === "write" && !levelWithinMax(category, "write")) throw assistantError("forbidden", `${ASSISTANT_CATEGORY_INFO[category].label} can't be changed with an assistant key.`, "Make this change in Venom Status yourself.");
  if (!levelAllows(key.scopes[category], needed)) {
    throw assistantError("forbidden", `The assistant key "${key.name}" doesn't have ${needed} access to ${ASSISTANT_CATEGORY_INFO[category].label}.`, `The Coach who owns the key can give it ${needed} access to ${ASSISTANT_CATEGORY_INFO[category].label} in Venom Status.`);
  }
}

function operationOrThrow(name: string): AssistantOperationName {
  if (!isAssistantOperationName(name)) throw assistantError("not_found", `There's no assistant operation called "${name}". Some actions, like changing keys, roles or seasons, are never available to an assistant.`, "GET /assistant/v1/operations lists what this key can do.");
  return name;
}

/** Shown to the Coach (after "The change was not made.") and to the assistant when the records moved before approval. */
export const ASSISTANT_CHANGED_SINCE = "Something changed after the assistant asked (for example a payment or a student record). Ask the assistant to look again and send a new request.";

/** Builds the preview the Coach approves, refusing one too long to review. */
async function buildPreview(ctx: Ctx, op: WriteOperation, coach: AppUser, args: Record<string, unknown>, keyId: Id<"assistantKeys">): Promise<AssistantPreview> {
  const preview = await op.preview(ctx, coach, args, { keyId });
  if (preview.lines.length > ASSISTANT_PREVIEW_MAX_LINES) {
    throw assistantError("bad_request", `This change affects ${preview.lines.length} items, more than the ${ASSISTANT_PREVIEW_MAX_LINES} one request can show.`, "Split it into smaller requests.");
  }
  if (preview.note.length > ASSISTANT_PREVIEW_NOTE_MAX) throw new Error("An assistant preview note has more than two lines.");
  return preview;
}

/** Audits an action taken through a key. The row names the key as it is called now and, for a change, how it was approved. */
async function auditKeyAction(ctx: MutationCtx, coach: AppUser, key: Key, action: string, after: unknown, approval?: AssistantApprovalKind) {
  markAssistantRun(ctx, { keyId: key._id, keyName: key.name, ...(approval ? { approval } : {}) });
  await audit(ctx, coach, "assistantKeys", key._id, action, null, after);
}

const BUCKET_CAPACITY = { assistantWrite: 10, assistantPreview: 20 } as const;

/** Refuses a list argument longer than its maxItems (the parser says the same later; this runs before the request is counted). */
function requireListSizes(spec: AssistantArgsSpec, raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  for (const [name, field] of Object.entries(spec)) {
    const value = (raw as Record<string, unknown>)[name];
    if (field.kind === "list" && Array.isArray(value) && value.length > field.maxItems) {
      throw assistantError("bad_request", `args.${name} has ${value.length} items; one request takes at most ${field.maxItems}. Split it into smaller requests, and send the next one after this one is done.`, "Fix the args and send the request again. GET /assistant/v1/operations lists what each operation takes.");
    }
  }
}

/** Writes that can add or change dozens of meetings and sign up many students at once cost more than one token. */
const BASE_COST: Partial<Record<AssistantOperationName, number>> = { "events.createSeries": 2, "events.changeSeries": 2, "events.changeSeriesEnd": 2 };

const SERIES_CHOICE_COST = 5;

/** Rate-limit tokens for a request: the operation's base cost (1 unless listed), plus one per ITEMS_PER_TOKEN items in its longest list. */
function requestCost(operation: string, args: unknown) {
  const base = isAssistantOperationName(operation) ? BASE_COST[operation] ?? 1 : 1;
  if (!args || typeof args !== "object") return base;
  // One meeting is one change; later meetings or a whole series can be up to 200.
  if (operation === "attendance.setRequiredChoice" && (args as { scope?: unknown }).scope !== "this") return SERIES_CHOICE_COST;
  const longest = Math.max(0, ...Object.values(args).map(value => Array.isArray(value) ? value.length : 0));
  return base + Math.floor(longest / ITEMS_PER_TOKEN);
}

/** The change itself, without the retry key, to spot the same change sent twice. */
function changeJson(args: Record<string, unknown>) {
  const { requestKey: _requestKey, ...rest } = args;
  return JSON.stringify(rest);
}

/** Read audit rows keep the arguments short: ids and numbers as sent, any text cut to 100 characters. */
function boundedArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([name, value]) => [name, typeof value === "string" && value.length > 100 ? `${value.slice(0, 100)}…` : Array.isArray(value) ? `${value.length} items` : value]));
}

/** Said after a change made under "Approve in the assistant": it ran at once and Venom Status did not ask the Coach again. */
export const ASSISTANT_APPROVED_IN_ASSISTANT_SUMMARY = "Done. The change was made right away, because it was approved in the assistant. Venom Status did not ask the Coach again.";

/** Said when a request is sent again with the same requestKey and the first one was already done. */
const REPEAT_SUMMARY = "This was already done earlier; nothing new was changed.";

const pendingResponse = (request: Request) => ({ status: "pending" as const, operation: request.operation, requestId: request._id, preview: request.preview, previewNote: request.previewNote ?? [], previewLines: request.previewLines ?? [], expiresAt: request.expiresAt });

// ---------- HTTP support (internal; called by convex/assistantHttp.ts) ----------

export const authorizedKeyValidator = v.object({
  keyId: v.id("assistantKeys"), keyName: v.string(), keyPrefix: v.string(), coachName: v.string(), scopes: assistantScopesOutValidator, confirmationMode: assistantModeValidator,
  createdAt: v.number(), expiresAt: v.number(), lastUsedAt: v.union(v.number(), v.null()),
});

/** Admits one call for a working key: applies the per-minute limit and records use. Shared by assistant keys and connected apps. */
export async function admitKey(ctx: MutationCtx, key: Key, coach: AppUser, now: number) {
  const limit = await limiter.limit(ctx, "assistantRequest", { key: key._id });
  if (!limit.ok) throw assistantError("rate_limited", "This assistant key sent too many requests in the last minute.", "Wait a moment, then try again.", limit.retryAfter);
  if (key.lastUsedAt === undefined || now - key.lastUsedAt >= LAST_USED_GRANULARITY_MS) {
    // The first use after a long quiet period tells the owner (once a day). Check before lastUsedAt moves.
    await noteUseAfterQuiet(ctx, key, coach, now);
    await ctx.db.patch(key._id, { lastUsedAt: now });
  }
  return { keyId: key._id, keyName: key.name, keyPrefix: key.prefix, coachName: coach.name, scopes: effectiveScopes(key.scopes), confirmationMode: effectiveConfirmationMode(key.confirmationMode), createdAt: key.createdAt, expiresAt: key.expiresAt, lastUsedAt: key.lastUsedAt ?? null };
}

/** Step 1 of every HTTP request: finds the key by hash, applies the rate limit and records use. Commits even if the operation later fails. */
export const authorizeRequest = internalMutation({
  args: { tokenHash: v.string() },
  returns: authorizedKeyValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { key, coach } = await liveKey(ctx, await keyByHash(ctx, args.tokenHash), now);
    return await admitKey(ctx, key, coach, now);
  },
});

/** Runs a read operation as the key's Coach. Returns the result and short arguments for recordRead. */
export const runRead = internalQuery({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), args: v.any(), now: v.number() },
  returns: v.object({ result: v.any(), auditArgs: v.any() }),
  handler: async (ctx, args) => {
    const { key, coach } = await liveKey(ctx, await ctx.db.get(args.keyId), args.now);
    const operation = operationOrThrow(args.operation);
    if (!isReadOperation(operation)) throw assistantError("bad_request", `"${operation}" changes data, so it isn't a read.`, "Send it to POST /assistant/v1/run as a write.");
    requireScope(key, operation, "read");
    const parsed = parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, args.args);
    const result = await readOperation(operation).run({ ctx, actor: coach, args: parsed, scopes: effectiveScopes(key.scopes), now: args.now, keyId: key._id });
    return { result, auditArgs: boundedArgs(parsed) };
  },
});

/** Records a read that passed its scope and argument checks and returned data. Refused reads are not recorded as reads. */
export const recordRead = internalMutation({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), auditArgs: v.any() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { key, coach } = await liveKey(ctx, await ctx.db.get(args.keyId), Date.now());
    await auditKeyAction(ctx, coach, key, "assistantRead", { operation: args.operation, args: args.auditArgs });
    await countRead(ctx, key, coach, Date.now());
    return null;
  },
});

const previewFields = { preview: v.string(), previewNote: v.array(v.string()), previewLines: v.array(v.string()) };
const runWriteResult = v.union(
  v.object({ status: v.literal("done"), operation: v.string(), result: v.any(), repeat: v.optional(v.boolean()), summary: v.optional(v.string()) }),
  v.object({ status: v.literal("preview"), operation: v.string(), ...previewFields, needsApproval: v.boolean() }),
  v.object({ status: v.literal("pending"), operation: v.string(), requestId: v.id("assistantRequests"), ...previewFields, expiresAt: v.number() }),
);

/**
 * Counts a change or preview against the key's hourly limit before any of its work runs (preview, trial, change). Its own
 * mutation, called first by the HTTP action, so the count stays even when the request is then refused.
 */
export const chargeWrite = internalMutation({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), args: v.any(), dryRun: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { key } = await liveKey(ctx, await ctx.db.get(args.keyId), Date.now());
    // A list longer than the operation allows is refused here, before it is counted, with the same "split it" message.
    if (isAssistantOperationName(args.operation)) requireListSizes(ASSISTANT_OPERATIONS[args.operation].args, args.args);
    const bucket = args.dryRun ? "assistantPreview" as const : "assistantWrite" as const;
    const limit = await limiter.limit(ctx, bucket, { key: key._id, count: Math.min(requestCost(args.operation, args.args), BUCKET_CAPACITY[bucket]) });
    if (!limit.ok) throw assistantError("rate_limited", args.dryRun ? "This assistant key asked for too many previews in the last hour." : "This assistant key asked for too many changes in the last hour.", "Wait, then try again. Large lists and repeating meetings count more.", limit.retryAfter);
    return null;
  },
});

/** Previews a write, runs it as the key's Coach, or stores it for the Coach's approval, by the key's confirmation mode. */
export const runWrite = internalMutation({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), args: v.any(), dryRun: v.boolean() },
  returns: runWriteResult,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { key, coach } = await liveKey(ctx, await ctx.db.get(args.keyId), now);
    const operation = operationOrThrow(args.operation);
    if (isReadOperation(operation)) throw assistantError("bad_request", `"${operation}" only reads data.`, "Send it without dryRun to POST /assistant/v1/run.");
    requireScope(key, operation, "write");
    const op = writeOperation(operation);
    const parsed = parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, args.args);
    const argsJson = JSON.stringify(parsed);
    const requestKey = typeof parsed.requestKey === "string" ? parsed.requestKey : undefined;

    // The same requestKey again returns the first answer: its result, or the card already waiting. Never a second change.
    if (requestKey !== undefined && !args.dryRun) {
      const earlier = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_requestKey", q => q.eq("keyId", key._id).eq("requestKey", requestKey)).order("desc").first();
      if (earlier) {
        if (earlier.operation !== operation || earlier.argsJson !== argsJson) throw assistantError("bad_request", "This requestKey was already used for a different change.", "Use a new requestKey for a new change. Nothing was changed.");
        if (earlier.status === "approved" || earlier.status === "done") return { status: "done" as const, operation, result: earlier.resultJson ? JSON.parse(earlier.resultJson) : null, repeat: true, summary: REPEAT_SUMMARY };
        // The first answer was no: say so instead of asking the Coach again.
        if (earlier.status === "denied") throw assistantError("rejected", earlier.failureMessage ?? "The Coach denied this change. Nothing was changed.", "Don't send it again with this requestKey. If the Coach asks for it later, send it with a new requestKey.");
        if (earlier.status === "pending" && earlier.expiresAt > now) return pendingResponse(earlier);
      }
    }

    const preview = await buildPreview(ctx, op, coach, parsed, key._id);
    const mode = effectiveConfirmationMode(key.confirmationMode);
    const needsApproval = operationNeedsApproval(mode, operation);
    const shown = { preview: preview.summary, previewNote: preview.note, previewLines: preview.lines };
    if (needsApproval && !args.dryRun) {
      const waiting = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_status", q => q.eq("keyId", key._id).eq("status", "pending")).take(PENDING_PER_KEY);
      const same = waiting.find(row => row.operation === operation && row.expiresAt > now && changeJson(JSON.parse(row.argsJson) as Record<string, unknown>) === changeJson(parsed));
      if (same) throw assistantError("conflict", "This same change is already waiting for the Coach's approval.", `Check it with GET /assistant/v1/requests/${same._id} instead of sending it again. Nothing new was sent to the Coach. Sending the same requestKey again returns the first answer and never makes the change twice.`);
      if (waiting.length >= PENDING_PER_KEY) throw assistantError("rate_limited", `The assistant key "${key.name}" already has ${PENDING_PER_KEY} requests waiting for approval.`, "Wait for the Coach to approve or deny them, then try again.");
    }
    // A change the app would refuse is refused now, with the app's own message, instead of reaching the Coach.
    if (args.dryRun || needsApproval) await checkWithApp(ctx, key._id, operation, parsed);
    if (args.dryRun) return { status: "preview" as const, operation, ...shown, needsApproval };

    if (needsApproval) {
      const expiresAt = now + ASSISTANT_REQUEST_TTL_MS;
      const revision = await op.fingerprint(ctx, parsed);
      const requestId = await ctx.db.insert("assistantRequests", { keyId: key._id, coachId: coach._id, operation, argsJson, ...shown, revision, status: "pending", createdAt: now, expiresAt, ...(requestKey !== undefined ? { requestKey } : {}) });
      await auditKeyAction(ctx, coach, key, "assistantRequestCreated", { requestId, operation, args: parsed });
      // Push text reaches lock screens: name the key and the kind of change only, never the preview's student names or amounts.
      await notifyUsers(ctx, { userIds: [coach._id], title: "Assistant request needs your approval", body: `Your assistant key "${key.name}" wants to: ${ASSISTANT_OPERATIONS[operation].label}. Open Venom Status to approve or deny it.`, url: `${ASSISTANT_KEYS_PATH}?request=${requestId}`, category: "staff" });
      const stored = await ctx.db.get(requestId);
      return pendingResponse(stored!);
    }
    // Made now, and kept for the Coach's Recent activity: either not sensitive under "Confirm sensitive changes only" ("auto"),
    // or any change under "Approve in the assistant", where the Coach already said yes in the assistant's chat ("assistant").
    const approval: AssistantApprovalKind = mode === "assistant" ? "assistant" : "auto";
    markAssistantRun(ctx, { keyId: key._id, keyName: key.name, approval });
    const result = await op.run(ctx, coach, parsed, { keyId: key._id });
    await ctx.db.insert("assistantRequests", { keyId: key._id, coachId: coach._id, operation, argsJson, ...shown, status: "done", createdAt: now, expiresAt: now, decidedAt: now, resultJson: JSON.stringify(result ?? null), ...(requestKey !== undefined ? { requestKey } : {}) });
    await auditKeyAction(ctx, coach, key, "assistantWrite", { operation, args: parsed }, approval);
    return { status: "done" as const, operation, result: result ?? null, ...(approval === "assistant" ? { summary: ASSISTANT_APPROVED_IN_ASSISTANT_SUMMARY } : {}) };
  },
});

/** What trialWrite throws when the app accepted the change, so the trial's writes roll back. */
const TRIAL_PASSED = "assistantTrialPassed";

/**
 * Check-on-request: runs the operation exactly as approval would (same helper, same Coach, same checks), then throws so
 * every write it made rolls back, including scheduled work. Called only as a nested mutation from runWrite.
 */
export const trialWrite = internalMutation({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), args: v.any() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { key, coach } = await liveKey(ctx, await ctx.db.get(args.keyId), Date.now());
    const operation = operationOrThrow(args.operation);
    if (isReadOperation(operation)) throw assistantError("bad_request", `"${operation}" only reads data.`, "Send it without dryRun to POST /assistant/v1/run.");
    requireScope(key, operation, "write");
    await writeOperation(operation).run(ctx, coach, parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, args.args), { keyId: key._id });
    throw new ConvexError({ [TRIAL_PASSED]: true });
  },
});

function trialPassed(error: unknown) {
  return error instanceof ConvexError && !!error.data && typeof error.data === "object" && (error.data as Record<string, unknown>)[TRIAL_PASSED] === true;
}

/** App messages meaning the records moved; returned as 409 so the assistant reads again. */
const CHANGED_PATTERN = /changed since|changed after|changed or is still|money changed|was already submitted with different details/i;

/** Tries the change and rolls it back; a refusal becomes a 409 or 422 carrying the app's own message. */
async function checkWithApp(ctx: MutationCtx, keyId: Id<"assistantKeys">, operation: AssistantOperationName, args: Record<string, unknown>) {
  try {
    await ctx.runMutation(assistantRefs.trialWrite, { keyId, operation, args });
  } catch (error) {
    if (trialPassed(error)) return;
    if (!(error instanceof ConvexError)) throw assistantError("server_error", "Venom Status couldn't check this change.", "Try again in a minute. If it keeps happening, tell the Coach. Nothing was changed.");
    if (error.data && typeof error.data === "object" && "code" in error.data) throw error;
    const message = errorMessage(error);
    if (CHANGED_PATTERN.test(message)) throw assistantError("conflict", message, "Read the records again to get their latest state, then send a new request. Nothing was changed.");
    throw assistantError("rejected", message, "Nothing was changed and nothing was sent to the Coach. Fix what the message describes, or ask the Coach to do it in Venom Status.");
  }
  throw assistantError("server_error", "Venom Status couldn't check this change.", "Try again in a minute. If it keeps happening, tell the Coach.");
}

const requestStatusResult = v.object({
  requestId: v.id("assistantRequests"), operation: v.string(), status: assistantRequestStatusValidator, ...previewFields, createdAt: v.number(), expiresAt: v.number(),
  decidedAt: v.union(v.number(), v.null()), result: v.any(), failureMessage: v.union(v.string(), v.null()),
});

/** A request's status, visible only to the key that made it. */
export const requestStatus = internalQuery({
  args: { keyId: v.id("assistantKeys"), requestId: v.string(), now: v.number() },
  returns: requestStatusResult,
  handler: async (ctx, args) => {
    const { key } = await liveKey(ctx, await ctx.db.get(args.keyId), args.now);
    const id = ctx.db.normalizeId("assistantRequests", args.requestId);
    const request = id ? await ctx.db.get(id) : null;
    if (!request || request.keyId !== key._id) throw assistantError("not_found", "There's no request with that id for this assistant key.", "Use the requestId returned by POST /assistant/v1/run.");
    const status = request.status === "pending" && request.expiresAt <= args.now ? "expired" as const : request.status;
    return { requestId: request._id, operation: request.operation, status, preview: request.preview, previewNote: request.previewNote ?? [], previewLines: request.previewLines ?? [], createdAt: request.createdAt, expiresAt: request.expiresAt, decidedAt: request.decidedAt ?? null, result: request.resultJson ? JSON.parse(request.resultJson) : null, failureMessage: request.failureMessage ?? null };
  },
});

// ---------- Coach app: keys ----------

export async function requireCoach(ctx: Ctx) {
  const coach = await viewer(ctx);
  requireRole(coach, "coach");
  return coach;
}

async function ownKey(ctx: Ctx, coach: AppUser, keyId: Id<"assistantKeys">) {
  const key = await ctx.db.get(keyId);
  if (!key || key.coachId !== coach._id) throw new ConvexError("This assistant key was not found. Reload to see your keys.");
  return key;
}

export function cleanName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > ASSISTANT_KEY_NAME_MAX) throw new ConvexError(`Give the key a name of 1 to ${ASSISTANT_KEY_NAME_MAX} characters, like the device it's for.`);
  return trimmed;
}

/** Owner rules for scopes: every category set, and none above its maximum (health and areas with no changes are read only). */
export function cleanScopes(input: StoredAssistantScopes): AssistantScopes {
  // A screen that doesn't send Volunteering leaves it "none", so a new key or connection never starts with that access.
  const scopes = effectiveScopes(input);
  for (const category of ASSISTANT_CATEGORIES) {
    if (!levelWithinMax(category, scopes[category])) throw new ConvexError(`${ASSISTANT_CATEGORY_INFO[category].label} can be ${ASSISTANT_MAX_LEVEL[category] === "read" ? "seen" : "changed"} at most. Choose a lower access level.`);
  }
  return scopes;
}

/** Whether assistant keys are turned on for this deployment, so the page can say plainly when they are off. */
export const featureState = query({
  args: {}, returns: v.object({ enabled: v.boolean() }),
  handler: async ctx => {
    await requireCoach(ctx);
    return { enabled: assistantKeysEnabled() };
  },
});

const keySummary = v.object({
  keyId: v.id("assistantKeys"), name: v.string(), prefix: v.string(), scopes: assistantScopesOutValidator, confirmationMode: assistantModeValidator,
  createdAt: v.number(), lastUsedAt: v.union(v.number(), v.null()), expiresAt: v.number(), revokedAt: v.union(v.number(), v.null()),
  state: v.union(v.literal("active"), v.literal("expired"), v.literal("revoked")),
  pausedAt: v.union(v.number(), v.null()), pausedBy: v.union(v.string(), v.null()), pausedReason: v.union(v.string(), v.null()),
  source: v.union(v.literal("key"), v.literal("connector")), needsReconnect: v.boolean(),
});

/** This Coach's keys, newest first. `now` is the browser's clock and only decides the "expired" label. */
export const listKeys = query({
  args: { now: v.number() }, returns: v.array(keySummary),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const keys = await ctx.db.query("assistantKeys").withIndex("by_coachId_and_createdAt", q => q.eq("coachId", coach._id)).order("desc").take(100);
    const out = [];
    for (const key of keys) {
      const pausedBy = key.pausedBy ? (await ctx.db.get(key.pausedBy))?.name ?? "A Coach" : null;
      const working = key.revokedAt === undefined && key.expiresAt > args.now;
      const needsReconnect = key.source === "connector" && working && args.now - key.createdAt > CONNECTOR_SIGN_IN_WINDOW_MS && (await liveRefreshRows(ctx, key._id, args.now)).length === 0;
      out.push({
        keyId: key._id, name: key.name, prefix: key.prefix, scopes: effectiveScopes(key.scopes), confirmationMode: effectiveConfirmationMode(key.confirmationMode), createdAt: key.createdAt, lastUsedAt: key.lastUsedAt ?? null,
        expiresAt: key.expiresAt, revokedAt: key.revokedAt ?? null, state: key.revokedAt !== undefined ? "revoked" as const : key.expiresAt <= args.now ? "expired" as const : "active" as const,
        pausedAt: key.pausedAt ?? null, pausedBy, pausedReason: key.pausedReason ?? null, source: key.source ?? "key" as const, needsReconnect,
      });
    }
    return out;
  },
});

/** Working keys that belong to other Coaches, so any Coach can revoke one (owner decision, December 2, 2026). */
export const otherCoachesKeys = query({
  args: { now: v.number() },
  returns: v.array(v.object({ keyId: v.id("assistantKeys"), name: v.string(), prefix: v.string(), coachName: v.string(), expiresAt: v.number(), lastUsedAt: v.union(v.number(), v.null()), pausedAt: v.union(v.number(), v.null()) })),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const keys = await ctx.db.query("assistantKeys").withIndex("by_expiresAt", q => q.gt("expiresAt", args.now)).take(200);
    const out = [];
    for (const key of keys) {
      if (key.coachId === coach._id || key.revokedAt !== undefined) continue;
      const owner = await ctx.db.get(key.coachId);
      out.push({ keyId: key._id, name: key.name, prefix: key.prefix, coachName: owner?.name ?? "Former Coach", expiresAt: key.expiresAt, lastUsedAt: key.lastUsedAt ?? null, pausedAt: key.pausedAt ?? null });
    }
    return out;
  },
});

/** A connected app's current (unused, unexpired) sign-in renewals. None means Claude is no longer signed in. */
async function liveRefreshRows(ctx: Ctx, keyId: Id<"assistantKeys">, now: number) {
  const rows = await ctx.db.query("assistantOAuthTokens").withIndex("by_keyId_and_kind_and_usedAt", q => q.eq("keyId", keyId).eq("kind", "refresh").eq("usedAt", undefined)).take(10);
  return rows.filter(row => row.expiresAt > now);
}
/** How long a just-approved connection may have no sign-in renewal yet (its one-time code is still being exchanged). */
const CONNECTOR_SIGN_IN_WINDOW_MS = 2 * MINUTE;

/** Refuses an 11th working key or connected app for one Coach. */
export async function requireRoomForKey(ctx: MutationCtx, coach: AppUser, now: number) {
  const existing = await ctx.db.query("assistantKeys").withIndex("by_coachId_and_createdAt", q => q.eq("coachId", coach._id)).take(200);
  if (existing.filter(key => key.revokedAt === undefined && key.expiresAt > now).length >= ASSISTANT_KEYS_PER_COACH) throw new ConvexError(`You already have ${ASSISTANT_KEYS_PER_COACH} working assistant keys and connected apps. Revoke one you no longer use, then try again.`);
}

/** Creates a key. The full token is returned only here, once; the server keeps its SHA-256 and a short prefix. */
export const createKey = mutation({
  args: { name: v.string(), scopes: assistantScopesValidator, confirmationMode: assistantModeValidator, expiry: assistantExpiryValidator },
  returns: v.object({ keyId: v.id("assistantKeys"), token: v.string(), prefix: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    if (!assistantKeysEnabled()) throw new ConvexError(`${ASSISTANT_KEYS_OFF} Ask the person who set up Venom Status to turn them on.`);
    const name = cleanName(args.name);
    const scopes = cleanScopes(args.scopes);
    const now = Date.now();
    await requireRoomForKey(ctx, coach, now);
    const token = `${ASSISTANT_TOKEN_PREFIX}${newToken()}`;
    const prefix = token.slice(0, ASSISTANT_TOKEN_VISIBLE_LENGTH);
    const expiresAt = now + ASSISTANT_EXPIRY_DAYS[args.expiry] * DAY_MS;
    const keyId = await ctx.db.insert("assistantKeys", { coachId: coach._id, name, tokenHash: await tokenHash(token), prefix, scopes, confirmationMode: args.confirmationMode, createdAt: now, expiresAt });
    await audit(ctx, coach, "assistantKeys", keyId, "createAssistantKey", null, { name, prefix, scopes, confirmationMode: args.confirmationMode, expiresAt });
    return { keyId, token, prefix, expiresAt };
  },
});

export const updateKey = mutation({
  args: { keyId: v.id("assistantKeys"), name: v.optional(v.string()), scopes: v.optional(assistantScopesValidator), confirmationMode: v.optional(assistantModeValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ownKey(ctx, coach, args.keyId);
    if (key.revokedAt !== undefined) throw new ConvexError("This assistant key was revoked, so it can't be changed. Create a new key instead.");
    const patch: Partial<Key> = {};
    if (args.name !== undefined) patch.name = cleanName(args.name);
    if (args.scopes !== undefined) patch.scopes = cleanScopes(args.scopes);
    if (args.confirmationMode !== undefined) patch.confirmationMode = args.confirmationMode;
    if (!Object.keys(patch).length) return null;
    await ctx.db.patch(key._id, patch);
    await audit(ctx, coach, "assistantKeys", key._id, "updateAssistantKey", { name: key.name, scopes: key.scopes, confirmationMode: key.confirmationMode }, patch);
    return null;
  },
});

/**
 * Extends a key or connected app by the chosen period, from its current expiry (or from now, if it already expired).
 * A connected app's current sign-in renewal is moved to the new expiry, so it keeps working without signing in again.
 */
export const renewKey = mutation({
  args: { keyId: v.id("assistantKeys"), expiry: assistantLifetimeValidator }, returns: v.object({ expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ownKey(ctx, coach, args.keyId);
    if (key.revokedAt !== undefined) throw new ConvexError("This assistant key was revoked, so it can't be renewed. Create a new key instead.");
    const now = Date.now();
    const expiresAt = Math.max(now, key.expiresAt) + ASSISTANT_LIFETIME_DAYS[args.expiry] * DAY_MS;
    if (key.source === "connector") {
      // Renewing helps only while Claude is still signed in; otherwise it must connect again.
      const current = await liveRefreshRows(ctx, key._id, now);
      if (current.length === 0) throw new ConvexError(ASSISTANT_CONNECTOR_RECONNECT);
      for (const row of current) await ctx.db.patch(row._id, { expiresAt });
    }
    await ctx.db.patch(key._id, { expiresAt });
    await audit(ctx, coach, "assistantKeys", key._id, "renewAssistantKey", { expiresAt: key.expiresAt }, { expiresAt });
    return { expiresAt };
  },
});

/** Shown on requests denied because their key was revoked. */
export const ASSISTANT_REVOKED_DENIAL = "Denied because the assistant key was revoked. Nothing was changed.";

/** Denies a revoked key's waiting requests. */
export async function denyWaitingRequests(ctx: MutationCtx, keyId: Id<"assistantKeys">, decidedBy: Id<"appUsers">, now: number) {
  const waiting = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_status", q => q.eq("keyId", keyId).eq("status", "pending")).take(PENDING_PER_KEY);
  for (const request of waiting) await ctx.db.patch(request._id, { status: "denied", decidedAt: now, decidedBy, failureMessage: ASSISTANT_REVOKED_DENIAL });
  return waiting;
}

/** Revokes a key at once. Any Coach may revoke any key; its waiting requests are denied and the owner is told. */
export const revokeKey = mutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ctx.db.get(args.keyId);
    if (!key) throw new ConvexError("This assistant key was not found. Reload to see the keys.");
    if (key.revokedAt !== undefined) return null;
    const now = Date.now();
    await ctx.db.patch(key._id, { revokedAt: now });
    const waiting = await denyWaitingRequests(ctx, key._id, coach._id, now);
    await audit(ctx, coach, "assistantKeys", key._id, "revokeAssistantKey", null, { revokedAt: now, deniedRequests: waiting.length, ownerId: key.coachId, revokedByOwner: key.coachId === coach._id });
    if (key.coachId !== coach._id) {
      await notifyUsers(ctx, { userIds: [key.coachId], title: "Assistant key revoked", body: `${coach.name} revoked your assistant key "${key.name}". It no longer works.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
    }
    return null;
  },
});

/** Shown to the Coach who tries to approve a request while its key is paused. */
export const ASSISTANT_PAUSED_APPROVAL = "This assistant key is paused, so this request can’t be approved yet. Resume the key on Admin → Assistant keys, then approve it. Nothing was changed.";

/** Pauses a working key at once: every call is refused until a Coach resumes it. Any Coach may pause any key; the owner is told. */
export const pauseKey = mutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ctx.db.get(args.keyId);
    if (!key) throw new ConvexError("This assistant key was not found. Reload to see the keys.");
    if (key.revokedAt !== undefined) throw new ConvexError("This assistant key was revoked, so it can’t be paused.");
    if (key.pausedAt !== undefined) return null;
    const now = Date.now();
    await ctx.db.patch(key._id, { pausedAt: now, pausedBy: coach._id, pausedReason: undefined });
    await audit(ctx, coach, "assistantKeys", key._id, "pauseAssistantKey", null, { pausedAt: now, ownerId: key.coachId, pausedByOwner: key.coachId === coach._id });
    if (key.coachId !== coach._id) {
      await notifyUsers(ctx, { userIds: [key.coachId], title: "Assistant key paused", body: `${coach.name} paused your assistant key “${key.name}”. It won’t work until a Coach resumes it on Admin → Assistant keys.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
    }
    return null;
  },
});

/** Resumes a paused key. Unusual-use counting starts again from now, so the use that paused it does not pause it again. */
export const resumeKey = mutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ctx.db.get(args.keyId);
    if (!key) throw new ConvexError("This assistant key was not found. Reload to see the keys.");
    if (key.revokedAt !== undefined) throw new ConvexError("This assistant key was revoked, so it can’t be resumed. Create a new key instead.");
    if (key.pausedAt === undefined) return null;
    const now = Date.now();
    await ctx.db.patch(key._id, { pausedAt: undefined, pausedBy: undefined, pausedReason: undefined, usageCheckedFrom: now, refusalHour: undefined, refusalCount: undefined, readHours: undefined });
    await audit(ctx, coach, "assistantKeys", key._id, "resumeAssistantKey", { pausedAt: key.pausedAt }, { resumedAt: now, ownerId: key.coachId, resumedByOwner: key.coachId === coach._id });
    if (key.coachId !== coach._id) {
      await notifyUsers(ctx, { userIds: [key.coachId], title: "Assistant key resumed", body: `${coach.name} resumed your assistant key “${key.name}”. It works again.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
    }
    return null;
  },
});

// ---------- Coach app: pending requests and activity ----------

const pendingSummary = v.object({
  requestId: v.id("assistantRequests"), keyId: v.id("assistantKeys"), keyName: v.string(), operation: v.string(), operationLabel: v.string(),
  category: assistantCategoryValidator, sensitive: v.boolean(), ...previewFields, createdAt: v.number(), expiresAt: v.number(), background: v.boolean(), keyPaused: v.boolean(),
});

/** Requests from this Coach's keys waiting for approval, oldest first, each with its server-built question, note and details. `now` (the browser's clock) hides ones that already expired. */
export const listPendingRequests = query({
  args: { now: v.number() }, returns: v.array(pendingSummary),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const rows = await ctx.db.query("assistantRequests").withIndex("by_coachId_and_status_and_createdAt", q => q.eq("coachId", coach._id).eq("status", "pending")).take(100);
    const out = [];
    for (const row of rows) {
      if (row.expiresAt <= args.now || !isAssistantOperationName(row.operation)) continue;
      const key = await ctx.db.get(row.keyId);
      const info = ASSISTANT_OPERATIONS[row.operation];
      if (info.category === "requests") continue;
      out.push({ requestId: row._id, keyId: row.keyId, keyName: key?.name ?? "Deleted key", operation: row.operation, operationLabel: info.label, category: info.category, sensitive: isSensitiveOperation(row.operation), preview: row.preview, previewNote: row.previewNote ?? [], previewLines: row.previewLines ?? [], createdAt: row.createdAt, expiresAt: row.expiresAt, background: ASSISTANT_BACKGROUND_OPERATIONS.includes(row.operation), keyPaused: key?.pausedAt !== undefined });
    }
    return out;
  },
});

const activityItem = v.union(
  v.object({
    kind: v.literal("request"), requestId: v.id("assistantRequests"), operation: v.string(), operationLabel: v.string(),
    status: v.union(v.literal("approved"), v.literal("denied"), v.literal("expired"), v.literal("failed"), v.literal("done")),
    preview: v.string(), previewNote: v.array(v.string()), at: v.number(), failureMessage: v.union(v.string(), v.null()),
  }),
  v.object({
    kind: v.literal("alert"), alertId: v.id("assistantAlerts"), alertKind: v.union(v.literal("manyReads"), v.literal("refusals"), v.literal("afterQuiet"), v.literal("manyRequests")),
    message: v.string(), autoPaused: v.boolean(), at: v.number(),
  }),
);

/** One of this Coach's keys: its latest answered, expired and failed requests, the changes it made right away and its unusual-use alerts, newest first. */
export const keyActivity = query({
  args: { keyId: v.id("assistantKeys"), now: v.number() }, returns: v.array(activityItem),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ownKey(ctx, coach, args.keyId);
    const rows = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_createdAt", q => q.eq("keyId", key._id)).order("desc").take(ACTIVITY_LIMIT + PENDING_PER_KEY);
    const out = [];
    for (const row of rows) {
      if (out.length >= ACTIVITY_LIMIT || !isAssistantOperationName(row.operation)) continue;
      const status = row.status === "pending" ? (row.expiresAt <= args.now ? "expired" as const : null) : row.status;
      if (status === null) continue;
      out.push({ kind: "request" as const, requestId: row._id, operation: row.operation, operationLabel: ASSISTANT_OPERATIONS[row.operation].label, status, preview: row.preview, previewNote: row.previewNote ?? [], at: row.decidedAt ?? row.expiresAt, failureMessage: row.failureMessage ?? null });
    }
    const alerts = await ctx.db.query("assistantAlerts").withIndex("by_keyId_and_createdAt", q => q.eq("keyId", key._id)).order("desc").take(ACTIVITY_LIMIT);
    const items = [...out, ...alerts.map(alert => ({ kind: "alert" as const, alertId: alert._id, alertKind: alert.kind, message: alert.message, autoPaused: alert.autoPaused, at: alert.createdAt }))];
    return items.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_LIMIT);
  },
});

async function pendingRequestFor(ctx: MutationCtx, coach: AppUser, requestId: Id<"assistantRequests">) {
  const request = await ctx.db.get(requestId);
  if (!request || request.coachId !== coach._id) throw new ConvexError("That request expired or was already answered. Nothing was changed. If it's still needed, ask the assistant to send it again.");
  if (request.status !== "pending") throw new ConvexError("That request expired or was already answered. Nothing was changed. If it's still needed, ask the assistant to send it again.");
  return request;
}

/** Runs an approved request after checking again that the key, the Coach, the scope and the record still allow it. */
export const executeApproved = internalMutation({
  args: { requestId: v.id("assistantRequests"), approverId: v.id("appUsers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const request = await ctx.db.get(args.requestId);
    if (!request || request.status !== "pending") throw new ConvexError("That request expired or was already answered. Nothing was changed.");
    const { key, coach } = await liveKey(ctx, await ctx.db.get(request.keyId), now);
    if (coach._id !== args.approverId) throw new ConvexError("Only the Coach who owns this assistant key can approve its requests.");
    const operation = operationOrThrow(request.operation);
    if (isReadOperation(operation)) throw new ConvexError("This request doesn't change anything, so there's nothing to approve.");
    requireScope(key, operation, "write");
    const op = writeOperation(operation);
    const parsed = parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, JSON.parse(request.argsJson));
    // Approval runs exactly what the Coach saw: the question, note, details and the records behind them must be unchanged.
    const preview = await op.preview(ctx, coach, parsed, { keyId: key._id });
    const unchanged = await op.fingerprint(ctx, parsed) === request.revision && preview.summary === request.preview
      && JSON.stringify(preview.note) === JSON.stringify(request.previewNote ?? []) && JSON.stringify(preview.lines) === JSON.stringify(request.previewLines ?? null);
    if (!unchanged) throw new ConvexError(ASSISTANT_CHANGED_SINCE);
    markAssistantRun(ctx, { keyId: key._id, keyName: key.name, approval: "coach" });
    const result = await op.run(ctx, coach, parsed, { keyId: key._id });
    await ctx.db.patch(request._id, { status: "approved", decidedAt: now, decidedBy: coach._id, resultJson: JSON.stringify(result ?? null) });
    await auditKeyAction(ctx, coach, key, "assistantRequestApproved", { requestId: request._id, operation, args: parsed }, "coach");
    return null;
  },
});

function errorMessage(error: unknown) {
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (typeof data === "string") return data;
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string") return data.message;
  }
  return "Venom Status couldn't make this change. Nothing was changed. Try again, or make the change yourself.";
}

/** The app's own next step ("Reload…", "…review again") means nothing on an approval card; the Coach asks the assistant instead. */
const COACH_NEXT_STEP = "Wait a moment, then ask the assistant to send it again.";
/**
 * The app's refusals about a repeating series' state or a date (convex/eventSeries.ts). The same request would be refused
 * again, so the Coach is told to have the assistant ask afresh. Whole messages only; a test raises each from the app.
 */
const SERIES_REFUSALS: ReadonlySet<string> = new Set([
  "This series is no longer available. Reload to see the latest.",
  "This series needs review or has ended. Reload to see the latest.",
  "This series needs review or was canceled. Reload to see the latest.",
  "That date isn't a meeting in this series. Reload and choose a meeting.",
  "Choose a meeting after today. Change earlier meetings one at a time.",
  "Attendance has already been taken for a meeting on or after that date. Choose a later meeting.",
  "Attendance has already been taken for a meeting after that date. Choose a later end date.",
  "Start the series today or later.",
  "Choose today or a later date.",
]);
const SERIES_NEXT_STEP = "Ask the assistant to look again and send a new request.";
export function coachFacingFailure(message: string) {
  const sentences = message.match(/[^.!?]+[.!?]*/g)?.map(part => part.trim()).filter(Boolean) ?? [message];
  const kept = sentences.filter(sentence => !/\breload\b/i.test(sentence) && !/\breview\b.*\bagain\b/i.test(sentence));
  if (SERIES_REFUSALS.has(message)) return [...kept, SERIES_NEXT_STEP].join(" ");
  return kept.length === sentences.length ? message : [...kept, COACH_NEXT_STEP].join(" ");
}

/** Coach text when the key itself can't act any more; null when it still can. */
async function keyProblem(ctx: MutationCtx, request: Request, now: number) {
  if (!assistantKeysEnabled()) return `${ASSISTANT_KEYS_OFF} Nothing was changed.`;
  const key = await ctx.db.get(request.keyId);
  if (!key || key.revokedAt !== undefined) return "This assistant key was revoked, so nothing was changed.";
  if (key.expiresAt <= now) return "This assistant key has expired, so nothing was changed. Renew it on Admin → Assistant keys, then ask the assistant to send the request again.";
  return null;
}

/** Approves a waiting request. The change runs now, as the Coach; if the app refuses it, the request is marked failed with the reason. */
export const approvePendingRequest = mutation({
  args: { requestId: v.id("assistantRequests") },
  returns: v.object({ status: v.union(v.literal("approved"), v.literal("failed"), v.literal("expired")), failureMessage: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const request = await pendingRequestFor(ctx, coach, args.requestId);
    const now = Date.now();
    if (request.expiresAt <= now) {
      await ctx.db.patch(request._id, { status: "expired", decidedAt: now });
      return { status: "expired" as const, failureMessage: "That request expired before it was approved. Nothing was changed. If it's still needed, ask the assistant to send it again." };
    }
    // A paused key's requests stay waiting (not failed), so they can be approved after the key is resumed.
    const owningKey = await ctx.db.get(request.keyId);
    if (owningKey?.pausedAt !== undefined) throw new ConvexError(ASSISTANT_PAUSED_APPROVAL);
    const fail = async (failureMessage: string) => {
      await ctx.db.patch(request._id, { status: "failed", decidedAt: now, decidedBy: coach._id, failureMessage });
      await audit(ctx, coach, "assistantRequests", request._id, "assistantRequestFailed", null, { operation: request.operation, failureMessage });
      return { status: "failed" as const, failureMessage };
    };
    const problem = await keyProblem(ctx, request, now);
    if (problem) return await fail(problem);
    try {
      // A nested mutation: if the change is refused, its writes roll back and the refusal is recorded below.
      await ctx.runMutation(assistantRefs.executeApproved, { requestId: request._id, approverId: coach._id });
      return { status: "approved" as const, failureMessage: null };
    } catch (error) {
      return await fail(coachFacingFailure(errorMessage(error)));
    }
  },
});

export const denyPendingRequest = mutation({
  args: { requestId: v.id("assistantRequests") }, returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const request = await pendingRequestFor(ctx, coach, args.requestId);
    await ctx.db.patch(request._id, { status: "denied", decidedAt: Date.now(), decidedBy: coach._id });
    await audit(ctx, coach, "assistantRequests", request._id, "assistantRequestDenied", null, { operation: request.operation, keyId: request.keyId });
    return null;
  },
});

// ---------- Scheduled work ----------

/** Daily: reminds each owning Coach 7 days and 1 day before a working key expires. Safe to run more than once. */
export const sendExpiryReminders = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    if (!assistantKeysEnabled()) return null;
    const now = Date.now();
    const windows = ASSISTANT_EXPIRY_REMINDER_DAYS.map((days, index) => ({ days, from: now + (ASSISTANT_EXPIRY_REMINDER_DAYS[index + 1] ?? 0) * DAY_MS, to: now + days * DAY_MS }));
    for (const window of windows) {
      const keys = await ctx.db.query("assistantKeys").withIndex("by_expiresAt", q => q.gt("expiresAt", window.from).lte("expiresAt", window.to)).take(200);
      for (const key of keys) {
        if (key.revokedAt !== undefined) continue;
        const coach = await ctx.db.get(key.coachId);
        if (!coach?.active || coach.role !== "coach") continue;
        const days = window.days === 1 ? "1 day" : `${window.days} days`;
        await notifyUsers(ctx, {
          userIds: [coach._id], title: "Assistant key expires soon", body: `Your assistant key "${key.name}" expires in ${days} or less. Renew it in Venom Status to keep it working.`,
          url: ASSISTANT_KEYS_PATH, category: "staff", dedupeKey: `assistantKeyExpiry:${key._id}:${key.expiresAt}:${window.days}`,
        });
      }
    }
    return null;
  },
});

/** Counts one refused call (401, 403 or 422) for a key, for the repeated-refusals alert. Called by the HTTP layer; never fails a request. */
export const recordRefusal = internalMutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    await countRefusal(ctx, args.keyId, Date.now());
    return null;
  },
});

/** Hourly: looks at each recently used working key and schedules its own unusual-use check (one small job per key). Does nothing while keys are turned off. */
export const checkUnusualUse = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    if (!assistantKeysEnabled()) return null;
    const now = Date.now();
    // Only keys used in the last day, through their own index, so unused, revoked and long-expired keys never crowd them out.
    const keys = await ctx.db.query("assistantKeys").withIndex("by_lastUsedAt", q => q.gt("lastUsedAt", now - DAY_MS)).take(500);
    for (const key of keys) {
      if (key.revokedAt !== undefined || key.pausedAt !== undefined || key.expiresAt <= now) continue;
      await ctx.scheduler.runAfter(0, assistantRefs.checkKeyUsage, { keyId: key._id });
    }
    return null;
  },
});

/** One key's unusual-use check: tells the owner once per kind per day, and pauses the key on a severe trip. */
export const checkKeyUsageNow = internalMutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    if (!assistantKeysEnabled()) return null;
    await checkKeyUsage(ctx, args.keyId, Date.now());
    return null;
  },
});

/** Hourly: marks waiting requests past their 24 hours as expired. */
export const expirePendingRequests = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    const now = Date.now();
    const rows = await ctx.db.query("assistantRequests").withIndex("by_status_and_expiresAt", q => q.eq("status", "pending").lte("expiresAt", now)).take(SWEEP_BATCH);
    for (const row of rows) await ctx.db.patch(row._id, { status: "expired", decidedAt: now });
    if (rows.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, assistantRefs.expirePendingRequests, {});
    return null;
  },
});
