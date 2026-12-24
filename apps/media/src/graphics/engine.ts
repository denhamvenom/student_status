import { CANVAS_HEIGHTS, CANVAS_WIDTH } from "../../../../convex/lib/graphicLayers";
import { checkPictureShape } from "../../../../convex/lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, checkSourceImage, IMAGE_SOURCE_MAX_BYTES, startsWith, type ImageSize } from "../../../../convex/lib/mediaSpec";
import { drawPart, newCanvas, release, type Canvas, type Picture } from "./canvas";
import { drawGraphic, logoVersions, neededScale, pictureIds, textsOf } from "./draw";
import { loadFonts } from "./fonts";
import { GraphicsError, type Graphic, type Job, type JobOutput, type JpegOutput, type PhotoTarget, type Step } from "./jobs";
import { loadLogos } from "./logos";
import { photoFrame, type Area } from "./photo";
import { stripMetadata } from "./strip";

// The heavy work: decode, reduce, draw, encode, check. The same code runs in the worker and, where there is no usable worker, on the page.

/** A little over 48 million: a phone's "48 MP" photo is 8,064 by 6,048, which is 48.8 million. */
export const MAX_SOURCE_PIXELS = 50_000_000;
/** Longest side of a picture for the editor's preview. */
const PREVIEW_SIDE = 1920;
const FIRST_QUALITY = 0.92;
/** Used one after the other only while the file is over the 8 MB limit. */
const LOWER_QUALITIES = [0.85, 0.75, 0.6];

const wholeOf = ({ width, height }: ImageSize): Area => ({ x: 0, y: 0, width, height });

export async function runJob(job: Job, step: Step): Promise<JobOutput> {
  if (typeof createImageBitmap !== "function") throw new GraphicsError("unsupported", "createImageBitmap");
  switch (job.kind) {
    case "photo": return photoJpeg(job.photo, job.target, step);
    case "graphic": return graphicJpeg(job.graphic, job.pictures, step);
    case "preview": {
      const bitmap = await decode(job.picture, step);
      const scale = Math.min(1, PREVIEW_SIDE / Math.max(bitmap.width, bitmap.height));
      const small = await reduce(bitmap, wholeOf(bitmap), Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)), null, step);
      try { return { kind: "preview", picture: await createImageBitmap(small) }; } finally { release(small); }
    }
    default: { const unreachable: never = job; throw new Error(`Unknown kind: ${String(unreachable)}`); }
  }
}

async function photoJpeg(photo: Blob, target: PhotoTarget, step: Step): Promise<JpegOutput> {
  const bitmap = await decode(photo, step);
  const { crop, width, height } = photoFrame(bitmap, target);
  // White behind a PNG with see-through parts. A JPEG has none, and would show them black.
  return encode(await reduce(bitmap, crop, width, height, "#FFFFFF", step), target, step);
}

async function graphicJpeg(graphic: Graphic, files: ReadonlyMap<string, Blob>, step: Step): Promise<JpegOutput> {
  // Fonts first: where the worker can't use them, the page takes over before any picture was decoded.
  await loadFonts(textsOf(graphic));
  const logos = await loadLogos(logoVersions(graphic.layers));
  const pictures = new Map<string, Picture>();
  try {
    // One at a time, each reduced to what the graphic needs before the next is opened.
    for (const id of pictureIds(graphic.layers)) {
      const file = files.get(id);
      if (!file) continue;
      const bitmap = await decode(file, step);
      const scale = neededScale(graphic, id, bitmap);
      pictures.set(id, await reduce(bitmap, wholeOf(bitmap), Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)), null, step));
    }
    const { canvas, context } = newCanvas(CANVAS_WIDTH, CANVAS_HEIGHTS[graphic.aspect]);
    drawGraphic(context, graphic, pictures, logos, 1);
    return await encode(canvas, graphic.aspect === "9:16" ? "ig_story" : "ig_feed", step);
  } finally {
    for (const picture of pictures.values()) release(picture);
  }
}

async function decode(file: Blob, step: Step): Promise<ImageBitmap> {
  await step();
  if (file.size > IMAGE_SOURCE_MAX_BYTES) throw new GraphicsError("file_too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = checkSourceImage(bytes, startsWith(bytes, "\x89PNG") ? "image/png" : "image/jpeg");
  if (!size.ok) throw new GraphicsError("unreadable", size.code);
  // Known from the header, so a picture that would fill a phone's memory is never opened.
  if (size.width * size.height > MAX_SOURCE_PIXELS) throw new GraphicsError("too_many_pixels");
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (error) {
    throw new GraphicsError("unreadable", String(error), { cause: error });
  }
}

/** Draws part of a picture at a new size, by halves when it gets much smaller. It uses up the bitmap, also when it is cancelled. */
async function reduce(bitmap: ImageBitmap, crop: Area, width: number, height: number, background: string | null, step: Step): Promise<Canvas> {
  let picture: Picture = bitmap, area = crop;
  try {
    while (area.width > 2 * width || area.height > 2 * height) {
      await step();
      const half: Canvas = drawPart(picture, area, Math.max(width, Math.ceil(area.width / 2)), Math.max(height, Math.ceil(area.height / 2)), null);
      release(picture);
      picture = half;
      area = wholeOf(half);
    }
    await step();
    return drawPart(picture, area, width, height, background);
  } finally {
    release(picture);
  }
}

const jpegBlob = (canvas: Canvas, quality: number): Promise<Blob | null> =>
  "convertToBlob" in canvas ? canvas.convertToBlob({ type: "image/jpeg", quality }) : new Promise(resolve => { canvas.toBlob(resolve, "image/jpeg", quality); });

/** Encodes, strips and checks. What the server would refuse never leaves. It uses up the canvas. */
async function encode(canvas: Canvas, target: PhotoTarget, step: Step): Promise<JpegOutput> {
  const { width, height } = canvas;
  try {
    let blob: Blob | null = null;
    for (const quality of [FIRST_QUALITY, ...LOWER_QUALITIES]) {
      await step();
      blob = await jpegBlob(canvas, quality);
      if (blob && blob.size <= CANVAS_JPEG_MAX_BYTES) break;
    }
    if (!blob) throw new GraphicsError("failed", "the browser made no picture");
    const encoded = new Uint8Array(await blob.arrayBuffer());
    await step();
    const bytes = stripMetadata(encoded);
    if (!bytes) throw new GraphicsError("refused", "not a whole JPEG");
    const check = checkCanvasJpeg(bytes);
    if (!check.ok) throw new GraphicsError("refused", check.code);
    if (check.width !== width || check.height !== height || !checkPictureShape(target, check).ok) throw new GraphicsError("refused", `${check.width}x${check.height}`);
    return { kind: "jpeg", bytes, width, height, encoded };
  } finally {
    release(canvas);
  }
}
