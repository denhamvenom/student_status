import { ConvexError } from "convex/values";
import { uploadMessage } from "./mediaUpload";
import type { MediaAssetErrorCode, MediaVariantTarget } from "./mediaValidators";

// Rules and messages for the team Drive library (IMPLEMENTATION.md 6.2, 6.3, 3.5). Pure: no database, no Drive, no R2.
// Constants are owner-tunable defaults.

export const COPY_LIMIT_PER_HOUR = 60;
/** Bytes a person may copy from Drive per day. Counted apart from phone uploads. */
export const DAILY_COPY_BYTES = 2 * 1024 * 1024 * 1024;
/** Pictures a person may send to be saved per hour, and their bytes per day. A refused picture counts too. */
export const PICTURE_LIMIT_PER_HOUR = 120;
export const DAILY_PICTURE_BYTES = 250_000_000;
/** A run of the background copy stops between parts after this and schedules the next one. */
export const COPY_RUN_BUDGET_MS = 6 * 60 * 1000;
/** A run gives up on a call that is still waiting after this, inside the 10-minute action limit, so it can clean up. */
export const COPY_RUN_LIMIT_MS = 9 * 60 * 1000;
export const MAX_COPY_RUNS = 5;
export const PART_TRIES = 3;
/**
 * After this the sweeper fails a copy that is still running. It only has to outlast ONE run (under the 10-minute action limit) and the wait for
 * the next one to start, because `continueCopy` renews it each run.
 */
export const COPY_STALE_MS = 20 * 60 * 1000;

export type ImageTarget = Extract<MediaVariantTarget, "ig_feed" | "ig_story" | "fb_photo" | "fb_story">;
export const isImageTarget = (target: MediaVariantTarget): target is ImageTarget =>
  target === "ig_feed" || target === "ig_story" || target === "fb_photo" || target === "fb_story";

/**
 * PLAN.md 4: an Instagram feed picture must be 320 to 1440 wide and between 4:5 and 1.91:1. A story that is not about 9:16 (within 2%) is
 * allowed and noted in `issues`.
 */
export function checkPictureShape(target: ImageTarget, size: { width: number; height: number }): { ok: true; issues: string[] } | { ok: false } {
  const { width, height } = size;
  switch (target) {
    case "ig_feed":
      // Whole-number comparisons, so a picture exactly on a limit is never refused by rounding.
      return width >= 320 && width <= 1440 && width * 5 >= height * 4 && width * 100 <= height * 191 ? { ok: true, issues: [] } : { ok: false };
    case "ig_story":
    case "fb_story":
      return { ok: true, issues: Math.abs((width * 16) / (height * 9) - 1) > 0.02 ? ["not_9_16"] : [] };
    case "fb_photo":
      return { ok: true, issues: [] };
    default: {
      const unreachable: never = target;
      throw new Error(`Unknown picture target: ${String(unreachable)}`);
    }
  }
}

export type LibraryRefusalCode =
  | "drive_off" | "not_in_library" | "too_many_copies" | "daily_copy_limit"
  | "asset_not_found" | "bad_target" | "bad_dimensions" | "too_many_pictures" | "daily_picture_limit";
export type LibraryErrorCode = MediaAssetErrorCode | LibraryRefusalCode;

const LOCATION_MESSAGE = "This video may have its location saved in it. Choose another one, or ask a Coach for a copy without it.";
const UNKNOWN_MESSAGE = "The file couldn’t be added. Try again. If it keeps happening, contact a Coach.";
const PICTURE_MESSAGE = "That picture couldn’t be saved. Reload the page and try again. If it keeps happening, contact a Coach.";

/** The asset codes are worded for a copy from the team Drive; a phone upload keeps its own wording (`assetMessage`). */
const MESSAGES: Record<LibraryErrorCode, string> = {
  drive_off: "Files can’t be added from the team Drive right now. Ask a Coach.",
  not_in_library: "That file can’t be used from the team Drive. Choose another one, or ask a Coach.",
  too_many_copies: "You’ve tried to add a lot of files this hour. Wait a little while, then try again.",
  daily_copy_limit: "You’ve reached today’s limit for adding files from Drive. Try again tomorrow.",
  asset_not_found: "We can’t find that photo. Go back to the Media library and choose it again.",
  bad_target: PICTURE_MESSAGE,
  bad_dimensions: "That picture is the wrong shape or size for an Instagram post. Crop it again, then save.",
  too_many_pictures: "You’ve tried to save a lot of pictures this hour. Wait a little while, then try again.",
  daily_picture_limit: "You’ve reached today’s limit for saving pictures. Try again tomorrow.",
  type_not_allowed: "That kind of file can’t be used. Choose a JPG or PNG photo, or an MP4 or MOV video.",
  too_large: "That file is too big (photos up to 25 MB, videos up to 300 MB). Choose a smaller one, or ask a Coach.",
  size_mismatch: "The file may have changed or moved in Drive while it was being added. Choose it again.",
  bad_header: "That file looks damaged or isn’t what its name says. Open it in Drive to check it, or choose another one.",
  location_found: LOCATION_MESSAGE,
  metadata_found: LOCATION_MESSAGE,
  storage: "The file couldn’t be added right now. Try again in a few minutes. If it keeps happening, contact a Coach.",
  network: "The file couldn’t be added because a connection failed. Choose it again in a few minutes.",
  upload_expired: UNKNOWN_MESSAGE,
  unknown: UNKNOWN_MESSAGE,
};

export type LibraryErrorData = { code: LibraryErrorCode; message: string };

/** What a library function throws to a client: a mapped code and its fixed message. Nothing from Drive, R2 or `fetch` is copied in. */
export function libraryError(code: LibraryErrorCode): ConvexError<LibraryErrorData> {
  return new ConvexError({ code, message: MESSAGES[code] });
}

/** A picture that could not be saved. The app made that file, so what is wrong inside it, or an unexpected error, is not something the person can fix. */
export function pictureError(code: LibraryErrorCode): ConvexError<LibraryErrorData> {
  const notTheirs = code === "type_not_allowed" || code === "too_large" || code === "bad_header" || code === "metadata_found" || code === "unknown";
  return notTheirs ? new ConvexError({ code, message: PICTURE_MESSAGE }) : libraryError(code);
}

/** The message stored codes turn into: phone-upload wording for a phone upload, Drive wording for everything else. */
export function assetMessage(source: "drive" | "canvas" | "upload", code: MediaAssetErrorCode): string {
  return source === "upload" ? uploadMessage(code) : MESSAGES[code];
}
