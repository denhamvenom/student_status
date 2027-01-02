import type { FieldValues } from "../../../../convex/lib/mediaFill";
import type { GraphicAspect, GraphicLayer } from "../../../../convex/lib/mediaValidators";

// What goes in and out of the picture engine. The same messages cross to the worker and to the page's own copy of the engine.

/** The two saved pictures Venom Media makes: a Post uses `ig_feed`, a Story `ig_story`, on both platforms. */
export type PhotoTarget = "ig_feed" | "ig_story";

export type Graphic = { aspect: GraphicAspect; layers: readonly GraphicLayer[]; values: FieldValues };

/** Where the editor shows a picture. "photo": only as a background. "cutout": as a cut-out, or as both. */
export type PictureUse = "photo" | "cutout";

export type Job =
  | { kind: "photo"; photo: Blob; target: PhotoTarget }
  /** A whole phone photo, re-encoded for `library.uploadPhoto`. */
  | { kind: "phone"; photo: Blob }
  /** `pictures` by asset id. */
  | { kind: "graphic"; graphic: Graphic; pictures: ReadonlyMap<string, Blob> }
  | { kind: "preview"; picture: Blob; use: PictureUse };

export type JpegOutput = {
  kind: "jpeg";
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  /** What the browser's encoder wrote, before anything was taken out. For the real-browser check. */
  encoded: Uint8Array<ArrayBuffer>;
};
export type JobOutput = JpegOutput | { kind: "preview"; picture: ImageBitmap };

export type GraphicsErrorCode =
  /** The caller's signal was aborted. Nothing to tell the person. */
  | "cancelled"
  /** Over 25 MB. */
  | "file_too_large"
  /** Over `MAX_SOURCE_PIXELS`. */
  | "too_many_pixels"
  /** A phone photo that can't fit what `library.uploadPhoto` takes: under 320 on the short side once it is at most 4096 long. */
  | "bad_dimensions"
  /** Not a JPEG or PNG, or damaged. */
  | "unreadable"
  /** A font, a logo or the engine itself did not load. Trying again can help. */
  | "assets_failed"
  /** The browser is too old to make pictures. */
  | "unsupported"
  /** The finished picture did not pass the server's own check, so it was not handed out. */
  | "refused"
  | "failed";

export class GraphicsError extends Error {
  readonly code: GraphicsErrorCode;
  /** `detail` is for developers, never for the screen. */
  constructor(code: GraphicsErrorCode, detail?: string, options?: ErrorOptions) {
    super(detail ? `${code}: ${detail}` : code, options);
    this.name = "GraphicsError";
    this.code = code;
  }
}

/** Every error the engine hands out is a GraphicsError: anything else gets `code`, and keeps its story as the cause. */
export const asGraphicsError = (error: unknown, code: GraphicsErrorCode = "failed") => (error instanceof GraphicsError ? error : new GraphicsError(code, String(error), { cause: error }));

/** Lets waiting work through (a tap, a cancel message), then throws when the job was cancelled. Called between the heavy steps. */
export type Step = () => Promise<void>;
export function stepper(isCancelled: () => boolean): Step {
  return async () => {
    await new Promise<void>(resolve => { setTimeout(resolve, 0); });
    if (isCancelled()) throw new GraphicsError("cancelled");
  };
}

export type ToWorker = { kind: "run"; id: number; job: Job } | { kind: "cancel"; id: number };
export type FromWorker =
  | { kind: "ready"; usable: boolean }
  | { kind: "done"; id: number; output: JobOutput }
  | { kind: "failed"; id: number; code: GraphicsErrorCode; detail: string };
