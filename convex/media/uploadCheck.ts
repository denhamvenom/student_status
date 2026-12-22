"use node";
import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { mapR2Failure, type R2Client } from "../lib/r2";
import { r2FromEnv } from "../lib/r2Env";
import type { Hasher } from "../lib/videoCheck";
import { checkObject } from "../lib/videoObjectCheck";

// The server check of an uploaded video (IMPLEMENTATION.md 6.6 Videos, 6.7 step 4). It HEADs the object, then streams it once: counting bytes as
// they arrive, hashing them with sha256 and reading the MP4/MOV boxes for the magic bytes and location atoms (convex/lib/videoCheck.ts).
//
// The asset is `ready` only when everything above passed. Any other end (a rejected file, a timeout, a crash, a stream error, the byte cap) leaves
// it `failed` with a mapped code and deletes the object. If this action is killed outright, the asset stays `checking` and the sweeper
// (uploads.sweep) fails it and deletes the object once its `deleteAfter` passes. Nothing here logs, and nothing puts a key or URL in an error.
//
// A video copied from the team Drive is checked the same way, and the same pass also computes md5: the object must be the file Drive described.

/** sha256 of the stream and, when `onMd5` is given, md5 of the same bytes. */
const nodeHasher = (onMd5: ((md5: string) => void) | null): Hasher => {
  const hash = createHash("sha256");
  const md5 = onMd5 ? createHash("md5") : null;
  return { update: chunk => { hash.update(chunk); md5?.update(chunk); }, digestHex: () => { if (md5) onMd5?.(md5.digest("hex")); return hash.digest("hex"); } };
};

export const run = internalAction({
  args: { assetId: v.id("mediaAssets") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = await ctx.runQuery(internal.media.uploads.checkTarget, { assetId: args.assetId });
    if (!target) return null; // not `checking` any more: nothing to do
    let r2: R2Client;
    try { r2 = r2FromEnv(); } catch (error) {
      // No usable R2 settings: fail the asset. The object stays and the sweeper deletes it when the settings are back.
      await ctx.runMutation(internal.media.uploads.failCheck, { assetId: target.assetId, code: mapR2Failure(error).code, objectDeleted: false });
      return null;
    }
    const { driveMd5 } = target;
    let md5: string | null = null;
    let outcome = await checkObject(r2, target, () => nodeHasher(driveMd5 === null ? null : digest => { md5 = digest; }));
    if ("pass" in outcome && driveMd5 !== null && md5 !== driveMd5) outcome = { fail: "size_mismatch" };
    if ("pass" in outcome) {
      const recorded = await ctx.runMutation(internal.media.uploads.passCheck, { assetId: target.assetId, ...outcome.pass });
      if (recorded) return null;
      // The asset was failed under us (the sweeper). It is not `ready`, so the object goes.
      await deleteQuietly(r2, target.r2Key);
      return null;
    }
    // Rejected, timed out, crashed or capped: delete the object, then record `failed`. A delete R2 did not confirm is left to the sweeper.
    const deleted = await deleteQuietly(r2, target.r2Key);
    await ctx.runMutation(internal.media.uploads.failCheck, { assetId: target.assetId, code: outcome.fail, objectDeleted: deleted });
    return null;
  },
});

async function deleteQuietly(r2: R2Client, key: string): Promise<boolean> {
  try { await r2.deleteObject(key); return true; } catch { return false; }
}
