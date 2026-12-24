// The small preview kept for each Drive file (IMPLEMENTATION.md 6.5). Google's thumbnail may carry EXIF, GPS, IPTC, comments or text, so the picture is
// rebuilt from its picture parts only: metadata is removed, never a reason to refuse. Pure: bytes in, bytes out, and no input makes it throw.
import { APP0, APP2, checkCanvasJpeg, EOI, isAppOrComment, isColourProfile, plausible, pngSize, scanEnd, segmentAt, SOI, SOS, startsWith, uint32 } from "./mediaSpec";

export const THUMBNAIL_MAX_BYTES = 200_000;
/** Pixels a side. We ask Google for 400, so anything much larger is not a preview, and would cost every screen that shows it. */
export const THUMBNAIL_MAX_SIDE = 1_024;
export type CleanThumbnail = { ok: true; bytes: Uint8Array; mimeType: "image/jpeg" | "image/png"; width: number; height: number } | { ok: false };

const refused = { ok: false } as const;
const small = ({ width, height }: { width: number; height: number }) => width <= THUMBNAIL_MAX_SIDE && height <= THUMBNAIL_MAX_SIDE;

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ---------- JPEG ----------

/** A fresh JFIF header: version 1.02, square pixels, no thumbnail. */
const JFIF = Uint8Array.of(0xff, APP0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0);

/**
 * JFIF, the first good colour profile from before the first scan, then every segment and scan that is not an application or comment segment, in order.
 * Nothing after the end of the image is read. Null when the file cannot be walked to its end.
 */
function rebuildJpeg(bytes: Uint8Array): Uint8Array | null {
  const picture: Uint8Array[] = [];
  let profile: Uint8Array | null = null;
  let scanned = false;
  let at = 2;
  for (;;) {
    const segment = segmentAt(bytes, at);
    if (!segment) return null;
    if (segment.marker === "eoi") return join([Uint8Array.of(0xff, SOI), JFIF, ...(profile ? [profile] : []), ...picture, Uint8Array.of(0xff, EOI)]);
    const { marker, payload, end } = segment;
    // Marker, length and payload, without any fill bytes in front.
    const whole = bytes.subarray(end - payload.length - 4, end);
    at = end;
    if (isAppOrComment(marker)) {
      if (!profile && !scanned && marker === APP2 && isColourProfile(payload)) profile = whole;
    } else if (marker === SOS) {
      at = scanEnd(bytes, end);
      if (at < 0) return null;
      picture.push(whole, bytes.subarray(end, at));
      scanned = true;
    } else {
      picture.push(whole);
    }
  }
}

// ---------- PNG ----------

const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";
const KEPT_CHUNKS: ReadonlySet<string> = new Set(["IHDR", "PLTE", "IDAT", "IEND", "sRGB", "gAMA", "pHYs"]);
const FIXED_LENGTHS: Partial<Record<string, number>> = { IHDR: 13, IEND: 0, sRGB: 1, gAMA: 4, pHYs: 9 };

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** The chunk at `at`: length, a name of four letters, data and CRC, all inside the file. */
function chunkAt(bytes: Uint8Array, at: number): { type: string; length: number; end: number } | null {
  if (at + 12 > bytes.length) return null;
  const length = uint32(bytes, at);
  const end = at + 12 + length;
  if (end > bytes.length) return null;
  const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
  return /^[A-Za-z]{4}$/.test(type) ? { type, length, end } : null;
}

/** The signature and the kept chunks up to IEND, each CRC checked. Null when the picture chunks are damaged or out of order. */
function rebuildPng(bytes: Uint8Array): Uint8Array | null {
  const kept = [bytes.subarray(0, PNG_SIGNATURE.length)];
  const seen = new Set<string>();
  let previous = "";
  let at = PNG_SIGNATURE.length;
  for (;;) {
    const chunk = chunkAt(bytes, at);
    if (!chunk) return null;
    const { type, length, end } = chunk;
    // IHDR is the first chunk and only the first.
    if ((at === PNG_SIGNATURE.length) !== (type === "IHDR")) return null;
    if (!KEPT_CHUNKS.has(type)) {
      // A capital first letter marks a chunk the picture cannot be shown without.
      if (type[0] <= "Z") return null;
    } else {
      if (length !== (FIXED_LENGTHS[type] ?? length) || uint32(bytes, end - 4) !== crc32(bytes.subarray(at + 4, end - 4))) return null;
      if (type === "PLTE" && (seen.has("PLTE") || seen.has("IDAT") || length === 0 || length > 768 || length % 3 !== 0)) return null;
      if (type === "IDAT" && seen.has("IDAT") && previous !== "IDAT") return null;
      if (type === "IEND") return seen.has("IDAT") ? join([...kept, bytes.subarray(at, end)]) : null;
      // A repeated or late colour or density chunk is left out: a picture has at most one of each, before its data.
      const extra = (type === "sRGB" || type === "gAMA" || type === "pHYs") && (seen.has(type) || seen.has("IDAT") || (type !== "pHYs" && seen.has("PLTE")));
      if (!extra) kept.push(bytes.subarray(at, end));
      seen.add(type);
    }
    previous = type;
    at = end;
  }
}

/** A second read of the result, apart from how it was built: allowed chunks only, from IHDR to an IEND that ends the file. */
function onlyKeptChunks(bytes: Uint8Array): boolean {
  let at = PNG_SIGNATURE.length;
  for (;;) {
    const chunk = chunkAt(bytes, at);
    if (!chunk || !KEPT_CHUNKS.has(chunk.type) || (at === PNG_SIGNATURE.length) !== (chunk.type === "IHDR")) return false;
    if (chunk.type === "IEND") return chunk.end === bytes.length;
    at = chunk.end;
  }
}

// ---------- Both ----------

/** The thumbnail as it may be stored, or a refusal. The type comes from the bytes alone. */
export function cleanThumbnail(bytes: Uint8Array): CleanThumbnail {
  if (bytes.length > THUMBNAIL_MAX_BYTES) return refused;
  if (bytes[0] === 0xff && bytes[1] === SOI && bytes[2] === 0xff) {
    const clean = rebuildJpeg(bytes);
    if (!clean || clean.length > THUMBNAIL_MAX_BYTES) return refused;
    const check = checkCanvasJpeg(clean);
    return check.ok && small(check) ? { ok: true, bytes: clean, mimeType: "image/jpeg", width: check.width, height: check.height } : refused;
  }
  if (startsWith(bytes, PNG_SIGNATURE)) {
    const clean = rebuildPng(bytes);
    if (!clean || clean.length > THUMBNAIL_MAX_BYTES || !onlyKeptChunks(clean)) return refused;
    const size = pngSize(clean);
    return size && plausible(size) && small(size) ? { ok: true, bytes: clean, mimeType: "image/png", width: size.width, height: size.height } : refused;
  }
  return refused;
}
