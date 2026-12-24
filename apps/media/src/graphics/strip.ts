import { scanEnd, segmentAt, SOI, SOS } from "../../../../convex/lib/mediaSpec";

const APP1 = 0xe1, APP13 = 0xed;

/**
 * Takes out every APP1 (Exif, XMP) and APP13 (Photoshop, IPTC) segment, which Safari writes into every canvas JPEG, and leaves every other byte as it was.
 * Null when the bytes are not a whole JPEG. It decides nothing else: `checkCanvasJpeg` still says whether the result may be sent.
 */
export function stripMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return null;
  const kept = [bytes.subarray(0, 2)];
  let at = 2;
  for (;;) {
    const segment = segmentAt(bytes, at);
    if (!segment) return null;
    if (segment.marker === "eoi") { kept.push(bytes.subarray(at)); break; }
    const end = segment.marker === SOS ? scanEnd(bytes, segment.end) : segment.end;
    if (end < 0) return null;
    if (segment.marker !== APP1 && segment.marker !== APP13) kept.push(bytes.subarray(at, end));
    at = end;
  }
  const result = new Uint8Array(kept.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of kept) { result.set(part, offset); offset += part.length; }
  return result;
}
