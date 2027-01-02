import type { ConvexReactClient } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { ComposeIncoming } from "../compose/incoming";
import { fileWork, loadPhoto } from "../compose/server";
import { watchOnline } from "../connection";
import { openPreviewPicture, pictureIds, renderGraphic, type Graphic } from "../graphics";
import { userFacingMessage } from "../userFacingMessage";
import { OfflineError, whileOnline } from "./connection";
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

/** Draws the graphic from its full pictures and saves it, ready to go into a post. `countsFrom` is the day its day count is right for. */
export async function makeGraphic(convex: ConvexReactClient, work: PictureWork, graphic: Graphic, source: Source, countsFrom: string | null, signal: AbortSignal): Promise<NonNullable<ComposeIncoming["graphic"]>> {
  const madeFrom = pictureIds(graphic.layers);
  const { bytes } = await whileOnline(onChange => watchOnline(convex, onChange), signal, async loading => {
    const pictures = new Map<string, Blob>();
    for (const assetId of madeFrom) pictures.set(assetId, (await loadPicture(work, assetId, loading)).picture);
    return renderGraphic(graphic, pictures, loading);
  });
  if (signal.aborted) throw new Error("stopped");
  try {
    const { assetId, variantId } = await convex.action(api.media.library.uploadGraphic, {
      versionId: source.team?.versionId ?? null, name: source.name, target: graphic.aspect === "9:16" ? "ig_story" : "ig_feed", madeFrom, countsFrom, image: bytes.slice().buffer,
    });
    return { assetId, variantId };
  } catch (error) { throw new NotSavedError("not saved", { cause: error }); }
}

export function makeFailedWords(work: PictureWork, error: unknown): string {
  if (error instanceof NotSavedError) return userFacingMessage(error.cause, copy.makeFailed);
  if (error instanceof OfflineError) return copy.makeFailed;
  return error instanceof PictureError ? error.message : work.explain(error, "prepare");
}
