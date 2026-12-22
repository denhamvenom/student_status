import { RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { canUseAsset, requireMediaRole } from "../lib/mediaAccess";
import {
  assetMessage, checkPictureShape, COPY_LIMIT_PER_HOUR, COPY_STALE_MS, DAILY_COPY_BYTES, DAILY_PICTURE_BYTES, isImageTarget, libraryError,
  PICTURE_LIMIT_PER_HOUR, pictureError, type ImageTarget,
} from "../lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, IMAGE_SOURCE_MAX_BYTES } from "../lib/mediaSpec";
import { CHECK_STALE_MS, cleanAssetName, DAY_MS, HOUR_MS, isVideoType, MAX_VIDEO_BYTES } from "../lib/mediaUpload";
import { mediaAssetErrorCodeValidator, mediaAssetStateValidator, mediaMimeTypeValidator, mediaVariantTargetValidator } from "../lib/mediaValidators";
import { sha256Hex } from "../lib/r2";
import { r2EnvConfigured } from "../lib/r2Env";
import { driveConfigured, DriveFailure, driveFromEnv, type DriveFile } from "./drive";

// The team Drive library (IMPLEMENTATION.md 6.2, 3.5). `snapshot` takes a checked copy of a Drive file: the live file is looked up, one row is
// made, and the copy runs in the background (libraryNode.ts). `uploadVariant` takes the browser's re-encoded picture as bytes: no public function
// accepts a storage id, so a client can never name a stored file to be read, kept or deleted.
// Every public function needs Editor or higher; an action checks that through a guarded internal function before anything else.
// Nothing here returns `r2Key`, `r2UploadId`, a storage id, a checksum or a Drive id, and nothing logs. The Drive file id is kept only on the
// row and in the audit row.

const limiter = new RateLimiter(components.rateLimiter, {
  mediaDriveCopies: { kind: "fixed window", rate: COPY_LIMIT_PER_HOUR, period: HOUR_MS },
  mediaDriveBytes: { kind: "fixed window", rate: DAILY_COPY_BYTES, period: DAY_MS },
  mediaPictureUploads: { kind: "fixed window", rate: PICTURE_LIMIT_PER_HOUR, period: HOUR_MS },
  mediaPictureBytes: { kind: "fixed window", rate: DAILY_PICTURE_BYTES, period: DAY_MS },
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

type VariantResult = { variantId: Id<"mediaVariants">; width: number; height: number; issues: string[] };
type Picture = { ok: true; width: number; height: number; sha256: string; issues: string[] } | { ok: false; code: PictureRejection };
type PictureRejection = "too_large" | "bad_header" | "metadata_found" | "bad_dimensions";
const pictureRejection = v.union(v.literal("too_large"), v.literal("bad_header"), v.literal("metadata_found"), v.literal("bad_dimensions"));

/** The server's checks of one picture's bytes. Nothing is stored before they pass. */
async function inspectPicture(bytes: Uint8Array<ArrayBuffer>, target: ImageTarget): Promise<Picture> {
  const check = checkCanvasJpeg(bytes);
  if (!check.ok) return { ok: false, code: check.code };
  const shape = checkPictureShape(target, check);
  if (!shape.ok) return { ok: false, code: "bad_dimensions" };
  return { ok: true, width: check.width, height: check.height, sha256: await sha256Hex(bytes), issues: shape.issues };
}

/**
 * Saves the browser's re-encoded picture as one publishable version of an asset. The bytes arrive as the argument (the default runtime takes 16 MiB;
 * a Node action only 5 MiB, so this stays here). Order: the gate, then the checks in memory, then the file is stored, then the row is written.
 */
export const uploadVariant = action({
  args: { assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, image: v.bytes() },
  returns: v.object({ variantId: v.id("mediaVariants"), width: v.number(), height: v.number(), issues: v.array(v.string()) }),
  handler: async (ctx, args): Promise<VariantResult> => {
    const { assetId, target } = args;
    try {
      // Role, asset, target, size and both limits are decided before the bytes are looked at.
      const userId: Id<"appUsers"> = await ctx.runMutation(internal.media.library.variantGate, { assetId, target, bytes: args.image.byteLength });
      if (!isImageTarget(target)) throw libraryError("bad_target"); // already refused by the gate; this narrows the type
      const image = new Uint8Array(args.image);
      const picture = await inspectPicture(image, target);
      if (!picture.ok) {
        await ctx.runMutation(internal.media.library.auditRejectedPicture, { assetId, userId, target, code: picture.code, bytes: image.length });
        throw pictureError(picture.code);
      }
      const { width, height, sha256, issues } = picture;
      const storageId = await ctx.storage.store(new Blob([image], { type: "image/jpeg" }));
      try {
        const variantId: Id<"mediaVariants"> = await ctx.runMutation(internal.media.library.saveVariant, { assetId, target, storageId, width, height, bytes: image.length, sha256, issues });
        return { variantId, width, height, issues };
      } catch (error) {
        // Refused, failed or the answer was lost: the file just stored goes, unless the row was written after all.
        await ctx.runMutation(internal.media.library.dropUnclaimedFile, { storageId, picture: { assetId, userId, target, bytes: image.length } });
        throw error;
      }
    } catch (error) {
      throw error instanceof ConvexError ? error : pictureError("unknown");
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
        // None for a team Drive original: it may carry GPS, and a storage link never expires. M6 adds a read that strips the metadata first.
        previewUrl: asset.source !== "drive" && asset.state === "ready" && asset.kind === "image" && asset.storageId ? await ctx.storage.getUrl(asset.storageId) : null,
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
 * The copy cannot finish. This is recorded BEFORE anything is deleted in R2, as `discardUpload` in uploads.ts does, and the answer says whether
 * the caller may delete `upload`. False when the row is `checking` or `ready`: the step that recorded the video succeeded and only its answer was
 * lost, so the object is the good one. True when the row is failed (now or already) or gone. A failed row keeps the ids, or takes the ones passed
 * in when it has none (`recordCopyUpload` never committed), and is due for the sweeper until `clearCopyUpload` says they are gone. A different
 * upload already on the row is never overwritten; the passed one is then the caller's to delete.
 */
export const failCopy = internalMutation({
  args: { assetId: v.id("mediaAssets"), code: mediaAssetErrorCodeValidator, upload: v.union(v.object({ r2Key: v.string(), r2UploadId: v.string() }), v.null()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset) return true;
    if (asset.source !== "drive") return false;
    if (asset.state !== "snapshotting" && asset.state !== "failed") return Boolean(args.upload && asset.r2Key && asset.r2Key !== args.upload.r2Key);
    const taken = !asset.r2Key && args.upload ? { r2Key: args.upload.r2Key, r2UploadId: args.upload.r2UploadId } : {};
    if (asset.state === "failed") {
      if (!asset.r2Key && args.upload) await ctx.db.patch(asset._id, { ...taken, deleteAfter: Date.now() });
      return true;
    }
    await ctx.db.patch(asset._id, { state: "failed", errorCode: args.code, deleteAfter: asset.r2Key || args.upload ? Date.now() : undefined, ...taken });
    const owner = await ctx.db.get(asset.createdBy);
    if (owner) await audit(ctx, owner, "mediaAssets", asset._id, "snapshotRejected", null, { code: args.code, bytes: asset.bytes });
    return true;
  },
});

/** R2 confirmed that neither the unfinished upload nor an object is left: a failed row that still holds that key forgets it. */
export const clearCopyUpload = internalMutation({
  args: { assetId: v.id("mediaAssets"), r2Key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (asset?.state === "failed" && asset.r2Key === args.r2Key) await ctx.db.patch(asset._id, { r2Key: undefined, r2UploadId: undefined, deleteAfter: undefined, sweepFailures: undefined });
    return null;
  },
});

// ---------- `uploadVariant`'s side ----------

/** True when any Media row holds this file, so it must not be deleted. */
async function isClaimed(ctx: QueryCtx, storageId: Id<"_storage">): Promise<boolean> {
  if (await ctx.db.query("mediaAssets").withIndex("by_storageId", q => q.eq("storageId", storageId)).first()) return true;
  return (await ctx.db.query("mediaVariants").withIndex("by_storageId", q => q.eq("storageId", storageId)).first()) !== null;
}

/** The caller may make versions of this asset. Asked before anything is looked at, and again in the transaction that writes the version. */
async function requireUsableAsset(ctx: QueryCtx, assetId: Id<"mediaAssets">) {
  const { user, role } = await requireMediaRole(ctx, "editor");
  const asset = await ctx.db.get(assetId);
  // Someone else's asset and a missing one are answered the same way.
  if (!asset || asset.kind !== "image" || asset.state !== "ready" || !canUseAsset(user._id, role, asset)) throw libraryError("asset_not_found");
  return { user };
}

/** Who may save this picture, and the hourly count and daily size limits. A refusal throws, which also undoes the charges. */
export const variantGate = internalMutation({
  args: { assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, bytes: v.number() },
  returns: v.id("appUsers"),
  handler: async (ctx, args) => {
    const { user } = await requireUsableAsset(ctx, args.assetId);
    if (!isImageTarget(args.target)) throw libraryError("bad_target");
    if (args.bytes === 0) throw pictureError("bad_header");
    if (args.bytes > CANVAS_JPEG_MAX_BYTES) throw pictureError("too_large");
    if (!(await limiter.limit(ctx, "mediaPictureUploads", { key: user._id })).ok) throw libraryError("too_many_pictures");
    if (!(await limiter.limit(ctx, "mediaPictureBytes", { key: user._id, count: args.bytes })).ok) throw libraryError("daily_picture_limit");
    return user._id;
  },
});

export const saveVariant = internalMutation({
  args: {
    assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, storageId: v.id("_storage"),
    width: v.number(), height: v.number(), bytes: v.number(), sha256: v.string(), issues: v.array(v.string()),
  },
  returns: v.id("mediaVariants"),
  handler: async (ctx, args) => {
    const { user } = await requireUsableAsset(ctx, args.assetId);
    const variantId = await ctx.db.insert("mediaVariants", {
      assetId: args.assetId, target: args.target, origin: "canvas", storageId: args.storageId, mimeType: "image/jpeg",
      width: args.width, height: args.height, bytes: args.bytes, sha256: args.sha256, issues: args.issues, createdBy: user._id, createdAt: Date.now(),
    });
    await audit(ctx, user, "mediaVariants", variantId, "variantUploaded", null, { assetId: args.assetId, target: args.target, bytes: args.bytes, sha256: args.sha256 });
    return variantId;
  },
});

export const auditRejectedPicture = internalMutation({
  args: { assetId: v.id("mediaAssets"), userId: v.id("appUsers"), target: mediaVariantTargetValidator, code: pictureRejection, bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "mediaAssets", args.assetId, "variantRejected", null, { code: args.code, target: args.target, bytes: args.bytes });
    return null;
  },
});

/**
 * Deletes a file no Media row holds. ONLY for an id this code has just got back from `ctx.storage.store` (here and in libraryNode.ts), never one
 * from a client or read from a row. The claim check is what makes a lost answer safe: if the row was written after all, the file stays.
 * `picture` says which picture did not save; it is audited under the person who sent it, whose role may be gone by now.
 */
export const dropUnclaimedFile = internalMutation({
  args: {
    storageId: v.id("_storage"),
    picture: v.optional(v.object({ assetId: v.id("mediaAssets"), userId: v.id("appUsers"), target: mediaVariantTargetValidator, bytes: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!await ctx.db.system.get("_storage", args.storageId) || await isClaimed(ctx, args.storageId)) return null;
    await ctx.storage.delete(args.storageId);
    if (args.picture) {
      const { assetId, userId, target, bytes } = args.picture;
      const actor = await ctx.db.get(userId);
      if (actor) await audit(ctx, actor, "mediaAssets", assetId, "variantNotSaved", null, { target, bytes });
    }
    return null;
  },
});
