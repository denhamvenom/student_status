import { describe, expect, it } from "vitest";
import { cleanThumbnail, THUMBNAIL_MAX_BYTES } from "./driveThumbnail";
import { checkCanvasJpeg } from "./mediaSpec";
import { canvasJpeg } from "../../testImageBytes";

// Synthetic JPEG and PNG bytes. MARK stands for anything private (a place, a name) and may only ever sit in metadata.

const MARK = "GPSMARKER-43.0731N-89.4012W";
const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const zeros = (length: number): number[] => new Array<number>(length).fill(0);
const uint32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const holds = (bytes: Uint8Array, value = MARK) => {
  const wanted = text(value);
  return bytes.some((_, at) => wanted.every((byte, i) => bytes[at + i] === byte));
};

// ---------- JPEG builders ----------

const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const SOI = [0xff, 0xd8], EOI = [0xff, 0xd9];
const jfif = (thumbX = 0, thumbY = 0, extra: number[] = []) => segment(0xe0, [...text("JFIF\0"), 1, 2, 0, 0, 1, 0, 1, thumbX, thumbY, ...extra]);
const profile = (stated = 128, signature = "acsp") => [...uint32(stated), ...zeros(32), ...text(signature), ...zeros(128 - 40)];
const iccSegment = (body = profile(), sequence = 1, count = 1) => segment(0xe2, [...text("ICC_PROFILE\0"), sequence, count, ...body]);
const DQT = segment(0xdb, [0, ...new Array<number>(64).fill(16)]);
const frame = (marker: number, width: number, height: number) => segment(marker, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
const huffman = (table: number) => segment(0xc4, [table, 1, ...zeros(15), 0]);
const SOS = segment(0xda, [1, 1, 0, 0, 63, 0]);
/** Entropy data with a stuffed FF and a restart marker, both part of the scan. */
const DATA = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

/** The picture parts of a progressive JPEG, one entry per segment or scan. */
const PICTURE = [DQT, frame(0xc2, 320, 240), huffman(0), [...SOS, ...DATA], huffman(0x10), [...SOS, ...DATA]];
const jpeg = (...body: number[][]) => Uint8Array.from([SOI, ...body, EOI].flat());
const PLAIN = jpeg(jfif(), ...PICTURE);

const METADATA: Array<[string, number[]]> = [
  ["APP1 Exif with GPS", segment(0xe1, [...text("Exif\0\0MM\0*"), ...text(MARK)])],
  ["APP1 XMP", segment(0xe1, text(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${MARK}</x:xmpmeta>`))],
  ["APP13 IPTC", segment(0xed, text(`Photoshop 3.0\0${MARK}`))],
  ["a comment", segment(0xfe, text(MARK))],
  ["APP2 that is not a colour profile", segment(0xe2, text(`MPF\0${MARK}`))],
  ["APP14", segment(0xee, text(`Adobe${MARK}`))],
  ["APP15", segment(0xef, text(MARK))],
  ["a JFIF header with a thumbnail", jfif(9, 1, text(MARK))],
];

/** The output is SOI, one 14-byte JFIF header with no thumbnail, then exactly `after`. */
function expectClean(input: Uint8Array, after: number[], size = { width: 320, height: 240 }) {
  const result = cleanThumbnail(input);
  expect(result).toMatchObject({ ok: true, mimeType: "image/jpeg", ...size });
  if (!result.ok) return;
  const out = [...result.bytes];
  expect(out.slice(0, 11)).toEqual([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...text("JFIF\0")]);
  expect(out.slice(18, 20)).toEqual([0, 0]);
  expect(out.slice(20)).toEqual(after);
  expect(holds(result.bytes)).toBe(false);
}
const CLEAN = [...PICTURE.flat(), ...EOI];

describe("cleanThumbnail: JPEG", () => {
  it("keeps the tables, frame and scans of a plain progressive JPEG byte for byte", () => {
    expectClean(PLAIN, CLEAN);
  });

  it("adds the JFIF header when there is none", () => {
    expectClean(jpeg(...PICTURE), CLEAN);
  });

  describe.each(METADATA)("with %s", (_label, extra) => {
    // Every boundary: before the first header, among the tables, between the scans of the progressive picture, before the end.
    it.each(Array.from({ length: PICTURE.length + 1 }, (_, at) => at))("removes it before picture part %i", at => {
      expectClean(jpeg(jfif(), ...PICTURE.slice(0, at), extra, ...PICTURE.slice(at)), CLEAN);
    });

    it("removes it ahead of the JFIF header and after the end of the image", () => {
      expectClean(jpeg(extra, jfif(), ...PICTURE), CLEAN);
      expectClean(Uint8Array.from([...PLAIN, ...extra]), CLEAN);
    });
  });

  it("removes all of them at once, with fill bytes and junk after the end", () => {
    const all = METADATA.map(([, extra]) => extra);
    expectClean(Uint8Array.from([...jpeg(...all, [0xff, 0xff], ...PICTURE.flatMap(part => [...all, part]), ...all), ...text(MARK), ...EOI]), CLEAN);
  });

  it("keeps one colour profile, right after the JFIF header", () => {
    const icc = iccSegment();
    expectClean(jpeg(jfif(), METADATA[0][1], DQT, icc, ...PICTURE.slice(1)), [...icc, ...CLEAN]);
  });

  it("keeps only the first good colour profile", () => {
    const first = iccSegment();
    const second = iccSegment([...uint32(128 + MARK.length), ...profile().slice(4), ...text(MARK)]);
    expectClean(jpeg(jfif(), first, second, ...PICTURE), [...first, ...CLEAN]);
  });

  it.each<[string, number[]]>([
    ["no ICC signature", iccSegment([...profile(128, "text").slice(0, 100), ...text(MARK)])],
    ["a wrong stated length", iccSegment([...profile(), ...text(MARK)])],
    ["only part 1 of 2", iccSegment([...uint32(128 + MARK.length), ...profile().slice(4), ...text(MARK)], 1, 2)],
    ["nothing but a name", segment(0xe2, text(`ICC_PROFILE\0${MARK}`))],
  ])("drops a colour profile with %s", (_label, broken) => {
    expectClean(jpeg(jfif(), broken, ...PICTURE), CLEAN);
  });

  it("drops a colour profile that comes after the first scan", () => {
    expectClean(jpeg(jfif(), ...PICTURE.slice(0, 4), iccSegment(), ...PICTURE.slice(4)), CLEAN);
  });

  it.each<[string, Uint8Array]>([
    ["no end marker", PLAIN.slice(0, -2)],
    ["no frame", jpeg(jfif(), DQT)],
    ["no scan", jpeg(jfif(), DQT, frame(0xc0, 8, 8))],
    ["a lossless frame", jpeg(jfif(), frame(0xc3, 8, 8), [...SOS, ...DATA])],
    ["no width", jpeg(jfif(), frame(0xc0, 0, 8), [...SOS, ...DATA])],
    ["junk between segments", jpeg(jfif(), [1, 2, 3], ...PICTURE)],
    ["a segment longer than the file", Uint8Array.from([...SOI, 0xff, 0xe1, 0xff, 0xff, 1, 2])],
    ["only a start marker", Uint8Array.from([...SOI, 0xff])],
  ])("refuses %s", (_label, bytes) => {
    expect(cleanThumbnail(bytes)).toEqual({ ok: false });
  });
});

// ---------- PNG builders ----------

/** The PNG CRC, bit by bit. */
const crc = (bytes: number[]) => {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return ~value >>> 0;
};
const chunk = (type: string, data: number[] = []) => [...uint32(data.length), ...text(type), ...data, ...uint32(crc([...text(type), ...data]))];
const badCrc = (bytes: number[]) => [...bytes.slice(0, -1), bytes[bytes.length - 1] ^ 1];
const SIGNATURE = [0x89, ...text("PNG\r\n\x1a\n")];
const png = (...chunks: number[][]) => Uint8Array.from([SIGNATURE, ...chunks].flat());

const IHDR = chunk("IHDR", [...uint32(320), ...uint32(240), 8, 6, 0, 0, 0]);
const SRGB = chunk("sRGB", [0]), GAMA = chunk("gAMA", uint32(45455)), PHYS = chunk("pHYs", [...uint32(2835), ...uint32(2835), 1]);
const IDAT1 = chunk("IDAT", [0x78, 0x9c, 1, 2, 3]), IDAT2 = chunk("IDAT", [4, 5, 6]);
const IEND = chunk("IEND");
const PNG_PARTS = [IHDR, SRGB, GAMA, PHYS, IDAT1, IDAT2, IEND];
const PNG_PLAIN = png(...PNG_PARTS);

const PNG_METADATA: Array<[string, number[]]> = [
  ["tEXt", chunk("tEXt", text(`Comment\0${MARK}`))],
  ["iTXt", chunk("iTXt", text(`XML:com.adobe.xmp\0\0\0\0\0${MARK}`))],
  ["zTXt", chunk("zTXt", text(`Comment\0\0${MARK}`))],
  ["eXIf", chunk("eXIf", text(`MM\0*${MARK}`))],
  ["tIME", chunk("tIME", text(MARK))],
  ["iCCP", chunk("iCCP", text(`profile\0\0${MARK}`))],
  ["tRNS", chunk("tRNS", text(MARK))],
  ["an unknown ancillary chunk", chunk("vpAg", text(MARK))],
];

function expectPng(input: Uint8Array, expected: Uint8Array) {
  const result = cleanThumbnail(input);
  expect(result).toMatchObject({ ok: true, mimeType: "image/png", width: 320, height: 240 });
  if (!result.ok) return;
  expect([...result.bytes]).toEqual([...expected]);
  expect(holds(result.bytes)).toBe(false);
}

describe("cleanThumbnail: PNG", () => {
  it("has the published CRC of an empty IEND chunk in its test builder", () => {
    expect(IEND.slice(-4)).toEqual([0xae, 0x42, 0x60, 0x82]);
  });

  it("keeps the allowed chunks byte for byte", () => {
    expectPng(PNG_PLAIN, PNG_PLAIN);
  });

  it("keeps a palette", () => {
    const palette = png(chunk("IHDR", [...uint32(320), ...uint32(240), 8, 3, 0, 0, 0]), chunk("PLTE", [1, 2, 3, 4, 5, 6]), IDAT1, IEND);
    expectPng(palette, palette);
  });

  describe.each(PNG_METADATA)("with %s", (_label, extra) => {
    // After IHDR, among the colour chunks, just before the data and just before the end.
    it.each([1, 2, 3, 4, 6])("removes it before chunk %i", at => {
      expectPng(png(...PNG_PARTS.slice(0, at), extra, ...PNG_PARTS.slice(at)), PNG_PLAIN);
    });

    it("removes it even when its CRC is wrong", () => {
      expectPng(png(IHDR, badCrc(extra), ...PNG_PARTS.slice(1)), PNG_PLAIN);
    });

    it("removes it after IEND", () => {
      expectPng(png(...PNG_PARTS, extra), PNG_PLAIN);
    });
  });

  it("drops loose bytes after IEND", () => {
    expectPng(Uint8Array.from([...PNG_PLAIN, ...text(MARK)]), PNG_PLAIN);
  });

  it("drops a repeated or late colour or density chunk", () => {
    expectPng(png(IHDR, SRGB, SRGB, GAMA, GAMA, PHYS, PHYS, IDAT1, IDAT2, GAMA, SRGB, PHYS, IEND), PNG_PLAIN);
  });

  it.each<[string, number[][]]>([
    ["a bad IHDR CRC", [badCrc(IHDR), IDAT1, IEND]],
    ["a bad sRGB CRC", [IHDR, badCrc(SRGB), IDAT1, IEND]],
    ["a bad gAMA CRC", [IHDR, badCrc(GAMA), IDAT1, IEND]],
    ["a bad pHYs CRC", [IHDR, badCrc(PHYS), IDAT1, IEND]],
    ["a bad PLTE CRC", [IHDR, badCrc(chunk("PLTE", [1, 2, 3])), IDAT1, IEND]],
    ["a bad IDAT CRC", [IHDR, badCrc(IDAT1), IEND]],
    ["a bad IEND CRC", [IHDR, IDAT1, badCrc(IEND)]],
    ["IHDR not first", [SRGB, IHDR, IDAT1, IEND]],
    ["a metadata chunk before IHDR", [PNG_METADATA[0][1], IHDR, IDAT1, IEND]],
    ["two IHDR", [IHDR, IHDR, IDAT1, IEND]],
    ["two PLTE", [IHDR, chunk("PLTE", [1, 2, 3]), chunk("PLTE", [1, 2, 3]), IDAT1, IEND]],
    ["PLTE after the data", [IHDR, IDAT1, chunk("PLTE", [1, 2, 3]), IEND]],
    ["a PLTE that is not whole colours", [IHDR, chunk("PLTE", [1, 2, 3, 4]), IDAT1, IEND]],
    ["IDAT split by a kept chunk", [IHDR, IDAT1, GAMA, IDAT2, IEND]],
    ["IDAT split by a dropped chunk", [IHDR, IDAT1, PNG_METADATA[0][1], IDAT2, IEND]],
    ["no IDAT", [IHDR, IEND]],
    ["no IEND", [IHDR, IDAT1]],
    ["IEND with data", [IHDR, IDAT1, chunk("IEND", [1])]],
    ["a short IHDR", [chunk("IHDR", zeros(12)), IDAT1, IEND]],
    ["a long sRGB", [IHDR, chunk("sRGB", [0, 0]), IDAT1, IEND]],
    ["a long gAMA", [IHDR, chunk("gAMA", zeros(5)), IDAT1, IEND]],
    ["a long pHYs", [IHDR, chunk("pHYs", zeros(10)), IDAT1, IEND]],
    ["an unknown critical chunk", [IHDR, chunk("ABCD", text(MARK)), IDAT1, IEND]],
    ["a chunk name that is not letters", [IHDR, chunk("ab1d"), IDAT1, IEND]],
    ["a chunk longer than the file", [IHDR, [0xff, 0xff, 0xff, 0xff, ...text("tEXt"), 0, 0, 0, 0]]],
    ["no width", [chunk("IHDR", [...uint32(0), ...uint32(240), 8, 6, 0, 0, 0]), IDAT1, IEND]],
    ["too wide", [chunk("IHDR", [...uint32(30001), ...uint32(10), 8, 6, 0, 0, 0]), IDAT1, IEND]],
    ["an impossible bit depth", [chunk("IHDR", [...uint32(8), ...uint32(8), 4, 2, 0, 0, 0]), IDAT1, IEND]],
  ])("refuses %s", (_label, chunks) => {
    expect(cleanThumbnail(png(...chunks))).toEqual({ ok: false });
  });
});

// ---------- Type and size ----------

describe("cleanThumbnail: type and size", () => {
  it.each<[string, number[]]>([
    ["nothing", []],
    ["one byte", [0xff]],
    ["a GIF", text("GIF89a\x01\0\x01\0")],
    ["a WebP", text("RIFF\0\0\0\0WEBPVP8 ")],
    ["SVG", text("<svg/>")],
    ["a bare PNG signature", SIGNATURE],
    ["a damaged PNG signature", [0x88, ...PNG_PLAIN.slice(1)]],
    ["a JPEG behind a stray byte", [0, ...PLAIN]],
  ])("refuses %s", (_label, bytes) => {
    expect(cleanThumbnail(Uint8Array.from(bytes))).toEqual({ ok: false });
  });

  /** A JPEG of exactly `total` bytes: one scan, padded with entropy data. */
  const sizedJpeg = (total: number, head: number[] = jfif()) => {
    const start = [...SOI, ...head, ...DQT, ...frame(0xc0, 320, 240), ...huffman(0), ...SOS];
    return Uint8Array.from([...start, ...new Array<number>(total - start.length - 2).fill(0x12), ...EOI]);
  };
  const sizedPng = (total: number) => png(IHDR, chunk("IDAT", zeros(total - png(IHDR, chunk("IDAT"), IEND).length)), IEND);

  it("caps a JPEG at exactly the limit", () => {
    expect(cleanThumbnail(sizedJpeg(THUMBNAIL_MAX_BYTES)).ok).toBe(true);
    expect(cleanThumbnail(sizedJpeg(THUMBNAIL_MAX_BYTES + 1)).ok).toBe(false);
  });

  it("caps a PNG at exactly the limit", () => {
    expect(sizedPng(THUMBNAIL_MAX_BYTES).length).toBe(THUMBNAIL_MAX_BYTES);
    expect(cleanThumbnail(sizedPng(THUMBNAIL_MAX_BYTES)).ok).toBe(true);
    expect(cleanThumbnail(sizedPng(THUMBNAIL_MAX_BYTES + 1)).ok).toBe(false);
  });

  it.each([[1024, 1024, true], [1025, 10, false], [10, 1025, false]])("a preview of %i by %i pixels is kept: %s", (width, height, kept) => {
    expect(cleanThumbnail(canvasJpeg(width, height)).ok).toBe(kept);
    expect(cleanThumbnail(png(chunk("IHDR", [...uint32(width), ...uint32(height), 8, 6, 0, 0, 0]), IDAT1, IEND)).ok).toBe(kept);
  });

  it("caps the output too: the added JFIF header counts", () => {
    const fits = cleanThumbnail(sizedJpeg(THUMBNAIL_MAX_BYTES - 18, []));
    expect(fits.ok && fits.bytes.length).toBe(THUMBNAIL_MAX_BYTES);
    expect(cleanThumbnail(sizedJpeg(THUMBNAIL_MAX_BYTES - 17, [])).ok).toBe(false);
  });

  it("refuses an input over the limit even when little of it is picture", () => {
    const comments = new Array<number[]>(4).fill(segment(0xfe, zeros(60_000)));
    expect(cleanThumbnail(jpeg(jfif(), ...comments, ...PICTURE))).toEqual({ ok: false });
  });

  it("stays quick on the worst inputs under the limit", () => {
    const started = performance.now();
    const fill = new Array<number>(199_000).fill(0xff);
    cleanThumbnail(Uint8Array.from([...SOI, ...fill]));
    cleanThumbnail(jpeg(jfif(), fill, ...PICTURE));
    expectClean(jpeg(jfif(), new Array<number[]>(45_000).fill(segment(0xfe, [])).flat(), ...PICTURE), CLEAN);
    expectPng(png(IHDR, new Array<number[]>(15_000).fill(chunk("teSt")).flat(), ...PNG_PARTS.slice(1)), PNG_PLAIN);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

// ---------- Fuzz ----------

describe("cleanThumbnail: fuzz", () => {
  // A small seeded generator (mulberry32), so a failing case can be replayed from its seed and round.
  const generator = (seed: number) => {
    let state = seed;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
    };
    const below = (n: number) => Math.floor(random() * n);
    return { random, below, bytes: (length: number) => Array.from({ length }, () => below(256)) };
  };

  /** Allowed chunks only, from IHDR to an IEND that ends the file, read without the cleaner's own reader. */
  const onlyAllowedChunks = (bytes: Uint8Array) => {
    const names: string[] = [];
    let at = 8;
    while (at + 12 <= bytes.length) {
      names.push(String.fromCharCode(...bytes.slice(at + 4, at + 8)));
      at += 12 + bytes.slice(at, at + 4).reduce((length, byte) => length * 256 + byte, 0);
    }
    return at === bytes.length && names[0] === "IHDR" && names.indexOf("IEND") === names.length - 1
      && names.every(name => ["IHDR", "PLTE", "IDAT", "IEND", "sRGB", "gAMA", "pHYs"].includes(name));
  };

  /** What must hold for any input. `markMayStay` is for inputs whose damage turned metadata into picture data. */
  function check(input: Uint8Array, label: string, markMayStay = false) {
    let result: ReturnType<typeof cleanThumbnail>;
    try {
      result = cleanThumbnail(input);
    } catch (error) {
      throw new Error(`${label}: threw ${String(error)}`, { cause: error });
    }
    if (!result.ok) return result;
    expect(result.bytes.length, label).toBeLessThanOrEqual(THUMBNAIL_MAX_BYTES);
    if (result.mimeType === "image/jpeg") expect(checkCanvasJpeg(result.bytes).ok, label).toBe(true);
    else expect(onlyAllowedChunks(result.bytes), label).toBe(true);
    if (!markMayStay) expect(holds(result.bytes), label).toBe(false);
    return result;
  }

  const note = segment(0xfe, text(MARK));
  const DIRTY_JPEG_PARTS = [
    jfif(9, 1, text(MARK)), METADATA[0][1], iccSegment(), DQT, frame(0xc2, 320, 240), huffman(0), [...SOS, ...DATA], note, huffman(0x10), [...SOS, ...DATA], METADATA[2][1],
  ];
  const DIRTY_JPEG = jpeg(...DIRTY_JPEG_PARTS);
  const DIRTY_PNG = png(IHDR, PNG_METADATA[0][1], SRGB, PNG_METADATA[3][1], GAMA, PHYS, IDAT1, IDAT2, PNG_METADATA[1][1], IEND);
  /** Where the FF and marker code of each metadata segment sit. Damage there makes its content part of the scan before it, which no cleaner can tell apart. */
  const metadataMarkers = new Set<number>();
  DIRTY_JPEG_PARTS.reduce((at, part) => {
    if (holds(Uint8Array.from(part))) metadataMarkers.add(at).add(at + 1);
    return at + part.length;
  }, SOI.length);

  it("survives random bytes", () => {
    const { random, below, bytes } = generator(101);
    for (let round = 0; round < 3000; round++) {
      // Heavy in FF and marker values so the walkers get past the first bytes.
      const noise = Array.from({ length: below(200) }, () => (random() < 0.3 ? 0xff : random() < 0.3 ? 0xc0 + below(64) : below(256)));
      for (const head of [[], SOI, [...SOI, ...jfif()], SIGNATURE, [...SIGNATURE, ...IHDR]]) {
        check(Uint8Array.from([...head, ...noise]), `random bytes, seed 101, round ${round}, head of ${head.length}`);
      }
      check(Uint8Array.from(bytes(below(64))), `uniform bytes, seed 101, round ${round}`);
    }
  });

  it("survives flipped bytes in valid files", () => {
    const { below } = generator(202);
    let accepted = 0;
    for (let round = 0; round < 4000; round++) {
      for (const [name, seed, guarded] of [["JPEG", DIRTY_JPEG, metadataMarkers], ["PNG", DIRTY_PNG, new Set<number>()]] as const) {
        const mutated = seed.slice();
        let markMayStay = false;
        for (let flip = below(3) + 1; flip > 0; flip--) {
          const at = below(mutated.length);
          markMayStay ||= guarded.has(at);
          mutated[at] = below(4) === 0 ? 0xff : below(256);
        }
        if (check(mutated, `${name} flips, seed 202, round ${round}`, markMayStay).ok) accepted++;
      }
    }
    // The property is only tested if a good share of damaged files still gets through.
    expect(accepted).toBeGreaterThan(400);
  });

  it.each<[string, Uint8Array]>([["JPEG", DIRTY_JPEG], ["PNG", DIRTY_PNG]])("refuses a %s cut at every length", (name, file) => {
    expect(check(file, `whole ${name}`).ok).toBe(true);
    for (let length = 0; length < file.length; length++) {
      expect(check(file.slice(0, length), `${name} cut to ${length}`).ok, `${name} cut to ${length}`).toBe(false);
    }
  });

  it("removes random metadata inserted at any boundary, and gives the same picture", () => {
    const { below, bytes } = generator(303);
    const cleaned = (file: Uint8Array) => {
      const result = cleanThumbnail(file);
      return result.ok ? [...result.bytes] : null;
    };
    const jpegWanted = cleaned(DIRTY_JPEG), pngWanted = cleaned(DIRTY_PNG);
    expect(jpegWanted).not.toBeNull();
    expect(pngWanted).not.toBeNull();
    // PNG: not before IHDR and not between the two IDATs, where any chunk breaks the file.
    const pngParts = [IHDR, SRGB, GAMA, PHYS, [...IDAT1, ...IDAT2], IEND];
    for (let round = 0; round < 1500; round++) {
      const marker = [0xe1, 0xe3, 0xed, 0xef, 0xfe][below(5)];
      const extra = segment(marker, [...bytes(below(40)), ...text(MARK), ...bytes(below(40))]);
      const at = below(DIRTY_JPEG_PARTS.length + 1);
      const withSegment = jpeg(...DIRTY_JPEG_PARTS.slice(0, at), extra, ...DIRTY_JPEG_PARTS.slice(at));
      expect(cleaned(withSegment), `JPEG insert, seed 303, round ${round}`).toEqual(jpegWanted);

      const type = ["teXt", "exIf", "prVt", "tIME"][below(4)];
      const where = 1 + below(pngParts.length - 1);
      const withChunk = png(...pngParts.slice(0, where), chunk(type, [...bytes(below(40)), ...text(MARK)]), ...pngParts.slice(where));
      expect(cleaned(withChunk), `PNG insert, seed 303, round ${round}`).toEqual(pngWanted);
    }
  });

  it("survives segments and chunks inserted at any byte position", () => {
    const { below, bytes } = generator(404);
    for (let round = 0; round < 3000; round++) {
      // Any marker with a length, with a random payload. Inside a table it becomes table data, so the mark is left out here.
      const extra = segment(0xc0 + below(63), bytes(below(80)));
      const at = below(DIRTY_JPEG.length + 1);
      check(Uint8Array.from([...DIRTY_JPEG.slice(0, at), ...extra, ...DIRTY_JPEG.slice(at)]), `segment at any byte, seed 404, round ${round}`, metadataMarkers.has(at - 1));

      // In a PNG a misplaced chunk breaks a CRC or stands as its own chunk, so the mark never gets into a kept one.
      const inserted = chunk(["teXt", "IDAT", "gAMA", "PLTE", "QqQq", "IEND"][below(6)], below(2) ? text(MARK) : bytes(below(20)));
      const where = below(DIRTY_PNG.length + 1);
      const file = Uint8Array.from([...DIRTY_PNG.slice(0, where), ...inserted, ...DIRTY_PNG.slice(where)]);
      const result = check(file, `chunk at any byte, seed 404, round ${round}`, true);
      // A kept chunk name is the sender's own picture data; every other name must be gone.
      if (result.ok && !["IDAT", "gAMA", "PLTE"].some(name => holds(Uint8Array.from(inserted.slice(4, 8)), name))) {
        expect(holds(result.bytes), `chunk at any byte, seed 404, round ${round}`).toBe(false);
      }
    }
  });
});
