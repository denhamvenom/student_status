import { RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { canPhoneUpload, requireMediaRole, type PhoneUploadSetting } from "../lib/mediaAccess";
import {
  checkStart, DAILY_BYTES, DAY_MS, HOUR_MS, isPlausibleEtag, listedPartsMatch, MAX_OPEN_SESSIONS, MAX_PARTS_PER_CALL, MAX_SWEEP_FAILURES, PART_SIZE, partLength,
  CHECK_STALE_MS, MAX_SENT_NAME_LENGTH, SESSION_MS, START_LIMIT_PER_HOUR, SWEEP_BATCH, sweepBackoffMs, uploadError,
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
  // Every start makes a billed R2 call, and a tiny upload barely touches the byte limit, so starts have their own limit (L2).
  mediaUploadStarts: { kind: "fixed window", rate: START_LIMIT_PER_HOUR, period: HOUR_MS },
});

type Ctx = QueryCtx | MutationCtx;
type OwnSession = { sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; bytes: number; partCount: number; savedParts: number[] };
type StartResult = { sessionId: Id<"uploadSessions">; assetId: Id<"mediaAssets">; partSize: number; partCount: number; expiresAt: number };
type PartUrlsResult = { urls: Array<{ partNumber: number; url: string; contentLength: number; expiresAt: number }>; savedParts: number[] };
type CompleteResult = { assetId: Id<"mediaAssets">; state: "checking" };
type Opened = { ok: true; sessionId: Id<"uploadSessions">; assetId: Id<"mediaAssets">; expiresAt: number } | { ok: false; code: "too_many_open" | "daily_limit" };
type StaleAsset = { assetId: Id<"mediaAssets">; r2Key: string; r2UploadId: string | null; state: "uploading" | "checking" | "failed" };
type StaleCopy = { assetId: Id<"mediaAssets">; r2Key: string | null; r2UploadId: string | null };
type SweepWork = { sessions: Array<{ sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; sweepFailures: number }>; assets: StaleAsset[]; copies: StaleCopy[]; more: boolean };
type StartGate = { mimeType: "video/mp4" | "video/quicktime"; name: string; partCount: number };
const videoTypeValidator = v.union(v.literal("video/mp4"), v.literal("video/quicktime"));

type StoredRole = Awaited<ReturnType<typeof requireMediaRole>>["role"];
/** Q24 (A-L3): who may phone-upload follows `mediaSettings.phoneUpload`, read here on the server. No settings row means "editors". */
async function phoneUploadAllowed(ctx: Ctx, user: Doc<"appUsers">, role: StoredRole): Promise<boolean> {
  const row = await ctx.db.query("mediaSettings").withIndex("by_key", q => q.eq("key", "team")).unique();
  const setting: PhoneUploadSetting = row?.phoneUpload ?? "editors";
  return canPhoneUpload(user, role, setting);
}
/** Also asked for a photo (`library.uploadPhoto`), so both ways in follow one rule. */
export async function requirePhoneUpload(ctx: Ctx, user: Doc<"appUsers">, role: StoredRole): Promise<void> {
  if (!await phoneUploadAllowed(ctx, user, role)) throw uploadError("phone_upload_off");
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
/** Best-effort delete of an object. Returns whether R2 confirmed (an object that is not there counts). A failure is never shown or logged. */
async function deleteQuietly(r2: R2Client, key: string): Promise<boolean> {
  try { await r2.deleteObject(key); return true; } catch { return false; }
}
/**
 * The upload cannot finish, and R2 may or may not hold an object for it (a finished upload whose answer was lost is an object). The asset is failed
 * with its key kept and `deleteAfter` of now, then the object is deleted here; a delete R2 does not confirm is left to the sweeper, never dropped.
 */
async function discardUpload(ctx: ActionCtx, r2: R2Client, sessionId: Id<"uploadSessions">, key: string, code: MediaAssetErrorCode, aborted: boolean): Promise<void> {
  const assetId: Id<"mediaAssets"> | null = await ctx.runMutation(internal.media.uploads.failUpload, { sessionId, code, aborted });
  if (assetId && aborted && await deleteQuietly(r2, key)) await ctx.runMutation(internal.media.uploads.clearObject, { assetId });
}

// ---------- Public functions ----------

export const start = action({
  args: { name: v.string(), mimeType: v.string(), bytes: v.number(), uploadedVia: v.optional(v.union(v.literal("share_target"), v.literal("picker"))), as: v.optional(v.id("appUsers")) },
  returns: v.object({ sessionId: v.id("uploadSessions"), assetId: v.id("mediaAssets"), partSize: v.number(), partCount: v.number(), expiresAt: v.number() }),
  handler: async (ctx, args): Promise<StartResult> => {
    // Access, the declared file, the open-session limit and the start limit are all decided before R2 is touched.
    // Cut first, so a huge name costs nothing to carry or to clean.
    const check: StartGate = await ctx.runMutation(internal.media.uploads.startGate, { name: args.name.slice(0, MAX_SENT_NAME_LENGTH), mimeType: args.mimeType, bytes: args.bytes, as: args.as });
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
      return await failComplete(ctx, r2, session, mapR2Failure(error).code);
    }
    if (!listedPartsMatch(session.bytes, listed)) {
      // A part is missing, extra or the wrong size: stop the upload for good.
      const aborted = await abortQuietly(r2, session.r2Key, session.r2UploadId);
      await discardUpload(ctx, r2, args.sessionId, session.r2Key, "size_mismatch", aborted);
      throw uploadError("size_mismatch");
    }
    try {
      // R2's own ETags, never the client's.
      await r2.completeMultipartUpload(session.r2Key, session.r2UploadId, listed.map(part => ({ partNumber: part.partNumber, etag: part.etag })));
    } catch (error) {
      return await failComplete(ctx, r2, session, mapR2Failure(error).code);
    }
    try {
      const finished: CompleteResult = await ctx.runMutation(internal.media.uploads.finishComplete, { sessionId: args.sessionId });
      return finished;
    } catch (error) {
      // R2 has finished the object but it could not be recorded (the role was revoked, the sweeper got there first, the database failed).
      // An object nobody has checked must not stay: fail the asset and delete it.
      await discardUpload(ctx, r2, args.sessionId, session.r2Key, "unknown", true);
      throw error instanceof ConvexError ? error : uploadError("unknown");
    }
  },
});

export const abort = action({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const session: OwnSession = await ctx.runQuery(internal.media.uploads.ownSession, { sessionId: args.sessionId, now: Date.now(), ending: true });
    const r2 = r2OrRefuse();
    // Claim the session first, the way `complete` does: from here a `complete` is refused, so the object this deletes cannot be one it just finished.
    await ctx.runMutation(internal.media.uploads.claimAbort, { sessionId: args.sessionId });
    try {
      await viaR2(() => r2.abortMultipartUpload(session.r2Key, session.r2UploadId));
    } catch (error) {
      await ctx.runMutation(internal.media.uploads.releaseAbort, { sessionId: args.sessionId }); // R2 did not abort: the owner can try again
      throw error;
    }
    // A completion whose answer was lost leaves a finished object behind an upload R2 no longer knows: delete it too.
    const objectDeleted = await deleteQuietly(r2, session.r2Key);
    await ctx.runMutation(internal.media.uploads.finishAbort, { sessionId: args.sessionId, objectDeleted });
    return null;
  },
});

/** Whether to offer "Add from phone" to the caller. It only shows or hides buttons: `start` and `library.uploadPhoto` decide for themselves. */
export const allowed = query({
  args: {},
  returns: v.object({ allowed: v.boolean() }),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    return { allowed: await phoneUploadAllowed(ctx, user, role) };
  },
});

/**
 * Rows looked at for each state, newest first. An upload that is over stays in the scan until the sweeper ends it, so a live one can be older than
 * many of those. The sweeper runs twice an hour (convex/crons.ts), so what lies between two sweeps reaches into two hourly start windows at most; the
 * open uploads themselves come on top, one more than the limit when a refused cancel reopens one.
 */
const OPEN_SCAN = 2 * (START_LIMIT_PER_HOUR + MAX_OPEN_SESSIONS);
/**
 * The caller's own unfinished uploads, newest first, so that after a reload they can be carried on or stopped. All of them in the scan, which can be
 * more than the open-session limit. A query has no clock, so one that has run out but was not swept yet can still be here: the app compares `expiresAt`.
 */
export const mine = query({
  args: {},
  returns: v.array(v.object({
    sessionId: v.id("uploadSessions"), assetId: v.id("mediaAssets"), name: v.string(), bytes: v.number(), partSize: v.number(), partCount: v.number(),
    savedParts: v.array(v.number()), state: v.union(v.literal("uploading"), v.literal("completing")), expiresAt: v.number(),
  })),
  handler: async ctx => {
    const { user } = await requireMediaRole(ctx, "editor");
    const open = await Promise.all((["uploading", "completing"] as const).map(async state => {
      const sessions = await ctx.db.query("uploadSessions").withIndex("by_userId_and_state", q => q.eq("userId", user._id).eq("state", state)).order("desc").take(OPEN_SCAN);
      return Promise.all(sessions.map(async session => ({ session, state, asset: await ctx.db.get(session.assetId) })));
    }));
    return open.flat()
      // A session whose asset is no longer `uploading` is over and only waits for the sweeper to end it on R2 (`failUpload`).
      .flatMap(({ session, state, asset }) => (asset?.state === "uploading" ? [{ session, state, name: asset.name }] : []))
      .sort((a, b) => b.session.createdAt - a.session.createdAt)
      .map(({ session, state, name }) => ({
        sessionId: session._id, assetId: session.assetId, name, bytes: session.bytes, partSize: session.partSize, partCount: session.partCount,
        savedParts: session.parts.map(part => part.partNumber), state, expiresAt: session.expiresAt,
      }));
  },
});

/**
 * A failed completion: an expired upload ends here; a connection or storage hiccup returns the session to `uploading` so the user can try again.
 * "Expired" can also mean R2 finished the upload and its answer was lost (the retry then finds no upload), so the object is deleted, not assumed absent.
 */
async function failComplete(ctx: ActionCtx, r2: R2Client, session: OwnSession, code: MediaAssetErrorCode): Promise<never> {
  if (code === "upload_expired") await discardUpload(ctx, r2, session.sessionId, session.r2Key, code, true);
  else await ctx.runMutation(internal.media.uploads.reopenSession, { sessionId: session.sessionId });
  throw uploadError(code);
}

// ---------- Internal queries and mutations (never in `api`) ----------

/**
 * Who may start an upload and whether this start is allowed: Editor or higher, allowed by the phone-upload setting, a file that passes the declared
 * checks, fewer than the open-session limit, and under the per-hour start limit. A mutation, so the start is charged here, before any R2 call.
 * A refusal throws, which also undoes the charge: only starts that go on to R2 count.
 */
export const startGate = internalMutation({
  args: { name: v.string(), mimeType: v.string(), bytes: v.number(), as: v.optional(v.id("appUsers")) },
  returns: v.object({ mimeType: videoTypeValidator, name: v.string(), partCount: v.number() }),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    await requirePhoneUpload(ctx, user, role);
    // The app names who an upload is for, so a call held from an earlier sign-in is refused. This can only refuse: who may start is decided above.
    if (args.as !== undefined && args.as !== user._id) throw uploadError("unknown");
    // With R2 unset nothing can be started: refuse a person who has access (anyone else was refused above), before anything is charged.
    if (!r2EnvConfigured()) throw uploadError("storage");
    const check = checkStart(args);
    if (!check.ok) throw uploadError(check.code);
    if ((await openCount(ctx, user._id, Date.now())) >= MAX_OPEN_SESSIONS) throw uploadError("too_many_open");
    const allowance = await limiter.limit(ctx, "mediaUploadStarts", { key: user._id });
    if (!allowance.ok) throw uploadError("too_many_starts");
    return { mimeType: check.mimeType, name: check.name, partCount: check.partCount };
  },
});

const sessionForAction = v.object({
  sessionId: v.id("uploadSessions"), r2Key: v.string(), r2UploadId: v.string(), bytes: v.number(), partCount: v.number(), savedParts: v.array(v.number()),
});
/** The caller's own live `uploading` session. The server-only fields go to the action, not to a client. */
export const ownSession = internalQuery({
  args: { sessionId: v.id("uploadSessions"), now: v.number(), ending: v.optional(v.boolean()) },
  returns: sessionForAction,
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    // Ending an upload only takes away, so it stays open to someone whose phone uploads have been turned off.
    if (!args.ending) await requirePhoneUpload(ctx, user, role);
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
      partCount: Math.ceil(args.bytes / PART_SIZE), parts: [], state: "uploading", expiresAt, sweepAt: expiresAt, createdAt: now,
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
 * now, so the next sweep aborts it. The asset is `failed` with a mapped code. It KEEPS `r2Key` and gets a `deleteAfter` of now: an aborted
 * multipart upload is not an object, but a finished one whose answer was lost is, and the sweeper deletes the key either way (a delete of
 * something that is not there counts as done). Returns the asset that is now `failed`, or null when there is none to clean up.
 */
export const failUpload = internalMutation({
  args: { sessionId: v.id("uploadSessions"), code: mediaAssetErrorCodeValidator, aborted: v.boolean() },
  returns: v.union(v.id("mediaAssets"), v.null()),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const now = Date.now();
    if (session.state !== "done" && session.state !== "aborted") await ctx.db.patch(session._id, args.aborted ? { state: "aborted" } : { state: "uploading", expiresAt: now, sweepAt: now });
    const asset = await ctx.db.get(session.assetId);
    if (!asset) return null;
    if (asset.state === "uploading") {
      await ctx.db.patch(asset._id, { state: "failed", errorCode: args.code, deleteAfter: now });
      const owner = await ctx.db.get(asset.createdBy);
      if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code: args.code, bytes: asset.bytes });
      return asset._id;
    }
    return asset.state === "failed" && asset.r2Key ? asset._id : null;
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

/** The owner is stopping an upload: the session moves to `aborted` before R2 is asked anything. Refused unless it is the caller's own `uploading` session. */
export const claimAbort = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ownLiveSession(ctx, user._id, args.sessionId, Date.now(), ["uploading"]);
    await ctx.db.patch(session._id, { state: "aborted" });
    return null;
  },
});

/** R2 would not abort the upload: the claim is undone, so the session is as it was and the owner can stop it again. */
export const releaseAbort = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ctx.db.get(args.sessionId);
    if (session && session.userId === user._id && session.state === "aborted") await ctx.db.patch(session._id, { state: "uploading" });
    return null;
  },
});

/**
 * The owner's abort reached R2: the unfinished upload is gone and the session is already `aborted`. The never-visible asset row is removed when R2
 * confirmed its object is gone too; otherwise it is kept as `failed` with its key for the sweeper.
 */
export const finishAbort = internalMutation({
  args: { sessionId: v.id("uploadSessions"), objectDeleted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.userId !== user._id || session.state !== "aborted") throw uploadError("session_not_found");
    const asset = await ctx.db.get(session.assetId);
    if (asset && asset.state === "uploading") {
      if (args.objectDeleted) await ctx.db.delete(asset._id);
      else await ctx.db.patch(asset._id, { state: "failed", errorCode: "unknown", deleteAfter: Date.now() });
    }
    return null;
  },
});

// ---------- The check's side (called by uploadCheck.ts) ----------

// A video copied from the team Drive (library.ts) is checked here too. `driveMd5` is null for a phone upload; for a Drive copy the bytes must match it.
const checkTargetValidator = v.object({ assetId: v.id("mediaAssets"), r2Key: v.string(), bytes: v.number(), mimeType: videoTypeValidator, driveMd5: v.union(v.string(), v.null()) });
export const checkTarget = internalQuery({
  args: { assetId: v.id("mediaAssets") },
  returns: v.union(checkTargetValidator, v.null()),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.state !== "checking" || asset.backend !== "r2" || !asset.r2Key || (asset.mimeType !== "video/mp4" && asset.mimeType !== "video/quicktime")) return null;
    // A Drive row with no checksum can match nothing, so it can never pass.
    return { assetId: asset._id, r2Key: asset.r2Key, bytes: asset.bytes, mimeType: asset.mimeType, driveMd5: asset.source === "drive" ? asset.driveMd5 ?? "" : null };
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
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, asset.source === "drive" ? "snapshotReady" : "uploadChecked", null, { bytes: args.bytes, sha256: args.sha256, durationMs: args.durationMs });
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
  if (owner) await audit(ctx, owner, "mediaAssets", asset._id, asset.source === "drive" ? "snapshotRejected" : "uploadRejected", null, { code, bytes: asset.bytes, objectDeleted });
  return true;
}

// ---------- The sweeper (convex/crons.ts) ----------

const staleAssetValidator = v.object({ assetId: v.id("mediaAssets"), r2Key: v.string(), r2UploadId: v.union(v.string(), v.null()), state: v.union(v.literal("uploading"), v.literal("checking"), v.literal("failed")) });
const staleCopyValidator = v.object({ assetId: v.id("mediaAssets"), r2Key: v.union(v.string(), v.null()), r2UploadId: v.union(v.string(), v.null()) });
/**
 * At most SWEEP_BATCH rows of each kind, straight off an index. No scan, no listing of R2. One extra row is read only to know whether more are due,
 * so `more` is true only when a row is really left over.
 */
export const sweepWork = internalQuery({
  args: { now: v.number() },
  returns: v.object({
    sessions: v.array(v.object({ sessionId: v.id("uploadSessions"), r2Key: v.string(), r2UploadId: v.string(), sweepFailures: v.number() })),
    assets: v.array(staleAssetValidator),
    copies: v.array(staleCopyValidator),
    more: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const sessions: Array<{ sessionId: Id<"uploadSessions">; r2Key: string; r2UploadId: string; sweepFailures: number }> = [];
    let more = false;
    for (const state of ["uploading", "completing"] as const) {
      const rows = await ctx.db.query("uploadSessions").withIndex("by_state_and_sweepAt", q => q.eq("state", state).lte("sweepAt", args.now)).take(SWEEP_BATCH + 1);
      if (rows.length > SWEEP_BATCH) more = true;
      for (const row of rows.slice(0, SWEEP_BATCH)) sessions.push({ sessionId: row._id, r2Key: row.r2Key, r2UploadId: row.r2UploadId, sweepFailures: row.sweepFailures ?? 0 });
    }
    const assets: StaleAsset[] = [];
    // `uploading` rows are due only once their session has expired: `deleteAfter` is set to the session's expiry when the row is made and the expiry never moves.
    for (const state of ["uploading", "checking", "failed"] as const) {
      // gt(0) leaves out rows with no deleteAfter, which sort before every number.
      const rows = await ctx.db.query("mediaAssets").withIndex("by_state_and_deleteAfter", q => q.eq("state", state).gt("deleteAfter", 0).lte("deleteAfter", args.now)).take(SWEEP_BATCH + 1);
      if (rows.length > SWEEP_BATCH) more = true;
      for (const row of rows.slice(0, SWEEP_BATCH)) if (row.r2Key) assets.push({ assetId: row._id, r2Key: row.r2Key, r2UploadId: row.r2UploadId ?? null, state });
    }
    // Drive copies still running past their time. A photo copy has no key.
    const rows = await ctx.db.query("mediaAssets").withIndex("by_state_and_deleteAfter", q => q.eq("state", "snapshotting").gt("deleteAfter", 0).lte("deleteAfter", args.now)).take(SWEEP_BATCH + 1);
    if (rows.length > SWEEP_BATCH) more = true;
    const copies: StaleCopy[] = rows.slice(0, SWEEP_BATCH).map(row => ({ assetId: row._id, r2Key: row.r2Key ?? null, r2UploadId: row.r2UploadId ?? null }));
    return { sessions, assets, copies, more };
  },
});

/**
 * An expired session is over. Its asset, if still `uploading`, is `failed` with `upload_expired`. The key is KEPT with a `deleteAfter` of now:
 * the session may have been completing when it expired, and a finished object has to be deleted (a delete of nothing counts as done).
 * Returns the asset whose object now needs deleting, or null.
 */
async function closeExpiredRow(ctx: MutationCtx, sessionId: Id<"uploadSessions">): Promise<Id<"mediaAssets"> | null> {
  const session = await ctx.db.get(sessionId);
  if (!session || (session.state !== "uploading" && session.state !== "completing")) return null;
  await ctx.db.patch(session._id, { state: "aborted" });
  const asset = await ctx.db.get(session.assetId);
  if (!asset || asset.state !== "uploading") return null;
  await ctx.db.patch(asset._id, { state: "failed", errorCode: "upload_expired", deleteAfter: Date.now() });
  const owner = await ctx.db.get(asset.createdBy);
  if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code: "upload_expired", bytes: asset.bytes });
  return asset._id;
}
export const closeExpired = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.union(v.id("mediaAssets"), v.null()),
  handler: (ctx, args) => closeExpiredRow(ctx, args.sessionId),
});

/**
 * An abort that R2 did not confirm. The session is tried again after a growing wait (its `expiresAt` does not move, so it stays expired). After
 * MAX_SWEEP_FAILURES the session is closed anyway (R2's lifecycle rule aborts it within a day). Returns the asset to clean up when it closed.
 */
export const sweepFailed = internalMutation({
  args: { sessionId: v.id("uploadSessions") },
  returns: v.union(v.id("mediaAssets"), v.null()),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const failures = (session.sweepFailures ?? 0) + 1;
    if (failures >= MAX_SWEEP_FAILURES) return await closeExpiredRow(ctx, session._id);
    await ctx.db.patch(session._id, { sweepFailures: failures, sweepAt: Date.now() + sweepBackoffMs(failures) });
    return null;
  },
});

/**
 * An `uploading` asset whose session expired and was never closed (the owner's abort died after claiming the session, or a role was revoked in the
 * middle of it). `failed` with `upload_expired`, key kept, due now. True only when this call did it. A live upload (`deleteAfter` still ahead) is never touched.
 */
export const failStaleUpload = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    const now = Date.now();
    if (!asset || asset.state !== "uploading" || asset.deleteAfter === undefined || asset.deleteAfter > now) return false;
    await ctx.db.patch(asset._id, { state: "failed", errorCode: "upload_expired", deleteAfter: now });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "uploadRejected", null, { code: "upload_expired", bytes: asset.bytes });
    return true;
  },
});

/** A stale `checking` asset is failed (`unknown`: the check did not report). True only when this call did it, so a check that just passed is never deleted. */
export const failStaleCheck = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.boolean(),
  handler: (ctx, args) => failCheckRow(ctx, args.assetId, "unknown", false),
});

/** A Drive copy whose run never finished: `failed`, and due now when it has something in R2. True only when this call did it. */
export const failStaleCopy = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    const now = Date.now();
    if (!asset || asset.state !== "snapshotting" || asset.deleteAfter === undefined || asset.deleteAfter > now) return false;
    await ctx.db.patch(asset._id, { state: "failed", errorCode: "unknown", deleteAfter: asset.r2Key ? now : undefined });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "snapshotRejected", null, { code: "unknown", bytes: asset.bytes });
    return true;
  },
});

/** The object is confirmed gone: drop the key, the upload id and the sweep time. Only for a `failed` asset. */
export const clearObject = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (asset && asset.state === "failed") await ctx.db.patch(asset._id, { r2Key: undefined, r2UploadId: undefined, deleteAfter: undefined, sweepFailures: undefined });
    return null;
  },
});

/** R2 did not confirm a delete: the row waits longer each time (30 minutes, doubling, capped) so a failing R2 is not asked again at once. */
export const deleteFailed = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.state !== "failed" || !asset.r2Key) return null;
    const failures = (asset.sweepFailures ?? 0) + 1;
    await ctx.db.patch(asset._id, { sweepFailures: failures, deleteAfter: Date.now() + sweepBackoffMs(failures) });
    return null;
  },
});

/**
 * Deletes one failed asset's object, aborting its unfinished upload first when it has one (a Drive copy). True when R2 confirmed and the key was
 * dropped; a failure backs the row off and keeps both.
 */
async function removeObject(ctx: ActionCtx, r2: R2Client, assetId: Id<"mediaAssets">, key: string, uploadId: string | null = null): Promise<boolean> {
  if ((uploadId && !await abortQuietly(r2, key, uploadId)) || !await deleteQuietly(r2, key)) {
    await ctx.runMutation(internal.media.uploads.deleteFailed, { assetId });
    return false;
  }
  await ctx.runMutation(internal.media.uploads.clearObject, { assetId });
  return true;
}

/**
 * Cron target. A cheap no-op when nothing is due (one small indexed read of each kind). While R2 is not set up only stale Drive copies are
 * failed (a photo copy needs no R2); nothing else is touched, because there is nothing that could be aborted or deleted.
 * It works from the database, not from a listing of R2 (S5: one listing missed an item). It takes the next batch right away only when this run
 * made progress and a row is really left over; a row R2 keeps refusing moves out of the due set (backoff), so the sweeper cannot loop on it.
 */
export const sweep = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const work: SweepWork = await ctx.runQuery(internal.media.uploads.sweepWork, { now: Date.now() });
    const r2 = r2EnvConfigured() ? r2FromEnv() : null;
    let progress = 0;
    for (const copy of work.copies) {
      if (!await ctx.runMutation(internal.media.uploads.failStaleCopy, { assetId: copy.assetId })) continue;
      progress++;
      if (r2 && copy.r2Key) await removeObject(ctx, r2, copy.assetId, copy.r2Key, copy.r2UploadId);
    }
    if (r2) {
      for (const session of work.sessions) {
        let assetId: Id<"mediaAssets"> | null;
        if (await abortQuietly(r2, session.r2Key, session.r2UploadId)) {
          progress++;
          assetId = await ctx.runMutation(internal.media.uploads.closeExpired, { sessionId: session.sessionId });
        } else {
          assetId = await ctx.runMutation(internal.media.uploads.sweepFailed, { sessionId: session.sessionId });
          if (assetId) progress++; // gave up on the abort and closed the session
        }
        if (assetId) await removeObject(ctx, r2, assetId, session.r2Key);
      }
      for (const asset of work.assets) {
        if (asset.state !== "failed") {
          const failed: boolean = asset.state === "checking"
            ? await ctx.runMutation(internal.media.uploads.failStaleCheck, { assetId: asset.assetId })
            : await ctx.runMutation(internal.media.uploads.failStaleUpload, { assetId: asset.assetId });
          if (!failed) continue;
          progress++;
        }
        if (await removeObject(ctx, r2, asset.assetId, asset.r2Key, asset.r2UploadId)) progress++;
      }
    }
    if (work.more && progress > 0) await ctx.scheduler.runAfter(0, internal.media.uploads.sweep, {});
    return null;
  },
});
