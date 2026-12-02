import { RateLimiter, MINUTE, HOUR } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  ASSISTANT_CATEGORIES, ASSISTANT_EXPIRY_DAYS, ASSISTANT_EXPIRY_REMINDER_DAYS, ASSISTANT_KEY_NAME_MAX, ASSISTANT_KEYS_PATH, ASSISTANT_KEYS_PER_COACH,
  ASSISTANT_MAX_LEVEL, ASSISTANT_OPERATIONS, ASSISTANT_PREVIEW_MAX_LINES, ASSISTANT_REQUEST_TTL_MS, ASSISTANT_TOKEN_PREFIX, ASSISTANT_TOKEN_VISIBLE_LENGTH, ASSISTANT_CATEGORY_INFO, DAY_MS,
  isAssistantOperationName, isSensitiveOperation, levelAllows, levelWithinMax, operationNeedsApproval,
  type AssistantOperationName, type AssistantPreview, type AssistantScopes,
} from "../shared/assistant-keys";
import { audit, requireRole, viewer, type AppUser } from "./lib/access";
import { markAssistantRun } from "./lib/assistantAudit";
import { assistantCategoryValidator, assistantExpiryValidator, assistantModeValidator, assistantRequestStatusValidator, assistantScopesValidator } from "./lib/assistantKeyValidators";
import { assistantError, isReadOperation, parseAssistantArgs, readOperation, writeOperation, type WriteOperation } from "./lib/assistantOperations";
import { newToken, tokenHash } from "./lib/invitationIdentity";
import { requireMaintenanceAccess } from "./lib/maintenanceAccess";
import { requireDeveloperAccountAllowed } from "./lib/developerSignIn";
import { notifyUsers } from "./lib/notify";
import { assistantRefs } from "./lib/assistantRefs";

type Ctx = QueryCtx | MutationCtx;
type Key = Doc<"assistantKeys">;

/** Per-key limits: requests of any kind, and writes (run right away or sent for approval). */
const limiter = new RateLimiter(components.rateLimiter, {
  assistantRequest: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  assistantWrite: { kind: "token bucket", rate: 30, period: HOUR, capacity: 10 },
});
/** Most requests one key may have waiting for approval at once. */
const PENDING_PER_KEY = 20;
/** lastUsedAt is refreshed at most this often, so a busy bot doesn't rewrite its key on every request. */
const LAST_USED_GRANULARITY_MS = MINUTE;
const SWEEP_BATCH = 100;

// ---------- Key and Coach validity (fails closed) ----------

/** The key's Coach, if the key still works at `now`; otherwise a plain-language 401. */
async function liveKey(ctx: Ctx, key: Key | null, now: number): Promise<{ key: Key; coach: AppUser }> {
  if (!key) throw assistantError("unauthorized", "This assistant key isn't recognized on this Venom Status deployment.", "Check that the key was copied in full and belongs to this deployment (a development key works only on development). A Coach can create a new key in Venom Status.");
  if (key.revokedAt !== undefined) throw assistantError("unauthorized", `The assistant key "${key.name}" was revoked.`, "Ask the Coach who owns it for a new key.");
  if (key.expiresAt <= now) throw assistantError("unauthorized", `The assistant key "${key.name}" has expired.`, "The Coach who owns it can renew it in Venom Status.");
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
  if (needed === "write" && !levelWithinMax(category, "write")) throw assistantError("forbidden", `${ASSISTANT_CATEGORY_INFO[category].label} can't be changed with an assistant key.`, "Make this change in Venom Status yourself.");
  if (!levelAllows(key.scopes[category], needed)) {
    throw assistantError("forbidden", `The assistant key "${key.name}" doesn't have ${needed} access to ${ASSISTANT_CATEGORY_INFO[category].label}.`, `The Coach who owns the key can give it ${needed} access to ${ASSISTANT_CATEGORY_INFO[category].label} in Venom Status.`);
  }
}

function operationOrThrow(name: string): AssistantOperationName {
  if (!isAssistantOperationName(name)) throw assistantError("not_found", `There's no assistant operation called "${name}". Some actions, like changing keys, roles or seasons, are never available to an assistant.`, "GET /assistant/v1/operations lists what this key can do.");
  return name;
}

/** Shown to the Coach (and returned to the assistant) when the records moved between the request and the approval. */
export const ASSISTANT_CHANGED_SINCE = "This changed after the assistant asked, so nothing was changed. Ask the assistant to check again and send a new request.";

/** Builds the preview the Coach approves, refusing one too long to review. */
async function buildPreview(ctx: Ctx, op: WriteOperation, coach: AppUser, args: Record<string, unknown>): Promise<AssistantPreview> {
  const preview = await op.preview(ctx, coach, args);
  if (preview.lines.length > ASSISTANT_PREVIEW_MAX_LINES) {
    throw assistantError("bad_request", `This change affects ${preview.lines.length} items, more than the ${ASSISTANT_PREVIEW_MAX_LINES} one request can show.`, "Split it into smaller requests.");
  }
  return preview;
}

async function auditKeyAction(ctx: MutationCtx, coach: AppUser, key: Key, action: string, after: unknown) {
  markAssistantRun(ctx, { keyId: key._id, keyName: key.name });
  await audit(ctx, coach, "assistantKeys", key._id, action, null, after);
}

// ---------- HTTP support (internal; called by convex/assistantHttp.ts) ----------

/** Step 1 of every HTTP request: finds the key by hash, applies the rate limit and records use. Commits even if the operation later fails. */
export const authorizeRequest = internalMutation({
  args: { tokenHash: v.string(), operation: v.optional(v.string()), argsJson: v.optional(v.string()) },
  returns: v.object({
    keyId: v.id("assistantKeys"), keyName: v.string(), keyPrefix: v.string(), coachName: v.string(), scopes: assistantScopesValidator, confirmationMode: assistantModeValidator,
    createdAt: v.number(), expiresAt: v.number(), lastUsedAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const { key, coach } = await liveKey(ctx, await keyByHash(ctx, args.tokenHash), now);
    const limit = await limiter.limit(ctx, "assistantRequest", { key: key._id });
    if (!limit.ok) throw assistantError("rate_limited", "This assistant key sent too many requests in the last minute.", "Wait a moment, then try again.", limit.retryAfter);
    if (key.lastUsedAt === undefined || now - key.lastUsedAt >= LAST_USED_GRANULARITY_MS) await ctx.db.patch(key._id, { lastUsedAt: now });
    // Reads are recorded here (they write nothing else); writes are recorded where they run or wait for approval.
    if (args.operation !== undefined && isAssistantOperationName(args.operation) && isReadOperation(args.operation)) {
      await auditKeyAction(ctx, coach, key, "assistantRead", { operation: args.operation, args: args.argsJson ? JSON.parse(args.argsJson) : {} });
    }
    return { keyId: key._id, keyName: key.name, keyPrefix: key.prefix, coachName: coach.name, scopes: key.scopes, confirmationMode: key.confirmationMode, createdAt: key.createdAt, expiresAt: key.expiresAt, lastUsedAt: key.lastUsedAt ?? null };
  },
});

/** Runs a read operation as the key's Coach. */
export const runRead = internalQuery({
  args: { keyId: v.id("assistantKeys"), operation: v.string(), args: v.any(), now: v.number() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const { key, coach } = await liveKey(ctx, await ctx.db.get(args.keyId), args.now);
    const operation = operationOrThrow(args.operation);
    if (!isReadOperation(operation)) throw assistantError("bad_request", `"${operation}" changes data, so it isn't a read.`, "Send it to POST /assistant/v1/run as a write.");
    requireScope(key, operation, "read");
    const parsed = parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, args.args);
    return await readOperation(operation).run({ ctx, actor: coach, args: parsed, scopes: key.scopes, now: args.now });
  },
});

const runWriteResult = v.union(
  v.object({ status: v.literal("done"), operation: v.string(), result: v.any() }),
  v.object({ status: v.literal("preview"), operation: v.string(), preview: v.string(), previewLines: v.array(v.string()), needsApproval: v.boolean() }),
  v.object({ status: v.literal("pending"), operation: v.string(), requestId: v.id("assistantRequests"), preview: v.string(), previewLines: v.array(v.string()), expiresAt: v.number() }),
);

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
    const { summary: preview, lines: previewLines } = await buildPreview(ctx, op, coach, parsed);
    const needsApproval = operationNeedsApproval(key.confirmationMode, operation);
    // A change the app would refuse is refused now, with the app's own message, instead of reaching the Coach.
    if (args.dryRun || needsApproval) await checkWithApp(ctx, key._id, operation, parsed);
    if (args.dryRun) return { status: "preview" as const, operation, preview, previewLines, needsApproval };
    const limit = await limiter.limit(ctx, "assistantWrite", { key: key._id });
    if (!limit.ok) throw assistantError("rate_limited", "This assistant key made too many changes in the last hour.", "Wait, then try again.", limit.retryAfter);
    if (needsApproval) {
      const waiting = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_status", q => q.eq("keyId", key._id).eq("status", "pending")).take(PENDING_PER_KEY);
      if (waiting.length >= PENDING_PER_KEY) throw assistantError("rate_limited", `The assistant key "${key.name}" already has ${PENDING_PER_KEY} requests waiting for approval.`, "Wait for the Coach to approve or deny them, then try again.");
      const expiresAt = now + ASSISTANT_REQUEST_TTL_MS;
      const revision = await op.fingerprint(ctx, parsed);
      const requestId = await ctx.db.insert("assistantRequests", { keyId: key._id, coachId: coach._id, operation, argsJson: JSON.stringify(parsed), preview, previewLines, revision, status: "pending", createdAt: now, expiresAt });
      await auditKeyAction(ctx, coach, key, "assistantRequestCreated", { requestId, operation, args: parsed });
      // Push text reaches lock screens: name the key and the kind of change only, never the preview's student names or amounts.
      await notifyUsers(ctx, { userIds: [coach._id], title: "Assistant request needs your approval", body: `Your assistant key "${key.name}" wants to: ${ASSISTANT_OPERATIONS[operation].label}. Open Venom Status to approve or deny it.`, url: `${ASSISTANT_KEYS_PATH}?request=${requestId}`, category: "staff" });
      return { status: "pending" as const, operation, requestId, preview, previewLines, expiresAt };
    }
    markAssistantRun(ctx, { keyId: key._id, keyName: key.name });
    const result = await op.run(ctx, coach, parsed);
    await auditKeyAction(ctx, coach, key, "assistantWrite", { operation, args: parsed });
    return { status: "done" as const, operation, result: result ?? null };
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
    await writeOperation(operation).run(ctx, coach, parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, args.args));
    throw new ConvexError({ [TRIAL_PASSED]: true });
  },
});

function trialPassed(error: unknown) {
  return error instanceof ConvexError && !!error.data && typeof error.data === "object" && (error.data as Record<string, unknown>)[TRIAL_PASSED] === true;
}

/** Tries the change and rolls it back; a refusal becomes a 409 or 422 carrying the app's own message. */
async function checkWithApp(ctx: MutationCtx, keyId: Id<"assistantKeys">, operation: AssistantOperationName, args: Record<string, unknown>) {
  try {
    await ctx.runMutation(assistantRefs.trialWrite, { keyId, operation, args });
  } catch (error) {
    if (trialPassed(error)) return;
    if (error instanceof ConvexError && error.data && typeof error.data === "object" && "code" in error.data) throw error;
    const message = errorMessage(error);
    if (/changed since|changed after|changed or is still/i.test(message)) throw assistantError("conflict", message, "Read the records again to get their latest state, then send a new request. Nothing was changed.");
    throw assistantError("rejected", message, "Nothing was changed and nothing was sent to the Coach. Fix what the message describes, or ask the Coach to do it in Venom Status.");
  }
  throw assistantError("server_error", "Venom Status couldn't check this change.", "Try again in a minute. If it keeps happening, tell the Coach.");
}

const requestStatusResult = v.object({
  requestId: v.id("assistantRequests"), operation: v.string(), status: assistantRequestStatusValidator, preview: v.string(), previewLines: v.array(v.string()), createdAt: v.number(), expiresAt: v.number(),
  decidedAt: v.union(v.number(), v.null()), result: v.any(), failureMessage: v.union(v.string(), v.null()),
});

/** A pending request's status, visible only to the key that made it. */
export const requestStatus = internalQuery({
  args: { keyId: v.id("assistantKeys"), requestId: v.string(), now: v.number() },
  returns: requestStatusResult,
  handler: async (ctx, args) => {
    const { key } = await liveKey(ctx, await ctx.db.get(args.keyId), args.now);
    const id = ctx.db.normalizeId("assistantRequests", args.requestId);
    const request = id ? await ctx.db.get(id) : null;
    if (!request || request.keyId !== key._id) throw assistantError("not_found", "There's no request with that id for this assistant key.", "Use the requestId returned by POST /assistant/v1/run.");
    const status = request.status === "pending" && request.expiresAt <= args.now ? "expired" as const : request.status;
    return { requestId: request._id, operation: request.operation, status, preview: request.preview, previewLines: request.previewLines ?? [], createdAt: request.createdAt, expiresAt: request.expiresAt, decidedAt: request.decidedAt ?? null, result: request.resultJson ? JSON.parse(request.resultJson) : null, failureMessage: request.failureMessage ?? null };
  },
});

// ---------- Coach app: keys ----------

async function requireCoach(ctx: Ctx) {
  const coach = await viewer(ctx);
  requireRole(coach, "coach");
  return coach;
}

async function ownKey(ctx: Ctx, coach: AppUser, keyId: Id<"assistantKeys">) {
  const key = await ctx.db.get(keyId);
  if (!key || key.coachId !== coach._id) throw new ConvexError("This assistant key was not found. Reload to see your keys.");
  return key;
}

function cleanName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > ASSISTANT_KEY_NAME_MAX) throw new ConvexError(`Give the key a name of 1 to ${ASSISTANT_KEY_NAME_MAX} characters, like the device it's for.`);
  return trimmed;
}

/** Owner rules for scopes: every category set, and none above its maximum (health is read only at most). */
function cleanScopes(scopes: AssistantScopes): AssistantScopes {
  for (const category of ASSISTANT_CATEGORIES) {
    if (!levelWithinMax(category, scopes[category])) throw new ConvexError(`${ASSISTANT_CATEGORY_INFO[category].label} can be ${ASSISTANT_MAX_LEVEL[category] === "read" ? "read" : "changed"} at most. Choose a lower access level.`);
  }
  return scopes;
}

const keySummary = v.object({
  keyId: v.id("assistantKeys"), name: v.string(), prefix: v.string(), scopes: assistantScopesValidator, confirmationMode: assistantModeValidator,
  createdAt: v.number(), lastUsedAt: v.union(v.number(), v.null()), expiresAt: v.number(), revokedAt: v.union(v.number(), v.null()),
  state: v.union(v.literal("active"), v.literal("expired"), v.literal("revoked")),
});

/** This Coach's keys, newest first. `now` is the browser's clock and only decides the "expired" label. */
export const listKeys = query({
  args: { now: v.number() }, returns: v.array(keySummary),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const keys = await ctx.db.query("assistantKeys").withIndex("by_coachId_and_createdAt", q => q.eq("coachId", coach._id)).order("desc").take(100);
    return keys.map(key => ({
      keyId: key._id, name: key.name, prefix: key.prefix, scopes: key.scopes, confirmationMode: key.confirmationMode, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt ?? null,
      expiresAt: key.expiresAt, revokedAt: key.revokedAt ?? null, state: key.revokedAt !== undefined ? "revoked" as const : key.expiresAt <= args.now ? "expired" as const : "active" as const,
    }));
  },
});

/** Creates a key. The full token is returned only here, once; the server keeps its SHA-256 and a short prefix. */
export const createKey = mutation({
  args: { name: v.string(), scopes: assistantScopesValidator, confirmationMode: assistantModeValidator, expiry: assistantExpiryValidator },
  returns: v.object({ keyId: v.id("assistantKeys"), token: v.string(), prefix: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const name = cleanName(args.name);
    const scopes = cleanScopes(args.scopes);
    const now = Date.now();
    const existing = await ctx.db.query("assistantKeys").withIndex("by_coachId_and_createdAt", q => q.eq("coachId", coach._id)).take(200);
    if (existing.filter(key => key.revokedAt === undefined && key.expiresAt > now).length >= ASSISTANT_KEYS_PER_COACH) throw new ConvexError(`You already have ${ASSISTANT_KEYS_PER_COACH} working assistant keys. Revoke one you no longer use, then try again.`);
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

/** Extends a key by the chosen period, from its current expiry (or from now, if it already expired). */
export const renewKey = mutation({
  args: { keyId: v.id("assistantKeys"), expiry: assistantExpiryValidator }, returns: v.object({ expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ownKey(ctx, coach, args.keyId);
    if (key.revokedAt !== undefined) throw new ConvexError("This assistant key was revoked, so it can't be renewed. Create a new key instead.");
    const expiresAt = Math.max(Date.now(), key.expiresAt) + ASSISTANT_EXPIRY_DAYS[args.expiry] * DAY_MS;
    await ctx.db.patch(key._id, { expiresAt });
    await audit(ctx, coach, "assistantKeys", key._id, "renewAssistantKey", { expiresAt: key.expiresAt }, { expiresAt });
    return { expiresAt };
  },
});

/** Revokes a key at once. Its waiting requests are denied. */
export const revokeKey = mutation({
  args: { keyId: v.id("assistantKeys") }, returns: v.null(),
  handler: async (ctx, args) => {
    const coach = await requireCoach(ctx);
    const key = await ownKey(ctx, coach, args.keyId);
    if (key.revokedAt !== undefined) return null;
    const now = Date.now();
    await ctx.db.patch(key._id, { revokedAt: now });
    const waiting = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_status", q => q.eq("keyId", key._id).eq("status", "pending")).take(PENDING_PER_KEY);
    for (const request of waiting) await ctx.db.patch(request._id, { status: "denied", decidedAt: now, decidedBy: coach._id, failureMessage: "The assistant key was revoked." });
    await audit(ctx, coach, "assistantKeys", key._id, "revokeAssistantKey", null, { revokedAt: now, deniedRequests: waiting.length });
    return null;
  },
});

// ---------- Coach app: pending requests ----------

const pendingSummary = v.object({
  requestId: v.id("assistantRequests"), keyId: v.id("assistantKeys"), keyName: v.string(), operation: v.string(), operationLabel: v.string(),
  category: assistantCategoryValidator, sensitive: v.boolean(), preview: v.string(), previewLines: v.array(v.string()), createdAt: v.number(), expiresAt: v.number(),
});

/** Requests from this Coach's keys waiting for approval, oldest first, each with its server-built summary and lines. `now` (the browser's clock) hides ones that already expired. */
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
      out.push({ requestId: row._id, keyId: row.keyId, keyName: key?.name ?? "Deleted key", operation: row.operation, operationLabel: info.label, category: info.category, sensitive: isSensitiveOperation(row.operation), preview: row.preview, previewLines: row.previewLines ?? [], createdAt: row.createdAt, expiresAt: row.expiresAt });
    }
    return out;
  },
});

async function pendingRequestFor(ctx: MutationCtx, coach: AppUser, requestId: Id<"assistantRequests">) {
  const request = await ctx.db.get(requestId);
  if (!request || request.coachId !== coach._id) throw new ConvexError("This assistant request was not found. Reload to see waiting requests.");
  if (request.status !== "pending") throw new ConvexError("This assistant request was already decided. Reload to see waiting requests.");
  return request;
}

/** Runs an approved request after checking again that the key, the Coach, the scope and the record still allow it. */
export const executeApproved = internalMutation({
  args: { requestId: v.id("assistantRequests"), approverId: v.id("appUsers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const request = await ctx.db.get(args.requestId);
    if (!request || request.status !== "pending") throw new ConvexError("This assistant request was already decided. Reload to see waiting requests.");
    const { key, coach } = await liveKey(ctx, await ctx.db.get(request.keyId), now);
    if (coach._id !== args.approverId) throw new ConvexError("Only the Coach who owns this assistant key can approve its requests.");
    const operation = operationOrThrow(request.operation);
    if (isReadOperation(operation)) throw new ConvexError("This request doesn't change anything, so there's nothing to approve.");
    requireScope(key, operation, "write");
    const op = writeOperation(operation);
    const parsed = parseAssistantArgs(ctx, ASSISTANT_OPERATIONS[operation].args, JSON.parse(request.argsJson));
    // Approval runs exactly what the Coach saw: the preview and the records behind it must be unchanged.
    const preview = await op.preview(ctx, coach, parsed);
    const unchanged = await op.fingerprint(ctx, parsed) === request.revision && preview.summary === request.preview
      && JSON.stringify(preview.lines) === JSON.stringify(request.previewLines ?? null);
    if (!unchanged) throw new ConvexError(ASSISTANT_CHANGED_SINCE);
    markAssistantRun(ctx, { keyId: key._id, keyName: key.name });
    const result = await op.run(ctx, coach, parsed);
    await ctx.db.patch(request._id, { status: "approved", decidedAt: now, decidedBy: coach._id, resultJson: JSON.stringify(result ?? null) });
    await auditKeyAction(ctx, coach, key, "assistantRequestApproved", { requestId: request._id, operation, args: parsed });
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
      return { status: "expired" as const, failureMessage: "This request expired before it was approved. Nothing was changed." };
    }
    try {
      // A nested mutation: if the change is refused, its writes roll back and the refusal is recorded below.
      await ctx.runMutation(assistantRefs.executeApproved, { requestId: request._id, approverId: coach._id });
      return { status: "approved" as const, failureMessage: null };
    } catch (error) {
      const failureMessage = errorMessage(error);
      await ctx.db.patch(request._id, { status: "failed", decidedAt: now, decidedBy: coach._id, failureMessage });
      await audit(ctx, coach, "assistantRequests", request._id, "assistantRequestFailed", null, { operation: request.operation, failureMessage });
      return { status: "failed" as const, failureMessage };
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
