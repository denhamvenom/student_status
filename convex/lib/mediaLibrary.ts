import { ConvexError } from "convex/values";
import { CANVAS_JPEG_MAX_BYTES } from "./mediaSpec";
import { searchTerms, visibleText } from "./mediaFields";
import { cutText, MAX_NAME_LENGTH, uploadMessage } from "./mediaUpload";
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

const sourceTypes = { "image/jpeg": "image", "image/png": "image", "video/mp4": "video", "video/quicktime": "video" } as const;
/** The kinds of Drive file the library takes. Everything else is left out of the index and refused by a copy. */
export type SourceType = keyof typeof sourceTypes;
export const isSourceType = (value: string): value is SourceType => Object.hasOwn(sourceTypes, value);
export const sourceKind = (type: SourceType) => sourceTypes[type];

// ---------- The Drive index (IMPLEMENTATION.md 6.5) ----------

const MINUTE_MS = 60 * 1000;
/** One sync at a time (A-L6). Every batch renews it; a crashed sync is taken over when it runs out. */
export const INDEX_LEASE_MS = 15 * MINUTE_MS;
/** A run starts nothing new after this and schedules the next one; a call still waiting at the limit is given up, inside the 10-minute action limit and the lease. */
export const INDEX_RUN_BUDGET_MS = 4 * MINUTE_MS;
export const INDEX_RUN_LIMIT_MS = 8 * MINUTE_MS;
/** Runs in a row before a sync ends and leaves the rest to the next timer. Its progress is saved. */
export const MAX_INDEX_RUNS = 60;
/** Bounds of one full walk. A walk that meets one is not complete: it records why, and is done again later. */
export const MAX_INDEX_FOLDERS = 1_000;
export const MAX_FOLDER_PAGES = 200;
/** Tries at one folder, over several runs when the connection fails, before the walk goes on without it. */
export const MAX_FOLDER_TRIES = 3;
/**
 * Files looked up one by one in a walk that is not complete. The ones looked at longest ago come first, so a library that can never be walked to
 * its end still gets round to every file.
 */
export const MAX_UNMET_LOOKS = 1_000;
/** Updates in a row in which the changes feed could not be read, before its cursor is given up like one that Drive refuses. */
export const MAX_FEED_TRIES = 3;
/** A cursor refused again within this time waits longer each time before the full walk that replaces it. Longer than the longest wait. */
export const CURSOR_MEMORY_MS = 24 * 60 * MINUTE_MS;
/**
 * Google has refused the sign-in, or to open the library's top folder for a reason that is not about access, for this long without opening it once: the
 * library is taken down like one that is switched off. Longer than a used-up daily quota lasts.
 */
export const SIGN_IN_GRACE_MS = 24 * 60 * MINUTE_MS;
/** Rows changed in one go when many are hidden, cleared or deleted. */
export const INDEX_BATCH = 100;
/** Files looked up in Drive for one batch, and how many at the same time. */
export const LOOK_BATCH = 25;
export const LOOKS_AT_ONCE = 5;
/** After this many failed connections in one batch the rest is not asked: the trouble is not one file. */
export const MAX_LOOK_FAILURES = 3;
/** Second and later tries at a missing preview in one run. First tries are limited only by the time a run has. */
export const PREVIEW_RETRIES_PER_RUN = 20;
/** Tries for one version of a file. With the waits below they reach about 21 hours, so past the nightly update. */
export const MAX_PREVIEW_TRIES = 8;
/** "Refresh library" for the whole team together. The timer updates every 10 minutes anyway. */
export const INDEX_REFRESHES_PER_HOUR = 6;
/** A removed file's row is deleted after this. */
export const PURGE_AFTER_MS = 7 * 24 * 60 * MINUTE_MS;

/** The wait after the `tries`-th try at a preview that Google has not made yet: 10 minutes, doubling. */
export const previewWaitMs = (tries: number) => 10 * MINUTE_MS * 2 ** (tries - 1);
/** The wait before asking for the preview of a new version: until then Google may still hand out the old picture. */
export const NEW_VERSION_WAIT_MS = 10 * MINUTE_MS;
/** The wait before a full walk that could not take in everything is done again: 10 minutes, doubling, at most 6 hours. */
export const walkWaitMs = (failures: number) => Math.min(10 * MINUTE_MS * 2 ** (failures - 1), 6 * 60 * MINUTE_MS);

/** Folder names from the top as one line, for people. Empty for the top itself. */
export const folderPathText = (names: readonly string[]) => names.map(cleanFolderName).join(" / ");
export const cleanFolderName = (raw: string) => cutText(visibleText(raw) || "Untitled folder", MAX_NAME_LENGTH);

const wordsOf = (text: string) => text.normalize("NFKC").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
/** Where a word that is really several is cut: robot|Reveal, FRC|Team, IMG|2034, 2026|kickoff. */
const INNER_WORDS = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;
const MAX_SEARCH_WORDS = 200;
/** Each word whole and in its parts, once. */
const withParts = (words: readonly string[]) => [...new Set(words.flatMap(word => [word, ...word.split(INNER_WORDS)]).map(word => word.toLowerCase()))];

/** What a file is found by: the words of its name (without the ending) and of its folders, whole and cut into their parts. */
export function driveSearchText(name: string, folderPath: string): string {
  const words = [...wordsOf(name.replace(/\.(jpe?g|png|mp4|mov)$/i, "")), ...wordsOf(folderPath)];
  return withParts(words).slice(0, MAX_SEARCH_WORDS).join(" ");
}
/** What a person typed, cut the same way and capped. Empty when there is nothing to search for. */
export const driveSearchTerms = (text: string) => searchTerms(withParts(wordsOf(cutText(text, 500).replace(/\.(jpe?g|png|mp4|mov)\s*$/i, ""))).join(" "));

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

/**
 * What `library.uploadPhoto` takes, for the app to fit a phone photo to before it sends it. The whole photo is kept, uncropped, so it can still be
 * cut for a Post, a Reel cover or a Story later.
 * - `minShortSide`: 320 is the narrowest picture a Post may have (`checkPictureShape`). With at least 320 on the short side, a Post can be cut from
 *   the photo in any direction without enlarging it, and so can a 9:16 Story or Reel cover from a photo that is itself 9:16. A 9:16 cut from a wider photo
 *   may come out under 320 wide and is then enlarged a little, as for a team Drive photo; asking for more would refuse photos that make a good Post.
 * - `maxLongSide`: more than any of them uses (1440 wide for a Post, 1080 by 1920 for a Story), with room to crop.
 * - `maxBytes`: the same as for every saved picture.
 */
export const PHONE_PHOTO_LIMITS = { minShortSide: 320, maxLongSide: 4096, maxBytes: CANVAS_JPEG_MAX_BYTES } as const;

export const phonePhotoFits = ({ width, height }: { width: number; height: number }) =>
  Math.min(width, height) >= PHONE_PHOTO_LIMITS.minShortSide && Math.max(width, height) <= PHONE_PHOTO_LIMITS.maxLongSide;

export type LibraryRefusalCode =
  | "drive_off" | "not_in_library" | "too_many_copies" | "daily_copy_limit"
  | "asset_not_found" | "bad_target" | "bad_dimensions" | "too_many_pictures" | "daily_picture_limit"
  | "index_off" | "index_busy" | "index_limit"
  | "video_not_found" | "video_not_ready" | "video_preview_off";
export type LibraryErrorCode = MediaAssetErrorCode | LibraryRefusalCode;

const UNKNOWN_MESSAGE = "The file couldn’t be added. Try again. If it keeps happening, contact a Coach.";
const PICTURE_MESSAGE = "That picture couldn’t be saved. Reload the page and try again. If it keeps happening, contact a Coach.";

/** The asset codes are worded for a copy from the team Drive; a phone upload keeps its own wording (`assetMessage`). */
const MESSAGES: Record<LibraryErrorCode, string> = {
  drive_off: "Files can’t be added from the Team Library right now. Ask a Coach.",
  not_in_library: "That file can’t be used from the Team Library. Choose another one, or ask a Coach.",
  too_many_copies: "You’ve tried to add a lot of files this hour. Wait a little while, then try again.",
  daily_copy_limit: "You’ve reached your daily limit for adding files from the Team Library. Try again in 24 hours.",
  asset_not_found: "We can’t find that photo. Go back to the Team Library and choose it again.",
  bad_target: PICTURE_MESSAGE,
  bad_dimensions: "That picture is the wrong shape or size for an Instagram post. Crop it again, then save.",
  too_many_pictures: "You’ve reached your hourly limit for saving pictures. Try again in an hour, or ask a Coach to raise it.",
  daily_picture_limit: "You’ve reached your daily limit for saving pictures. Try again in 24 hours, or ask a Coach to raise it.",
  index_off: "The team Drive isn’t connected to Venom Media yet, so there’s nothing to update. Ask the person who set up Venom Media to connect it.",
  index_busy: "The Team Library is already being updated. New files show up here when it’s done.",
  index_limit: "Check now has been used too many times this hour. Try again in an hour; the Team Library also updates by itself.",
  video_not_found: "We can’t find that video. Go back to the Team Library and choose it again.",
  video_not_ready: "That video isn’t ready to play. If it’s still being added, wait a few minutes, then try again.",
  video_preview_off: "The video can’t be played right now. Try again in a few minutes. If it keeps happening, contact a Coach.",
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

/** Why a picture's bytes were refused. */
export type PictureRejection = "too_large" | "bad_header" | "metadata_found" | "bad_dimensions";

/**
 * A phone photo that was not added. The app makes the JPEG and fits it to `PHONE_PHOTO_LIMITS`, so the only thing the person can put right is a photo
 * that cannot be made to fit; anything else is worth one more try.
 */
export function phonePhotoError(code: PictureRejection | "unknown"): ConvexError<LibraryErrorData> {
  // A tile offers Try again for what may work next time, and only Remove for bytes that will be refused again.
  const message = code === "bad_dimensions" ? "This photo is too small, or too long and narrow, to use in a post. Remove it, then add another one."
    : code === "too_large" || code === "bad_header" ? "This photo couldn’t be added. Remove it, then add it again. If it keeps happening, contact a Coach."
    : "This photo couldn’t be added. Try again. If it keeps happening, contact a Coach.";
  return new ConvexError({ code, message });
}

/** What a finished graphic is called in the library: one clean line. Never empty. */
export const cleanGraphicName = (raw: string) => cutText(visibleText(raw) || "Graphic", MAX_NAME_LENGTH);

/** The message stored codes turn into: phone-upload wording for a phone upload, Drive wording for everything else. */
export function assetMessage(source: "drive" | "canvas" | "upload", code: MediaAssetErrorCode): string {
  return source === "upload" ? uploadMessage(code) : MESSAGES[code];
}
