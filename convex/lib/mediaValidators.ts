import { v } from "convex/values";

// Validator-only file so convex/schema.ts does not pull in the access code (and its auth imports).

/** The Media roles a grant can hold. `none` is a revoked grant. */
export const mediaRoleValidator = v.union(v.literal("none"), v.literal("editor"), v.literal("reviewer"), v.literal("admin"));
export type MediaRole = "none" | "editor" | "reviewer" | "admin";

// Phone upload and R2 storage (IMPLEMENTATION.md 4, 6.7). Allowlist: no SVG, HEIC or GIF.
export const mediaMimeTypeValidator = v.union(v.literal("image/jpeg"), v.literal("image/png"), v.literal("video/mp4"), v.literal("video/quicktime"));
export const mediaAssetStateValidator = v.union(v.literal("uploading"), v.literal("snapshotting"), v.literal("checking"), v.literal("ready"), v.literal("failed"));
/** Mapped codes only (A-Mf): the stored value is never a raw message, URL or key. */
// `location_found` is no longer set (location never refuses a file); it stays for rows already stored. `metadata_found` comes only from the picture check.
export const mediaAssetErrorCodeValidator = v.union(
  v.literal("type_not_allowed"), v.literal("too_large"), v.literal("size_mismatch"), v.literal("bad_header"), v.literal("metadata_found"),
  v.literal("location_found"), v.literal("upload_expired"), v.literal("storage"), v.literal("network"), v.literal("unknown"),
);
export type MediaAssetErrorCode = "type_not_allowed" | "too_large" | "size_mismatch" | "bad_header" | "metadata_found" | "location_found" | "upload_expired" | "storage" | "network" | "unknown";
/** Where an image or video variant is published (IMPLEMENTATION.md 4, `mediaVariants.target`). */
export const mediaVariantTargetValidator = v.union(v.literal("ig_feed"), v.literal("ig_story"), v.literal("ig_reel"), v.literal("fb_reel"), v.literal("fb_photo"), v.literal("fb_story"));
export type MediaVariantTarget = "ig_feed" | "ig_story" | "ig_reel" | "fb_reel" | "fb_photo" | "fb_story";
export const uploadSessionStateValidator = v.union(v.literal("uploading"), v.literal("completing"), v.literal("done"), v.literal("aborted"));

/** Why the last update of the Drive index stopped short (IMPLEMENTATION.md 6.5). The first four come from the Drive calls; the rest say what a full walk could not take in, and the last one that Drive refuses the changes cursor again and again. Never shown to a person. */
export const driveIndexErrorCodeValidator = v.union(
  v.literal("drive_off"), v.literal("not_in_library"), v.literal("network"), v.literal("unknown"),
  v.literal("unreadable_item"), v.literal("too_deep"), v.literal("too_many_folders"), v.literal("too_many_files"),
  v.literal("unlisted_folder"), v.literal("cursor_refused"),
);
export type DriveIndexErrorCode = "drive_off" | "not_in_library" | "network" | "unknown" | "unreadable_item" | "too_deep" | "too_many_folders" | "too_many_files" | "unlisted_folder" | "cursor_refused";

/** The six directory groups (IMPLEMENTATION.md 4, `directoryOrgs.category`). Keep in step with DIRECTORY_CATEGORIES in mediaFields.ts. */
export const directoryCategoryValidator = v.union(v.literal("first"), v.literal("teams"), v.literal("sponsors"), v.literal("companies"), v.literal("schools"), v.literal("media"));
