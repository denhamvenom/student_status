import { describe, expect, it } from "vitest";
import { CANVAS_JPEG_MAX_BYTES, checkCanvasJpeg, checkSourceImage, IMAGE_SOURCE_MAX_BYTES } from "./mediaSpec";

// Synthetic JPEG and PNG bytes. The rules are IMPLEMENTATION.md 6.3 rule 2 (A-Mb): only what a canvas encoder has to write.

const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const zeros = (length: number): number[] => new Array<number>(length).fill(0);

const SOI = [0xff, 0xd8], EOI = [0xff, 0xd9];
const jfif = (thumbX = 0, thumbY = 0, extra: number[] = []) => segment(0xe0, [...text("JFIF\0"), 1, 2, 0, 0, 1, 0, 1, thumbX, thumbY, ...extra]);
const JFIF = jfif();
const uint32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
/** A colour profile as far as the check reads one: its own length first, `acsp` at offset 36. */
const profile = (stated = 128, signature = "acsp") => [...uint32(stated), ...zeros(32), ...text(signature), ...zeros(128 - 40)];
const iccSegment = (body = profile(), sequence = 1, count = 1) => segment(0xe2, [...text("ICC_PROFILE\0"), sequence, count, ...body]);
const ICC = iccSegment();
const DQT = segment(0xdb, [0, ...new Array<number>(64).fill(16)]);
const frame = (marker: number, width: number, height: number) => segment(marker, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
const huffman = (table: number) => segment(0xc4, [table, 1, ...zeros(15), 0]);
const DRI = segment(0xdd, [0, 8]);
const SOS = segment(0xda, [1, 1, 0, 0, 63, 0]);
/** Entropy data with a stuffed FF and a restart marker, both part of the scan. */
const DATA = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

type Parts = { head: number[]; tables: number[]; firstScan: number[]; between: number[]; secondScan: number[]; tail: number[] };
const parts = (change: Partial<Parts> = {}): Parts => ({
  head: [...SOI, ...JFIF], tables: [...ICC, ...DQT, ...frame(0xc2, 640, 480), ...huffman(0), ...DRI], firstScan: [...SOS, ...DATA],
  between: huffman(0x10), secondScan: [...SOS, ...DATA], tail: EOI, ...change,
});
const build = (p: Parts) => Uint8Array.from([...p.head, ...p.tables, ...p.firstScan, ...p.between, ...p.secondScan, ...p.tail]);
const PROGRESSIVE = build(parts());
const BASELINE = Uint8Array.from([...SOI, ...JFIF, ...DQT, ...frame(0xc0, 1080, 1350), ...huffman(0), ...huffman(0x10), ...SOS, ...DATA, ...EOI]);

const png = (width: number, height: number, depth = 8, colour = 6) =>
  Uint8Array.from([0x89, ...text("PNG\r\n\x1a\n"), ...uint32(13), ...text("IHDR"), ...uint32(width), ...uint32(height), depth, colour, 0, 0, 0, ...uint32(0)]);

const FORBIDDEN: Array<[string, number[]]> = [
  ["APP1 Exif", segment(0xe1, [...text("Exif\0\0"), 1, 2, 3])],
  ["APP1 XMP", segment(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>"))],
  ["APP13 IPTC", segment(0xed, text("Photoshop 3.0\0"))],
  ["a comment", segment(0xfe, text("hello"))],
  ["APP14", segment(0xee, [...text("Adobe"), 0, 100, 0, 0, 0, 0, 1])],
  ["APP2 that is not a colour profile", segment(0xe2, text("MPF\0data"))],
  ["a second APP0", JFIF],
  ["APP15", segment(0xef, [1])],
];

describe("checkCanvasJpeg", () => {
  it.each([["baseline", BASELINE, 1080, 1350], ["progressive with two scans", PROGRESSIVE, 640, 480]])("accepts a %s canvas JPEG", (_label, bytes, width, height) => {
    expect(checkCanvasJpeg(bytes)).toEqual({ ok: true, width, height });
  });

  describe.each(FORBIDDEN)("with %s", (_label, extra) => {
    it.each<[string, Partial<Parts>]>([
      ["before the first scan", { tables: [...DQT, ...extra, ...frame(0xc2, 640, 480), ...huffman(0)] }],
      ["between scans", { between: [...huffman(0x10), ...extra] }],
      ["after the last scan", { tail: [...extra, ...EOI] }],
      ["after the end of the image", { tail: [...EOI, ...extra] }],
    ])("refuses it %s", (_where, change) => {
      expect(checkCanvasJpeg(build(parts(change)))).toEqual({ ok: false, code: "metadata_found" });
    });
  });

  it("allows a colour profile only before the first scan", () => {
    expect(checkCanvasJpeg(build(parts({ between: ICC })))).toEqual({ ok: false, code: "metadata_found" });
  });

  it.each<[string, Partial<Parts>, string]>([
    ["a JFIF thumbnail", { head: [...SOI, ...jfif(1, 1, [0, 0, 0])] }, "metadata_found"],
    ["bytes hidden in the JFIF header", { head: [...SOI, ...jfif(0, 0, [1, 2, 3])] }, "metadata_found"],
    ["an Exif segment first", { head: [...SOI, ...FORBIDDEN[0][1], ...JFIF] }, "metadata_found"],
    ["no JFIF header", { head: SOI }, "metadata_found"],
    ["one stray byte after the end", { tail: [...EOI, 0] }, "metadata_found"],
    ["bytes hidden after a quantisation table", { tables: [...segment(0xdb, [0, ...zeros(64), 7, 7]), ...frame(0xc2, 8, 8)] }, "bad_header"],
    ["bytes hidden after a Huffman table", { between: segment(0xc4, [0x10, 1, ...zeros(15), 0, 7]) }, "bad_header"],
    ["a long restart interval", { between: segment(0xdd, [0, 8, 1]) }, "bad_header"],
    ["a lossless frame", { tables: [...DQT, ...frame(0xc3, 8, 8)] }, "bad_header"],
    ["two frames", { between: frame(0xc2, 8, 8) }, "bad_header"],
    ["12-bit samples", { tables: [...DQT, ...segment(0xc2, [12, 0, 8, 0, 8, 1, 1, 0x11, 0])] }, "bad_header"],
    ["a scan naming a component the frame lacks", { firstScan: [...segment(0xda, [1, 9, 0, 0, 63, 0]), ...DATA] }, "bad_header"],
    ["a scan header naming no real table", { firstScan: [...segment(0xda, [1, 1, 0x77, 0, 63, 0]), ...DATA] }, "bad_header"],
    ["a scan before the frame", { tables: DQT }, "bad_header"],
    ["no width", { tables: [...DQT, ...frame(0xc0, 0, 8)] }, "bad_header"],
    ["too many pixels", { tables: [...DQT, ...frame(0xc0, 20000, 11000)] }, "bad_header"],
    ["no end marker", { tail: [] }, "bad_header"],
    ["junk between scans", { between: [1, 2, 3, 0xff, 0xd8] }, "bad_header"],
    ["no scan at all", { firstScan: [], between: [], secondScan: [] }, "bad_header"],
  ])("refuses %s", (_label, change, code) => {
    expect(checkCanvasJpeg(build(parts(change)))).toEqual({ ok: false, code });
  });

  it("accepts one small colour profile", () => {
    expect(checkCanvasJpeg(build(parts({ tables: [...iccSegment(), ...DQT, ...frame(0xc2, 640, 480), ...huffman(0)] })))).toEqual({ ok: true, width: 640, height: 480 });
  });

  it.each<[string, number[]]>([
    ["plain text in the segment", iccSegment(text("taken at home, 43.07 north, 89.40 west"))],
    ["a second colour profile", [...ICC, ...ICC]],
    ["part 2 of 2", iccSegment(profile(), 2, 2)],
    ["part 1 of 2", iccSegment(profile(), 1, 2)],
    ["a profile that states another length", iccSegment(profile(127))],
    ["bytes after the length the profile states", iccSegment([...profile(), 1, 2, 3])],
    ["no ICC signature", iccSegment(profile(128, "text"))],
    ["a segment that ends inside the header", segment(0xe2, text("ICC_PROFILE\0"))],
  ])("refuses %s", (_label, extra) => {
    expect(checkCanvasJpeg(build(parts({ tables: [...extra, ...DQT, ...frame(0xc2, 640, 480), ...huffman(0)] })))).toEqual({ ok: false, code: "metadata_found" });
  });

  it("refuses anything over 8 MB before reading it", () => {
    expect(checkCanvasJpeg(new Uint8Array(CANVAS_JPEG_MAX_BYTES + 1))).toEqual({ ok: false, code: "too_large" });
  });
});

describe("checkSourceImage", () => {
  it.each<[string, Uint8Array, string, number, number]>([
    ["a baseline JPEG", BASELINE, "image/jpeg", 1080, 1350],
    ["a progressive JPEG", PROGRESSIVE, "image/jpeg", 640, 480],
    ["a camera JPEG with EXIF", Uint8Array.from([...SOI, ...FORBIDDEN[0][1], ...DQT, ...frame(0xc0, 4032, 3024), ...SOS, ...DATA, ...EOI]), "image/jpeg", 4032, 3024],
    ["a PNG", png(800, 600), "image/png", 800, 600],
    ["the widest allowed PNG", png(30000, 3000), "image/png", 30000, 3000],
    ["a 108-megapixel phone photo", png(12000, 9000), "image/png", 12000, 9000],
    ["a 200-megapixel phone photo", png(16320, 12240), "image/png", 16320, 12240],
    ["exactly 210 megapixels", png(15000, 14000), "image/png", 15000, 14000],
  ])("accepts %s", (_label, bytes, mimeType, width, height) => {
    expect(checkSourceImage(bytes, mimeType)).toEqual({ ok: true, width, height });
  });

  it.each<[string, Uint8Array, string, string]>([
    ["a PNG claimed to be JPEG", png(8, 8), "image/jpeg", "bad_header"],
    ["a JPEG claimed to be PNG", BASELINE, "image/png", "bad_header"],
    ["another type", BASELINE, "image/gif", "type_not_allowed"],
    ["SVG", Uint8Array.from(text("<svg/>")), "image/svg+xml", "type_not_allowed"],
    ["nothing", new Uint8Array(0), "image/jpeg", "bad_header"],
    ["a JPEG with no frame", Uint8Array.from([...SOI, ...JFIF, ...EOI]), "image/jpeg", "bad_header"],
    ["a JPEG cut inside its frame", BASELINE.slice(0, SOI.length + JFIF.length + DQT.length + 6), "image/jpeg", "bad_header"],
    ["a JPEG with zero height", Uint8Array.from([...SOI, ...frame(0xc0, 8, 0)]), "image/jpeg", "bad_header"],
    ["a zero-width PNG", png(0, 8), "image/png", "bad_header"],
    ["a PNG wider than 30000", png(30001, 10), "image/png", "bad_header"],
    ["a PNG over 210 megapixels", png(15001, 14000), "image/png", "bad_header"],
    ["a PNG with an impossible bit depth", png(8, 8, 4, 2), "image/png", "bad_header"],
    ["a PNG cut short", png(8, 8).slice(0, 25), "image/png", "bad_header"],
  ])("refuses %s", (_label, bytes, mimeType, code) => {
    expect(checkSourceImage(bytes, mimeType)).toEqual({ ok: false, code });
  });

  it("refuses anything over 25 MB", () => {
    expect(checkSourceImage(new Uint8Array(IMAGE_SOURCE_MAX_BYTES + 1), "image/jpeg")).toEqual({ ok: false, code: "too_large" });
  });
});

describe("mediaSpec fuzz (6.3 rule 4)", () => {
  // A small seeded generator, so a failing case can be replayed.
  const prng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const seeds = [BASELINE, PROGRESSIVE, png(64, 64)];
  const checkAll = (bytes: Uint8Array) => {
    checkCanvasJpeg(bytes);
    checkSourceImage(bytes, "image/jpeg");
    checkSourceImage(bytes, "image/png");
  };

  it("never throws on random, truncated or mutated bytes, and finishes fast", () => {
    const random = prng(11);
    const below = (n: number) => Math.floor(random() * n);
    const started = performance.now();
    for (let round = 0; round < 4000; round++) {
      // Random bytes, heavy in FF and marker values so the walkers get past the first byte.
      const noise = Uint8Array.from({ length: below(200) }, () => (random() < 0.3 ? 0xff : random() < 0.3 ? 0xc0 + below(64) : below(256)));
      checkAll(noise);
      checkAll(Uint8Array.from([...SOI, ...JFIF, ...noise]));
      const seed = seeds[below(seeds.length)];
      checkAll(seed.slice(0, below(seed.length)));
      const mutated = seed.slice();
      mutated[below(mutated.length)] = random() < 0.5 ? 0xff : below(256);
      checkAll(mutated);
    }
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it("never accepts a canvas JPEG with an inserted APP1, APP13 or comment, at any byte position", () => {
    const inserted = [FORBIDDEN[0][1], FORBIDDEN[1][1], FORBIDDEN[2][1], FORBIDDEN[3][1]];
    for (const seed of [BASELINE, PROGRESSIVE]) {
      for (let at = 0; at <= seed.length; at++) {
        for (const extra of inserted) {
          const bytes = Uint8Array.from([...seed.slice(0, at), ...extra, ...seed.slice(at)]);
          expect(checkCanvasJpeg(bytes).ok, `inserted ${extra[1].toString(16)} at ${at} of ${seed.length}`).toBe(false);
        }
      }
    }
  });
});
