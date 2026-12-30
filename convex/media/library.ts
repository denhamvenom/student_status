import { RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { canUseAsset, mediaRoleOf, mediaRolesForList, requireMediaRole } from "../lib/mediaAccess";
import {
  assetMessage, checkPictureShape, cleanGraphicName, COPY_LIMIT_PER_HOUR, COPY_STALE_MS, DAILY_COPY_BYTES, driveSearchTerms, INDEX_REFRESHES_PER_HOUR, isImageTarget, MAX_INDEX_FOLDERS, isSourceType, libraryError,
  phonePhotoError, phonePhotoFits, pictureAllowance, pictureError, pictureLimitError, pictureLimitProblem, sourceKind, type ImageTarget, type LibraryErrorData, type PictureRejection,
} from "../lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, IMAGE_SOURCE_MAX_BYTES } from "../lib/mediaSpec";
import { CHECK_STALE_MS, cleanAssetName, DAY_MS, HOUR_MS, isVideoType, MAX_SENT_NAME_LENGTH, MAX_VIDEO_BYTES } from "../lib/mediaUpload";
import { mediaAssetErrorCodeValidator, mediaAssetStateValidator, mediaMimeTypeValidator, mediaVariantTargetValidator, type MediaVariantTarget } from "../lib/mediaValidators";
import { MAX_LAYERS } from "../lib/graphicLayers";
import { usableParentName } from "../lib/parentDisplayName";
import { sha256Hex } from "../lib/r2";
import { r2EnvConfigured, r2FromEnv } from "../lib/r2Env";
import { isDateKey } from "../lib/volunteerSlots";
import { driveConfigured, DriveFailure, driveFromEnv, libraryTopId, type DriveFile } from "./drive";
import { startSync } from "./driveIndex";
import { requirePhoneUpload } from "./uploads";

// The team Drive library (IMPLEMENTATION.md 6.2, 3.5). `snapshot` takes a checked copy of a Drive file: the live file is looked up, one row is
// made, and the copy runs in the background (libraryNode.ts). `uploadVariant` takes the browser's re-encoded picture as bytes: no public function
// accepts a storage id, so a client can never name a stored file to be read, kept or deleted. `uploadGraphic` takes a finished graphic the same way,
// through the same limits and checks (`chargePicture`, `keepPicture`), and makes its asset and its one version together. `uploadPhoto` takes a photo
// from a phone the same way again, whole and uncropped, for those the phone-upload setting allows (uploads.ts); a post makes its version later.
// Every public function needs Editor or higher; an action checks that through a guarded internal function before anything else. A Media Admin
// reads and sets each person's saved-picture limits (`pictureLimits`, `setPictureLimits`).
// `browseIndex`, `searchIndex`, `folders` and `indexStatus` read the index of the Drive folder that driveIndex.ts keeps, and never ask Drive. What
// they return may be some minutes old, so `snapshot` never trusts it.
// Nothing here returns `r2UploadId`, a storage id, a checksum or the Shared Drive's id, and nothing logs. No field holds `r2Key`, but the signed
// address `videoPreview` returns has it in its path. An Editor sees a Drive file's id only in the index, to hand to `snapshot`.

const limiter = new RateLimiter(components.rateLimiter, {
  mediaDriveCopies: { kind: "fixed window", rate: COPY_LIMIT_PER_HOUR, period: HOUR_MS },
  mediaDriveBytes: { kind: "fixed window", rate: DAILY_COPY_BYTES, period: DAY_MS },
  mediaIndexRefresh: { kind: "fixed window", rate: INDEX_REFRESHES_PER_HOUR, period: HOUR_MS },
  // `mediaPictureUploads` and `mediaPictureBytes` are not listed: their rate differs by person, so `variantGate` passes it with each call.
});

/** How many rows of one Drive file version are looked at for reuse, newest first. A ready copy stops new rows, so it is among the newest. */
const REUSE_SCAN = 50;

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
const pictureRejection = v.union(v.literal("too_large"), v.literal("bad_header"), v.literal("metadata_found"), v.literal("bad_dimensions"));

/** What a picture is for: whether its size will do, and the words of a refusal. */
type PictureUse = { fits: (size: { width: number; height: number }) => ReturnType<typeof checkPictureShape>; error: (code: PictureRejection) => ConvexError<LibraryErrorData> };
const versionFor = (target: ImageTarget): PictureUse => ({ fits: size => checkPictureShape(target, size), error: pictureError });
const PHONE_PHOTO: PictureUse = { fits: size => (phonePhotoFits(size) ? { ok: true, issues: [] } : { ok: false }), error: phonePhotoError };

/** The server's checks of one picture's bytes. Nothing is stored before they pass. */
async function inspectPicture(bytes: Uint8Array<ArrayBuffer>, use: PictureUse): Promise<Picture> {
  const check = checkCanvasJpeg(bytes);
  if (!check.ok) return { ok: false, code: check.code };
  const shape = use.fits(check);
  if (!shape.ok) return { ok: false, code: "bad_dimensions" };
  return { ok: true, width: check.width, height: check.height, sha256: await sha256Hex(bytes), issues: shape.issues };
}

type SavedPicture = { storageId: Id<"_storage">; width: number; height: number; bytes: number; sha256: string; issues: string[] };
/**
 * Checks one picture's bytes, stores the file and has its row written. A refused picture is never stored. When `save` fails, `unsaved` deletes the
 * file just stored unless a row holds it after all, and says what the caller gets: a result, or null for the error itself.
 */
async function keepPicture<Result>(ctx: ActionCtx, bytes: ArrayBuffer, use: PictureUse, steps: {
  refused: (code: PictureRejection) => Promise<unknown>; save: (picture: SavedPicture) => Promise<Result>; unsaved: (storageId: Id<"_storage">) => Promise<Result | null>;
}): Promise<{ picture: SavedPicture; result: Result }> {
  const image = new Uint8Array(bytes);
  const check = await inspectPicture(image, use);
  if (!check.ok) {
    await steps.refused(check.code);
    throw use.error(check.code);
  }
  const { width, height, sha256, issues } = check;
  const picture = { storageId: await ctx.storage.store(new Blob([image], { type: "image/jpeg" })), width, height, bytes: image.length, sha256, issues };
  try {
    return { picture, result: await steps.save(picture) };
  } catch (error) {
    // Refused, failed or the answer was lost.
    const result = await steps.unsaved(picture.storageId);
    if (result === null) throw error;
    return { picture, result };
  }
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
      const bytes = args.image.byteLength;
      const { picture, result: variantId } = await keepPicture<Id<"mediaVariants">>(ctx, args.image, versionFor(target), {
        refused: code => ctx.runMutation(internal.media.library.auditRejectedPicture, { assetId, userId, target, code, bytes }),
        save: saved => ctx.runMutation(internal.media.library.saveVariant, { assetId, target, ...saved }),
        unsaved: storageId => ctx.runMutation(internal.media.library.dropUnclaimedFile, { storageId, picture: { assetId, userId, target, bytes } }),
      });
      return { variantId, width: picture.width, height: picture.height, issues: picture.issues };
    } catch (error) {
      throw error instanceof ConvexError ? error : pictureError("unknown");
    }
  },
});

type GraphicIds = { assetId: Id<"mediaAssets">; variantId: Id<"mediaVariants"> };
/**
 * Saves a finished graphic (flattened in the browser) as a new asset of the caller's with its one version. `versionId` is the saved template it was
 * made from, null for a starter one. `madeFrom` is what the browser says is in it: kept for the "removed from Drive" note, never used for access.
 * `countsFrom` is the Central day its day count is right for, null when it shows none.
 */
export const uploadGraphic = action({
  args: { versionId: v.union(v.id("graphicTemplateVersions"), v.null()), name: v.string(), target: mediaVariantTargetValidator, madeFrom: v.array(v.id("mediaAssets")), countsFrom: v.union(v.string(), v.null()), image: v.bytes() },
  returns: v.object({ assetId: v.id("mediaAssets"), variantId: v.id("mediaVariants"), width: v.number(), height: v.number() }),
  handler: async (ctx, args): Promise<GraphicIds & { width: number; height: number }> => {
    const { versionId, target, madeFrom, countsFrom } = args;
    try {
      const bytes = args.image.byteLength;
      const userId: Id<"appUsers"> = await ctx.runMutation(internal.media.library.graphicGate, { versionId, target, madeFrom, countsFrom, bytes });
      if (!isImageTarget(target)) throw libraryError("bad_target"); // already refused by the gate; this narrows the type
      const { picture, result } = await keepPicture<GraphicIds>(ctx, args.image, versionFor(target), {
        refused: code => ctx.runMutation(internal.media.library.auditRejectedGraphic, { userId, target, code, bytes }),
        save: saved => ctx.runMutation(internal.media.library.saveGraphic, { versionId, name: args.name, target, madeFrom, countsFrom, ...saved }),
        unsaved: storageId => ctx.runMutation(internal.media.library.settleGraphic, { storageId, userId, target, bytes }),
      });
      return { assetId: result.assetId, variantId: result.variantId, width: picture.width, height: picture.height };
    } catch (error) {
      throw error instanceof ConvexError ? error : pictureError("unknown");
    }
  },
});

const uploadedVia = v.union(v.literal("share_target"), v.literal("picker"));
/**
 * Adds a photo from the caller's phone as a new asset of theirs. The app has already re-encoded it, so the original and its location never leave the
 * phone, and the server takes nothing but such a JPEG, within `PHONE_PHOTO_LIMITS`. It is the whole photo: a post saves its own version of it later.
 */
export const uploadPhoto = action({
  args: { name: v.string(), uploadedVia, image: v.bytes(), as: v.optional(v.id("appUsers")) },
  returns: v.object({ assetId: v.id("mediaAssets"), width: v.number(), height: v.number() }),
  handler: async (ctx, args): Promise<{ assetId: Id<"mediaAssets">; width: number; height: number }> => {
    try {
      const bytes = args.image.byteLength;
      // A plain slice: this runs before the caller is known to be allowed, so a huge name must cost nothing.
      const name = args.name.slice(0, MAX_SENT_NAME_LENGTH);
      const userId: Id<"appUsers"> = await ctx.runMutation(internal.media.library.photoGate, { bytes, as: args.as });
      const { picture, result: assetId } = await keepPicture<Id<"mediaAssets">>(ctx, args.image, PHONE_PHOTO, {
        refused: code => ctx.runMutation(internal.media.library.auditRejectedPhoto, { userId, code, bytes }),
        save: ({ storageId, width, height, sha256 }) => ctx.runMutation(internal.media.library.savePhoto, { name, uploadedVia: args.uploadedVia, storageId, width, height, bytes, sha256 }),
        unsaved: storageId => ctx.runMutation(internal.media.library.settlePhoto, { storageId, userId, bytes }),
      });
      return { assetId, width: picture.width, height: picture.height };
    } catch (error) {
      throw error instanceof ConvexError ? error : phonePhotoError("unknown");
    }
  },
});

/** On a file added from a phone, and what kind of account added it, for the Reviewer. Null for a file that came another way. */
export const phoneUploadView = v.union(v.object({ uploaderKind: v.union(v.literal("student"), v.literal("mentor"), v.literal("coach"), v.literal("parent")) }), v.null());
export type PhoneUploadView = Infer<typeof phoneUploadView>;

/** The kind is the STORED account role: a Parent with staff access is a Parent here, whatever role they chose for their session. */
async function viewPhoneUpload(ctx: QueryCtx, asset: Doc<"mediaAssets">): Promise<PhoneUploadView> {
  if (asset.source !== "upload") return null;
  const uploader = await ctx.db.get(asset.createdBy);
  return uploader && { uploaderKind: uploader.role };
}

/** What the caller may see of an asset. Never its storage id, key, checksum or Drive id. */
export const assetView = v.object({
  id: v.id("mediaAssets"), source: v.union(v.literal("drive"), v.literal("canvas"), v.literal("upload")), name: v.string(), kind: v.union(v.literal("image"), v.literal("video")),
  mimeType: mediaMimeTypeValidator, state: mediaAssetStateValidator, message: v.union(v.string(), v.null()), bytes: v.number(),
  width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()), createdAt: v.number(), previewUrl: v.union(v.string(), v.null()),
  countsFrom: v.union(v.string(), v.null()), phoneUpload: phoneUploadView,
});

/** Only for a caller who may use the asset: the preview's address opens the file for anyone who has it. */
export async function viewAsset(ctx: QueryCtx, asset: Doc<"mediaAssets">): Promise<Infer<typeof assetView>> {
  return {
    id: asset._id, source: asset.source, name: asset.name, kind: asset.kind, mimeType: asset.mimeType, state: asset.state,
    message: asset.state === "failed" ? assetMessage(asset.source, asset.errorCode ?? "unknown") : null,
    bytes: asset.bytes, width: asset.width ?? null, height: asset.height ?? null, durationMs: asset.durationMs ?? null, createdAt: asset.createdAt,
    previewUrl: asset.state === "ready" && asset.kind === "image" && asset.storageId ? await ctx.storage.getUrl(asset.storageId) : null,
    countsFrom: asset.countsFrom ?? null, phoneUpload: await viewPhoneUpload(ctx, asset),
  };
}

/**
 * What `asset` and `videoPreview` answer for, and what a post may be made of: the caller's own files and Drive files, whatever their role (IMPLEMENTATION.md 3.5). A Reviewer sees
 * other people's in the post they are in (`posts.get`), so this asks the rule as an Editor.
 */
export const ownOrDrive = (user: Doc<"appUsers">, row: Doc<"mediaAssets">) => canUseAsset(user._id, "editor", row);

/** One of the caller's own assets, or a Drive file that someone else copied first. Null for any other, as for one that does not exist. */
export const asset = query({
  args: { assetId: v.id("mediaAssets") },
  returns: v.union(assetView, v.null()),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const row = await ctx.db.get(args.assetId);
    return row && ownOrDrive(user, row) ? await viewAsset(ctx, row) : null;
  },
});

/** How long a video preview's address works: under 15 minutes, with room for a clock that is a little off. */
const PREVIEW_SECONDS = 14 * 60;

/** An address that plays a ready video for a short time. It is made for this answer only: not stored, logged or audited. */
export const videoPreview = action({
  args: { assetId: v.id("mediaAssets") },
  returns: v.object({ url: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args): Promise<{ url: string; expiresAt: number }> => {
    const r2Key: string = await ctx.runQuery(internal.media.library.previewKey, { assetId: args.assetId });
    try {
      const { url, expiresAt } = await r2FromEnv().presignGet(r2Key, PREVIEW_SECONDS);
      return { url, expiresAt };
    } catch {
      throw libraryError("video_preview_off"); // video storage is not set up here; nothing of the failure is passed on
    }
  },
});

/** The object behind a ready video of the caller's own or from Drive, for `videoPreview` only. */
export const previewKey = internalQuery({
  args: { assetId: v.id("mediaAssets") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const row = await ctx.db.get(args.assetId);
    if (!row || row.kind !== "video" || !ownOrDrive(user, row)) throw libraryError("video_not_found");
    if (row.state !== "ready" || !row.r2Key) throw libraryError("video_not_ready");
    return row.r2Key;
  },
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
      page: await Promise.all(result.page.map(row => viewAsset(ctx, row))),
    };
  },
});

// ---------- The index of the team Drive folder ----------

const MAX_INDEX_PAGE = 50;
/** What a client calls the library's own top folder. Its real id can be the Shared Drive's. */
const TOP_FOLDER = "top";
/** Drive is switched off here: nothing of the index is shown, also before the next timer has hidden it. */
const nothing = { page: [], isDone: true, continueCursor: "" };
const indexKind = v.union(v.literal("image"), v.literal("video"));
const indexFile = v.object({
  driveFileId: v.string(), name: v.string(), folder: v.string(), folderId: v.string(), kind: indexKind, bytes: v.number(),
  width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()), modifiedTime: v.number(),
  thumbnail: v.union(v.object({ url: v.string(), width: v.number(), height: v.number() }), v.null()),
});

/** What an Editor sees of an indexed file. The preview's address is made here and nowhere else, so only for a caller who passed the role check. */
async function viewIndexFile(ctx: QueryCtx, row: Doc<"driveFiles">): Promise<Infer<typeof indexFile>> {
  const { thumbStorageId, thumbWidth, thumbHeight } = row;
  const url = thumbStorageId ? await ctx.storage.getUrl(thumbStorageId) : null;
  return {
    driveFileId: row.driveFileId, name: row.name, folder: row.folderPath, folderId: row.folderPath === "" ? TOP_FOLDER : row.folderId, kind: row.kind, bytes: row.bytes,
    width: row.width ?? null, height: row.height ?? null, durationMs: row.durationMs ?? null, modifiedTime: row.modifiedTime,
    thumbnail: url && thumbWidth && thumbHeight ? { url, width: thumbWidth, height: thumbHeight } : null,
  };
}
function requireIndexPage({ numItems }: { numItems: number }) {
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_INDEX_PAGE) throw new ConvexError("The Media library could not load. Reload the page and try again.");
}

/** The photos and videos in the team Drive folder, newest first. `folderId` is one of `folders`: what is directly in that folder. */
export const browseIndex = query({
  args: { paginationOpts: paginationOptsValidator, kind: v.optional(indexKind), folderId: v.optional(v.string()) },
  returns: paginationResultValidator(indexFile),
  handler: async (ctx, args) => {
    await requireMediaRole(ctx, "editor");
    requireIndexPage(args.paginationOpts);
    const topId = libraryTopId(env);
    if (topId === null) return nothing;
    const { kind } = args;
    const folderId = args.folderId === TOP_FOLDER ? topId : args.folderId;
    const files = ctx.db.query("driveFiles");
    const shown = folderId !== undefined
      ? kind ? files.withIndex("by_folderId_and_removed_and_kind_and_modifiedTime", q => q.eq("folderId", folderId).eq("removed", false).eq("kind", kind))
        : files.withIndex("by_folderId_and_removed_and_modifiedTime", q => q.eq("folderId", folderId).eq("removed", false))
      : kind ? files.withIndex("by_removed_and_kind_and_modifiedTime", q => q.eq("removed", false).eq("kind", kind))
        : files.withIndex("by_removed_and_modifiedTime", q => q.eq("removed", false));
    const result = await shown.order("desc").paginate(args.paginationOpts);
    return { ...result, page: await Promise.all(result.page.map(row => viewIndexFile(ctx, row))) };
  },
});

/** The same files, found by words of their name or folders, best match first. No usable words finds nothing. */
export const searchIndex = query({
  args: { paginationOpts: paginationOptsValidator, text: v.string(), kind: v.optional(indexKind), folderId: v.optional(v.string()) },
  returns: paginationResultValidator(indexFile),
  handler: async (ctx, args) => {
    await requireMediaRole(ctx, "editor");
    requireIndexPage(args.paginationOpts);
    const topId = libraryTopId(env);
    const terms = driveSearchTerms(args.text);
    if (topId === null || !terms) return nothing;
    const { kind } = args;
    const folderId = args.folderId === TOP_FOLDER ? topId : args.folderId;
    const result = await ctx.db.query("driveFiles").withSearchIndex("search_text", q => {
      const found = q.search("searchText", terms).eq("removed", false);
      const ofKind = kind ? found.eq("kind", kind) : found;
      return folderId !== undefined ? ofKind.eq("folderId", folderId) : ofKind;
    }).paginate(args.paginationOpts);
    return { ...result, page: await Promise.all(result.page.map(row => viewIndexFile(ctx, row))) };
  },
});

/** The folders that hold at least one photo or video themselves, by path. The library's own top folder is "top", with an empty name and path. */
export const folders = query({
  args: {},
  returns: v.array(v.object({ folderId: v.string(), name: v.string(), path: v.string() })),
  handler: async ctx => {
    await requireMediaRole(ctx, "editor");
    if (!driveConfigured(env)) return [];
    const rows = await ctx.db.query("driveFolders").withIndex("by_path").take(MAX_INDEX_FOLDERS);
    const holds = await Promise.all(rows.map(row => ctx.db.query("driveFiles").withIndex("by_folderId_and_removed_and_modifiedTime", q => q.eq("folderId", row.folderId).eq("removed", false)).first()));
    return rows.filter((_, index) => holds[index] !== null).map(({ folderId, name, path }) => ({ folderId: path === "" ? TOP_FOLDER : folderId, name, path }));
  },
});

const indexHealth = {
  /** An update is under way. */
  updating: v.boolean(),
  /** The last update did not take in everything. The next one tries again by itself. */
  failed: v.boolean(),
  /** The library cannot be opened: its own folder was moved, deleted or is no longer shared, or Google has refused the sign-in or every request for a day. Nothing is shown until it can be. */
  folderUnavailable: v.boolean(),
};
const indexStatusResult = v.union(
  v.object({ state: v.literal("off") }),
  v.object({ state: v.literal("notIndexed"), ...indexHealth }),
  v.object({ state: v.literal("ready"), updatedAt: v.number(), ...indexHealth }),
);

/** How the index stands: Drive is not set up here, nothing was read yet, or when it was last brought up to date. */
export const indexStatus = query({
  args: {},
  returns: indexStatusResult,
  handler: async (ctx): Promise<Infer<typeof indexStatusResult>> => {
    await requireMediaRole(ctx, "editor");
    if (!driveConfigured(env)) return { state: "off" };
    const state = await ctx.db.query("driveIndexState").withIndex("by_key", q => q.eq("key", "media")).unique();
    if (!state) return { state: "notIndexed", updating: false, failed: false, folderUnavailable: false };
    const health = { updating: state.leaseId !== undefined, failed: state.lastErrorCode !== undefined, folderUnavailable: state.rootRefused };
    const updatedAt = Math.max(state.lastFullSyncAt ?? 0, state.lastChangesAt ?? 0);
    return updatedAt > 0 ? { state: "ready", updatedAt, ...health } : { state: "notIndexed", ...health };
  },
});

/** "Refresh library": reads the whole folder again now. The limit is for the whole team, because one update serves everyone. */
export const refreshIndex = mutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    await requireMediaRole(ctx, "admin");
    // A refusal throws, which also undoes what was started or owed.
    const started = await startSync(ctx, true);
    if (started !== "started") throw libraryError(started === "off" ? "index_off" : "index_busy");
    const allowance = await limiter.limit(ctx, "mediaIndexRefresh", { key: "team" });
    if (!allowance.ok) throw libraryError("index_limit");
    return null;
  },
});

// ---------- Each person's saved-picture limits (Media Admin) ----------

const limitsStaleMessage = "These limits changed since you opened them. Close this and open it again, then redo your change.";
const MAX_LIMITS_PAGE = 50;

const limitsRow = (ctx: QueryCtx, userId: Id<"appUsers">) => ctx.db.query("mediaPictureLimits").withIndex("by_userId", q => q.eq("userId", userId)).unique();

/** A person's own numbers (null is the standard limit) and the revision `setPictureLimits` needs: 0 when they have no row. */
function ownLimits(row: Doc<"mediaPictureLimits"> | null) {
  return { picturesPerHour: row?.picturesPerHour ?? null, megabytesPerDay: row?.megabytesPerDay ?? null, revision: row?.revision ?? 0 };
}

/**
 * Everyone whose Media access works today, with their own limits. Coaches keep the standard limits and are not listed. A page is read from the
 * grants, so it can hold fewer people than were asked for, or none, while there are still more.
 */
export const pictureLimits = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({
    userId: v.id("appUsers"), name: v.string(), role: v.union(v.literal("editor"), v.literal("reviewer"), v.literal("admin")),
    picturesPerHour: v.union(v.number(), v.null()), megabytesPerDay: v.union(v.number(), v.null()), revision: v.number(),
  })),
  handler: async (ctx, args) => {
    await requireMediaRole(ctx, "admin");
    const { numItems, maximumRowsRead } = args.paginationOpts;
    const badRowsRead = maximumRowsRead !== undefined && (!Number.isSafeInteger(maximumRowsRead) || maximumRowsRead < 1);
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_LIMITS_PAGE || badRowsRead) throw new ConvexError("Picture limits could not load. Reload the page and try again.");
    const page = await ctx.db.query("mediaAccess").paginate({ ...args.paginationOpts, maximumRowsRead: Math.min(maximumRowsRead ?? MAX_LIMITS_PAGE + 1, MAX_LIMITS_PAGE + 1) });
    // The role is what the stored account can do today, so an expired grant or an inactive person is left out.
    const roles = await mediaRolesForList(ctx, page.page.map(grant => grant.userId));
    const people = await Promise.all(page.page.map(async (grant, index) => {
      const role = roles[index];
      if (role === "none") return null;
      const person = await ctx.db.get(grant.userId);
      if (!person || person.role === "coach") return null;
      // An email sign-in can leave the address saved as the name (parentEmailAuth), and this list never shows one.
      const name = usableParentName(person.name, person.email) ?? "No name saved";
      return { userId: person._id, name, role, ...ownLimits(await limitsRow(ctx, person._id)) };
    }));
    return { ...page, page: people.flatMap(person => (person ? [person] : [])) };
  },
});

/**
 * Sets one person's saved-picture limits; null means the standard limit. A saved change restarts their hourly and daily counts, because the
 * limiter keeps what was left until its window ends, so a raise would otherwise do nothing for up to a day. No change writes nothing.
 */
export const setPictureLimits = mutation({
  args: { userId: v.id("appUsers"), picturesPerHour: v.union(v.number(), v.null()), megabytesPerDay: v.union(v.number(), v.null()), expectedRevision: v.number() },
  returns: v.object({ revision: v.number() }),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "admin");
    const problem = pictureLimitProblem(args);
    if (problem) throw new ConvexError(problem);
    const target = await ctx.db.get(args.userId);
    if (!target) throw new ConvexError("We can’t find this person. Reload the page, then try again.");
    if (target.role === "coach") throw new ConvexError("Coaches always have the standard picture limits. Choose someone else.");
    if ((await mediaRoleOf(ctx, target._id)) === "none") throw new ConvexError("This person doesn’t have access to Venom Media right now. Ask a Coach to give them access, then try again.");
    const row = await limitsRow(ctx, target._id);
    const before = ownLimits(row);
    if (args.expectedRevision !== before.revision) throw new ConvexError(limitsStaleMessage);
    const { picturesPerHour, megabytesPerDay } = args;
    if (picturesPerHour === before.picturesPerHour && megabytesPerDay === before.megabytesPerDay) return { revision: before.revision };
    const revision = before.revision + 1;
    // An unset number is the standard limit; patching with undefined removes it.
    const fields = { picturesPerHour: picturesPerHour ?? undefined, megabytesPerDay: megabytesPerDay ?? undefined, revision, updatedBy: user._id, updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("mediaPictureLimits", { userId: target._id, ...fields });
    await audit(ctx, user, "mediaPictureLimits", target._id, "setPictureLimits", before, { picturesPerHour, megabytesPerDay, revision });
    await limiter.reset(ctx, "mediaPictureUploads", { key: target._id });
    await limiter.reset(ctx, "mediaPictureBytes", { key: target._id });
    return { revision };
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
    const kind = sourceKind(args.mimeType);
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

/** The declared target, then the size and the person's limits. */
async function chargePicture(ctx: MutationCtx, user: Doc<"appUsers">, target: MediaVariantTarget, bytes: number): Promise<void> {
  if (!isImageTarget(target)) throw libraryError("bad_target");
  await chargeBytes(ctx, user, bytes, pictureError);
}

/** The declared size, then the person's hourly count and daily size, which every saved picture shares. A refusal throws, which also undoes the charges. */
async function chargeBytes(ctx: MutationCtx, user: Doc<"appUsers">, bytes: number, refusal: PictureUse["error"]): Promise<void> {
  if (bytes === 0) throw refusal("bad_header");
  if (bytes > CANVAS_JPEG_MAX_BYTES) throw refusal("too_large");
  // A Coach keeps the standard limits, even if limits were set for them before they became a Coach.
  const isCoach = user.role === "coach";
  const { perHour, bytesPerDay } = pictureAllowance(isCoach ? null : await limitsRow(ctx, user._id));
  const hourly = await limiter.limit(ctx, "mediaPictureUploads", { key: user._id, config: { kind: "fixed window", rate: perHour, period: HOUR_MS } });
  if (!hourly.ok) throw pictureLimitError("too_many_pictures", isCoach);
  const daily = await limiter.limit(ctx, "mediaPictureBytes", { key: user._id, count: bytes, config: { kind: "fixed window", rate: bytesPerDay, period: DAY_MS } });
  if (!daily.ok) throw pictureLimitError("daily_picture_limit", isCoach);
}

/** Who may save this picture, and their limits. */
export const variantGate = internalMutation({
  args: { assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, bytes: v.number() },
  returns: v.id("appUsers"),
  handler: async (ctx, args) => {
    const { user } = await requireUsableAsset(ctx, args.assetId);
    await chargePicture(ctx, user, args.target, args.bytes);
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

// ---------- `uploadGraphic`'s side ----------

/** The caller may save this graphic. Asked before the bytes are looked at, and again in the transaction that writes it. */
async function requireGraphic(ctx: QueryCtx, { versionId, madeFrom, countsFrom }: { versionId: Id<"graphicTemplateVersions"> | null; madeFrom: Id<"mediaAssets">[]; countsFrom: string | null }) {
  const { user, role } = await requireMediaRole(ctx, "editor");
  if (versionId && !await ctx.db.get(versionId)) throw pictureError("unknown");
  // `isDateKey` throws for a month or day that no calendar has, such as 2027-13-40.
  if (countsFrom !== null && (Number.isNaN(Date.parse(countsFrom)) || !isDateKey(countsFrom))) throw new ConvexError("That posting date doesn’t work. Choose another date, then try again.");
  // A graphic has one picture a layer at most. Only pictures the caller may use are noted, so the note can't be used to ask about anyone else's.
  if (madeFrom.length > MAX_LAYERS) throw pictureError("unknown");
  for (const id of new Set(madeFrom)) {
    const source = await ctx.db.get(id);
    if (!source || source.kind !== "image" || !canUseAsset(user._id, role, source)) throw libraryError("asset_not_found");
  }
  return { user };
}

const graphicSource = { versionId: v.union(v.id("graphicTemplateVersions"), v.null()), madeFrom: v.array(v.id("mediaAssets")), countsFrom: v.union(v.string(), v.null()), target: mediaVariantTargetValidator, bytes: v.number() };
const graphicIds = v.object({ assetId: v.id("mediaAssets"), variantId: v.id("mediaVariants") });

/** Who may save this graphic, and their limits: the same ones as for any saved picture. */
export const graphicGate = internalMutation({
  args: graphicSource,
  returns: v.id("appUsers"),
  handler: async (ctx, args) => {
    const { user } = await requireGraphic(ctx, args);
    await chargePicture(ctx, user, args.target, args.bytes);
    return user._id;
  },
});

/** The graphic's asset and its one version, in one transaction. Both hold the same file. */
export const saveGraphic = internalMutation({
  args: { ...graphicSource, name: v.string(), storageId: v.id("_storage"), width: v.number(), height: v.number(), sha256: v.string(), issues: v.array(v.string()) },
  returns: graphicIds,
  handler: async (ctx, args): Promise<GraphicIds> => {
    const { user } = await requireGraphic(ctx, args);
    const now = Date.now();
    const file = { storageId: args.storageId, mimeType: "image/jpeg" as const, width: args.width, height: args.height, bytes: args.bytes, sha256: args.sha256, createdBy: user._id, createdAt: now };
    const madeFrom = [...new Set(args.madeFrom)];
    const assetId = await ctx.db.insert("mediaAssets", {
      ...file, source: "canvas", name: cleanGraphicName(args.name), kind: "image", backend: "convex", state: "ready", madeFrom, ...(args.versionId ? { graphicTemplateVersionId: args.versionId } : {}), ...(args.countsFrom ? { countsFrom: args.countsFrom } : {}),
    });
    const variantId = await ctx.db.insert("mediaVariants", { ...file, assetId, target: args.target, origin: "canvas", issues: args.issues });
    await audit(ctx, user, "mediaAssets", assetId, "graphicUploaded", null, { variantId, versionId: args.versionId, madeFrom, target: args.target, bytes: args.bytes, sha256: args.sha256 });
    return { assetId, variantId };
  },
});

/** A refused graphic has no asset, so the trail keeps it under the person who sent it. */
export const auditRejectedGraphic = internalMutation({
  args: { userId: v.id("appUsers"), target: mediaVariantTargetValidator, code: pictureRejection, bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "appUsers", actor._id, "graphicRejected", null, { code: args.code, target: args.target, bytes: args.bytes });
    return null;
  },
});

/**
 * `saveGraphic` did not answer. If it wrote the graphic after all, this is the graphic, so the person is not told to make it again and nothing is there
 * twice. If not, the file is deleted. ONLY for an id this code has just got back from `ctx.storage.store`, as for `dropUnclaimedFile`.
 */
export const settleGraphic = internalMutation({
  args: { storageId: v.id("_storage"), userId: v.id("appUsers"), target: mediaVariantTargetValidator, bytes: v.number() },
  returns: v.union(graphicIds, v.null()),
  handler: async (ctx, args): Promise<GraphicIds | null> => {
    const variant = await ctx.db.query("mediaVariants").withIndex("by_storageId", q => q.eq("storageId", args.storageId)).first();
    if (variant) return variant.createdBy === args.userId ? { assetId: variant.assetId, variantId: variant._id } : null;
    if (!await ctx.db.system.get("_storage", args.storageId) || await isClaimed(ctx, args.storageId)) return null;
    await ctx.storage.delete(args.storageId);
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "appUsers", actor._id, "graphicNotSaved", null, { target: args.target, bytes: args.bytes });
    return null;
  },
});

// ---------- `uploadPhoto`'s side ----------

/** The caller may add photos from a phone. Asked before the bytes are looked at, and again in the transaction that writes the photo. */
async function requirePhotoUploader(ctx: QueryCtx): Promise<Doc<"appUsers">> {
  const { user, role } = await requireMediaRole(ctx, "editor");
  await requirePhoneUpload(ctx, user, role);
  return user;
}

/** Who may add this photo, and their limits: the same ones as for any saved picture. */
export const photoGate = internalMutation({
  args: { bytes: v.number(), as: v.optional(v.id("appUsers")) },
  returns: v.id("appUsers"),
  handler: async (ctx, args) => {
    const user = await requirePhotoUploader(ctx);
    // The app names who a photo is for, so a call held from an earlier sign-in is refused. This can only refuse: who may add is decided above.
    if (args.as !== undefined && args.as !== user._id) throw phonePhotoError("unknown");
    await chargeBytes(ctx, user, args.bytes, phonePhotoError);
    return user._id;
  },
});

export const savePhoto = internalMutation({
  args: { name: v.string(), uploadedVia, storageId: v.id("_storage"), width: v.number(), height: v.number(), bytes: v.number(), sha256: v.string() },
  returns: v.id("mediaAssets"),
  handler: async (ctx, args) => {
    const user = await requirePhotoUploader(ctx);
    const { name, ...photo } = args;
    const assetId = await ctx.db.insert("mediaAssets", {
      ...photo, source: "upload", name: cleanAssetName(name, "Photo"), mimeType: "image/jpeg", kind: "image", backend: "convex", state: "ready", createdBy: user._id, createdAt: Date.now(),
    });
    await audit(ctx, user, "mediaAssets", assetId, "photoUploaded", null, { uploadedVia: args.uploadedVia, bytes: args.bytes, sha256: args.sha256 });
    return assetId;
  },
});

/** A refused photo has no asset, so the trail keeps it under the person who sent it. */
export const auditRejectedPhoto = internalMutation({
  args: { userId: v.id("appUsers"), code: pictureRejection, bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "appUsers", actor._id, "photoRejected", null, { code: args.code, bytes: args.bytes });
    return null;
  },
});

/** `savePhoto` did not answer: the photo if it was written after all, else the file is deleted. As `settleGraphic`, and ONLY for an id just stored. */
export const settlePhoto = internalMutation({
  args: { storageId: v.id("_storage"), userId: v.id("appUsers"), bytes: v.number() },
  returns: v.union(v.id("mediaAssets"), v.null()),
  handler: async (ctx, args): Promise<Id<"mediaAssets"> | null> => {
    const asset = await ctx.db.query("mediaAssets").withIndex("by_storageId", q => q.eq("storageId", args.storageId)).first();
    if (asset) return asset.createdBy === args.userId ? asset._id : null;
    if (!await ctx.db.system.get("_storage", args.storageId) || await isClaimed(ctx, args.storageId)) return null;
    await ctx.storage.delete(args.storageId);
    const actor = await ctx.db.get(args.userId);
    if (actor) await audit(ctx, actor, "appUsers", actor._id, "photoNotSaved", null, { bytes: args.bytes });
    return null;
  },
});
