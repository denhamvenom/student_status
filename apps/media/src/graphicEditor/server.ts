import type { ConvexReactClient } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { ComposeIncoming } from "../compose/incoming";
import { fileWork, loadPhoto } from "../compose/server";
import { openPreviewPicture, pictureIds, renderGraphic, type Graphic } from "../graphics";
import { userFacingMessage } from "../userFacingMessage";
import { graphics as copy } from "./copy";
import { loadPicture, PictureError, type PictureWork } from "./pictures";
import type { Source } from "./session";

// What the graphic editor asks of the server and of the picture engine.

export function pictureWork(convex: ConvexReactClient): PictureWork {
  const { copy: copyFile, watch, explain } = fileWork(convex);
  return { copy: copyFile, watch, explain, load: loadPhoto, open: openPreviewPicture };
}

/** Saving the finished graphic failed, not one of its pictures. */
class NotSavedError extends Error {}

/** Draws the graphic from its full pictures and saves it, ready to go into a post. */
export async function makeGraphic(convex: ConvexReactClient, work: PictureWork, graphic: Graphic, source: Source, signal: AbortSignal): Promise<NonNullable<ComposeIncoming["graphic"]>> {
  const madeFrom = pictureIds(graphic.layers);
  const pictures = new Map<string, Blob>();
  for (const assetId of madeFrom) pictures.set(assetId, (await loadPicture(work, assetId, signal)).picture);
  const { bytes } = await renderGraphic(graphic, pictures, signal);
  if (signal.aborted) throw new Error("stopped");
  try {
    const { assetId, variantId } = await convex.action(api.media.library.uploadGraphic, {
      versionId: source.team?.versionId ?? null, name: source.name, target: graphic.aspect === "9:16" ? "ig_story" : "ig_feed", madeFrom, image: bytes.slice().buffer,
    });
    return { assetId, variantId };
  } catch (error) { throw new NotSavedError("not saved", { cause: error }); }
}

export function makeFailedWords(work: PictureWork, error: unknown): string {
  if (error instanceof NotSavedError) return userFacingMessage(error.cause, copy.makeFailed);
  return error instanceof PictureError ? error.message : work.explain(error, "prepare");
}
