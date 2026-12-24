import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { runJob } from "./engine";
import type { Job, Step } from "./jobs";

// The engine with a browser made of stand-ins: a decoder that reads the size from the header, canvases that only remember their size, and an
// encoder that writes what each test asks for. What real browsers do is checked with scripts/picture-check.

const segment = (marker: number, payload: readonly number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const JFIF = segment(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const EXIF = segment(0xe1, text("Exif\0\0MM")), PHOTOSHOP = segment(0xed, text("Photoshop 3.0\0")), COMMENT = segment(0xfe, text("hi"));
const jpeg = (width: number, height: number, extras: readonly number[] = []) => Uint8Array.from([
  0xff, 0xd8, ...JFIF, ...extras,
  ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]), ...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 0xff, 0xd9,
]);
const photo = (width: number, height: number) => new Blob([jpeg(width, height)], { type: "image/jpeg" });
function png(width: number, height: number): Blob {
  const bytes = new DataView(new ArrayBuffer(33));
  [0x89, ...text("PNG\r\n\x1a\n"), 0, 0, 0, 13, ...text("IHDR")].forEach((byte, at) => { bytes.setUint8(at, byte); });
  bytes.setUint32(16, width); bytes.setUint32(20, height); bytes.setUint8(24, 8); bytes.setUint8(25, 6);
  return new Blob([bytes.buffer], { type: "image/png" });
}

const IPHONE_CANVAS_LIMIT = 4096 * 4096;
let canvases: { width: number; height: number }[];
let draws: number[][];
let written: (width: number, height: number) => Uint8Array<ArrayBuffer>;

beforeEach(() => {
  canvases = [];
  draws = [];
  written = jpeg;
  vi.stubGlobal("OffscreenCanvas", class {
    width: number; height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; canvases.push({ width, height }); }
    getContext() {
      return new Proxy({ drawImage: (_picture: unknown, ...numbers: number[]) => { draws.push(numbers); } } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => undefined) });
    }
    convertToBlob() { return Promise.resolve(new Blob([written(this.width, this.height)], { type: "image/jpeg" })); }
  });
  // Safari 17.1 and older: any option it does not know makes the call fail, so no options at all is the only safe call.
  vi.stubGlobal("createImageBitmap", async (source: Blob | { width: number; height: number }, ...options: unknown[]) => {
    if (options.length > 0) throw new TypeError("Type error");
    if (!(source instanceof Blob)) return { width: source.width, height: source.height, close: () => undefined };
    const view = new DataView(await source.arrayBuffer());
    if (view.getUint8(0) === 0x89) return { width: view.getUint32(16), height: view.getUint32(20), close: () => undefined };
    const frame = 2 + JFIF.length + 4;
    return { width: view.getUint16(frame + 3), height: view.getUint16(frame + 1), close: () => undefined };
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const step: Step = () => Promise.resolve();
const feed = (file: Blob): Job => ({ kind: "photo", photo: file, target: "ig_feed" });
const base = { opacity: 100, hidden: false, locked: false, name: "Layer", assetId: "a" as never };
const background: GraphicLayer = { ...base, id: 1, kind: "photo", tint: "gold", tintAmount: 0 };
const cutout: GraphicLayer = { ...base, id: 2, kind: "cutout", x: 50, y: 100, scale: 180 };
const graphic = (file: Blob, ...layers: GraphicLayer[]): Job => ({ kind: "graphic", graphic: { aspect: "4:5", layers, values: {} }, pictures: new Map([["a", file]]) });

describe("what leaves the engine", () => {
  it("opens a photo in a browser that refuses decoder options, and takes out what Safari writes", async () => {
    written = (width, height) => jpeg(width, height, [...EXIF, ...PHOTOSHOP]);
    expect(await runJob(feed(photo(800, 1000)), step)).toMatchObject({ kind: "jpeg", width: 800, height: 1000, bytes: jpeg(800, 1000) });
  });

  it.each([
    ["anything the server would refuse", (width: number, height: number) => jpeg(width, height, COMMENT)],
    ["a picture of another size", (width: number, height: number) => jpeg(width, height - 1)],
    ["half a file", (width: number, height: number) => jpeg(width, height).slice(0, -2)],
  ])("holds back %s", async (_name, encoder) => {
    written = encoder;
    await expect(runJob(feed(photo(800, 1000)), step)).rejects.toMatchObject({ code: "refused" });
  });
});

describe("large pictures", () => {
  it.each([
    ["a phone’s 50-megapixel photo", 8160, 6144, true],
    ["exactly the limit", 8500, 6000, true],
    ["just over it", 8500, 6001, false],
  ])("%s", async (_name, width, height, opens) => {
    const result = runJob(feed(photo(width, height)), step);
    if (opens) expect(await result).toMatchObject({ width: 1440 });
    else await expect(result).rejects.toMatchObject({ code: "too_many_pixels" });
  });

  it.each([
    ["a panorama behind a graphic", graphic(photo(25000, 2000), background)],
    ["a panorama used twice", graphic(png(25000, 2000), background, cutout)],
    ["a very tall cut-out", graphic(png(1476, 30000), cutout)],
    ["a 48-megapixel background", graphic(photo(8064, 6048), background)],
    ["a panorama in the editor", { kind: "preview", picture: photo(25000, 2000), use: "photo" }],
    ["a very tall cut-out in the editor", { kind: "preview", picture: png(1476, 30000), use: "cutout" }],
    ["a 50-megapixel post", feed(photo(6144, 8160))],
  ] satisfies [string, Job][])("never needs a canvas an iPhone can't make: %s", async (_name, job) => {
    await runJob(job, step);
    expect(Math.max(...canvases.map(({ width, height }) => width * height))).toBeLessThanOrEqual(IPHONE_CANVAS_LIMIT);
  });

  it("cuts a background to the canvas before making it smaller", async () => {
    await runJob(graphic(photo(12000, 3000), background), step);
    expect(draws[0].slice(0, 4)).toEqual([4800, 0, 2400, 3000]); // the middle 4:5 of it
  });

  it.each([
    // Sharp on the tallest canvas (1080 x 1920) and nothing kept that no canvas shows: the widest is 1:1.
    ["a panorama as background", photo(12000, 3000), "photo", 1920, 1920],
    ["a small background", photo(600, 600), "photo", 600, 600],
    // The widest a cut-out can be is 180% of 820.
    ["a cut-out", png(3000, 1500), "cutout", 1476, 738],
  ] as const)("opens %s for the editor at the size its canvas needs", async (_name, picture, use, width, height) => {
    const output = await runJob({ kind: "preview", picture, use }, step);
    expect(output.kind === "preview" && [output.picture.width, output.picture.height]).toEqual([width, height]);
  });
});
