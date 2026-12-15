import { CHECK_BUDGET_MS, MAX_VIDEO_BYTES } from "./mediaUpload";
import type { MediaAssetErrorCode } from "./mediaValidators";
import { mapR2Failure, type R2Client } from "./r2";
import { abortable, checkVideoStream, VideoCheckTimeout, type Hasher } from "./videoCheck";

export type CheckOutcome = { pass: { sha256: string; bytes: number; durationMs: number | null } } | { fail: MediaAssetErrorCode };

/**
 * The whole check of one uploaded object: HEAD, then one streamed pass (bytes counted as they arrive, sha256, magic bytes, location atoms).
 * Returns the outcome and never throws: a timeout, a stream error or an R2 failure is a mapped `fail`, never a pass. The caller records it and
 * deletes the object on a fail. The hasher and clock are injected (the Node action supplies node:crypto; tests supply a fake clock).
 * The time budget is a timer that aborts the whole check, so a call or a read that never answers is given up on too. It maps to `unknown`
 * (not `network`: the connection did not fail, the check ran out of time).
 */
export async function checkObject(
  r2: R2Client,
  target: { r2Key: string; bytes: number; mimeType: "video/mp4" | "video/quicktime" },
  newHasher: () => Hasher,
  options: { now?: () => number; maxBytes?: number; budgetMs?: number } = {},
): Promise<CheckOutcome> {
  const now = options.now ?? Date.now;
  const maxBytes = options.maxBytes ?? MAX_VIDEO_BYTES;
  const budgetMs = options.budgetMs ?? CHECK_BUDGET_MS;
  const deadline = now() + budgetMs;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), budgetMs);
  try {
    const head = await abortable(r2.headObject(target.r2Key), abort.signal);
    if (!head) return { fail: "storage" };
    // HEAD is only a first look. The streamed count below is what decides.
    if (head.size > maxBytes) return { fail: "too_large" };
    if (head.size !== target.bytes) return { fail: "size_mismatch" };
    const stream = await abortable(r2.getObjectStream(target.r2Key, abort.signal), abort.signal);
    const verdict = await checkVideoStream(stream, { mimeType: target.mimeType, maxBytes, hasher: newHasher(), expired: () => now() > deadline, signal: abort.signal });
    if (!verdict.ok) return { fail: verdict.code };
    if (verdict.bytes !== target.bytes) return { fail: "size_mismatch" };
    return { pass: { sha256: verdict.sha256, bytes: verdict.bytes, durationMs: verdict.durationMs } };
  } catch (error) {
    if (error instanceof VideoCheckTimeout) return { fail: "unknown" };
    return { fail: mapR2Failure(error).code };
  } finally {
    clearTimeout(timer);
    abort.abort(); // stops the transfer on every exit
  }
}
