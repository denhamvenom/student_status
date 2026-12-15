import { RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { canPhoneUpload, requireMediaRole, type PhoneUploadSetting } from "../lib/mediaAccess";
import {
  checkStart, DAILY_BYTES, DAY_MS, isPlausibleEtag, listedPartsMatch, MAX_OPEN_SESSIONS, MAX_PARTS_PER_CALL, MAX_SWEEP_FAILURES, PART_SIZE, partLength,
  CHECK_STALE_MS, SESSION_MS, SWEEP_BATCH, uploadError,
} from "../lib/mediaUpload";
import { mediaAssetErrorCodeValidator, type MediaAssetErrorCode } from "../lib/mediaValidators";
import { mapR2Failure, newR2Key, PART_URL_SECONDS, type R2Client, type R2Part } from "../lib/r2";
import { r2EnvConfigured, r2FromEnv } from "../lib/r2Env";

// R2 multipart video upload (IMPLEMENTATION.md 6.7). Every function that calls R2 is an action (A-L4); each one starts with an internal query
// that runs `requireMediaRole` on the STORED role, so access is decided before R2 is touched. Only `recordPart` is a mutation, and it never calls R2.
// Nothing here puts the secret, a presigned URL or `r2Key` in an error, a return value, an audit row or a log: the only error a client sees is
// `uploadError(code)` (a mapped code with a fixed message), and part URLs are returned only by `partUrls`, to the session's owner.

const limiter = new RateLimiter(components.rateLimiter, {
  mediaUploadBytes: { kind: "fixed window", rate: DAILY_BYTES, period: DAY_MS },
});

type Ctx = QueryCtx | MutationCtx;
type OwnSession = { sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; bytes: number; partCount: number; savedParts: number[] };
type StartResult = { sessionId: Id<"uploadSessions">; assetId: Id<"mediaAssets">; partSize: number; partCount: number; expiresAt: number };
type PartUrlsResult = { urls: Array<{ partNumber: number; url: string; contentLength: number; expiresAt: number }>; savedParts: number[] };
type CompleteResult = { assetId: Id<"mediaAssets">; state: "checking" };
type Opened = { ok: true; sessionId: Id<"uploadSessions">; assetId: Id<"mediaAssets">; expiresAt: number } | { ok: false; code: "too_many_open" | "daily_limit" };
type SweepWork = { sessions: Array<{ sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; sweepFailures: number }>; assets: Array<{ assetId: Id<"mediaAssets">; r2Key: string; state: "checking" | "failed" }>; more: boolean };
const videoTypeValidator = v.union(v.literal("video/mp4"), v.literal("video/quicktime"));

/** Q24 (A-L3): who may phone-upload follows `mediaSettings.phoneUpload`, read here on the server. No settings row means "editors". */
async function requirePhoneUpload(ctx: Ctx, user: Doc<"appUsers">, role: Awaited<ReturnType<typeof requireMediaRole>>["role"]): Promise<void> {
  const row = await ctx.db.query("mediaSettings").withIndex("by_key", q => q.eq("key", "team")).unique();
  const setting: PhoneUploadSetting = row?.phoneUpload ?? "editors";
  if (!canPhoneUpload(user, role, setting)) throw uploadError("phone_upload_off");
}

/** The caller's own live session, or a refusal. A missing session and someone else's look the same (`session_not_found`). */
async function ownLiveSession(ctx: Ctx, userId: Id<"appUsers">, sessionId: Id<"uploadSessions">, now: number, allowed: ReadonlyArray<Doc<"uploadSessions">["state"]>): Promise<Doc<"uploadSessions">> {
  const session = await ctx.db.get(sessionId);
  if (!session || session.userId !== userId) throw uploadError("session_not_found");
  if (!allowed.includes(session.state)) throw uploadError("session_closed");
  if (session.expiresAt <= now) throw uploadError("upload_expired");
  return session;
}

async function openCount(ctx: Ctx, userId: Id<"appUsers">, now: number): Promise<number> {
  let open = 0;
  for (const state of ["uploading", "completing"] as const) {
    const rows = await ctx.db.query("uploadSessions").withIndex("by_userId_and_state", q => q.eq("userId", userId).eq("state", state)).take(MAX_OPEN_SESSIONS + 8);
    open += rows.filter(row => row.expiresAt > now).length;
  }
  return open;
}

function r2OrRefuse(): R2Client {
  try { return r2FromEnv(); } catch (error) { throw uploadError(mapR2Failure(error).code); }
}
/** Runs one R2 call and turns any failure into a mapped client error. */
async function viaR2<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (error) { throw uploadError(mapR2Failure(error).code); }
}
/** Best-effort abort. A failure here is never shown or logged; the sweeper and R2's lifecycle rule are the backstops. Returns whether R2 confirmed. */
async function abortQuietly(r2: R2Client, key: string, uploadId: string): Promise<boolean> {
  try { await r2.abortMultipartUpload(key, uploadId); return true; } catch { return false; }
}

// ---------- Public functions ----------

export const start = action({
  args: { name: v.string(), mimeType: v.string(), bytes: v.number(), uploadedVia: v.optional(v.union(v.literal("share_target"), v.literal("picker"))) },
  returns: v.object({ sessionId: v.id("uploadSessions"), assetId: v.id("mediaAssets"), partSize: v.number(), partCount: v.number(), expiresAt: v.number() }),
  handler: async (ctx, args): Promise<StartResult> => {
    await ctx.runQuery(internal.media.uploads.startContext, { now: Date.now() });
    const check = checkStart(args);
    if (!check.ok) throw uploadError(check.code);
    const r2 = r2OrRefuse();
    const r2Key = newR2Key();
    const r2UploadId = await viaR2(() => r2.createMultipartUpload(r2Key, check.mimeType));
    let opened: Opened;
    try {
      opened = await ctx.runMutation(internal.media.uploads.openSession, { name: check.name, mimeType: check.mimeType, bytes: args.bytes, uploadedVia: args.uploadedVia, r2Key, r2UploadId });
    } catch (error) {
      await abortQuietly(r2, r2Key, r2UploadId);
      throw error;
    }
    if (!opened.ok) {
      await abortQuietly(r2, r2Key, r2UploadId);
      throw uploadError(opened.code);
    }
    return { sessionId: opened.sessionId, assetId: opened.assetId, partSize: PART_SIZE, partCount: check.partCount, expiresAt: opened.expiresAt };
  },
});

export const partUrls = action({
  args: { sessionId: v.id("uploadSessions"), partNumbers: v.array(v.number()) },
  returns: v.object({ urls: v.array(v.object({ partNumber: v.number(), url: v.string(), contentLength: v.number(), expiresAt: v.number() })), savedParts: v.array(v.number()) }),
  handler: async (ctx, args): Promise<PartUrlsResult> => {
    const session: OwnSession = await ctx.runQuery(internal.media.uploads.ownSession, { sessionId: args.sessionId, now: Date.now() });
    // Bounded, whole-number part numbers inside 1..partCount, no repeats (A-H1).
    const wanted = new Set(args.partNumbers);
    if (args.partNumbers.length < 1 || args.partNumbers.length > MAX_PARTS_PER_CALL || wanted.size !== args.partNumbers.length
      || args.partNumbers.some(n => !Number.isInteger(n) || n < 1 || n > session.partCount)) throw uploadError("bad_part");
    const r2 = r2OrRefuse();
    const urls = await viaR2(() => Promise.all(args.partNumbers.map(async partNumber => {
      const contentLength = partLength(session.bytes, partNumber);
      const signed = await r2.presignUploadPart(session.r2Key, session.r2UploadId, partNumber, contentLength, PART_URL_SECONDS);
      return { partNumber, url: signed.url, contentLength, expiresAt: signed.expiresAt };
    })));
    return { urls, savedParts: session.savedParts };
  },
});

/** The browser's ETag for a finished part, saved as a resume hint only. It is never used to complete the upload (A-H1). */
export const recordPart = mutation({
  args: { sessionId: v.id("uploadSessions"), partNumber: v.number(), etag: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    await requirePhoneUpload(ctx, user, role);
    const session = await ownLiveSession(ctx, user._id, args.sessionId, Date.now(), ["uploading"]);
    if (!Number.isInteger(args.partNumber) || args.partNumber < 1 || args.partNumber > session.partCount || !isPlausibleEtag(args.etag)) throw uploadError("bad_part");
    const parts = [...session.parts.filter(part => part.partNumber !== args.partNumber), { partNumber: args.partNumber, etag: args.etag }].sort((a, b) => a.partNumber - b.partNumber);
    await ctx.db.patch(session._id, { parts });
    return null;
  },
});

export const complete = action({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.object({ assetId: v.id("mediaAssets"), state: v.literal("checking") }),
  handler: async (ctx, args): Promise<CompleteResult> => {
    const session: OwnSession = await ctx.runQuery(internal.media.uploads.ownSession, { sessionId: args.sessionId, now: Date.now() });
    const r2 = r2OrRefuse();
    // One caller at a time: the session moves to `completing` before R2 is asked anything.
    await ctx.runMutation(internal.media.uploads.beginComplete, { sessionId: args.sessionId });
    let listed: R2Part[];
    try {
      listed = await r2.listParts(session.r2Key, session.r2UploadId);
    } catch (error) {
      return await failComplete(ctx, args.sessionId, mapR2Failure(error).code);
    }
    if (!listedPartsMatch(session.bytes, listed)) {
      // A part is missing, extra or the wrong size: stop the upload for good.
      const aborted = await abortQuietly(r2, session.r2Key, session.r2UploadId);
      await ctx.runMutation(internal.media.uploads.failUpload, { sessionId: args.sessionId, code: "size_mismatch", aborted });
      throw uploadError("size_mismatch");
    }
    try {
      // R2's own ETags, never the client's.
      await r2.completeMultipartUpload(session.r2Key, session.r2UploadId, listed.map(part => ({ partNumber: part.partNumber, etag: part.etag })));
    } catch (error) {
      return await failComplete(ctx, args.sessionId, mapR2Failure(error).code);
    }
    const finished: CompleteResult = await ctx.runMutation(internal.media.uploads.finishComplete, { sessionId: args.sessionId });
    return finished;
  },
});

export const abort = action({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const session: OwnSession = await ctx.runQuery(internal.media.uploads.ownSession, { sessionId: args.sessionId, now: Date.now() });
    const r2 = r2OrRefuse();
    await viaR2(() => r2.abortMultipartUpload(session.r2Key, session.r2UploadId));
    await ctx.runMutation(internal.media.uploads.closeByOwner, { sessionId: args.sessionId });
    return null;
  },
});

/** A failed completion: an expired upload ends here; a connection or storage hiccup returns the session to `uploading` so the user can try again. */
async function failComplete(ctx: ActionCtx, sessionId: Id<"uploadSessions">, code: MediaAssetErrorCode): Promise<never> {
  if (code === "upload_expired") await ctx.runMutation(internal.media.uploads.failUpload, { sessionId, code, aborted: true });
  else await ctx.runMutation(internal.media.uploads.reopenSession, { sessionId });
  throw uploadError(code);
}

// ---------- Internal queries and mutations (never in `api`) ----------

/** Who may start an upload: Editor or higher, allowed by the phone-upload setting, with fewer than the open-session limit. */
export const startContext = internalQuery({
  args: { now: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    await requirePhoneUpload(ctx, user, role);
    if ((await openCount(ctx, user._id, args.now)) >= MAX_OPEN_SESSIONS) throw uploadError("too_many_open");
    return null;
  },
});

const sessionForAction = v.object({
  sessionId: v.id("uploadSessions"), r2Key: v.string(), r2UploadId: v.string(), bytes: v.number(), partCount: v.number(), savedParts: v.array(v.number()),
});
/** The caller's own live `uploading` session. The server-only fields go to the action, not to a client. */
export const ownSession = internalQuery({
  args: { sessionId: v.id("uploadSessions"), now: v.number() },
  returns: sessionForAction,
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    await requirePhoneUpload(ctx, user, role);
    const session = await ownLiveSession(ctx, user._id, args.sessionId, args.now, ["uploading"]);
    return { sessionId: session._id, r2Key: session.r2Key, r2UploadId: session.r2UploadId, bytes: session.bytes, partCount: session.partCount, savedParts: session.parts.map(part => part.partNumber) };
  },
});

export const openSession = internalMutation({
  args: { name: v.string(), mimeType: videoTypeValidator, bytes: v.number(), uploadedVia: v.optional(v.union(v.literal("share_target"), v.literal("picker"))), r2Key: v.string(), r2UploadId: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), sessionId: v.id("uploadSessions"), assetId: v.id("mediaAssets"), expiresAt: v.number() }),
    v.object({ ok: v.literal(false), code: v.union(v.literal("too_many_open"), v.literal("daily_limit")) }),
  ),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    await requirePhoneUpload(ctx, user, role);
    const now = Date.now();
    if ((await openCount(ctx, user._id, now)) >= MAX_OPEN_SESSIONS) return { ok: false as const, code: "too_many_open" as const };
    // Declared bytes per day. The count is taken only when the session is really created.
    const allowance = await limiter.limit(ctx, "mediaUploadBytes", { key: user._id, count: args.bytes });
    if (!allowance.ok) return { ok: false as const, code: "daily_limit" as const };
    const expiresAt = now + SESSION_MS;
    const assetId = await ctx.db.insert("mediaAssets", {
      source: "upload", uploadedVia: args.uploadedVia, name: args.name, mimeType: args.mimeType, kind: "video", bytes: args.bytes, backend: "r2", r2Key: args.r2Key,
      state: "uploading", createdBy: user._id, createdAt: now, deleteAfter: expiresAt,
    });
    const sessionId = await ctx.db.insert("uploadSessions", {
      userId: user._id, assetId, r2Key: args.r2Key, r2UploadId: args.r2UploadId, mimeType: args.mimeType, bytes: args.bytes, partSize: PART_SIZE,
      partCount: Math.ceil(args.bytes / PART_SIZE), parts: [], state: "uploading", expiresAt, createdAt: now,
    });
    return { ok: true as const, sessionId, assetId, expiresAt };
  },
});

export const beginComplete = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ownLiveSession(ctx, user._id, args.sessionId, Date.now(), ["uploading"]);
    await ctx.db.patch(session._id, { state: "completing" });
    return null;
  },
});

/** A completion that failed for a passing reason: the browser can ask again. */
export const reopenSession = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (session && session.state === "completing") await ctx.db.patch(session._id, { state: "uploading" });
    return null;
  },
});

/**
 * Ends a session that cannot finish. `aborted` says whether R2 confirmed the abort; when it did not, the session stays open with an expiry of
 * now, so the next sweep aborts it. The asset is `failed` with a mapped code and no object (an unfinished multipart upload is not an object).
 */
export const failUpload = internalMutation({
  args: { sessionId: v.id("uploadSessions"), code: mediaAssetErrorCodeValidator, aborted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const now = Date.now();
    if (session.state !== "done" && session.state !== "aborted") await ctx.db.patch(session._id, args.aborted ? { state: "aborted" } : { state: "uploading", expiresAt: now });
    const asset = await ctx.db.get(session.assetId);
    if (asset && asset.state === "uploading") {
      await ctx.db.patch(asset._id, { state: "failed", errorCode: args.code, r2Key: undefined, deleteAfter: undefined });
      const owner = await ctx.db.get(asset.createdBy);
      if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code: args.code, bytes: asset.bytes });
    }
    return null;
  },
});

/** The listing matched and R2 completed the object: the asset moves to `checking` and the Node check is scheduled in the same transaction. */
export const finishComplete = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.object({ assetId: v.id("mediaAssets"), state: v.literal("checking") }),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.userId !== user._id || session.state !== "completing") throw uploadError("session_closed");
    const asset = await ctx.db.get(session.assetId);
    if (!asset || asset.state !== "uploading") throw uploadError("session_closed");
    const now = Date.now();
    await ctx.db.patch(session._id, { state: "done" });
    await ctx.db.patch(asset._id, { state: "checking", deleteAfter: now + CHECK_STALE_MS });
    await audit(ctx, user, "mediaAssets", asset._id, "uploadComplete", null, { bytes: asset.bytes, mimeType: asset.mimeType, partCount: session.partCount });
    await ctx.scheduler.runAfter(0, internal.media.uploadCheck.run, { assetId: asset._id });
    return { assetId: asset._id, state: "checking" as const };
  },
});

/** The owner stopped an upload: the unfinished upload is gone from R2, the session ends and the never-visible asset row is removed. */
export const closeByOwner = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ownLiveSession(ctx, user._id, args.sessionId, Date.now(), ["uploading"]);
    await ctx.db.patch(session._id, { state: "aborted" });
    const asset = await ctx.db.get(session.assetId);
    if (asset && asset.state === "uploading") await ctx.db.delete(asset._id);
    return null;
  },
});

// ---------- The check's side (called by uploadCheck.ts) ----------

const checkTargetValidator = v.object({ assetId: v.id("mediaAssets"), r2Key: v.string(), bytes: v.number(), mimeType: videoTypeValidator });
export const checkTarget = internalQuery({
  args: { assetId: v.id("mediaAssets") },
  returns: v.union(checkTargetValidator, v.null()),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.state !== "checking" || asset.backend !== "r2" || !asset.r2Key || (asset.mimeType !== "video/mp4" && asset.mimeType !== "video/quicktime")) return null;
    return { assetId: asset._id, r2Key: asset.r2Key, bytes: asset.bytes, mimeType: asset.mimeType };
  },
});

/** The check passed: `ready`, and never again changed. Returns false when the asset is no longer `checking` (the sweeper got there first). */
export const passCheck = internalMutation({
  args: { assetId: v.id("mediaAssets"), sha256: v.string(), bytes: v.number(), durationMs: v.union(v.number(), v.null()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.state !== "checking" || asset.bytes !== args.bytes) return false;
    await ctx.db.patch(asset._id, { state: "ready", sha256: args.sha256, durationMs: args.durationMs ?? undefined, deleteAfter: undefined, errorCode: undefined });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadChecked", null, { bytes: args.bytes, sha256: args.sha256, durationMs: args.durationMs });
    return true;
  },
});

/**
 * The check failed (or timed out or crashed): `failed` with a mapped code, never `ready`. `objectDeleted` says whether R2 confirmed the delete;
 * if not, the row keeps its key and a `deleteAfter` of now, and the sweeper deletes the object.
 */
export const failCheck = internalMutation({
  args: { assetId: v.id("mediaAssets"), code: mediaAssetErrorCodeValidator, objectDeleted: v.boolean() },
  returns: v.boolean(),
  handler: (ctx, args) => failCheckRow(ctx, args.assetId, args.code, args.objectDeleted),
});

/** Returns true when this call moved the asset from `checking` to `failed`. */
async function failCheckRow(ctx: MutationCtx, assetId: Id<"mediaAssets">, code: MediaAssetErrorCode, objectDeleted: boolean): Promise<boolean> {
  const asset = await ctx.db.get(assetId);
  if (!asset || asset.state !== "checking") return false;
  await ctx.db.patch(asset._id, objectDeleted ? { state: "failed", errorCode: code, r2Key: undefined, deleteAfter: undefined } : { state: "failed", errorCode: code, deleteAfter: Date.now() });
  const owner = await ctx.db.get(asset.createdBy);
  if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code, bytes: asset.bytes, objectDeleted });
  return true;
}

// ---------- The sweeper (convex/crons.ts) ----------

const staleAssetValidator = v.object({ assetId: v.id("mediaAssets"), r2Key: v.string(), state: v.union(v.literal("checking"), v.literal("failed")) });
/** At most SWEEP_BATCH rows of each kind, straight off an index. No scan, no listing of R2. */
export const sweepWork = internalQuery({
  args: { now: v.number() },
  returns: v.object({
    sessions: v.array(v.object({ sessionId: v.id("uploadSessions"), r2Key: v.string(), r2UploadId: v.string(), sweepFailures: v.number() })),
    assets: v.array(staleAssetValidator),
    more: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const sessions: Array<{ sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; sweepFailures: number }> = [];
    let more = false;
    for (const state of ["uploading", "completing"] as const) {
      const rows = await ctx.db.query("uploadSessions").withIndex("by_state_and_expiresAt", q => q.eq("state", state).lte("expiresAt", args.now)).take(SWEEP_BATCH);
      if (rows.length === SWEEP_BATCH) more = true;
      for (const row of rows) sessions.push({ sessionId: row._id, r2Key: row.r2Key, r2UploadId: row.r2UploadId, sweepFailures: row.sweepFailures ?? 0 });
    }
    const assets: Array<{ assetId: Id<"mediaAssets">; r2Key: string; state: "checking" | "failed" }> = [];
    for (const state of ["checking", "failed"] as const) {
      // gt(0) leaves out rows with no deleteAfter, which sort before every number.
      const rows = await ctx.db.query("mediaAssets").withIndex("by_state_and_deleteAfter", q => q.eq("state", state).gt("deleteAfter", 0).lte("deleteAfter", args.now)).take(SWEEP_BATCH);
      if (rows.length === SWEEP_BATCH) more = true;
      for (const row of rows) if (row.r2Key) assets.push({ assetId: row._id, r2Key: row.r2Key, state });
    }
    return { sessions, assets, more };
  },
});

/** An expired session is over. Its asset, if still `uploading`, is `failed` with `upload_expired`; the key is dropped because no object was ever completed. */
async function closeExpiredRow(ctx: MutationCtx, sessionId: Id<"uploadSessions">): Promise<void> {
  const session = await ctx.db.get(sessionId);
  if (!session || (session.state !== "uploading" && session.state !== "completing")) return;
  await ctx.db.patch(session._id, { state: "aborted" });
  const asset = await ctx.db.get(session.assetId);
  if (asset && asset.state === "uploading") {
    await ctx.db.patch(asset._id, { state: "failed", errorCode: "upload_expired", r2Key: undefined, deleteAfter: undefined });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code: "upload_expired", bytes: asset.bytes });
  }
}
export const closeExpired = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => { await closeExpiredRow(ctx, args.sessionId); return null; },
});

/** An abort that R2 did not confirm. After MAX_SWEEP_FAILURES the session is closed anyway (R2's lifecycle rule aborts it within a day). */
export const sweepFailed = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const failures = (session.sweepFailures ?? 0) + 1;
    if (failures >= MAX_SWEEP_FAILURES) await closeExpiredRow(ctx, session._id);
    else await ctx.db.patch(session._id, { sweepFailures: failures });
    return null;
  },
});

/** A stale `checking` asset is failed (`unknown`: the check did not report). True only when this call did it, so a check that just passed is never deleted. */
export const failStaleCheck = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.boolean(),
  handler: (ctx, args) => failCheckRow(ctx, args.assetId, "unknown", false),
});

/** The object is confirmed gone: drop the key and the sweep time. Only for a `failed` asset. */
export const clearObject = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (asset && asset.state === "failed") await ctx.db.patch(asset._id, { r2Key: undefined, deleteAfter: undefined });
    return null;
  },
});

/**
 * Cron target. A cheap no-op while R2 is not set up (nothing to abort) and when nothing has expired (one small indexed read of each kind).
 * It works from the database, not from a listing of R2 (S5: one listing missed an item), and takes the next batch when a batch was full.
 */
export const sweep = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    if (!r2EnvConfigured()) return null;
    const work: SweepWork = await ctx.runQuery(internal.media.uploads.sweepWork, { now: Date.now() });
    if (work.sessions.length === 0 && work.assets.length === 0) return null;
    const r2 = r2FromEnv();
    for (const session of work.sessions) {
      if (await abortQuietly(r2, session.r2Key, session.r2UploadId)) await ctx.runMutation(internal.media.uploads.closeExpired, { sessionId: session.sessionId });
      else await ctx.runMutation(internal.media.uploads.sweepFailed, { sessionId: session.sessionId });
    }
    for (const asset of work.assets) {
      if (asset.state === "checking" && !(await ctx.runMutation(internal.media.uploads.failStaleCheck, { assetId: asset.assetId }))) continue;
      try { await r2.deleteObject(asset.r2Key); } catch { continue; }
      await ctx.runMutation(internal.media.uploads.clearObject, { assetId: asset.assetId });
    }
    if (work.more) await ctx.scheduler.runAfter(0, internal.media.uploads.sweep, {});
    return null;
  },
});

