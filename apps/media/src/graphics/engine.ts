import { CANVAS_HEIGHTS, CANVAS_WIDTH } from "../../../../convex/lib/graphicLayers";
import { checkPictureShape, phonePhotoFits } from "../../../../convex/lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, checkSourceImage, IMAGE_SOURCE_MAX_BYTES, startsWith, type ImageSize } from "../../../../convex/lib/mediaSpec";
import { newCanvas, release, type Canvas, type Picture } from "./canvas";
import { drawGraphic, logoVersions, neededPart, pictureIds, previewPart, textsOf } from "./draw";
import { loadFonts } from "./fonts";
import { GraphicsError, type Graphic, type Job, type JobOutput, type JpegOutput, type PhotoTarget, type Step } from "./jobs";
import { loadLogos } from "./logos";
import { phoneFrame, photoFrame, type PhotoFrame } from "./photo";
import { reduce, sizeAt } from "./reduce";
import { stripMetadata } from "./strip";

// The heavy work: decode, reduce, draw, encode, check. The same code runs in the worker and, where there is no usable worker, on the page.

/** The largest photos phones take as a rule: "48 MP" is 8,064 by 6,048 and "50 MP" up to 8,160 by 6,144, which is 50.1 million. */
const MAX_SOURCE_PIXELS = 51_000_000;
const FIRST_QUALITY = 0.92;
/** Used one after the other only while the file is over the 8 MB limit. */
const LOWER_QUALITIES = [0.85, 0.75, 0.6];

export async function runJob(job: Job, step: Step): Promise<JobOutput> {
  if (typeof createImageBitmap !== "function") throw new GraphicsError("unsupported", "createImageBitmap");
  switch (job.kind) {
    case "photo": return photoJpeg(job.photo, job.target, step);
    case "phone": return phoneJpeg(job.photo, step);
    case "graphic": return graphicJpeg(job.graphic, job.pictures, step);
    case "preview": {
      const bitmap = await decode(job.picture, step);
      const { crop, scale } = previewPart(bitmap, job.use);
      const small = await reduce(bitmap, crop, sizeAt(crop, scale), null, step);
      try { return { kind: "preview", picture: await createImageBitmap(small) }; } finally { release(small); }
    }
    default: { const unreachable: never = job; throw new Error(`Unknown kind: ${String(unreachable)}`); }
  }
}

async function photoJpeg(photo: Blob, target: PhotoTarget, step: Step): Promise<JpegOutput> {
  const bitmap = await decode(photo, step);
  const { crop, width, height } = photoFrame(bitmap, target);
  // White behind a PNG with see-through parts. A JPEG has none, and would show them black.
  return encode(await reduce(bitmap, crop, { width, height }, "#FFFFFF", step), size => checkPictureShape(target, size).ok, step);
}

async function phoneJpeg(photo: Blob, step: Step): Promise<JpegOutput> {
  // Asked of the header, so a photo that can't fit is never opened.
  const bitmap = await decode(photo, step, size => { wholeFrame(size); });
  let frame: PhotoFrame;
  try { frame = wholeFrame(bitmap); } catch (error) { bitmap.close(); throw error; }
  return encode(await reduce(bitmap, frame.crop, { width: frame.width, height: frame.height }, "#FFFFFF", step), phonePhotoFits, step);
}

function wholeFrame(size: ImageSize): PhotoFrame {
  const frame = phoneFrame(size);
  if (!frame) throw new GraphicsError("bad_dimensions", `${size.width}x${size.height}`);
  return frame;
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
      const { crop, scale } = neededPart(graphic, id, bitmap);
      pictures.set(id, await reduce(bitmap, crop, sizeAt(crop, scale), null, step));
    }
    await step();
    const { canvas, context } = newCanvas(CANVAS_WIDTH, CANVAS_HEIGHTS[graphic.aspect]);
    drawGraphic(context, graphic, pictures, logos, 1);
    const target = graphic.aspect === "9:16" ? "ig_story" : "ig_feed";
    return await encode(canvas, size => checkPictureShape(target, size).ok, step);
  } finally {
    for (const picture of pictures.values()) release(picture);
  }
}

/** `accept` may refuse the size in the header, before the picture is opened. */
async function decode(file: Blob, step: Step, accept?: (size: ImageSize) => void): Promise<ImageBitmap> {
  await step();
  if (file.size > IMAGE_SOURCE_MAX_BYTES) throw new GraphicsError("file_too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = checkSourceImage(bytes, startsWith(bytes, "\x89PNG") ? "image/png" : "image/jpeg");
  if (!size.ok) throw new GraphicsError("unreadable", size.code);
  // Known from the header, so a picture that would fill a phone's memory is never opened.
  if (size.width * size.height > MAX_SOURCE_PIXELS) throw new GraphicsError("too_many_pixels");
  accept?.(size);
  // No options: every browser turns the photo as its Exif says by itself, and Safari before 17.2 refuses the option that asks for it.
  try { return await createImageBitmap(file); } catch (error) {
    throw new GraphicsError("unreadable", String(error), { cause: error });
  }
}

const jpegBlob = (canvas: Canvas, quality: number): Promise<Blob | null> =>
  "convertToBlob" in canvas ? canvas.convertToBlob({ type: "image/jpeg", quality }) : new Promise(resolve => { canvas.toBlob(resolve, "image/jpeg", quality); });

/** Encodes, strips and checks. What the server would refuse never leaves. It uses up the canvas. */
async function encode(canvas: Canvas, fits: (size: ImageSize) => boolean, step: Step): Promise<JpegOutput> {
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
    if (check.width !== width || check.height !== height || !fits(check)) throw new GraphicsError("refused", `${check.width}x${check.height}`);
    return { kind: "jpeg", bytes, width, height, encoded };
  } finally {
    release(canvas);
  }
}
