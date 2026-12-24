import { CANVAS_HEIGHTS, CANVAS_WIDTH, LAYER_RANGES } from "../../../../convex/lib/graphicLayers";
import { fillGraphicText, type FieldValues } from "../../../../convex/lib/mediaFill";
import type { GraphicField } from "../../../../convex/lib/mediaFields";
import type { ImageSize } from "../../../../convex/lib/mediaSpec";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { newCanvas, type Context, type Picture } from "./canvas";
import { fontStack, MIDDLE, type FontName } from "./fonts";
import type { Graphic, PictureUse } from "./jobs";
import { centerCrop, type Area } from "./photo";
import { wholeOf } from "./reduce";

// Draws a graphic. The worker, the page's own copy and the editor's preview all come through here, so they look the same at any size.
// Everything is in canvas units: 1080 wide, whatever the size of the real canvas.

export type LayerColor = Extract<GraphicLayer, { color: unknown }>["color"];
export const LAYER_COLORS: Record<LayerColor, string> = { gold: "#FDD023", purple: "#461D7C", gray: "#222222", white: "#FFFFFF", black: "#000000" };
/** Behind every layer, where no photo covers the canvas. */
const BASE_COLOR = LAYER_COLORS.gray;

/** A cut-out at 100% is this wide. Its height follows the picture. */
export const CUTOUT_WIDTH = 820;
/** For the outline of a cut-out that has no picture yet. */
const EMPTY_CUTOUT_SHAPE = 3 / 4;
/** Text keeps this far from the side it would run over (4% of the width). */
export const TEXT_MARGIN = 43;
/** Text next to an edge is not made narrower than this. Past it, the person has dragged it off the canvas on purpose. */
const MIN_TEXT_ROOM = CANVAS_WIDTH / 4;

export type Logos = Partial<Record<Extract<GraphicLayer, { kind: "logo" }>["version"], Picture>>;
/** Where each visible layer is, by layer id, in canvas units. A layer with nothing to draw yet has the box it would take. Grain has none. */
export type LayerBoxes = Map<number, Area>;

const visibleLayers = (layers: readonly GraphicLayer[]) => layers.filter(layer => !layer.hidden);
type TextLayer = Extract<GraphicLayer, { kind: "text" | "bigText" }>;
const isText = (layer: GraphicLayer): layer is TextLayer => layer.kind === "text" || layer.kind === "bigText";
const fontOf = (layer: TextLayer): FontName => (layer.kind === "text" ? "inter" : layer.font === "display" ? "bigShoulders" : "interDisplay");

function wordsOf(layer: TextLayer, values: FieldValues): string {
  const text = fillGraphicText(layer.text, values).text.trim();
  // One way of writing each accented letter, so the fonts' own letters are found.
  return (layer.upper ? text.toUpperCase() : text).normalize("NFC");
}

/** The fields on visible layers that nothing fills, each once. The graphic can't be used until this is empty. */
export const missingFields = (layers: readonly GraphicLayer[], values: FieldValues): GraphicField[] =>
  [...new Set(visibleLayers(layers).filter(isText).flatMap(layer => fillGraphicText(layer.text, values).missing))];

/** The library pictures on visible layers, each once. */
export const pictureIds = (layers: readonly GraphicLayer[]) =>
  [...new Set(visibleLayers(layers).flatMap(layer => ((layer.kind === "photo" || layer.kind === "cutout") && layer.assetId ? [layer.assetId] : [])))];

export const textsOf = ({ layers, values }: Graphic) => visibleLayers(layers).filter(isText).map(layer => ({ font: fontOf(layer), text: wordsOf(layer, values) }));
export const logoVersions = (layers: readonly GraphicLayer[]) => [...new Set(visibleLayers(layers).flatMap(layer => (layer.kind === "logo" ? [layer.version] : [])))];

/**
 * The part of a picture that a graphic shows, and how much of its own size that needs at 1080 wide. A picture that is only a background is cut to the
 * canvas first: the sides of a panorama are never seen, and would need a canvas no phone can make.
 */
export function neededPart(graphic: Graphic, assetId: string, size: ImageSize): { crop: Area; scale: number } {
  const height = CANVAS_HEIGHTS[graphic.aspect];
  const uses = visibleLayers(graphic.layers).filter(layer => (layer.kind === "photo" || layer.kind === "cutout") && layer.assetId === assetId);
  const cutouts = uses.flatMap(layer => (layer.kind === "cutout" ? [(CUTOUT_WIDTH * layer.scale) / 100 / size.width] : []));
  const cover = uses.length > cutouts.length ? [Math.max(CANVAS_WIDTH / size.width, height / size.height)] : [];
  return { crop: cutouts.length === 0 ? centerCrop(size, CANVAS_WIDTH / height) : wholeOf(size), scale: Math.min(1, Math.max(...cutouts, ...cover)) };
}

const SHAPES = Object.values(CANVAS_HEIGHTS).map(height => CANVAS_WIDTH / height);
const TALLEST = Math.max(...Object.values(CANVAS_HEIGHTS));
/** The same for the editor, where the shape of the canvas and the size of a cut-out can still change: enough for the largest of each. */
export function previewPart(size: ImageSize, use: PictureUse): { crop: Area; scale: number } {
  if (use === "cutout") return { crop: wholeOf(size), scale: Math.min(1, (CUTOUT_WIDTH * LAYER_RANGES.cutoutScale.max) / 100 / size.width) };
  const crop = centerCrop(size, Math.min(Math.max(size.width / size.height, Math.min(...SHAPES)), Math.max(...SHAPES)));
  return { crop, scale: Math.min(1, Math.max(CANVAS_WIDTH / crop.width, TALLEST / crop.height)) };
}

/** `scale` is the real canvas's width divided by 1080. Fonts must be loaded first (`loadFonts`). */
export function drawGraphic(context: Context, graphic: Graphic, pictures: ReadonlyMap<string, Picture>, logos: Logos, scale: number): LayerBoxes {
  const height = CANVAS_HEIGHTS[graphic.aspect];
  const boxes: LayerBoxes = new Map();
  context.save();
  context.scale(scale, scale);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillStyle = BASE_COLOR;
  // A little over the edge: a real canvas is a whole number of pixels high, which can be a part of a pixel more than this.
  context.fillRect(0, 0, CANVAS_WIDTH, height + 1 / scale);
  for (const layer of visibleLayers(graphic.layers)) {
    context.save();
    context.globalAlpha = layer.opacity / 100;
    const box = drawLayer(context, layer, { height, scale, pictures, logos, values: graphic.values });
    if (box) boxes.set(layer.id, box);
    context.restore();
  }
  context.restore();
  return boxes;
}

type Setting = { height: number; scale: number; pictures: ReadonlyMap<string, Picture>; logos: Logos; values: FieldValues };

function drawLayer(context: Context, layer: GraphicLayer, { height, scale, pictures, logos, values }: Setting): Area | null {
  const at = "x" in layer ? { x: (layer.x / 100) * CANVAS_WIDTH, y: (layer.y / 100) * height } : { x: 0, y: 0 };
  switch (layer.kind) {
    case "photo": {
      const canvas = { x: 0, y: 0, width: CANVAS_WIDTH, height };
      const picture = layer.assetId && pictures.get(layer.assetId);
      // Photo and tint fade as one: these two shares give the same result as drawing both and then fading them together.
      const opacity = layer.opacity / 100, tint = opacity * (layer.tintAmount / 100);
      if (picture) {
        context.globalAlpha = tint < 1 ? (opacity - tint) / (1 - tint) : 0;
        drawPicture(context, picture, centerCrop(picture, CANVAS_WIDTH / height), canvas, scale);
      }
      // The tint shows before there is a photo, so the graphic already has its colors.
      context.globalAlpha = tint;
      context.fillStyle = LAYER_COLORS[layer.tint];
      context.fillRect(0, 0, CANVAS_WIDTH, height);
      return canvas;
    }
    case "shape": {
      const width = (layer.width * layer.scale) / 100, tall = (layer.height * layer.scale) / 100;
      const lean = layer.shape === "slash" ? tall * 0.27 : 0;
      const left = at.x - width / 2, right = at.x + width / 2, top = at.y - tall / 2, bottom = at.y + tall / 2;
      context.fillStyle = LAYER_COLORS[layer.color];
      context.beginPath();
      context.moveTo(left + lean, top);
      context.lineTo(right + lean, top);
      context.lineTo(right - lean, bottom);
      context.lineTo(left - lean, bottom);
      context.closePath();
      context.fill();
      return { x: left - lean, y: top, width: width + 2 * lean, height: tall };
    }
    case "bigText":
    case "text":
      return drawText(context, layer, wordsOf(layer, values), at);
    case "cutout": {
      const picture = layer.assetId ? pictures.get(layer.assetId) : undefined;
      const width = (CUTOUT_WIDTH * layer.scale) / 100;
      const tall = width / (picture ? picture.width / picture.height : EMPTY_CUTOUT_SHAPE);
      const box = { x: at.x - width / 2, y: at.y - tall, width, height: tall };
      if (picture) drawPicture(context, picture, wholeOf(picture), box, scale);
      return box;
    }
    case "logo": {
      const picture = logos[layer.version];
      if (!picture) throw new Error(`The ${layer.version} logo was not loaded.`);
      const tall = (layer.size * picture.height) / picture.width;
      const box = { x: at.x - layer.size / 2, y: at.y - tall / 2, width: layer.size, height: tall };
      drawPicture(context, picture, wholeOf(picture), box, scale);
      return box;
    }
    case "texture":
      drawTexture(context, layer.amount / 100, layer.opacity / 100, height);
      return null;
    default: { const unreachable: never = layer; throw new Error(`Unknown layer: ${String(unreachable)}`); }
  }
}

/** Each picture's own half-size copy, so a much larger picture is reduced by halves and a preview that redraws does not make them again. */
const halves = new WeakMap<Picture, Picture>();
function drawPicture(context: Context, picture: Picture, from: Area, to: Area, scale: number): void {
  let source = picture, area = from;
  while (area.width > 2 * to.width * scale && source.width > 1 && source.height > 1) {
    const width = Math.ceil(source.width / 2), height = Math.ceil(source.height / 2);
    let half = halves.get(source);
    if (!half) {
      const smaller = newCanvas(width, height);
      smaller.context.drawImage(source, 0, 0, width, height);
      halves.set(source, half = smaller.canvas);
    }
    const across = width / source.width, down = height / source.height;
    area = { x: area.x * across, y: area.y * down, width: area.width * across, height: area.height * down };
    source = half;
  }
  context.drawImage(source, area.x, area.y, area.width, area.height, to.x, to.y, to.width, to.height);
}

/** The width a text may take: up to the margin on the side it grows to, from where it stands. */
function textRoom(layer: TextLayer, x: number): number {
  const toRight = CANVAS_WIDTH - TEXT_MARGIN - x;
  const room = layer.kind === "text" && layer.anchor === "start" ? toRight : 2 * Math.min(toRight, x - TEXT_MARGIN);
  return Math.min(Math.max(room, MIN_TEXT_ROOM), CANVAS_WIDTH - 2 * TEXT_MARGIN);
}

/** What people see as one letter: with its accents, and a flag or a joined emoji whole. Firefox before 125 knows only the accents. */
const lettersOf = (text: string): string[] =>
  typeof Intl.Segmenter === "function" ? Array.from(new Intl.Segmenter("en").segment(text), part => part.segment) : (text.match(/\P{M}\p{M}*/gu) ?? [text]);

function drawText(context: Context, layer: TextLayer, text: string, at: { x: number; y: number }): Area {
  const centered = layer.kind === "bigText" || layer.anchor === "middle";
  const left = (width: number) => (centered ? at.x - width / 2 : at.x);
  if (!text) {
    const width = Math.max(160, layer.size * 2.4);
    return { x: left(width), y: at.y - layer.size * 0.55, width, height: layer.size * 1.1 };
  }
  const font = fontOf(layer), weight = layer.kind === "text" ? layer.weight : 900;
  const setSize = (size: number) => { context.font = `${weight} ${size}px ${fontStack(font)}`; };
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  context.direction = "ltr";
  // Letter spacing is done here because not every browser's canvas has it.
  const letters = layer.kind === "text" && layer.track > 0 ? lettersOf(text) : [text];
  const spacing = layer.kind === "text" ? layer.track : 0;

  setSize(layer.size);
  const natural = context.measureText(text).width + spacing * (letters.length - 1);
  const shrink = Math.min(1, textRoom(layer, at.x) / natural);
  const size = layer.size * shrink, gap = spacing * shrink, width = natural * shrink;
  setSize(size);

  const outline = layer.kind === "bigText" && layer.outline;
  context.fillStyle = context.strokeStyle = LAYER_COLORS[layer.color];
  context.lineWidth = Math.max(3, size / 90);
  context.miterLimit = 4;
  const x = left(width), baseline = at.y + MIDDLE[font] * size;
  let before = "";
  letters.forEach((letter, index) => {
    // Measured from the start of the text, so the pairs of letters keep their own spacing.
    const offset = before ? context.measureText(before + letter).width - context.measureText(letter).width + gap * index : 0;
    if (outline) context.strokeText(letter, x + offset, baseline);
    else context.fillText(letter, x + offset, baseline);
    before += letter;
  });
  return { x, y: at.y - size * 0.55, width, height: size * 1.1 };
}

const GRAIN_SIDE = 512;
/** Measured from the demo: specks a little lighter than middle gray, so grain also lifts the picture slightly. */
const GRAIN_MIDDLE = 157, GRAIN_SPREAD = 33;
let grain: Picture | null = null;
/** Gray specks from a fixed seed: the same graphic always gives the same picture. */
function grainTile(): Picture {
  if (grain) return grain;
  const { canvas, context } = newCanvas(GRAIN_SIDE, GRAIN_SIDE);
  const image = context.createImageData(GRAIN_SIDE, GRAIN_SIDE);
  let seed = 8044;
  const random = () => { // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = image.data[i + 1] = image.data[i + 2] = Math.round(GRAIN_MIDDLE + ((random() + random() + random()) / 1.5 - 1) * GRAIN_SPREAD);
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return (grain = canvas);
}

function drawTexture(context: Context, amount: number, opacity: number, height: number): void {
  if (amount === 0) return;
  const pattern = context.createPattern(grainTile(), "repeat");
  if (!pattern) throw new Error("no grain pattern");
  context.globalCompositeOperation = "overlay";
  context.globalAlpha = opacity * amount * 0.6;
  context.fillStyle = pattern;
  context.fillRect(0, 0, CANVAS_WIDTH, height);

  // The darker edge is an oval of the canvas's own shape.
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = opacity * amount;
  context.scale(CANVAS_WIDTH, height);
  const edge = context.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, 0.75);
  edge.addColorStop(0.55, "#00000000");
  edge.addColorStop(1, "#00000080");
  context.fillStyle = edge;
  context.fillRect(0, 0, 1, 1);
}
