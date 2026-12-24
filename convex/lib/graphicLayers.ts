import { hasHiddenNameCharacters, hasHiddenTextCharacters, isGraphicField, isPlainLine, plainTextProblem, HIDDEN_TEXT_MESSAGE } from "./mediaFields";
import type { GraphicAspect, GraphicLayer } from "./mediaValidators";

// The rules for the layers of a graphic template (Venom Media M6). Pure, and types only from the validators, so the app draws and checks with the
// same numbers. `x` and `y` are percent of the canvas; sizes are pixels on a canvas 1080 wide. Layers are drawn first to last.

export const CANVAS_WIDTH = 1080;
export const CANVAS_HEIGHTS: Record<GraphicAspect, number> = { "4:5": 1350, "1:1": 1080, "9:16": 1920 };
export const MAX_LAYERS = 30;
export const MAX_LAYER_NAME = 60;
export const MAX_LAYER_TEXT = 200;

type Range = { min: number; max: number };
/** What each number on a layer may be. Also the ends of the sliders. */
export const LAYER_RANGES = {
  opacity: { min: 0, max: 100 },
  /** A layer can be dragged partly off the canvas, not away from it. */
  x: { min: -20, max: 120 },
  y: { min: -20, max: 130 },
  tintAmount: { min: 0, max: 90 },
  shapeSide: { min: 1, max: 3000 },
  shapeScale: { min: 20, max: 300 },
  bigTextSize: { min: 120, max: 1600 },
  textSize: { min: 16, max: 260 },
  track: { min: 0, max: 20 },
  cutoutScale: { min: 30, max: 180 },
  logoSize: { min: 60, max: 420 },
  texture: { min: 0, max: 100 },
} as const satisfies Record<string, Range>;

/** False for a number that is not one, too. */
const within = (value: number, range: Range) => value >= range.min && value <= range.max;

function numbersFit(layer: GraphicLayer): boolean {
  const placed = (at: { x: number; y: number }) => within(at.x, LAYER_RANGES.x) && within(at.y, LAYER_RANGES.y);
  if (!within(layer.opacity, LAYER_RANGES.opacity)) return false;
  switch (layer.kind) {
    case "photo": return within(layer.tintAmount, LAYER_RANGES.tintAmount);
    case "shape": return placed(layer) && within(layer.width, LAYER_RANGES.shapeSide) && within(layer.height, LAYER_RANGES.shapeSide) && within(layer.scale, LAYER_RANGES.shapeScale);
    case "bigText": return placed(layer) && within(layer.size, LAYER_RANGES.bigTextSize);
    case "text": return placed(layer) && within(layer.size, LAYER_RANGES.textSize) && within(layer.track, LAYER_RANGES.track);
    case "cutout": return placed(layer) && within(layer.scale, LAYER_RANGES.cutoutScale);
    case "logo": return placed(layer) && within(layer.size, LAYER_RANGES.logoSize);
    case "texture": return within(layer.amount, LAYER_RANGES.texture);
    default: { const unreachable: never = layer; throw new Error(`Unknown layer: ${String(unreachable)}`); }
  }
}

function textProblem(text: string): string | null {
  if (text.length > MAX_LAYER_TEXT || !isPlainLine(text)) return `Use text of up to ${MAX_LAYER_TEXT} characters on one line.`;
  if (hasHiddenTextCharacters(text)) return HIDDEN_TEXT_MESSAGE;
  const problem = plainTextProblem(text, isGraphicField);
  return problem === null ? null : problem === "unknownField" ? "Use Insert field to add event details." : HIDDEN_TEXT_MESSAGE;
}

/** Why these layers can't be a graphic, in words for the person, or null when they can. Whether a picture may be used is the server's to say. */
export function layersProblem(layers: readonly GraphicLayer[]): string | null {
  if (layers.length < 1) return "Add at least one layer, then save again.";
  if (layers.length > MAX_LAYERS) return `A graphic can have up to ${MAX_LAYERS} layers. Delete some, then save again.`;
  const ids = new Set<number>();
  for (const layer of layers) {
    // The app makes the ids, so a bad one is nothing the person did.
    if (!Number.isSafeInteger(layer.id) || layer.id < 0 || ids.has(layer.id)) return "This graphic couldn’t be saved. Reload the page and try again.";
    ids.add(layer.id);
    if (hasHiddenNameCharacters(layer.name)) return HIDDEN_TEXT_MESSAGE;
    if (!layer.name.trim() || layer.name.length > MAX_LAYER_NAME || !isPlainLine(layer.name)) return `Give each layer a name of up to ${MAX_LAYER_NAME} characters on one line.`;
    if (!numbersFit(layer)) return `A size or position on the layer “${layer.name}” is out of range. Change it, then save again.`;
    const problem = layer.kind === "text" || layer.kind === "bigText" ? textProblem(layer.text) : null;
    if (problem) return problem;
  }
  return null;
}
