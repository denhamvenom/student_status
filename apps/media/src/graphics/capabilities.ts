type Scope = { OffscreenCanvas?: unknown; createImageBitmap?: unknown; FontFace?: unknown; fonts?: unknown };

/** Whether this worker has everything the engine needs. Older iPhones lack one or more of these, and the page then does the work. */
export function canDrawInWorker(scope: object): boolean {
  const { OffscreenCanvas: Offscreen, createImageBitmap: decode, FontFace: Face, fonts } = scope as Scope;
  if (typeof Offscreen !== "function" || typeof decode !== "function" || typeof Face !== "function" || !fonts) return false;
  try {
    const canvas = new (Offscreen as typeof OffscreenCanvas)(1, 1);
    return typeof canvas.convertToBlob === "function" && canvas.getContext("2d") !== null;
  } catch {
    return false; // Some versions have the canvas but refuse 2D on it.
  }
}
