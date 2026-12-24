import { CANVAS_HEIGHTS, LAYER_RANGES } from "../../../../convex/lib/graphicLayers";
import type { GraphicAspect, GraphicLayer } from "../../../../convex/lib/mediaValidators";
import type { LayerBoxes, PictureUse } from "../graphics";
import { graphics as copy, type AddedKind } from "./copy";

// The graphic being edited and every change to it. Plain functions: a change gives a new graphic, or the same one when nothing changed.
// Layers are kept in drawing order, so the last one is on top; the list on screen shows the top one first.

export type Work = { aspect: GraphicAspect; layers: readonly GraphicLayer[] };
export type Placed = Extract<GraphicLayer, { x: number }>;
export type TextLayer = Extract<GraphicLayer, { kind: "text" | "bigText" }>;
export type PictureLayer = Extract<GraphicLayer, { kind: "photo" | "cutout" }>;

export const isPlaced = (layer: GraphicLayer): layer is Placed => "x" in layer;
export const isText = (layer: GraphicLayer): layer is TextLayer => layer.kind === "text" || layer.kind === "bigText";
export const isPicture = (layer: GraphicLayer): layer is PictureLayer => layer.kind === "photo" || layer.kind === "cutout";

type Range = { min: number; max: number };
const clamp = (value: number, { min, max }: Range) => Math.min(Math.max(value, min), max);
const tenth = (value: number) => Math.round(value * 10) / 10;

export function changeLayer(work: Work, id: number, change: (layer: GraphicLayer) => GraphicLayer): Work {
  const before = work.layers.find(layer => layer.id === id);
  const after = before && change(before);
  return !after || after === before ? work : { ...work, layers: work.layers.map(layer => (layer === before ? after : layer)) };
}

/** Another shape for the graphic. Places are a share of the height, so on a shorter canvas the big words shrink with it, or they would cover other words. */
export function reshaped(work: Work, aspect: GraphicAspect): Work {
  if (aspect === work.aspect) return work;
  const share = CANVAS_HEIGHTS[aspect] / CANVAS_HEIGHTS[work.aspect];
  if (share >= 1) return { ...work, aspect };
  return { aspect, layers: work.layers.map(layer => (layer.kind === "bigText" ? { ...layer, size: clamp(Math.round(layer.size * share), LAYER_RANGES.bigTextSize) } : layer)) };
}

export function placeAt(layer: Placed, x: number, y: number): Placed {
  const at = { x: clamp(tenth(x), LAYER_RANGES.x), y: clamp(tenth(y), LAYER_RANGES.y) };
  return at.x === layer.x && at.y === layer.y ? layer : { ...layer, ...at };
}

const CENTER = 50, SNAP = 1.2;
/** The layer after a drag of this many percent from where the drag began. Close to the center, it sits on it. */
export function dragBy(start: Placed, across: number, down: number): Placed {
  const x = start.x + across;
  return placeAt(start, Math.abs(x - CENTER) < SNAP ? CENTER : x, start.y + down);
}

const STEP = 0.5, LARGE_STEP = 2;
const DIRECTIONS: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** The layer after an arrow key, or null for any other key. No snapping: small steps must be able to leave the center. */
export function nudge(layer: Placed, key: string, large: boolean): Placed | null {
  const direction = DIRECTIONS[key], step = large ? LARGE_STEP : STEP;
  return direction ? placeAt(layer, layer.x + direction[0] * step, layer.y + direction[1] * step) : null;
}

export type Size = Range & { value: number; percent: boolean; set: (value: number) => GraphicLayer };
/** The size of a layer, whatever it is called on that kind. A photo and grain fill the canvas. */
export function sizeOf(layer: GraphicLayer): Size | null {
  switch (layer.kind) {
    case "shape": return { ...LAYER_RANGES.shapeScale, value: layer.scale, percent: true, set: scale => ({ ...layer, scale }) };
    case "cutout": return { ...LAYER_RANGES.cutoutScale, value: layer.scale, percent: true, set: scale => ({ ...layer, scale }) };
    case "bigText": return { ...LAYER_RANGES.bigTextSize, value: layer.size, percent: false, set: size => ({ ...layer, size }) };
    case "text": return { ...LAYER_RANGES.textSize, value: layer.size, percent: false, set: size => ({ ...layer, size }) };
    case "logo": return { ...LAYER_RANGES.logoSize, value: layer.size, percent: false, set: size => ({ ...layer, size }) };
    case "photo": case "texture": return null;
    default: { const unreachable: never = layer; throw new Error(`Unknown layer: ${String(unreachable)}`); }
  }
}

/** A locked layer stays as it is. One whose picture is gone can still get another, or the graphic could never be used. */
export const mayChange = (layer: GraphicLayer, gone: (assetId: string) => boolean) => !layer.locked || (isPicture(layer) && layer.assetId !== undefined && gone(layer.assetId));
/** Who may add, delete, order, rename and lock layers and change their style. Only what the screen offers: nothing on the server depends on it. */
export const mayDesign = (role: "editor" | "reviewer" | "admin") => role !== "editor";

/** Only a layer with a place of its own can be dragged: a background and the grain fill the graphic, so there a finger scrolls the page. */
export const mayMove = (layer: GraphicLayer | null): layer is Placed => layer !== null && isPlaced(layer) && !layer.locked;
/**
 * A locked layer can be hidden while something is missing on it, or an Editor could never finish the graphic, and shown again.
 * One that the template itself hides stays hidden: `shownAtFirst` is false for it.
 */
export const mayHide = (layer: GraphicLayer, misses: boolean, shownAtFirst: boolean) => !layer.locked || (layer.hidden ? shownAtFirst : misses);
/** Whether anything shows on the finished graphic. A cut-out without its picture is left out of it. */
export const hasVisible = (layers: readonly GraphicLayer[]) => layers.some(layer => !layer.hidden && (layer.kind !== "cutout" || layer.assetId !== undefined));

/** Without its picture a layer has to be filled again, so it can't stay locked. */
export function withoutPicture(layer: PictureLayer): GraphicLayer {
  const { assetId: _gone, ...rest } = layer;
  return { ...rest, locked: false };
}

const mustBeFilled = (layer: GraphicLayer) => (isPicture(layer) ? !layer.assetId : isText(layer) && (!layer.text.trim() || layer.text.includes("{{student.")));
/** The locked layers that are opened without their lock, because only the person can fill them. */
export const unlockedToFill = (layers: readonly GraphicLayer[]): ReadonlySet<number> => new Set(layers.filter(layer => layer.locked && mustBeFilled(layer)).map(layer => layer.id));
/** For saving as a template: the lock goes back on a layer that is still empty. */
export const relocked = (layers: readonly GraphicLayer[], unlocked: ReadonlySet<number>): GraphicLayer[] => layers.map(layer => (unlocked.has(layer.id) && !layer.locked && mustBeFilled(layer) ? { ...layer, locked: true } : layer));
/** A graphic as it is opened. A layer that only the person can fill is never locked, whatever the template says. */
export const opened = (aspect: GraphicAspect, layers: readonly GraphicLayer[]): Work => ({ aspect, layers: layers.map(layer => (layer.locked && mustBeFilled(layer) ? { ...layer, locked: false } : layer)) });

function newLayer(kind: AddedKind, id: number): GraphicLayer {
  const base = { id, name: copy.kinds[kind], opacity: 100, hidden: false, locked: false, x: CENTER, y: CENTER };
  switch (kind) {
    case "bigText": return { ...base, kind, text: "", font: "display", outline: false, upper: false, size: 320, color: "gold" };
    case "text": return { ...base, kind, text: "", weight: 700, upper: false, track: 0, anchor: "middle", size: 40, color: "white" };
    case "shape": return { ...base, kind, shape: "slash", color: "gold", width: 140, height: 420, scale: 100 };
    // A cut-out stands on its position, so this shows all of it.
    case "cutout": return { ...base, kind, y: 90, scale: 80 };
    case "logo": return { ...base, kind, version: "white", size: 150 };
    default: { const unreachable: never = kind; throw new Error(`Unknown kind: ${String(unreachable)}`); }
  }
}

/** Adds a layer right above the chosen one; with none chosen on top, but under the grain, which belongs over everything. */
export function addLayer(work: Work, kind: AddedKind, above: number | null): { work: Work; id: number } {
  const id = Math.max(0, ...work.layers.map(layer => layer.id)) + 1;
  const chosen = work.layers.findIndex(layer => layer.id === above);
  const top = work.layers.at(-1)?.kind === "texture" ? work.layers.length - 1 : work.layers.length;
  const at = chosen < 0 ? top : Math.min(chosen + 1, top);
  return { id, work: { ...work, layers: [...work.layers.slice(0, at), newLayer(kind, id), ...work.layers.slice(at)] } };
}

export const removeLayer = (work: Work, id: number): Work => ({ ...work, layers: work.layers.filter(layer => layer.id !== id) });

/** One place up (1, nearer to the viewer) or down (-1). */
export function moveLayer(work: Work, id: number, by: 1 | -1): Work {
  const from = work.layers.findIndex(layer => layer.id === id), to = from + by;
  if (from < 0 || to < 0 || to >= work.layers.length) return work;
  const layers = [...work.layers];
  layers.splice(to, 0, ...layers.splice(from, 1));
  return { ...work, layers };
}

/** The top layer at a point of the drawing that can be changed. `boxes` come from the last drawing. */
export function layerAt(layers: readonly GraphicLayer[], boxes: LayerBoxes, x: number, y: number): number | null {
  const hit = [...layers].reverse().find(layer => {
    const box = layer.locked || layer.hidden ? undefined : boxes.get(layer.id);
    return box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
  });
  return hit?.id ?? null;
}

/** Every library picture and how it is opened. A cut-out keeps the whole picture, which serves as a background too. */
export function pictureUses(layers: readonly GraphicLayer[]): Map<string, PictureUse> {
  const uses = new Map<string, PictureUse>();
  for (const layer of layers) if (isPicture(layer) && layer.assetId && uses.get(layer.assetId) !== "cutout") uses.set(layer.assetId, layer.kind);
  return uses;
}
