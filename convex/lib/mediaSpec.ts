// What Venom Media accepts as an image (IMPLEMENTATION.md 6.2, 6.3 rules 1, 2 and 4). Pure: bytes in, verdict out.
// Every read is inside the array, there is no recursion, and no input makes it throw.

/** Decimal megabytes, the stricter reading (like `MAX_VIDEO_BYTES`), and inclusive. */
export const IMAGE_SOURCE_MAX_BYTES = 25_000_000;
export const CANVAS_JPEG_MAX_BYTES = 8_000_000;
const MAX_SIDE = 30_000;
/** Above the 200-megapixel photos some phones take. */
const MAX_PIXELS = 210_000_000;

export type ImageSize = { width: number; height: number };
export type SourceImageCheck = ({ ok: true } & ImageSize) | { ok: false; code: "type_not_allowed" | "too_large" | "bad_header" };
export type CanvasJpegCheck = ({ ok: true } & ImageSize) | { ok: false; code: "too_large" | "bad_header" | "metadata_found" };

export const SOI = 0xd8, EOI = 0xd9, SOS = 0xda, DQT = 0xdb, DRI = 0xdd, DHT = 0xc4, APP0 = 0xe0, APP2 = 0xe2, COM = 0xfe;
export const isAppOrComment = (marker: number) => (marker >= 0xe0 && marker <= 0xef) || marker === COM;
/** SOF0 to SOF15, without DHT, JPG and DAC which share the range. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== DHT && marker !== 0xc8 && marker !== 0xcc;

const uint16 = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];
export const uint32 = (bytes: Uint8Array, at: number) => bytes[at] * 0x1000000 + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
export const startsWith = (bytes: Uint8Array, text: string, at = 0) => bytes.length >= at + text.length && [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
export const plausible = ({ width, height }: ImageSize) => width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;

type Segment = { marker: number; payload: Uint8Array; end: number };
/** The marker segment at `at` (fill bytes allowed), or "eoi". Null when there is no well-formed marker with a length there. */
export function segmentAt(bytes: Uint8Array, at: number): Segment | { marker: "eoi"; end: number } | null {
  if (bytes[at] !== 0xff) return null;
  while (bytes[at + 1] === 0xff) at++;
  const marker = bytes[at + 1];
  if (marker === EOI) return { marker: "eoi", end: at + 2 };
  // Below 0xC0 and D0 to D8 are markers without a length (stray restart, a second start of image) or not markers at all.
  if (marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= SOI) || at + 4 > bytes.length) return null;
  const length = uint16(bytes, at + 2);
  const end = at + 2 + length;
  if (length < 2 || end > bytes.length) return null;
  return { marker, payload: bytes.subarray(at + 4, end), end };
}

/** Width and height from a frame header, or null when its length does not fit its component count. */
function frameSize(payload: Uint8Array): ImageSize | null {
  const components = payload[5];
  if (payload.length < 6 || components < 1 || components > 4 || payload.length !== 6 + 3 * components) return null;
  return { height: uint16(payload, 1), width: uint16(payload, 3) };
}

/** The first frame header. Only the headers are read: a Drive source photo may carry EXIF and GPS, and is never published as it is. */
function jpegSize(bytes: Uint8Array): ImageSize | null {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return null;
  let at = 2;
  for (;;) {
    const segment = segmentAt(bytes, at);
    if (!segment || segment.marker === "eoi" || segment.marker === SOS) return null;
    if (isFrame(segment.marker)) return frameSize(segment.payload);
    at = segment.end;
  }
}

/** Colour type to the bit depths PNG allows for it. */
const PNG_DEPTHS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

/** IHDR must be the first chunk: 8 signature bytes, then length 13, the name, 13 data bytes and a CRC. */
export function pngSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 33 || !startsWith(bytes, "\x89PNG\r\n\x1a\n") || uint32(bytes, 8) !== 13 || !startsWith(bytes, "IHDR", 12)) return null;
  const [depth, colour, compression, filter, interlace] = bytes.subarray(24, 29);
  if (!PNG_DEPTHS[colour]?.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) return null;
  return { width: uint32(bytes, 16), height: uint32(bytes, 20) };
}

/** A photo as it came from the team Drive: the bytes must be the type claimed, with believable dimensions. */
export function checkSourceImage(bytes: Uint8Array, mimeType: string): SourceImageCheck {
  if (mimeType !== "image/jpeg" && mimeType !== "image/png") return { ok: false, code: "type_not_allowed" };
  if (bytes.length > IMAGE_SOURCE_MAX_BYTES) return { ok: false, code: "too_large" };
  const size = mimeType === "image/png" ? pngSize(bytes) : jpegSize(bytes);
  return size && plausible(size) ? { ok: true, ...size } : { ok: false, code: "bad_header" };
}

// ---------- Canvas output (the only thing ever published): a strict allow-list. Any change here needs Security review. ----------

/** A JFIF header with no thumbnail is exactly 14 bytes. */
function jfifProblem(payload: Uint8Array): "bad_header" | "metadata_found" | null {
  if (!startsWith(payload, "JFIF\0")) return "metadata_found";
  if (payload.length < 14) return "bad_header";
  return payload.length > 14 || payload[12] !== 0 || payload[13] !== 0 ? "metadata_found" : null;
}

/** One colour profile, whole, and nothing else: "ICC_PROFILE\0", part 1 of 1, then a profile that states its own length and carries the ICC signature. */
export function isColourProfile(payload: Uint8Array): boolean {
  if (!startsWith(payload, "ICC_PROFILE\0") || payload[12] !== 1 || payload[13] !== 1) return false;
  const profile = payload.subarray(14);
  return startsWith(profile, "acsp", 36) && uint32(profile, 0) === profile.length;
}

/** DQT: whole tables only, so there is no room for anything else. */
function quantTablesFit(payload: Uint8Array): boolean {
  let at = 0;
  while (at < payload.length) {
    const precision = payload[at] >> 4;
    if (precision > 1 || (payload[at] & 0x0f) > 3) return false;
    at += 1 + 64 * (precision + 1);
  }
  return payload.length > 0 && at === payload.length;
}

/** DHT: whole tables only. */
function huffmanTablesFit(payload: Uint8Array): boolean {
  let at = 0;
  while (at < payload.length) {
    if (at + 17 > payload.length || (payload[at] >> 4) > 1 || (payload[at] & 0x0f) > 3) return false;
    let symbols = 0;
    for (let i = 1; i <= 16; i++) symbols += payload[at + i];
    if (symbols > 256) return false;
    at += 17 + symbols;
  }
  return payload.length > 0 && at === payload.length;
}

/** The canvas frame's component ids: 8-bit samples, sane sampling factors and table numbers. Null when anything else is in there. */
function frameComponents(payload: Uint8Array): number[] | null {
  if (payload[0] !== 8) return null;
  const ids: number[] = [];
  for (let at = 6; at < payload.length; at += 3) {
    const horizontal = payload[at + 1] >> 4, vertical = payload[at + 1] & 0x0f;
    if (horizontal < 1 || horizontal > 4 || vertical < 1 || vertical > 4 || payload[at + 2] > 3) return null;
    ids.push(payload[at]);
  }
  return ids;
}

/** A scan header names only the frame's components and existing tables, so nothing else fits in it. */
function scanHeaderFits(payload: Uint8Array, ids: readonly number[]): boolean {
  const count = payload[0];
  if (count < 1 || count > ids.length || payload.length !== 4 + 2 * count) return false;
  for (let at = 1; at < 1 + 2 * count; at += 2) {
    if (!ids.includes(payload[at]) || (payload[at + 1] >> 4) > 3 || (payload[at + 1] & 0x0f) > 3) return false;
  }
  const [start, end, approximation] = payload.subarray(1 + 2 * count);
  return start <= 63 && end <= 63 && (approximation >> 4) <= 13 && (approximation & 0x0f) <= 13;
}

/** Where the entropy-coded data starting at `at` ends: the next marker that is not stuffing or a restart. -1 when the file ends first. */
export function scanEnd(bytes: Uint8Array, at: number): number {
  for (let i = at; i < bytes.length - 1; i++) {
    if (bytes[i] !== 0xff) continue;
    const next = bytes[i + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i++;
    else if (next !== 0xff) return i;
  }
  return -1;
}

/**
 * A browser canvas JPEG and nothing more: JFIF first, at most one colour profile, tables, one frame and its scans. The whole file is walked,
 * because a progressive JPEG has several scans and metadata could sit between them or after the end.
 */
export function checkCanvasJpeg(bytes: Uint8Array): CanvasJpegCheck {
  const bad = { ok: false, code: "bad_header" } as const;
  const metadata = { ok: false, code: "metadata_found" } as const;
  if (bytes.length > CANVAS_JPEG_MAX_BYTES) return { ok: false, code: "too_large" };
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return bad;
  let at = 2;
  let sawJfif = false, sawProfile = false, scans = 0;
  let frame: (ImageSize & { ids: number[] }) | null = null;
  for (;;) {
    const segment = segmentAt(bytes, at);
    if (!segment) return bad;
    if (segment.marker === "eoi") {
      if (!frame || scans === 0) return bad;
      return segment.end === bytes.length ? { ok: true, width: frame.width, height: frame.height } : metadata;
    }
    const { marker, payload } = segment;
    at = segment.end;
    if (!sawJfif) {
      if (marker !== APP0) return isAppOrComment(marker) ? metadata : bad;
      const problem = jfifProblem(payload);
      if (problem) return { ok: false, code: problem };
      sawJfif = true;
    } else if (isAppOrComment(marker)) {
      if (marker !== APP2 || sawProfile || scans > 0 || !isColourProfile(payload)) return metadata;
      sawProfile = true;
    } else if (marker === DQT) {
      if (!quantTablesFit(payload)) return bad;
    } else if (marker === DHT) {
      if (!huffmanTablesFit(payload)) return bad;
    } else if (marker === DRI) {
      if (payload.length !== 2) return bad;
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const size = frameSize(payload);
      const ids = size && frameComponents(payload);
      if (frame || !size || !ids || !plausible(size)) return bad;
      frame = { ...size, ids };
    } else if (marker === SOS) {
      if (!frame || !scanHeaderFits(payload, frame.ids)) return bad;
      at = scanEnd(bytes, at);
      if (at < 0) return bad;
      scans++;
    } else {
      return bad;
    }
  }
}
