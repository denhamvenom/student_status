import type { ImageSize } from "../../../../convex/lib/mediaSpec";
import { newCanvas, release, type Canvas, type Picture } from "./canvas";
import type { Step } from "./jobs";
import type { Area } from "./photo";

/** The largest canvas an iPhone makes before iOS 18: 4096 x 4096 pixels. A larger one stays empty without an error. */
const MAX_CANVAS_PIXELS = 16_777_216;
/** New pixels drawn on the page before it may answer a tap. */
const BAND_PIXELS = 400_000;

export const wholeOf = ({ width, height }: ImageSize): Area => ({ x: 0, y: 0, width, height });

/** A size in whole pixels at this scale, or the largest a canvas can hold. Only pictures of extreme shapes ever meet that. */
export function sizeAt({ width, height }: ImageSize, scale: number): ImageSize {
  const largest = Math.sqrt(MAX_CANVAS_PIXELS / (width * height));
  const whole = scale < largest ? (side: number) => Math.round(side * scale) : (side: number) => Math.floor(side * largest);
  return { width: Math.max(1, whole(width)), height: Math.max(1, whole(height)) };
}

/**
 * Draws part of a picture smaller. More than twice as small at once leaves jagged edges in some browsers, so it goes by halves. It uses up the picture,
 * also when it is cancelled. A source of 51 million pixels, the most the engine opens, gives a first half of 13 million, which every phone can hold.
 */
export async function reduce(source: Picture, crop: Area, { width, height }: ImageSize, background: string | null, step: Step): Promise<Canvas> {
  let picture = source, area = crop;
  try {
    while (area.width > 2 * width || area.height > 2 * height) {
      const half = await drawSmaller(picture, area, { width: Math.max(width, Math.ceil(area.width / 2)), height: Math.max(height, Math.ceil(area.height / 2)) }, null, step);
      release(picture);
      picture = half;
      area = wholeOf(half);
    }
    return await drawSmaller(picture, area, { width, height }, background, step);
  } finally {
    release(picture);
  }
}

/**
 * On the page, in bands with a step between them. Each band is the whole drawing with everything outside the band left out, so there is nothing to see
 * where two bands meet. In the worker nobody waits for the page, and it is drawn at once.
 */
async function drawSmaller(picture: Picture, area: Area, { width, height }: ImageSize, background: string | null, step: Step): Promise<Canvas> {
  await step();
  const { canvas, context } = newCanvas(width, height);
  try {
    const rows = typeof document === "undefined" ? height : Math.max(1, Math.floor(BAND_PIXELS / width));
    for (let top = 0; top < height; top += rows) {
      if (top > 0) await step();
      context.save();
      context.beginPath();
      context.rect(0, top, width, rows);
      context.clip();
      if (background !== null) { context.fillStyle = background; context.fillRect(0, top, width, rows); }
      context.drawImage(picture, area.x, area.y, area.width, area.height, 0, 0, width, height);
      context.restore();
    }
    return canvas;
  } catch (error) {
    release(canvas);
    throw error;
  }
}
