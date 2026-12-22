import { RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { canUseAsset, requireMediaRole } from "../lib/mediaAccess";
import {
  assetMessage, checkPictureShape, COPY_LIMIT_PER_HOUR, COPY_STALE_MS, DAILY_COPY_BYTES, FRESH_UPLOAD_MS, isImageTarget, libraryError, pictureError,
  UPLOAD_URL_LIMIT_PER_HOUR, type ImageTarget,
} from "../lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, IMAGE_SOURCE_MAX_BYTES } from "../lib/mediaSpec";
import { CHECK_STALE_MS, cleanAssetName, DAY_MS, HOUR_MS, isVideoType, MAX_VIDEO_BYTES } from "../lib/mediaUpload";
import { mediaAssetErrorCodeValidator, mediaAssetStateValidator, mediaMimeTypeValidator, mediaVariantTargetValidator } from "../lib/mediaValidators";
import { sha256Hex } from "../lib/r2";
import { r2EnvConfigured } from "../lib/r2Env";
import { driveConfigured, DriveFailure, driveFromEnv, type DriveFile } from "./drive";

// The team Drive library (IMPLEMENTATION.md 6.2, 3.5). `snapshot` takes a checked copy of a Drive file: the live file is looked up, one row is
// made, and the copy runs in the background (libraryNode.ts). `uploadVariant` takes the browser's re-encoded picture.
// Every public function needs Editor or higher; an action checks that through a guarded internal function before anything else.
// Nothing here returns `r2Key`, `r2UploadId`, a storage id, a checksum or a Drive id, and nothing logs. The Drive file id is kept only on the
// row and in the audit row.

const limiter = new RateLimiter(components.rateLimiter, {
  mediaDriveCopies: { kind: "fixed window", rate: COPY_LIMIT_PER_HOUR, period: HOUR_MS },
  mediaDriveBytes: { kind: "fixed window", rate: DAILY_COPY_BYTES, period: DAY_MS },
  mediaPictureUploads: { kind: "fixed window", rate: UPLOAD_URL_LIMIT_PER_HOUR, period: HOUR_MS },
});

/** How many rows of one Drive file version are looked at for reuse, newest first. A ready copy stops new rows, so it is among the newest. */
const REUSE_SCAN = 50;

const sourceTypes = { "image/jpeg": "image", "image/png": "image", "video/mp4": "video", "video/quicktime": "video" } as const;
type SourceType = keyof typeof sourceTypes;
const isSourceType = (value: string): value is SourceType => Object.hasOwn(sourceTypes, value);

type CopyState = "snapshotting" | "checking" | "ready";
type SnapshotResult = { assetId: Id<"mediaAssets">; state: CopyState; reused: boolean };
const snapshotResult = v.object({ assetId: v.id("mediaAssets"), state: v.union(v.literal("snapshotting"), v.literal("checking"), v.literal("ready")), reused: v.boolean() });

// ---------- Public functions ----------

/** Takes a checked copy of a team Drive file. Returns at once; `myAssets` shows how the copy is going. */
export const snapshot = action({
  args: { driveFileId: v.string() },
  returns: snapshotResult,
  handler: async (ctx, args): Promise<SnapshotResult> => {
    // Access, whether Drive is set up and the hourly limit are all decided before Google is asked anything.
    await ctx.runMutation(internal.media.library.snapshotGate, {});
    let file: DriveFile;
    try {
      file = await driveFromEnv().openFile(args.driveFileId); // the live file, never an index
    } catch (error) {
      throw libraryError(error instanceof DriveFailure ? error.code : "unknown");
    }
    const mimeType = file.mimeType;
    if (!isSourceType(mimeType)) throw libraryError("type_not_allowed");
    if (file.size < 1) throw libraryError("bad_header");
    if (file.size > (isVideoType(mimeType) ? MAX_VIDEO_BYTES : IMAGE_SOURCE_MAX_BYTES)) throw libraryError("too_large");
    if (isVideoType(mimeType) && !r2EnvConfigured()) throw libraryError("storage");
    const result: SnapshotResult = await ctx.runMutation(internal.media.library.startCopy, {
      driveFileId: file.id, driveMd5: file.md5, name: cleanAssetName(file.name), mimeType, bytes: file.size,
    });
    return result;
  },
});

/** An upload URL for one re-encoded picture, to be registered with `uploadVariant`. */
export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async ctx => {
    const { user } = await requireMediaRole(ctx, "editor");
    const allowance = await limiter.limit(ctx, "mediaPictureUploads", { key: user._id });
    if (!allowance.ok) throw libraryError("too_many_uploads");
    return await ctx.storage.generateUploadUrl();
  },
});

type VariantResult = { variantId: Id<"mediaVariants">; width: number; height: number; issues: string[] };
type NewUpload = { userId: Id<"appUsers">; contentType: string | null; bytes: number };
type Picture = { ok: true; width: number; height: number; bytes: number; sha256: string; issues: string[] } | { ok: false; code: PictureRejection };
type PictureRejection = "type_not_allowed" | "too_large" | "bad_header" | "metadata_found" | "bad_dimensions" | "upload_not_found";
const pictureRejection = v.union(v.literal("type_not_allowed"), v.literal("too_large"), v.literal("bad_header"), v.literal("metadata_found"), v.literal("bad_dimensions"), v.literal("upload_not_found"));

/** The server's checks of one uploaded picture: its declared type and size, then the bytes themselves. */
async function inspectPicture(read: () => Promise<Blob | null>, upload: NewUpload, target: ImageTarget): Promise<Picture> {
  if (upload.contentType !== "image/jpeg") return { ok: false, code: "type_not_allowed" };
  if (upload.bytes > CANVAS_JPEG_MAX_BYTES) return { ok: false, code: "too_large" };
  const blob = await read();
  if (!blob) return { ok: false, code: "upload_not_found" };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const check = checkCanvasJpeg(bytes);
  if (!check.ok) return { ok: false, code: check.code };
  const shape = checkPictureShape(target, check);
  if (!shape.ok) return { ok: false, code: "bad_dimensions" };
  return { ok: true, width: check.width, height: check.height, bytes: bytes.length, sha256: await sha256Hex(bytes), issues: shape.issues };
}

/** Registers a picture the browser uploaded as one publishable version of an asset. A picture that fails a check is deleted. */
export const uploadVariant = action({
  args: { assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, storageId: v.id("_storage") },
  returns: v.object({ variantId: v.id("mediaVariants"), width: v.number(), height: v.number(), issues: v.array(v.string()) }),
  handler: async (ctx, args): Promise<VariantResult> => {
    // Refuses WITHOUT touching the file when the caller may not use the asset, or the file is not a new, unclaimed upload.
    const upload: NewUpload = await ctx.runQuery(internal.media.library.variantGate, { ...args, now: Date.now() });
    const { target } = args;
    if (!isImageTarget(target)) throw libraryError("bad_target"); // already refused by the gate; this narrows the type
    try {
      const picture = await inspectPicture(() => ctx.storage.get(args.storageId), upload, target);
      if (!picture.ok) {
        await ctx.runMutation(internal.media.library.auditRejectedPicture, { assetId: args.assetId, userId: upload.userId, target, code: picture.code });
        throw pictureError(picture.code);
      }
      const { width, height, bytes, sha256, issues } = picture;
      const variantId: Id<"mediaVariants"> = await ctx.runMutation(internal.media.library.saveVariant, { ...args, width, height, bytes, sha256, issues, now: Date.now() });
      return { variantId, width, height, issues };
    } catch (error) {
      // Every way out without a saved version removes the file, unless a row has claimed it in the meantime.
      await ctx.runMutation(internal.media.library.dropUnclaimedFile, { storageId: args.storageId });
      throw error instanceof ConvexError ? error : libraryError("unknown");
    }
  },
});

const assetView = v.object({
  id: v.id("mediaAssets"), source: v.union(v.literal("drive"), v.literal("canvas"), v.literal("upload")), name: v.string(), kind: v.union(v.literal("image"), v.literal("video")),
  mimeType: mediaMimeTypeValidator, state: mediaAssetStateValidator, message: v.union(v.string(), v.null()), bytes: v.number(),
  width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()), createdAt: v.number(), previewUrl: v.union(v.string(), v.null()),
});

/** The caller's own assets, newest first. */
export const myAssets = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(assetView),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const result = await ctx.db.query("mediaAssets").withIndex("by_createdBy_and_createdAt", q => q.eq("createdBy", user._id)).order("desc").paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(result.page.map(async asset => ({
        id: asset._id, source: asset.source, name: asset.name, kind: asset.kind, mimeType: asset.mimeType, state: asset.state,
        message: asset.state === "failed" ? assetMessage(asset.source, asset.errorCode ?? "unknown") : null,
        bytes: asset.bytes, width: asset.width ?? null, height: asset.height ?? null, durationMs: asset.durationMs ?? null, createdAt: asset.createdAt,
        previewUrl: asset.state === "ready" && asset.kind === "image" && asset.storageId ? await ctx.storage.getUrl(asset.storageId) : null,
      }))),
    };
  },
});

// ---------- `snapshot`'s side ----------

/** Who may copy from Drive, whether Drive is set up, and the hourly limit. A refusal throws, which also undoes the charge. */
export const snapshotGate = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const { user } = await requireMediaRole(ctx, "editor");
    if (!driveConfigured(env)) throw libraryError("drive_off");
    const allowance = await limiter.limit(ctx, "mediaDriveCopies", { key: user._id });
    if (!allowance.ok) throw libraryError("too_many_copies");
    return null;
  },
});

/**
 * Reuses a copy of this version of the file, or makes the row for a new one and schedules the copy. One transaction, so a double click makes one
 * copy. A ready copy is shared by everyone (all Editors see the same Drive); a copy still running is only its owner's.
 */
export const startCopy = internalMutation({
  args: { driveFileId: v.string(), driveMd5: v.string(), name: v.string(), mimeType: mediaMimeTypeValidator, bytes: v.number() },
  returns: snapshotResult,
  handler: async (ctx, args): Promise<SnapshotResult> => {
    const { user } = await requireMediaRole(ctx, "editor");
    const details = { driveFileId: args.driveFileId, mimeType: args.mimeType, bytes: args.bytes };
    const versions = await ctx.db.query("mediaAssets").withIndex("by_driveFileId_and_driveMd5", q => q.eq("driveFileId", args.driveFileId).eq("driveMd5", args.driveMd5)).order("desc").take(REUSE_SCAN);
    const copies = versions.filter(row => row.source === "drive");
    const reuse = copies.find(row => row.state === "ready") ?? copies.find(row => row.createdBy === user._id && (row.state === "snapshotting" || row.state === "checking"));
    if (reuse) {
      await audit(ctx, user, "mediaAssets", reuse._id, "snapshotReused", null, details);
      return { assetId: reuse._id, state: reuse.state as CopyState, reused: true };
    }
    const allowance = await limiter.limit(ctx, "mediaDriveBytes", { key: user._id, count: args.bytes });
    if (!allowance.ok) throw libraryError("daily_copy_limit");
    const now = Date.now();
    const kind = sourceTypes[args.mimeType];
    const assetId = await ctx.db.insert("mediaAssets", {
      source: "drive", driveFileId: args.driveFileId, driveMd5: args.driveMd5, name: args.name, mimeType: args.mimeType, kind, bytes: args.bytes,
      backend: kind === "image" ? "convex" : "r2", state: "snapshotting", createdBy: user._id, createdAt: now, deleteAfter: now + COPY_STALE_MS,
    });
    await audit(ctx, user, "mediaAssets", assetId, "snapshot", null, details);
    await ctx.scheduler.runAfter(0, internal.media.libraryNode.copy, { assetId, run: 1 });
    return { assetId, state: "snapshotting", reused: false };
  },
});

// ---------- The background copy's side (called by libraryNode.ts) ----------

/** The row if a copy of it may still run, else null. The upload ids go to the action only. */
export const copyTarget = internalQuery({
  args: { assetId: v.id("mediaAssets") },
  returns: v.union(v.object({
    assetId: v.id("mediaAssets"), driveFileId: v.string(), driveMd5: v.string(), mimeType: mediaMimeTypeValidator, bytes: v.number(),
    upload: v.union(v.object({ r2Key: v.string(), r2UploadId: v.string() }), v.null()),
  }), v.null()),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.state !== "snapshotting" || asset.source !== "drive" || !asset.driveFileId || !asset.driveMd5) return null;
    return {
      assetId: asset._id, driveFileId: asset.driveFileId, driveMd5: asset.driveMd5, mimeType: asset.mimeType, bytes: asset.bytes,
      upload: asset.r2Key && asset.r2UploadId ? { r2Key: asset.r2Key, r2UploadId: asset.r2UploadId } : null,
    };
  },
});

async function runningCopy(ctx: MutationCtx, assetId: Id<"mediaAssets">): Promise<Doc<"mediaAssets"> | null> {
  const asset = await ctx.db.get(assetId);
  return asset && asset.source === "drive" && asset.state === "snapshotting" ? asset : null;
}

/** Records the multipart upload as soon as it exists, so the sweeper can abort it. False when the copy is over: the caller aborts. */
export const recordCopyUpload = internalMutation({
  args: { assetId: v.id("mediaAssets"), r2Key: v.string(), r2UploadId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await runningCopy(ctx, args.assetId);
    if (!asset || asset.r2Key) return false;
    await ctx.db.patch(asset._id, { r2Key: args.r2Key, r2UploadId: args.r2UploadId });
    return true;
  },
});

/** A run used its time: the next one is scheduled and the sweeper's time moves with it. */
export const continueCopy = internalMutation({
  args: { assetId: v.id("mediaAssets"), run: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await runningCopy(ctx, args.assetId);
    if (!asset) return false;
    await ctx.db.patch(asset._id, { deleteAfter: Date.now() + COPY_STALE_MS });
    await ctx.scheduler.runAfter(0, internal.media.libraryNode.copy, { assetId: asset._id, run: args.run + 1 });
    return true;
  },
});

/** A checked photo is stored: `ready`. False when the copy is over (the caller deletes the file). */
export const finishImageCopy = internalMutation({
  args: { assetId: v.id("mediaAssets"), storageId: v.id("_storage"), sha256: v.string(), width: v.number(), height: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await runningCopy(ctx, args.assetId);
    if (!asset) return false;
    await ctx.db.patch(asset._id, { state: "ready", storageId: args.storageId, sha256: args.sha256, width: args.width, height: args.height, deleteAfter: undefined });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "snapshotReady", null, { bytes: asset.bytes, sha256: args.sha256 });
    return true;
  },
});

/** The video is whole in R2: it moves to `checking` and the server check is scheduled. It is not `ready` until that check passes. */
export const finishVideoCopy = internalMutation({
  args: { assetId: v.id("mediaAssets") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await runningCopy(ctx, args.assetId);
    if (!asset || !asset.r2Key) return false;
    await ctx.db.patch(asset._id, { state: "checking", r2UploadId: undefined, deleteAfter: Date.now() + CHECK_STALE_MS });
    await ctx.scheduler.runAfter(0, internal.media.uploadCheck.run, { assetId: asset._id });
    return true;
  },
});

/**
 * The copy cannot finish. `removed` says whether R2 confirmed that neither the unfinished upload nor an object is left. If not, the row keeps
 * its key and upload id and is due for the sweeper now. A row the sweeper failed first only has its key dropped.
 */
export const failCopy = internalMutation({
  args: { assetId: v.id("mediaAssets"), code: mediaAssetErrorCodeValidator, removed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.source !== "drive" || (asset.state !== "snapshotting" && asset.state !== "failed")) return null;
    const gone = args.removed ? { r2Key: undefined, r2UploadId: undefined, deleteAfter: undefined, sweepFailures: undefined } : {};
    if (asset.state === "failed") {
      if (args.removed) await ctx.db.patch(asset._id, gone);
      return null;
    }
    await ctx.db.patch(asset._id, { state: "failed", errorCode: args.code, deleteAfter: asset.r2Key ? Date.now() : undefined, ...gone });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "snapshotRejected", null, { code: args.code, bytes: asset.bytes });
    return null;
  },
});

// ---------- `uploadVariant`'s side ----------

/** True when any Media row already holds this file, so it must not be claimed again or deleted. */
async function isClaimed(ctx: QueryCtx, storageId: Id<"_storage">): Promise<boolean> {
  if (await ctx.db.query("mediaAssets").withIndex("by_storageId", q => q.eq("storageId", storageId)).first()) return true;
  return (await ctx.db.query("mediaVariants").withIndex("by_storageId", q => q.eq("storageId", storageId)).first()) !== null;
}

/** The asset check and the claim check, used before anything is read and again when the version is saved. */
async function requireUsableUpload(ctx: QueryCtx, args: { assetId: Id<"mediaAssets">; storageId: Id<"_storage">; now: number }) {
  const { user, role } = await requireMediaRole(ctx, "editor");
  const asset = await ctx.db.get(args.assetId);
  // Someone else's asset and a missing one are answered the same way.
  if (!asset || asset.kind !== "image" || asset.state !== "ready" || !canUseAsset(user._id, role, asset)) throw libraryError("asset_not_found");
  const file = await ctx.db.system.get("_storage", args.storageId);
  if (!file || args.now - file._creationTime > FRESH_UPLOAD_MS || await isClaimed(ctx, args.storageId)) throw libraryError("upload_not_found");
  return { user, file };
}

export const variantGate = internalQuery({
  args: { assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, storageId: v.id("_storage"), now: v.number() },
  returns: v.object({ userId: v.id("appUsers"), contentType: v.union(v.string(), v.null()), bytes: v.number() }),
  handler: async (ctx, args) => {
    const { user, file } = await requireUsableUpload(ctx, args);
    if (!isImageTarget(args.target)) throw libraryError("bad_target");
    return { userId: user._id, contentType: file.contentType ?? null, bytes: file.size };
  },
});

export const saveVariant = internalMutation({
  args: {
    assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, storageId: v.id("_storage"), now: v.number(),
    width: v.number(), height: v.number(), bytes: v.number(), sha256: v.string(), issues: v.array(v.string()),
  },
  returns: v.id("mediaVariants"),
  handler: async (ctx, args) => {
    const { user } = await requireUsableUpload(ctx, args);
    const variantId = await ctx.db.insert("mediaVariants", {
      assetId: args.assetId, target: args.target, origin: "canvas", storageId: args.storageId, mimeType: "image/jpeg",
      width: args.width, height: args.height, bytes: args.bytes, sha256: args.sha256, issues: args.issues, createdBy: user._id, createdAt: args.now,
    });
    await audit(ctx, user, "mediaVariants", variantId, "variantUploaded", null, { assetId: args.assetId, target: args.target, bytes: args.bytes, sha256: args.sha256 });
    return variantId;
  },
});

export const auditRejectedPicture = internalMutation({
  args: { assetId: v.id("mediaAssets"), userId: v.id("appUsers"), target: mediaVariantTargetValidator, code: pictureRejection },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "mediaAssets", args.assetId, "variantRejected", null, { code: args.code, target: args.target });
    return null;
  },
});

/** Deletes an uploaded file that no Media row holds. Only for a file this code stored, or one that passed the claim check. */
export const dropUnclaimedFile = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.system.get("_storage", args.storageId) && !await isClaimed(ctx, args.storageId)) await ctx.storage.delete(args.storageId);
    return null;
  },
});
