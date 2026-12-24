import type { FieldValues } from "../../../../convex/lib/mediaFill";
import type { GraphicAspect, GraphicLayer } from "../../../../convex/lib/mediaValidators";

// What goes in and out of the picture engine. The same messages cross to the worker and to the page's own copy of the engine.

/** The two saved pictures Venom Media makes: a Post uses `ig_feed`, a Story `ig_story`, on both platforms. */
export type PhotoTarget = "ig_feed" | "ig_story";

export type Graphic = { aspect: GraphicAspect; layers: readonly GraphicLayer[]; values: FieldValues };

export type Job =
  | { kind: "photo"; photo: Blob; target: PhotoTarget }
  /** `pictures` by asset id. */
  | { kind: "graphic"; graphic: Graphic; pictures: ReadonlyMap<string, Blob> }
  | { kind: "preview"; picture: Blob };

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
  /** Not a JPEG or PNG, or damaged. */
  | "unreadable"
  /** A font or logo did not load. Trying again can help. */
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
