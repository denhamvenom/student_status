import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { checkCanvasJpeg } from "../../../../convex/lib/mediaSpec";
import { runOnPage } from "./browserRunner";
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
/** The color and box of every fill. */
let fills: unknown[][];
/** How many pictures were decoded from a file. */
let opened: number;
let written: (width: number, height: number) => Uint8Array<ArrayBuffer>;

beforeEach(() => {
  canvases = [];
  draws = [];
  fills = [];
  opened = 0;
  written = jpeg;
  vi.stubGlobal("OffscreenCanvas", class {
    width: number; height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; canvases.push({ width, height }); }
    getContext() {
      return fakeContext();
    }
    convertToBlob() { return Promise.resolve(new Blob([written(this.width, this.height)], { type: "image/jpeg" })); }
  });
  // Safari 17.1 and older: any option it does not know makes the call fail, so no options at all is the only safe call.
  vi.stubGlobal("createImageBitmap", async (source: Blob | { width: number; height: number }, ...options: unknown[]) => {
    if (options.length > 0) throw new TypeError("Type error");
    if (!(source instanceof Blob)) return { width: source.width, height: source.height, close: () => undefined };
    opened++;
    const view = new DataView(await source.arrayBuffer());
    if (view.getUint8(0) === 0x89) return { width: view.getUint32(16), height: view.getUint32(20), close: () => undefined };
    let frame = 2;
    while (view.getUint8(frame + 1) !== 0xc0) frame += 2 + view.getUint16(frame + 2);
    frame += 4; // past the marker and the length
    return { width: view.getUint16(frame + 3), height: view.getUint16(frame + 1), close: () => undefined };
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function fakeContext() {
  const target: Record<string, unknown> = { drawImage: (_picture: unknown, ...numbers: number[]) => { draws.push(numbers); } };
  target.fillRect = (...box: number[]) => { fills.push([target.fillStyle, ...box]); };
  return new Proxy(target, { get: (object, key: string) => object[key] ?? (() => undefined) });
}

/** The page's own engine, where there is no usable worker: a canvas element and `toBlob`. */
function onPage(): void {
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas = {
        width: 0, height: 0,
        getContext: () => { canvases.push(canvas); return fakeContext(); },
        toBlob: (done: (blob: Blob) => void) => { done(new Blob([written(canvas.width, canvas.height)], { type: "image/jpeg" })); },
      };
      return canvas;
    },
  });
}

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
    ["a square 48-megapixel phone photo", { kind: "phone", photo: photo(6900, 6900) }],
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

describe("a whole phone photo", () => {
  // Made-up words where a real photo has its place. Nothing here is a real location.
  const LOCATED = [...segment(0xe1, text("Exif\0\0MM GPSLatitude made-up")), ...segment(0xed, text("Photoshop 3.0\0made-up city")), ...segment(0xfe, text("made-up street"))];
  const phone = (file: Blob): Job => ({ kind: "phone", photo: file });
  const taken = () => new Blob([jpeg(8064, 6048, LOCATED)], { type: "image/jpeg" });

  it.each([
    ["in the worker", () => runJob(phone(taken()), step)],
    ["on the page", () => { onPage(); return runOnPage(phone(taken()), new AbortController().signal); }],
  ])("comes out whole and without its location %s", async (_name, run) => {
    written = (width, height) => jpeg(width, height, [...EXIF, ...PHOTOSHOP]); // what Safari writes
    const output = await run();
    if (output.kind !== "jpeg") throw new Error("not a JPEG");
    expect(output).toMatchObject({ width: 4096, height: 3072 });
    expect(output.bytes).toEqual(jpeg(4096, 3072));
    expect(checkCanvasJpeg(output.bytes)).toEqual({ ok: true, width: 4096, height: 3072 });
    expect(String.fromCharCode(...output.bytes)).not.toContain("made-up");
    expect(draws.at(-1)).toEqual([0, 0, 8064, 6048, 0, 0, 4096, 3072]); // the whole of it, uncropped
  });

  it("puts white behind the see-through parts of a PNG", async () => {
    await runJob(phone(png(900, 1200)), step);
    expect(fills).toEqual([["#FFFFFF", 0, 0, 900, 1200]]);
  });

  it("is refused before it is opened when it can't fit", async () => {
    await expect(runJob(phone(photo(319, 500)), step)).rejects.toMatchObject({ code: "bad_dimensions" });
    expect([opened, canvases.length]).toEqual([0, 0]);
  });

  it("is made smaller in the same quality steps as any saved picture, and held back when still over 8 MB", async () => {
    const tried: number[] = [];
    vi.stubGlobal("OffscreenCanvas", class {
      width: number; height: number;
      constructor(width: number, height: number) { this.width = width; this.height = height; }
      getContext() { return fakeContext(); }
      convertToBlob({ quality }: { quality: number }) { tried.push(quality); return Promise.resolve(new Blob([new Uint8Array(8_000_001)])); }
    });
    await expect(runJob(phone(photo(4000, 3000)), step)).rejects.toMatchObject({ code: "refused" });
    expect(tried).toEqual([0.92, 0.85, 0.75, 0.6]);
  });
});
