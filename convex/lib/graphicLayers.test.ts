import { describe, expect, it } from "vitest";
import { layersProblem } from "./graphicLayers";
import type { GraphicLayer } from "./mediaValidators";

// Bounds are the M6 contract, "Layers".
type Of<Kind extends GraphicLayer["kind"]> = Extract<GraphicLayer, { kind: Kind }>;
const base = { id: 1, name: "Layer", opacity: 100, hidden: false, locked: false };
const layers: { [Kind in GraphicLayer["kind"]]: Of<Kind> } = {
  photo: { ...base, kind: "photo", tint: "purple", tintAmount: 20 },
  shape: { ...base, kind: "shape", shape: "slash", color: "gold", x: 81, y: 23, width: 150, height: 560, scale: 100 },
  bigText: { ...base, kind: "bigText", text: "W", font: "display", outline: false, upper: true, size: 1120, color: "purple", x: 50, y: 45 },
  text: { ...base, kind: "text", text: "{{event.name}} · {{event.days}}", weight: 700, upper: true, track: 6, anchor: "middle", size: 28, color: "gray", x: 50, y: 6.5 },
  cutout: { ...base, kind: "cutout", x: 50, y: 100, scale: 100 },
  logo: { ...base, kind: "logo", version: "white", size: 120, x: 50, y: 94.6 },
  texture: { ...base, kind: "texture", amount: 45 },
};
const ok = (layer: GraphicLayer) => layersProblem([layer]) === null;

describe("the numbers on a layer", () => {
  it.each<[GraphicLayer["kind"], string, number, number]>([
    ["photo", "opacity", 0, 100], ["photo", "tintAmount", 0, 90], ["shape", "scale", 20, 300], ["bigText", "size", 120, 1600], ["text", "size", 16, 260], ["text", "track", 0, 20],
    ["cutout", "scale", 30, 180], ["logo", "size", 60, 420], ["texture", "amount", 0, 100],
  ])("%s %s is %i to %i", (kind, key, min, max) => {
    const withValue = (value: number) => ok({ ...layers[kind], [key]: value } as GraphicLayer);
    expect([min, max].map(withValue)).toEqual([true, true]);
    expect([min - 1, max + 1, Number.NaN, Infinity].map(withValue)).toEqual([false, false, false, false]);
  });

  it.each(["shape", "bigText", "text", "cutout", "logo"] as const)("%s cannot be placed nowhere", kind => {
    expect(ok({ ...layers[kind], x: Number.NaN })).toBe(false);
    expect(ok({ ...layers[kind], y: 5000 })).toBe(false);
  });
});

it("says how to get back under the limit", () => {
  expect(layersProblem(Array.from({ length: 31 }, (_, id) => ({ ...layers.text, id })))).toBe("A graphic can have up to 30 layers. Delete some, then save again.");
});

describe("a set of layers", () => {
  const many = (count: number) => Array.from({ length: count }, (_, id) => ({ ...layers.text, id }));
  it.each<[string, GraphicLayer[], boolean]>([
    ["one of each kind", Object.values(layers).map((layer, id) => ({ ...layer, id })), true],
    ["30 layers", many(30), true],
    ["31 layers", many(31), false],
    ["none", [], false],
    ["the same id twice", [layers.photo, layers.logo], false],
    ["an id that is not a whole number", [{ ...layers.photo, id: 1.5 }], false],
    ["200 characters", [{ ...layers.text, text: "a".repeat(200) }], true],
    ["201 characters", [{ ...layers.text, text: "a".repeat(201) }], false],
    ["two lines", [{ ...layers.bigText, text: "MATCH\nDAY" }], false],
    ["an unknown field", [{ ...layers.text, text: "{{match.score}}" }], false],
    ["hidden characters", [{ ...layers.text, text: "Go\u202eVenom" }], false],
    ["a soft hyphen", [{ ...layers.text, text: "Go\u00adVenom" }], false],
    ["a Hangul filler", [{ ...layers.bigText, text: "\u3164" }], false],
    ["the flag of Wales", [{ ...layers.text, text: "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}" }], true],
    ["a layer without a name", [{ ...layers.logo, name: " " }], false],
  ])("%s", (_name, set, allowed) => { expect(layersProblem(set) === null).toBe(allowed); });
});
