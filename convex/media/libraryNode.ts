"use node";
import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { COPY_RUN_BUDGET_MS, COPY_RUN_LIMIT_MS, MAX_COPY_RUNS, PART_TRIES } from "../lib/mediaLibrary";
import { checkSourceImage, IMAGE_SOURCE_MAX_BYTES } from "../lib/mediaSpec";
import { isVideoType, listedPartsMatch, PART_SIZE, partCountFor, partLength } from "../lib/mediaUpload";
import type { MediaAssetErrorCode } from "../lib/mediaValidators";
import { mapR2Failure, newR2Key, R2Failure, type R2Client } from "../lib/r2";
import { r2FromEnv } from "../lib/r2Env";
import { DriveFailure, driveFromEnv, type DriveClient, type DriveCode, type DriveFile } from "./drive";

// The background copy of one team Drive file (IMPLEMENTATION.md 6.2). A photo goes to Convex storage and is `ready` when its checks pass. A video
// goes to R2 part by part, over several runs if it has to, then to the same server check a phone upload gets (uploadCheck.ts).
//
// The live file is looked up again at the start of every run and again before anything is recorded, so a file that was changed, moved or trashed
// stops the copy. A failure is recorded first (the row `failed` with a mapped code, keeping the upload ids) and only then is the upload aborted and
// the object deleted, so a lost answer from the step that recorded a good video cannot cost that object. What R2 did not confirm stays on the row
// for the sweeper, which also fails a copy whose run was killed. Nothing here logs, and nothing puts a key or URL in an error.

type Target = { assetId: Id<"mediaAssets">; driveFileId: string; driveMd5: string; mimeType: "image/jpeg" | "image/png" | "video/mp4" | "video/quicktime"; bytes: number };
type Upload = { r2Key: string; r2UploadId: string };
/** The upload this run knows about, so the failure path can remove it. */
type Run = { upload: Upload | null };

/** A refusal decided here, with the code to record. */
class CopyFailure extends Error {
  constructor(readonly code: MediaAssetErrorCode) { super("The copy stopped."); this.name = "CopyFailure"; }
}

/** What a Drive refusal is called on the row: the stored codes have no word for "Drive is off" or "not in the library any more". */
const DRIVE_CODES: Record<DriveCode, MediaAssetErrorCode> = { drive_off: "storage", not_in_library: "size_mismatch", type_not_allowed: "type_not_allowed", network: "network", unknown: "unknown" };

function errorCodeFor(error: unknown): MediaAssetErrorCode {
  if (error instanceof CopyFailure) return error.code;
  if (error instanceof DriveFailure) return DRIVE_CODES[error.code];
  // "This upload has expired" is for a phone upload; here it means R2 lost the upload under us.
  if (error instanceof R2Failure && error.code !== "upload_expired") return error.code;
  return "unknown";
}

/** The live file, still in the library and still the version the row was made for. */
async function sameFile(drive: DriveClient, target: Target, signal: AbortSignal) {
  const file = await drive.openFile(target.driveFileId, signal);
  if (file.size !== target.bytes || file.md5 !== target.driveMd5 || file.mimeType !== target.mimeType) throw new CopyFailure("size_mismatch");
  return file;
}

/** A range of the file. When Drive's answer makes no sense, the file is looked at again: a change under the copy is the usual reason. */
async function readPart(drive: DriveClient, target: Target, file: DriveFile, start: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
  try {
    return await drive.readRange(file, start, length, signal);
  } catch (error) {
    await sameFile(drive, target, signal); // throws what really happened when the file is not the same any more
    throw error;
  }
}

async function copyImage(ctx: ActionCtx, drive: DriveClient, target: Target, signal: AbortSignal): Promise<void> {
  if (target.bytes > IMAGE_SOURCE_MAX_BYTES) throw new CopyFailure("too_large");
  const file = await sameFile(drive, target, signal);
  const bytes = new Uint8Array(file.size);
  for (let at = 0; at < file.size; at += PART_SIZE) bytes.set(await readPart(drive, target, file, at, Math.min(PART_SIZE, file.size - at), signal), at);
  if (createHash("md5").update(bytes).digest("hex") !== target.driveMd5) throw new CopyFailure("size_mismatch");
  const check = checkSourceImage(bytes, target.mimeType);
  if (!check.ok) throw new CopyFailure(check.code);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await sameFile(drive, target, signal);
  const storageId = await ctx.storage.store(new Blob([bytes], { type: target.mimeType }));
  let recorded = false;
  try {
    recorded = await ctx.runMutation(internal.media.library.finishImageCopy, { assetId: target.assetId, storageId, sha256, width: check.width, height: check.height });
  } finally {
    if (!recorded) await ctx.runMutation(internal.media.library.dropUnclaimedFile, { storageId });
  }
}

/** One part, tried up to PART_TRIES times when the connection fails (waiting 1 s, then 2 s). */
async function sendPart(r2: R2Client, upload: Upload, partNumber: number, bytes: Uint8Array, signal: AbortSignal): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      await r2.uploadPart(upload.r2Key, upload.r2UploadId, partNumber, bytes, signal);
      return;
    } catch (error) {
      if (mapR2Failure(error).code !== "network" || tries >= PART_TRIES || signal.aborted) throw error;
      await new Promise(resolve => setTimeout(resolve, tries * 1000));
    }
  }
}

async function copyVideo(ctx: ActionCtx, drive: DriveClient, target: Target & { mimeType: "video/mp4" | "video/quicktime" }, runNumber: number, run: Run, signal: AbortSignal): Promise<void> {
  const startedAt = Date.now();
  const r2 = r2FromEnv();
  const file = await sameFile(drive, target, signal);
  // R2 is the only record of which parts are saved: never a client, never a guess.
  let saved = new Map<number, number>();
  if (run.upload) {
    saved = new Map((await r2.listParts(run.upload.r2Key, run.upload.r2UploadId)).map(part => [part.partNumber, part.size]));
  } else {
    const r2Key = newR2Key();
    run.upload = { r2Key, r2UploadId: await r2.createMultipartUpload(r2Key, target.mimeType) };
    if (!await ctx.runMutation(internal.media.library.recordCopyUpload, { assetId: target.assetId, ...run.upload })) throw new CopyFailure("unknown");
  }
  const upload = run.upload;

  for (let partNumber = 1; partNumber <= partCountFor(target.bytes); partNumber++) {
    const length = partLength(target.bytes, partNumber);
    if (saved.get(partNumber) === length) continue;
    if (Date.now() - startedAt >= COPY_RUN_BUDGET_MS) {
      if (runNumber >= MAX_COPY_RUNS) throw new CopyFailure("network");
      if (!await ctx.runMutation(internal.media.library.continueCopy, { assetId: target.assetId, run: runNumber })) throw new CopyFailure("unknown");
      return; // the next run takes over this upload
    }
    await sendPart(r2, upload, partNumber, await readPart(drive, target, file, (partNumber - 1) * PART_SIZE, length, signal), signal);
  }

  const parts = await r2.listParts(upload.r2Key, upload.r2UploadId);
  if (!listedPartsMatch(target.bytes, parts)) throw new CopyFailure("size_mismatch");
  await r2.completeMultipartUpload(upload.r2Key, upload.r2UploadId, parts.map(part => ({ partNumber: part.partNumber, etag: part.etag })));
  await sameFile(drive, target, signal);
  if (!await ctx.runMutation(internal.media.library.finishVideoCopy, { assetId: target.assetId })) throw new CopyFailure("unknown");
}

/** Aborts the unfinished upload and deletes the object. True only when R2 confirmed both (nothing there counts). */
async function removeUpload(upload: Upload): Promise<boolean> {
  try {
    const r2 = r2FromEnv();
    await r2.abortMultipartUpload(upload.r2Key, upload.r2UploadId);
    await r2.deleteObject(upload.r2Key);
    return true;
  } catch {
    return false; // the row keeps the ids and the sweeper tries again
  }
}

export const copy = internalAction({
  args: { assetId: v.id("mediaAssets"), run: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await ctx.runQuery(internal.media.library.copyTarget, { assetId: args.assetId });
    if (!found) return null; // not being copied any more: nothing to do
    const { upload, ...target } = found;
    const run: Run = { upload };
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), COPY_RUN_LIMIT_MS);
    try {
      const drive = driveFromEnv(); // one client, so one sign-in, per run
      const { mimeType } = target;
      if (isVideoType(mimeType)) await copyVideo(ctx, drive, { ...target, mimeType }, args.run, run, limit.signal);
      else await copyImage(ctx, drive, target, limit.signal);
    } catch (error) {
      const { assetId } = target;
      const mayDelete: boolean = await ctx.runMutation(internal.media.library.failCopy, { assetId, code: errorCodeFor(error), upload: run.upload });
      if (mayDelete && run.upload && await removeUpload(run.upload)) await ctx.runMutation(internal.media.library.clearCopyUpload, { assetId, r2Key: run.upload.r2Key });
    } finally {
      clearTimeout(timer);
    }
    return null;
  },
});
