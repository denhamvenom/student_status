import type { Area } from "./photo";
import { GraphicsError } from "./jobs";

export type Canvas = OffscreenCanvas | HTMLCanvasElement;
export type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
/** A decoded picture that can be drawn. */
export type Picture = ImageBitmap | Canvas;

/**
 * A canvas for making a picture: off screen in the worker, a normal one on the page. `willReadFrequently` keeps the drawing in ordinary memory in both,
 * so they give the same pixels and a phone's graphics memory is left alone.
 */
export function newCanvas(width: number, height: number): { canvas: Canvas; context: Context } {
  let canvas: Canvas;
  if (typeof document === "undefined") canvas = new OffscreenCanvas(width, height);
  else { canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; }
  const context = canvas.getContext("2d", { willReadFrequently: true }) as Context | null;
  if (!context) throw new GraphicsError("failed", "no 2d context");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

/** Gives the memory back now. Safari otherwise keeps it until the canvas is collected, and a phone runs out. */
export function release(picture: Picture): void {
  if ("close" in picture) picture.close();
  else { picture.width = 0; picture.height = 0; }
}

/** One drawing step of a reduction. More than twice as large at once leaves jagged edges in some browsers, so callers go by halves. */
export function drawPart(picture: Picture, area: Area, width: number, height: number, background: string | null): Canvas {
  const { canvas, context } = newCanvas(width, height);
  if (background !== null) { context.fillStyle = background; context.fillRect(0, 0, width, height); }
  context.drawImage(picture, area.x, area.y, area.width, area.height, 0, 0, width, height);
  return canvas;
}
