import { ConvexError } from "convex/values";
import type { MediaAssetErrorCode } from "./mediaValidators";

// Rules and messages for phone video upload (IMPLEMENTATION.md 6.6, 6.7). Pure: no database, no R2. Constants are owner-tunable defaults (A-H1).

export const MEDIA_VIDEO_TYPES = ["video/mp4", "video/quicktime"] as const;
export type MediaVideoType = (typeof MEDIA_VIDEO_TYPES)[number];
export const isVideoType = (value: string): value is MediaVideoType => (MEDIA_VIDEO_TYPES as readonly string[]).includes(value);

/** Reel cap (PLAN.md 4: 300 MB). Read as decimal megabytes, the stricter reading, and inclusive. The Story cap of 100 MB is applied where the post type is known (M6). */
export const MAX_VIDEO_BYTES = 300_000_000;
/** R2 needs every part but the last to be at least 5 MiB. */
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_PARTS_PER_CALL = 5;
export const MAX_OPEN_SESSIONS = 2;
export const DAILY_BYTES = 2 * 1024 * 1024 * 1024;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** A session lives 24 hours (R2's own lifecycle rule aborts at 1 day as the backstop). */
export const SESSION_MS = DAY_MS;
/** The Node check stops itself after this, well inside the 10-minute action limit, so it can fail the asset and delete the object. */
export const CHECK_BUDGET_MS = 8 * 60 * 1000;
/** After this a `checking` asset is treated as crashed or timed out by the sweeper. */
export const CHECK_STALE_MS = 15 * 60 * 1000;
export const MAX_NAME_LENGTH = 120;
export const MAX_ETAG_LENGTH = 128;
/** Failed abort attempts before the sweeper gives up on a session (R2's lifecycle rule then removes it). */
export const MAX_SWEEP_FAILURES = 5;
export const SWEEP_BATCH = 25;

export function partCountFor(bytes: number): number { return Math.ceil(bytes / PART_SIZE); }
/** The exact `content-length` of a part: `PART_SIZE`, or for the last part what is left. */
export function partLength(bytes: number, partNumber: number): number {
  const count = partCountFor(bytes);
  return partNumber === count ? bytes - (count - 1) * PART_SIZE : PART_SIZE;
}

/** A display name from a file name: no folders, no control or bidi characters, at most 120 characters. Never empty. */
export function cleanAssetName(raw: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  const cleaned = raw.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "").split(/[\\/]/).pop()!.replace(/\s+/g, " ").trim();
  return (cleaned || "Video").slice(0, MAX_NAME_LENGTH);
}

export type UploadRefusalCode = "phone_upload_off" | "too_many_open" | "daily_limit" | "bad_part" | "session_not_found" | "session_closed";
export type UploadErrorCode = MediaAssetErrorCode | UploadRefusalCode;

const MESSAGES: Record<UploadErrorCode, string> = {
  type_not_allowed: "This file type cannot be uploaded. Choose an MP4 or MOV video.",
  too_large: "This video is too large. The limit is 300 MB.",
  size_mismatch: "What was uploaded does not match the video you chose. Start the upload again.",
  bad_header: "This file is not a video we can use. Choose another file.",
  metadata_found: "This file has location or camera details in it. Turn off Location in Share Options, then add it again.",
  location_found: "This video has location data. Turn off Location in Share Options, then add it again.",
  upload_expired: "This upload has expired. Start the upload again.",
  storage: "Video storage is not available. Try again later.",
  network: "The connection to video storage failed. Try again.",
  unknown: "The upload failed. Try again.",
  phone_upload_off: "Uploading from a phone is not turned on for your role. Ask a Coach.",
  too_many_open: "You already have uploads in progress. Finish or cancel one, then try again.",
  daily_limit: "You have reached the upload limit for today. Try again tomorrow.",
  bad_part: "That piece of the upload is not valid. Reload the page and try again.",
  session_not_found: "This upload was not found. Start the upload again.",
  session_closed: "This upload is already finished or stopped. Start the upload again.",
};

export const uploadMessage = (code: UploadErrorCode) => MESSAGES[code];
export type UploadErrorData = { code: UploadErrorCode; message: string };

/** The only error an upload function throws to a client: a mapped code and its fixed message. Nothing from R2 or `fetch` is copied in. */
export function uploadError(code: UploadErrorCode): ConvexError<UploadErrorData> {
  return new ConvexError({ code, message: MESSAGES[code] });
}

export type StartCheck = { ok: true; mimeType: MediaVideoType; name: string; partCount: number } | { ok: false; code: "type_not_allowed" | "too_large" | "size_mismatch" };

/** The declared type, size and name checked at start (the same rules run again, on the real object, in the check). */
export function checkStart(input: { name: string; mimeType: string; bytes: number }): StartCheck {
  if (!isVideoType(input.mimeType)) return { ok: false, code: "type_not_allowed" };
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 1) return { ok: false, code: "size_mismatch" };
  if (input.bytes > MAX_VIDEO_BYTES) return { ok: false, code: "too_large" };
  return { ok: true, mimeType: input.mimeType, name: cleanAssetName(input.name), partCount: partCountFor(input.bytes) };
}

/** An ETag as R2 sends it ("<hex>" or "<hex>-<n>", quoted) and as a browser reports it. Anything else is not saved. */
export const isPlausibleEtag = (value: string) => value.length >= 1 && value.length <= MAX_ETAG_LENGTH && /^"?[A-Za-z0-9_-]+"?$/.test(value);

/** What R2's own ListParts says about a session (A-H1): exactly `partCount` parts, numbered 1..partCount, each the exact size, totaling the declared bytes. */
export function listedPartsMatch(bytes: number, listed: ReadonlyArray<{ partNumber: number; size: number }>): boolean {
  const count = partCountFor(bytes);
  if (listed.length !== count) return false;
  const seen = new Set<number>();
  let total = 0;
  for (const part of listed) {
    if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > count || seen.has(part.partNumber)) return false;
    if (part.size !== partLength(bytes, part.partNumber)) return false;
    seen.add(part.partNumber);
    total += part.size;
  }
  return total === bytes;
}
