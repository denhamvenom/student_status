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
  const cropWidth = Math.min(source.width, (source.height * width) / height);
  const cropHeight = Math.min(source.height, (cropWidth * height) / width);
  return { width, height, crop: { x: (source.width - cropWidth) / 2, y: (source.height - cropHeight) / 2, width: cropWidth, height: cropHeight } };
}
