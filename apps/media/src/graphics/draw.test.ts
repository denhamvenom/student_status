import { describe, expect, it } from "vitest";
import { CANVAS_HEIGHTS, layersProblem } from "../../../../convex/lib/graphicLayers";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import type { Context, Picture } from "./canvas";
import { drawGraphic, missingFields, TEXT_MARGIN } from "./draw";
import { facesFor } from "./fonts";
import { STARTER_GRAPHICS } from "./starters";

type Call = { name: "fillText" | "strokeText" | "drawImage" | "fill" | "fillRect"; text?: string; x: number; size: number; alpha: number; color: string };

/** Writes down what is drawn. Every letter is half as wide as the text is high. */
function recorder(): { context: Context; calls: Call[] } {
  const calls: Call[] = [];
  const state = { font: "", globalAlpha: 1, fillStyle: "", strokeStyle: "" };
  const saved: (typeof state)[] = [];
  const size = () => Number(/([\d.]+)px/.exec(state.font)?.[1] ?? 0);
  const note = (name: Call["name"], color: string, x: number, text?: string) => { calls.push({ name, x, size: size(), alpha: state.globalAlpha, color, ...(text === undefined ? {} : { text }) }); };
  const context = Object.assign(state, {
    save: () => { saved.push({ font: state.font, globalAlpha: state.globalAlpha, fillStyle: state.fillStyle, strokeStyle: state.strokeStyle }); },
    restore: () => { Object.assign(state, saved.pop()); },
    scale: () => undefined, beginPath: () => undefined, moveTo: () => undefined, lineTo: () => undefined, closePath: () => undefined,
    measureText: (text: string) => ({ width: text.length * size() * 0.5 }),
    fillText: (text: string, x: number) => note("fillText", state.fillStyle, x, text),
    strokeText: (text: string, x: number) => note("strokeText", state.strokeStyle, x, text),
    drawImage: (_picture: unknown, _sx: number, _sy: number, _sw: number, _sh: number, x: number) => note("drawImage", "", x),
    fill: () => note("fill", state.fillStyle, 0),
    fillRect: (x: number) => note("fillRect", state.fillStyle, x),
  });
  return { context: context as unknown as Context, calls };
}

const base = { opacity: 100, hidden: false, locked: false, name: "Layer" };
const text = (id: number, words: string, more: Partial<Extract<GraphicLayer, { kind: "text" }>> = {}): GraphicLayer =>
  ({ ...base, id, kind: "text", text: words, weight: 700, upper: false, track: 0, anchor: "middle", size: 100, color: "white", x: 50, y: 50, ...more });
const big = (id: number, words: string, more: Partial<Extract<GraphicLayer, { kind: "bigText" }>> = {}): GraphicLayer =>
  ({ ...base, id, kind: "bigText", text: words, font: "display", outline: false, upper: false, size: 200, color: "gold", x: 50, y: 50, ...more });
const cutout = (id: number, assetId: string): GraphicLayer => ({ ...base, id, kind: "cutout", assetId: assetId as never, x: 50, y: 100, scale: 100 });
const PICTURE = { width: 820, height: 1000 } as Picture;

function drawn(layers: GraphicLayer[], values = {}) {
  const { context, calls } = recorder();
  const boxes = drawGraphic(context, { aspect: "4:5", layers, values }, new Map([["here", PICTURE]]), {}, 1);
  return { calls: calls.slice(1), boxes }; // The first is the base color.
}

describe("drawing a graphic", () => {
  it("draws first to last, and leaves out hidden layers and missing pictures", () => {
    const { calls, boxes } = drawn([big(1, "BACK"), cutout(2, "here"), text(3, "no", { hidden: true }), cutout(4, "gone"), text(5, "FRONT")]);
    expect(calls.map(call => call.text ?? call.name)).toEqual(["BACK", "drawImage", "FRONT"]);
    expect([...boxes.keys()]).toEqual([1, 2, 4, 5]); // the editor still gets a place for the missing picture
  });

  it("fades the tint together with its photo", () => {
    const photo: GraphicLayer = { ...base, id: 1, kind: "photo", assetId: "here" as never, tint: "purple", tintAmount: 50, opacity: 50 };
    const [picture, tint] = drawn([photo]).calls;
    // Half of (half photo, half tint) over the background: a quarter photo, a quarter tint, half background.
    expect(tint).toMatchObject({ alpha: 0.25, color: "#461D7C" });
    expect(picture.alpha * (1 - tint.alpha)).toBeCloseTo(0.25);
  });

  it.each([
    ["filled in", text(1, "{{event.name}}"), { "event.name": "Regional" }, { name: "fillText", text: "Regional" }],
    ["capitals, after filling", text(1, "at {{event.name}}", { upper: true }), { "event.name": "Regional" }, { name: "fillText", text: "AT REGIONAL" }],
    ["outline", big(1, "DAY", { outline: true, opacity: 80 }), {}, { name: "strokeText", text: "DAY", color: "#FDD023", alpha: 0.8 }],
    ["start", text(1, "abcd", { anchor: "start", x: 10 }), {}, { x: 108 }],
    ["middle", text(1, "abcd"), {}, { x: 440 }],
  ])("text: %s", (_name, layer, values, expected) => {
    expect(drawn([layer], values).calls).toEqual([expect.objectContaining(expected)]);
  });

  it("puts the spacing between letters, not after the last", () => {
    const { calls } = drawn([text(1, "abc", { track: 10 })]);
    expect(calls.map(call => [call.text, call.x])).toEqual([["a", 455], ["b", 515], ["c", 575]]);
  });

  it.each([
    ["joined emoji", "a👨‍👩‍👧b", ["a", "👨‍👩‍👧", "b"]],
    ["flags", "🇺🇸🇲🇽", ["🇺🇸", "🇲🇽"]],
    ["accents written apart", "e\u0301a", ["\u00e9", "a"]],
  ])("spacing keeps %s whole", (_name, words, letters) => {
    expect(drawn([text(1, words, { track: 10 })]).calls.map(call => call.text)).toEqual(letters);
  });

  it("shows the tint of a photo layer before there is a photo", () => {
    const photo: GraphicLayer = { ...base, id: 1, kind: "photo", tint: "purple", tintAmount: 50, opacity: 50 };
    expect(drawn([photo]).calls).toEqual([expect.objectContaining({ name: "fillRect", alpha: 0.25, color: "#461D7C" })]);
  });

  const LONG = "A very long name of an event that cannot fit";
  it.each([
    ["in the middle", text(1, LONG)],
    ["from the left", text(1, LONG, { anchor: "start", x: 10 })],
    ["off center", text(1, LONG, { x: 40 })],
    ["with spacing", text(1, LONG, { track: 20 })],
    ["big", big(1, "WORDSWORDS", { size: 1600 })],
  ])("makes text that is too wide smaller, inside the margins: %s", (_name, layer) => {
    const { calls, boxes } = drawn([layer]);
    const box = boxes.get(1);
    expect(calls.length).toBeGreaterThan(0);
    expect(box && box.x >= TEXT_MARGIN - 0.01 && box.x + box.width <= 1080 - TEXT_MARGIN + 0.01).toBe(true);
    const lastLetter = calls[calls.length - 1];
    expect(lastLetter.x + (lastLetter.text?.length ?? 0) * lastLetter.size * 0.5).toBeCloseTo((box?.x ?? 0) + (box?.width ?? 0));
  });

  it("names each missing field once, and none from a hidden layer", () => {
    expect(missingFields([text(1, "{{event.name}} {{event.days}}"), text(2, "{{event.name}}"), text(3, "{{sponsor.name}}", { hidden: true })], { "event.days": "09" })).toEqual(["event.name"]);
  });
});

it.each([
  ["plain", "interDisplay", "Match day", ["inter-latin-wght-normal.woff2", "inter-latin-standard-normal.woff2"]],
  ["accents beyond Western Europe", "inter", "Łódź", ["inter-latin-wght-normal.woff2", "inter-latin-ext-wght-normal.woff2"]],
  ["Inter behind Big Shoulders", "bigShoulders", "ŁO", ["inter-latin-wght-normal.woff2", "inter-latin-ext-wght-normal.woff2", "big-shoulders-display-latin-wght-normal.woff2"]],
] as const)("font files: %s", (_name, font, words, files) => {
  expect(facesFor(font, words).map(face => face.file)).toEqual(files);
});

describe("starter graphics", () => {
  it("the result graphic has a dark strip behind its light words and logo", () => {
    const { layers } = STARTER_GRAPHICS[0], HEIGHT = 1350;
    const strip = layers.findIndex(layer => layer.kind === "shape" && layer.color === "gray");
    const box = layers[strip];
    if (box.kind !== "shape") throw new Error("no strip");
    expect(box).toMatchObject({ width: 1080, locked: true, x: 50 });
    expect(strip).toBeLessThan(layers.findIndex(layer => layer.kind === "cutout"));
    const middle = (box.y / 100) * HEIGHT, top = middle - box.height / 2, bottom = middle + box.height / 2;
    for (const layer of layers) {
      const light = (layer.kind === "logo" && layer.version === "white") || (layer.kind === "text" && layer.color === "white") || layer.name === "Score";
      if (!light || !("size" in layer)) continue;
      const at = (layer.y / 100) * HEIGHT, half = layer.size / 2;
      expect([layer.name, at - half >= top, at + half <= bottom + 1]).toEqual([layer.name, true, true]);
    }
  });

  it.each(["match-day", "countdown"])("%s has one even shade over the whole photo, under everything else, in every shape", id => {
    const { layers } = STARTER_GRAPHICS.find(starter => starter.id === id)!;
    expect(layers[0].kind).toBe("photo");
    expect(layers[1]).toMatchObject({ kind: "shape", shape: "bar", x: 50, y: 50, width: 1080, height: 1920, locked: true });
    expect(layers.filter(layer => layer.kind === "shape" && layer.opacity < 100)).toHaveLength(1);
  });
  it.each(Object.values(CANVAS_HEIGHTS))("the gold strip of Match day reaches the bottom edge of a graphic %i high", height => {
    const strip = STARTER_GRAPHICS.find(starter => starter.id === "match-day")!.layers.find(layer => layer.name === "Gold strip")!;
    if (strip.kind !== "shape") throw new Error("no strip");
    expect((strip.y / 100) * height + strip.height / 2).toBeGreaterThanOrEqual(height);
  });

  it.each(STARTER_GRAPHICS.map(starter => [starter.name, starter] as const))("%s can be saved and holds nothing made up", (_name, starter) => {
    expect(layersProblem(starter.layers)).toBeNull();
    for (const layer of starter.layers) {
      if (layer.kind === "photo" || layer.kind === "cutout") expect(layer.assetId).toBeUndefined();
      if (layer.name === "Score" || layer.name === "Opponent") expect(layer).toMatchObject({ text: "" });
      if (layer.kind === "text" || layer.kind === "bigText") expect(layer.text).not.toMatch(/match\.|20\d\d/);
    }
  });
});
