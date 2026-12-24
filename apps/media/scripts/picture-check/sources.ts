import type { Source } from "./names";

// Made-up source pictures. Each shows the same card the right way up: blue at the top, green at the bottom, a red square on the left.
// The cards are plain so the results are small files.

type Size = { width: number; height: number };
/** The upright size of each card. The photos are stored turned, with Orientation 6. */
export const CARD_SIZES: Record<Source, Size> = {
  exif: { width: 600, height: 750 },
  large: { width: 3024, height: 4032 },
  png: { width: 700, height: 700 },
  huge: { width: 6048, height: 8064 },
};

/** This browser can't make a picture this large, so there is nothing to test with. */
export class TooLargeToMake extends Error {}

function card({ width, height }: Size, seeThrough: boolean, turned: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  // Orientation 6 means "turn this a quarter clockwise to see it": the stored picture is the card turned the other way.
  canvas.width = turned ? height : width;
  canvas.height = turned ? width : height;
  const context = canvas.getContext("2d");
  if (!context) throw new TooLargeToMake();
  if (turned) { context.translate(0, width); context.rotate(-Math.PI / 2); }
  if (!seeThrough) { context.fillStyle = "#e8e4f0"; context.fillRect(0, 0, width, height); }
  context.fillStyle = "#2050d0"; context.fillRect(width * 0.2, height * 0.2, width * 0.6, height * 0.15);
  context.fillStyle = "#20a050"; context.fillRect(width * 0.2, height * 0.65, width * 0.6, height * 0.15);
  context.fillStyle = "#d02020"; context.fillRect(width * 0.3, height * 0.42, width * 0.12, height * 0.16);
  // Thin slanted lines show jagged edges after a large reduction.
  context.strokeStyle = "#222"; context.lineWidth = width / 400;
  for (let i = 0; i < 8; i++) { context.beginPath(); context.moveTo(width * (0.5 + i * 0.03), height * 0.42); context.lineTo(width * (0.53 + i * 0.03), height * 0.58); context.stroke(); }
  // A canvas over the browser's limit stays empty without an error. The middle of the card's blue bar tells.
  const [x, y] = turned ? [height * 0.275, width * 0.5] : [width * 0.5, height * 0.275];
  if (context.getImageData(Math.round(x), Math.round(y), 1, 1).data[2] !== 0xd0) { canvas.width = 0; throw new TooLargeToMake(); }
  return canvas;
}

const encoded = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(blob => { canvas.width = 0; canvas.height = 0; if (blob) resolve(blob); else reject(new Error("This browser couldn’t save a test picture.")); }, type, 0.9);
});

/** An Exif segment with Orientation 6 and a made-up GPS place (0° N, 0° E, in the sea). */
function exifSegment(): Uint8Array<ArrayBuffer> {
  const tiff = new DataView(new ArrayBuffer(8 + (2 + 2 * 12 + 4) + (2 + 4 * 12 + 4) + 48));
  const ascii = (at: number, text: string) => { [...text].forEach((char, i) => tiff.setUint8(at + i, char.charCodeAt(0))); };
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    tiff.setUint16(at, tag); tiff.setUint16(at + 2, type); tiff.setUint32(at + 4, count);
    if (type === 3) tiff.setUint16(at + 8, value); else tiff.setUint32(at + 8, value);
  };
  const gps = 8 + 2 + 24 + 4, values = gps + 2 + 48 + 4;
  ascii(0, "MM"); tiff.setUint16(2, 42); tiff.setUint32(4, 8);
  tiff.setUint16(8, 2);
  entry(10, 0x0112, 3, 1, 6);
  entry(22, 0x8825, 4, 1, gps);
  tiff.setUint16(gps, 4);
  entry(gps + 2, 1, 2, 2, 0); ascii(gps + 10, "N");
  entry(gps + 14, 2, 5, 3, values);
  entry(gps + 26, 3, 2, 2, 0); ascii(gps + 34, "E");
  entry(gps + 38, 4, 5, 3, values + 24);
  for (let at = values; at < values + 48; at += 8) tiff.setUint32(at + 4, 1);
  const segment = new Uint8Array(4 + 6 + tiff.byteLength);
  segment.set([0xff, 0xe1, (segment.length - 2) >> 8, (segment.length - 2) & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  segment.set(new Uint8Array(tiff.buffer), 10);
  return segment;
}

/** The canvas's own JPEG with the Exif segment put first, and any the browser wrote taken out so there is only this one. */
async function withExif(jpeg: Blob): Promise<Blob> {
  const { stripMetadata } = await import("../../src/graphics/strip");
  const plain = stripMetadata(new Uint8Array(await jpeg.arrayBuffer()));
  if (!plain) throw new Error("This browser’s test picture is damaged.");
  // One piece, like a real file: Firefox can't open a Blob whose first piece is only 2 bytes.
  const exif = exifSegment(), whole = new Uint8Array(plain.length + exif.length);
  whole.set(plain.subarray(0, 2));
  whole.set(exif, 2);
  whole.set(plain.subarray(2), 2 + exif.length);
  return new Blob([whole], { type: "image/jpeg" });
}

export async function makeSource(source: Source): Promise<Blob> {
  const size = CARD_SIZES[source];
  return source === "png" ? encoded(card(size, true, false), "image/png") : withExif(await encoded(card(size, false, true), "image/jpeg"));
}
