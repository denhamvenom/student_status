import { ConvexError } from "convex/values";
import { withoutHiddenCharacters } from "./mediaFields";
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
/** Starts per person per hour (lead decision). Each start makes a billed R2 call, so this is charged before it. */
export const START_LIMIT_PER_HOUR = 20;
export const HOUR_MS = 60 * 60 * 1000;
/** After a failed R2 call the sweeper waits this long, doubling each time up to the cap, so a failing R2 is not hammered. */
export const SWEEP_BACKOFF_BASE_MS = 30 * 60 * 1000;
export const SWEEP_BACKOFF_MAX_MS = 12 * HOUR_MS;

/** Wait before the sweeper tries a row again, after its `failures`-th failure (1 for the first): 30 minutes, doubling, capped. */
export function sweepBackoffMs(failures: number): number {
  return Math.min(SWEEP_BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), SWEEP_BACKOFF_MAX_MS);
}

export function partCountFor(bytes: number): number { return Math.ceil(bytes / PART_SIZE); }
/** The exact `content-length` of a part: `PART_SIZE`, or for the last part what is left. */
export function partLength(bytes: number, partNumber: number): number {
  const count = partCountFor(bytes);
  return partNumber === count ? bytes - (count - 1) * PART_SIZE : PART_SIZE;
}

/**
 * One line without control, hidden or direction-changing characters. A lone half of a character (an emoji is two code units) goes too: the database
 * refuses a text that holds one, so a single such name could stop every write it is part of.
 */
export function visibleText(raw: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  return withoutHiddenCharacters(raw.replace(/\p{Surrogate}/gu, "").replace(/[\u0000-\u001f\u007f]/g, "")).replace(/\s+/g, " ").trim();
}
/** The first `max` characters, never half of one. */
export const cutText = (text: string, max: number) => Array.from(text).slice(0, max).join("");

/** A display name from a file name: no folders, one clean line (`visibleText`), at most 120 characters. Never empty. */
export function cleanAssetName(raw: string): string {
  return cutText(visibleText(raw.split(/[\\/]/).pop()!) || "Video", MAX_NAME_LENGTH);
}

export type UploadRefusalCode = "phone_upload_off" | "too_many_open" | "daily_limit" | "too_many_starts" | "bad_part" | "session_not_found" | "session_closed";
export type UploadErrorCode = MediaAssetErrorCode | UploadRefusalCode;

const NOT_ADDED_MESSAGE = "This video wasn’t added. Choose it again.";

const MESSAGES: Record<UploadErrorCode, string> = {
  type_not_allowed: "That file type can’t be uploaded. Choose an MP4 or MOV video.",
  too_large: "This video is over 300 MB. Choose a shorter one or save it at a lower quality.",
  size_mismatch: "The upload didn’t match the video you chose. Choose the video again to start over.",
  bad_header: "That file isn’t a video we can use. Choose an MP4 or MOV video.",
  // Neither is set on a phone upload. `location_found` is on rows stored before location stopped refusing files.
  metadata_found: NOT_ADDED_MESSAGE,
  location_found: NOT_ADDED_MESSAGE,
  upload_expired: "This upload ran out of time. Choose the video again to start over.",
  storage: "Videos can’t be saved right now. Try again in a few minutes. If it keeps happening, contact a Coach.",
  network: "The connection dropped. Check your signal and try again.",
  unknown: "The upload failed. Try again. If it keeps happening, contact a Coach.",
  phone_upload_off: "Phone uploads aren’t turned on for you. Ask a Coach.",
  too_many_open: "You already have two uploads going. Finish or cancel one, then try again.",
  daily_limit: "You’ve reached your daily upload limit. Try again in 24 hours.",
  too_many_starts: "You’ve started a lot of uploads this hour. Wait a little while, then try again.",
  bad_part: "Some of the video didn’t upload. Reload the page and choose the video again.",
  session_not_found: "We can’t find this upload. Choose the video again to start over.",
  session_closed: "This upload already finished or was stopped. Check the Media library, or choose the video again.",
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
