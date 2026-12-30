// The picture engine of Venom Media. Everything a screen needs is here; the other files are its insides.
//
//   preparePhoto(blob, "ig_feed" | "ig_story", signal?)  one library photo as the JPEG that is saved for a Post or a Story
//   preparePhonePhoto(blob, signal?)                     a whole phone photo, uncropped, as the JPEG `library.uploadPhoto` takes
//   renderGraphic(graphic, pictures, signal?)            one finished graphic, 1080 wide
//   openPreviewPicture(blob, "photo" | "cutout", signal?)  a picture opened small, for drawPreview. Call close() on it when done.
//                                                        "photo" keeps only the middle a background can show, so a picture that is
//                                                        also a cut-out on the same graphic is opened as "cutout".
//   drawPreview(canvas, graphic, pictures)               the same drawing on a canvas on screen, for the editor
//
// Set `canvas.width` first (CSS width times devicePixelRatio, up to 1080); drawPreview sets the height. It gives the box of each visible layer in units of a
// 1080-wide canvas, for selecting and dragging, or null when a newer drawing replaced it. `pictures` go by asset id. A cut-out whose picture is
// not there draws nothing and a photo layer only its tint, so check `pictureIds` and `missingFields` before saving.
// Every failure is a GraphicsError with a `code`; "cancelled" means your own signal. Results already passed the server's check of the bytes.
import type { Picture } from "./canvas";
import { createRunner } from "./client";
import { runOnPage, startWorker } from "./browserRunner";
import type { LayerBoxes } from "./draw";
import { asGraphicsError, GraphicsError, type Graphic, type Job, type PhotoTarget, type PictureUse } from "./jobs";

export { LAYER_COLORS, missingFields, pictureIds, type LayerBoxes, type LayerColor } from "./draw";
export { GraphicsError, type Graphic, type GraphicsErrorCode, type PhotoTarget, type PictureUse } from "./jobs";
export { STARTER_GRAPHICS, type StarterGraphic } from "./starters";

export type FinishedPicture = { bytes: Uint8Array<ArrayBuffer>; width: number; height: number };

const run = createRunner({ startWorker, runOnPage });

async function finished(job: Extract<Job, { kind: "photo" | "phone" | "graphic" }>, signal: AbortSignal | undefined): Promise<FinishedPicture> {
  const output = await run(job, signal);
  if (output.kind !== "jpeg") throw new GraphicsError("failed", "wrong kind of answer");
  return { bytes: output.bytes, width: output.width, height: output.height };
}

export const preparePhoto = (photo: Blob, target: PhotoTarget, signal?: AbortSignal) => finished({ kind: "photo", photo, target }, signal);

export const preparePhonePhoto = (photo: Blob, signal?: AbortSignal) => finished({ kind: "phone", photo }, signal);

export const renderGraphic = (graphic: Graphic, pictures: ReadonlyMap<string, Blob>, signal?: AbortSignal) => finished({ kind: "graphic", graphic, pictures }, signal);

export async function openPreviewPicture(picture: Blob, use: PictureUse, signal?: AbortSignal): Promise<ImageBitmap> {
  const output = await run({ kind: "preview", picture, use }, signal);
  if (output.kind !== "preview") throw new GraphicsError("failed", "wrong kind of answer");
  return output.picture;
}

export async function drawPreview(canvas: HTMLCanvasElement, graphic: Graphic, pictures: ReadonlyMap<string, Picture>): Promise<LayerBoxes | null> {
  const { paintPreview } = await import("./preview").catch((error: unknown) => { throw asGraphicsError(error, "assets_failed"); });
  try { return await paintPreview(canvas, graphic, pictures); } catch (error) { throw asGraphicsError(error); }
}
