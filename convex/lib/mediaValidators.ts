import { v, type Infer } from "convex/values";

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

// Posts (IMPLEMENTATION.md 4, 7).
export const postTypeValidator = v.union(v.literal("post"), v.literal("reel"), v.literal("story"));
export type PostType = "post" | "reel" | "story";
export const postPlatformValidator = v.union(v.literal("instagram"), v.literal("facebook"));
export type PostPlatform = "instagram" | "facebook";
export const postStatusValidator = v.union(
  v.literal("draft"), v.literal("changes"), v.literal("pending"), v.literal("approved"), v.literal("scheduled"),
  v.literal("publishing"), v.literal("published"), v.literal("partial"), v.literal("failed"), v.literal("cancelled"),
);
export const postItemValidator = v.object({ assetId: v.id("mediaAssets"), variantIds: v.array(v.id("mediaVariants")), coverMs: v.optional(v.number()) });
export const postTagValidator = v.object({ orgId: v.id("directoryOrgs"), inPhoto: v.optional(v.boolean()) });
/** What was sent for review, exactly as it read then. Names and times are copied in, so a later change to an event or an organization changes nothing here. */
export const postSnapshotValidator = v.object({
  type: postTypeValidator,
  event: v.union(v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number() }), v.null()),
  /** The filled text for each platform. Null when the post does not go there, or is a Story. */
  instagramText: v.union(v.string(), v.null()), facebookText: v.union(v.string(), v.null()),
  items: v.array(postItemValidator),
  tags: v.array(v.object({ orgId: v.id("directoryOrgs"), name: v.string(), inPhoto: v.boolean() })),
  platforms: v.array(postPlatformValidator),
  plannedAt: v.union(v.number(), v.null()),
});
/** `submitted` is a send by the author; the others are a Reviewer's: `undone` takes their last decision back (M7). */
export const postDecisionValidator = v.union(v.literal("submitted"), v.literal("approved"), v.literal("changes"), v.literal("rejected"), v.literal("undone"));

/** What a bell notice is about (M7). The last three are for publishing (M9). */
export const mediaNoticeKindValidator = v.union(v.literal("sent"), v.literal("approved"), v.literal("changes"), v.literal("rejected"), v.literal("published"), v.literal("partial"), v.literal("failed"), v.literal("account"));
export type MediaNoticeKind = Infer<typeof mediaNoticeKindValidator>;

// Graphic templates. Only the shapes: the limits are checked in graphicLayers.ts, which the app shares.
export const graphicAspectValidator = v.union(v.literal("4:5"), v.literal("1:1"), v.literal("9:16"));
const layerColor = v.union(v.literal("gold"), v.literal("purple"), v.literal("gray"), v.literal("white"), v.literal("black"));
const layerBase = { id: v.number(), name: v.string(), opacity: v.number(), hidden: v.boolean(), locked: v.boolean() };
export const graphicLayerValidator = v.union(
  v.object({ ...layerBase, kind: v.literal("photo"), assetId: v.optional(v.id("mediaAssets")), tint: layerColor, tintAmount: v.number() }),
  v.object({ ...layerBase, kind: v.literal("shape"), shape: v.union(v.literal("slash"), v.literal("bar")), color: layerColor, x: v.number(), y: v.number(), width: v.number(), height: v.number(), scale: v.number() }),
  v.object({ ...layerBase, kind: v.literal("bigText"), text: v.string(), font: v.union(v.literal("display"), v.literal("inter")), outline: v.boolean(), upper: v.boolean(), size: v.number(), color: layerColor, x: v.number(), y: v.number() }),
  v.object({ ...layerBase, kind: v.literal("text"), text: v.string(), weight: v.union(v.literal(500), v.literal(700), v.literal(900)), upper: v.boolean(), track: v.number(), anchor: v.union(v.literal("start"), v.literal("middle")), size: v.number(), color: layerColor, x: v.number(), y: v.number() }),
  v.object({ ...layerBase, kind: v.literal("cutout"), assetId: v.optional(v.id("mediaAssets")), x: v.number(), y: v.number(), scale: v.number() }),
  v.object({ ...layerBase, kind: v.literal("logo"), version: v.union(v.literal("white"), v.literal("black")), size: v.number(), x: v.number(), y: v.number() }),
  v.object({ ...layerBase, kind: v.literal("texture"), amount: v.number() }),
);
export type GraphicLayer = Infer<typeof graphicLayerValidator>;
export type GraphicAspect = Infer<typeof graphicAspectValidator>;

/** The six directory groups (IMPLEMENTATION.md 4, `directoryOrgs.category`). Keep in step with DIRECTORY_CATEGORIES in mediaFields.ts. */
export const directoryCategoryValidator = v.union(v.literal("first"), v.literal("teams"), v.literal("sponsors"), v.literal("companies"), v.literal("schools"), v.literal("media"));

// Meta accounts (M8). Only these words are kept about a failed call; what Meta said never is.
export const metaCodeValidator = v.union(v.literal("auth"), v.literal("permission"), v.literal("rate_limited"), v.literal("media_spec"), v.literal("processing_timeout"), v.literal("network"), v.literal("server"), v.literal("unknown"));
export type MetaCode = Infer<typeof metaCodeValidator>;
export const socialStatusValidator = v.union(v.literal("ok"), v.literal("invalid"), v.literal("unconfigured"));
