// Synthetic photo bytes for tests: only as much of each format as the server's checks read. No real pictures.
import { ascii, concat, u32 } from "./testVideoBytes";

export const jpegSegment = (marker: number, payload: Uint8Array) => concat(Uint8Array.of(0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff), payload);

const SOI = Uint8Array.of(0xff, 0xd8), EOI = Uint8Array.of(0xff, 0xd9);
const jfif = () => jpegSegment(0xe0, concat(ascii("JFIF\0"), Uint8Array.of(1, 2, 0, 0, 1, 0, 1, 0, 0)));
const quant = () => jpegSegment(0xdb, concat(Uint8Array.of(0), new Uint8Array(64).fill(16)));
const frame = (width: number, height: number) => jpegSegment(0xc0, Uint8Array.of(8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0));
const huffman = (table: number) => jpegSegment(0xc4, concat(Uint8Array.of(table, 1), new Uint8Array(15), Uint8Array.of(0)));
const scan = () => concat(jpegSegment(0xda, Uint8Array.of(1, 1, 0, 0, 63, 0)), Uint8Array.of(0x12, 0x34, 0x56));

/** What a browser canvas writes. `extra` goes after the JFIF header, which is where a camera or an editor would put its own data. */
export const canvasJpeg = (width: number, height: number, ...extra: Uint8Array[]) =>
  concat(SOI, jfif(), ...extra, quant(), frame(width, height), huffman(0), huffman(0x10), scan(), EOI);

/** A camera photo as it sits in the team Drive: it may carry EXIF, which is only ever read, never published. */
export const cameraJpeg = (width = 4000, height = 3000) => concat(SOI, jpegSegment(0xe1, ascii("Exif\0\0synthetic")), quant(), frame(width, height), huffman(0), scan(), EOI);

/** A PNG signature and header chunk. */
export const png = (width: number, height: number) =>
  concat(Uint8Array.of(0x89), ascii("PNG\r\n\x1a\n"), u32(13), ascii("IHDR"), u32(width), u32(height), Uint8Array.of(8, 6, 0, 0, 0), u32(0));
