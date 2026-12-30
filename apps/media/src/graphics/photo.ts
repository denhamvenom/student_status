import { PHONE_PHOTO_LIMITS, phonePhotoFits } from "../../../../convex/lib/mediaLibrary";
import type { ImageSize } from "../../../../convex/lib/mediaSpec";
import type { PhotoTarget } from "./jobs";

const MIN_WIDTH = 320;
const FEED_MAX_WIDTH = 1440;
const STORY_MAX_WIDTH = 1080;

export type Area = { x: number; y: number; width: number; height: number };
export type PhotoFrame = ImageSize & { crop: Area };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Which part of a photo is used and how large the saved picture is. A Post keeps its shape between 4:5 and 1.91:1, else it is cut at the center to the
 * nearest limit; a Story is cut to 9:16. Never enlarged, unless it would be under 320 wide. The limits are whole-number comparisons, the same as in
 * `checkPictureShape`, so rounding never leaves a picture just outside them.
 */
export function photoFrame(source: ImageSize, target: PhotoTarget): PhotoFrame {
  const story = target === "ig_story";
  const shape = story ? 9 / 16 : clamp(source.width / source.height, 4 / 5, 1.91);
  // The small addition keeps 1079.9999999 at 1080.
  const available = Math.floor(Math.min(source.width, source.height * shape) + 1e-6);
  const width = clamp(available, MIN_WIDTH, story ? STORY_MAX_WIDTH : FEED_MAX_WIDTH);
  const height = story ? Math.round((width * 16) / 9) : clamp(Math.round(width / shape), Math.ceil((width * 100) / 191), Math.floor((width * 5) / 4));
  // Cut to the shape of the rounded size, so nothing is stretched.
  return { width, height, crop: centerCrop(source, width / height) };
}

/**
 * The whole of a phone photo at the size `library.uploadPhoto` takes: uncropped, at most 4096 on the long side, never enlarged. Each side is rounded
 * to the nearest pixel, so the long side is exactly 4096 when it was scaled and the shape changes by under a pixel. Null when it can't fit.
 * The same for a photo turned on its side, so it can be asked before the photo's Exif turn is applied.
 */
export function phoneFrame(source: ImageSize): PhotoFrame | null {
  const scale = Math.min(1, PHONE_PHOTO_LIMITS.maxLongSide / Math.max(source.width, source.height));
  const size = { width: Math.round(source.width * scale), height: Math.round(source.height * scale) };
  return phonePhotoFits(size) ? { ...size, crop: { x: 0, y: 0, width: source.width, height: source.height } } : null;
}

/** The largest part of this shape (width by height) from the middle of a picture. */
export function centerCrop({ width, height }: ImageSize, shape: number): Area {
  const cropWidth = Math.min(width, height * shape), cropHeight = Math.min(height, width / shape);
  return { x: (width - cropWidth) / 2, y: (height - cropHeight) / 2, width: cropWidth, height: cropHeight };
}
