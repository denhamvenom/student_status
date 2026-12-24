import { CANVAS_HEIGHTS, CANVAS_WIDTH } from "../../../../convex/lib/graphicLayers";
import type { Picture } from "./canvas";
import { drawGraphic, logoVersions, textsOf, type LayerBoxes } from "./draw";
import { loadFonts } from "./fonts";
import { GraphicsError, type Graphic } from "./jobs";
import { loadLogos } from "./logos";

/** The last drawing asked for on each canvas. An earlier one that was still waiting for a font must not paint over it. */
const latest = new WeakMap<HTMLCanvasElement, symbol>();

export async function paintPreview(canvas: HTMLCanvasElement, graphic: Graphic, pictures: ReadonlyMap<string, Picture>): Promise<LayerBoxes | null> {
  const turn = Symbol();
  latest.set(canvas, turn);
  const [logos] = await Promise.all([loadLogos(logoVersions(graphic.layers)), loadFonts(textsOf(graphic))]);
  if (latest.get(canvas) !== turn) return null;
  const scale = canvas.width / CANVAS_WIDTH;
  const height = Math.round(CANVAS_HEIGHTS[graphic.aspect] * scale);
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new GraphicsError("failed", "no 2d context");
  return drawGraphic(context, graphic, pictures, logos, scale);
}
