import { ConvexError } from "convex/values";
import { CANVAS_JPEG_MAX_BYTES } from "./mediaSpec";
import { uploadMessage } from "./mediaUpload";
import type { MediaAssetErrorCode, MediaVariantTarget } from "./mediaValidators";

// Rules and messages for the team Drive library (IMPLEMENTATION.md 6.2, 6.3, 3.5). Pure: no database, no Drive, no R2.
// Constants are owner-tunable defaults.

export const COPY_LIMIT_PER_HOUR = 60;
/** Bytes a person may copy from Drive per day. Counted apart from phone uploads. */
export const DAILY_COPY_BYTES = 2 * 1024 * 1024 * 1024;
/**
 * Pictures a person may send to be saved per hour, and their bytes per day. A refused picture counts too. These are the standard limits; a Media
 * Admin may give one person their own (`mediaPictureLimits`).
 */
export const PICTURE_LIMIT_PER_HOUR = 120;
export const DAILY_PICTURE_BYTES = 250_000_000;
/** The daily size is set in MB, and 1 MB is 1,000,000 bytes. */
const BYTES_PER_MB = 1_000_000;
/** What a person's own limits may be. */
export const PICTURES_PER_HOUR_RANGE = { min: 1, max: 1_000 } as const;
/** A day's size must hold one picture: the rate limiter throws a plain error when one request is larger than the whole limit. */
export const MEGABYTES_PER_DAY_RANGE = { min: Math.max(10, Math.ceil(CANVAS_JPEG_MAX_BYTES / BYTES_PER_MB)), max: 5_000 } as const;

const within = (value: number, range: { min: number; max: number }) => Number.isInteger(value) && value >= range.min && value <= range.max;
const count = (value: number) => value.toLocaleString("en-US");

/** Why the chosen numbers can't be saved, or null when they can. A null number means the standard limit. */
export function pictureLimitProblem(choice: { picturesPerHour: number | null; megabytesPerDay: number | null }): string | null {
  const { picturesPerHour, megabytesPerDay } = choice;
  if (picturesPerHour !== null && !within(picturesPerHour, PICTURES_PER_HOUR_RANGE)) {
    return `For pictures an hour, enter a whole number from ${count(PICTURES_PER_HOUR_RANGE.min)} to ${count(PICTURES_PER_HOUR_RANGE.max)}, or use the standard limit.`;
  }
  if (megabytesPerDay !== null && !within(megabytesPerDay, MEGABYTES_PER_DAY_RANGE)) {
    return `For MB a day, enter a whole number from ${count(MEGABYTES_PER_DAY_RANGE.min)} to ${count(MEGABYTES_PER_DAY_RANGE.max)}, or use the standard limit.`;
  }
  return null;
}

/** The limits in force for a person: their own number where one is set, the standard one where not. */
export function pictureAllowance(own: { picturesPerHour?: number; megabytesPerDay?: number } | null): { perHour: number; bytesPerDay: number } {
  return {
    perHour: own?.picturesPerHour ?? PICTURE_LIMIT_PER_HOUR,
    bytesPerDay: own?.megabytesPerDay === undefined ? DAILY_PICTURE_BYTES : own.megabytesPerDay * BYTES_PER_MB,
  };
}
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

const UNKNOWN_MESSAGE = "The file couldn’t be added. Try again. If it keeps happening, contact a Coach.";
const PICTURE_MESSAGE = "That picture couldn’t be saved. Reload the page and try again. If it keeps happening, contact a Coach.";

/** The asset codes are worded for a copy from the team Drive; a phone upload keeps its own wording (`assetMessage`). */
const MESSAGES: Record<LibraryErrorCode, string> = {
  drive_off: "Files can’t be added from the team Drive right now. Ask a Coach.",
  not_in_library: "That file can’t be used from the team Drive. Choose another one, or ask a Coach.",
  too_many_copies: "You’ve tried to add a lot of files this hour. Wait a little while, then try again.",
  daily_copy_limit: "You’ve reached your daily limit for adding files from Drive. Try again in 24 hours.",
  asset_not_found: "We can’t find that photo. Go back to the Media library and choose it again.",
  bad_target: PICTURE_MESSAGE,
  bad_dimensions: "That picture is the wrong shape or size for an Instagram post. Crop it again, then save.",
  too_many_pictures: "You’ve reached your hourly limit for saving pictures. Try again in an hour, or ask a Coach to raise it.",
  daily_picture_limit: "You’ve reached your daily limit for saving pictures. Try again in 24 hours, or ask a Coach to raise it.",
  type_not_allowed: "That kind of file can’t be used. Choose a JPG or PNG photo, or an MP4 or MOV video.",
  too_large: "That file is too big (photos up to 25 MB, videos up to 300 MB). Choose a smaller one, or ask a Coach.",
  size_mismatch: "The file may have changed or moved in Drive while it was being added. Choose it again.",
  bad_header: "That file looks damaged or isn’t what its name says. Open it in Drive to check it, or choose another one.",
  location_found: "This video wasn’t added. Choose it again.", // no longer set; on rows already stored
  metadata_found: PICTURE_MESSAGE, // only the picture check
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

/** The two picture limits as a Coach reads them: a Coach is not told to ask a Coach. */
const COACH_LIMIT_MESSAGES = {
  too_many_pictures: "You’ve reached your hourly limit for saving pictures. Try again in an hour.",
  daily_picture_limit: "You’ve reached your daily limit for saving pictures. Try again in 24 hours.",
} as const;

/** A picture limit that was reached: the same code for everyone, with the words for the person reading them. */
export function pictureLimitError(code: keyof typeof COACH_LIMIT_MESSAGES, forCoach: boolean): ConvexError<LibraryErrorData> {
  return forCoach ? new ConvexError({ code, message: COACH_LIMIT_MESSAGES[code] }) : libraryError(code);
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
