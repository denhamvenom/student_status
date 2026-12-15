// Streaming MP4/MOV check for phone-uploaded video (IMPLEMENTATION.md 6.3 rule 3, 6.6 Videos, A-Mc).
//
// It reads an object as a stream, once, in order. Per chunk it counts the bytes, feeds the hash and walks the top-level boxes.
// Only the boxes it has to read (ftyp, moov, uuid, meta) are kept in memory, each under a fixed cap. Everything else (mdat) is skipped.
// It never buffers the file. The byte count is its own, not the declared size and not HEAD's, so it stops above the cap whatever
// anyone declared. Pure: no I/O, no clock reads except through the injected `expired` check, and no runtime-specific hash.

export type Hasher = { update(chunk: Uint8Array): void; digestHex(): string };

export type VideoVerdict =
  | { ok: true; bytes: number; sha256: string; durationMs: number | null }
  | { ok: false; code: "bad_header" | "location_found" | "too_large"; bytes: number };

export type VideoCheckOptions = {
  mimeType: "video/mp4" | "video/quicktime";
  /** Largest accepted object, in bytes. The check stops as soon as more than this has been read. */
  maxBytes: number;
  hasher: Hasher;
  /** Called between chunks. When true the check throws `VideoCheckTimeout`, so the caller marks the asset failed and deletes the object. */
  expired?: () => boolean;
};

export class VideoCheckTimeout extends Error {
  constructor() {
    super("The video check ran out of time.");
    this.name = "VideoCheckTimeout";
  }
}

// Fixed caps. A real phone video has a moov box of a few hundred KB; anything near these is not one.
const MAX_FTYP = 4 * 1024;
const MAX_MOOV = 32 * 1024 * 1024;
const MAX_SMALL_BOX = 2 * 1024 * 1024; // top-level uuid and meta (XMP packets)
const MAX_TOP_LEVEL_BOXES = 20_000;
const MAX_WALK_DEPTH = 8;
const MAX_WALK_BOXES = 100_000;

const ascii = (text: string) => Uint8Array.from(text, ch => ch.charCodeAt(0) & 0xff);
const ISO6709_KEY = ascii("com.apple.quicktime.location.ISO6709");
const XMP_GPS = ascii("exif:GPS");
const XMP_UUID = Uint8Array.from([0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac]);
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "udta", "meta", "ilst", "edts", "dinf"]);

const fourCC = (bytes: Uint8Array, at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
const u32 = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
/** A 64-bit size as a number, or null when it is beyond what a number holds exactly. */
function u64(bytes: Uint8Array, at: number): number | null {
  const high = u32(bytes, at), low = u32(bytes, at + 4);
  return high > 0x1fffff ? null : high * 0x100000000 + low;
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  const last = haystack.length - needle.length;
  outer: for (let i = 0; i <= last; i++) {
    if (haystack[i] !== needle[0]) continue;
    for (let j = 1; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}
function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;
  return true;
}

type Header = { size: number; headerLength: number; type: string };
/** Reads a box header at `at` inside [at, end). Null when it is malformed (too short, or longer than its parent). */
function readHeader(bytes: Uint8Array, at: number, end: number): Header | null {
  if (at + 8 > end) return null;
  let size = u32(bytes, at);
  let headerLength = 8;
  if (size === 1) {
    if (at + 16 > end) return null;
    const wide = u64(bytes, at + 8);
    if (wide === null) return null;
    size = wide;
    headerLength = 16;
  } else if (size === 0) {
    size = end - at;
  }
  if (size < headerLength || at + size > end) return null;
  return { size, headerLength, type: fourCC(bytes, at + 4) };
}

type Findings = { location: boolean; malformed: boolean; durationMs: number | null };

/** Looks for location in one captured box payload. Bounded in depth and in boxes visited. */
function walk(bytes: Uint8Array, start: number, end: number, depth: number, found: Findings, budget: { left: number }): void {
  let at = start;
  while (at + 8 <= end && !found.location) {
    if (--budget.left < 0) { found.malformed = true; return; }
    const header = readHeader(bytes, at, end);
    if (!header) { found.malformed = true; return; }
    const payload = at + header.headerLength, next = at + header.size;
    switch (header.type) {
      case "©xyz": // the ©xyz location atom
      case "loci": // 3GPP location
        found.location = true;
        return;
      case "mvhd": {
        const version = bytes[payload];
        if (version === 0 && payload + 20 <= next) {
          const scale = u32(bytes, payload + 12), duration = u32(bytes, payload + 16);
          if (scale > 0) found.durationMs = Math.round((duration / scale) * 1000);
        } else if (version === 1 && payload + 32 <= next) {
          const scale = u32(bytes, payload + 20), duration = u64(bytes, payload + 24);
          if (scale > 0 && duration !== null) found.durationMs = Math.round((duration / scale) * 1000);
        }
        break;
      }
      case "uuid":
        if (contains(bytes.subarray(payload, next), XMP_GPS)) { found.location = true; return; }
        break;
      case "meta":
        // ISO files put a 4-byte version and flags first, QuickTime files often do not. Walk both ways; a bad guess only makes one walk end early.
        if (depth < MAX_WALK_DEPTH) {
          if (contains(bytes.subarray(payload, next), ISO6709_KEY) || contains(bytes.subarray(payload, next), XMP_GPS)) { found.location = true; return; }
          const scratch: Findings = { location: false, malformed: false, durationMs: null };
          walk(bytes, payload + 4, next, depth + 1, scratch, budget);
          if (!scratch.location) walk(bytes, payload, next, depth + 1, scratch, budget);
          if (scratch.location) { found.location = true; return; }
        }
        break;
      default:
        if (CONTAINERS.has(header.type) && depth < MAX_WALK_DEPTH) walk(bytes, payload, next, depth + 1, found, budget);
        break;
    }
    at = next;
  }
}

function join(parts: Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** Top-level box reader that survives chunk boundaries. */
class BoxScanner {
  failure: "bad_header" | "location_found" | null = null;
  durationMs: number | null = null;
  private offset = 0; // bytes consumed so far
  private boxes = 0;
  private header: number[] = [];
  private current: { type: string; remaining: number; capture: Uint8Array[] | null; captured: number } | null = null;
  private sawFtyp = false;
  private sawMoov = false;
  private brand = "";

  constructor(private readonly mimeType: VideoCheckOptions["mimeType"]) {}

  /** Feeds one chunk. Returns false once a verdict is certain and the rest need not be read. */
  push(chunk: Uint8Array): boolean {
    let at = 0;
    while (at < chunk.length && this.failure === null) {
      if (this.current === null) {
        at = this.readHeader(chunk, at);
        continue;
      }
      const take = Math.min(this.current.remaining, chunk.length - at);
      if (this.current.capture) {
        this.current.capture.push(chunk.slice(at, at + take)); // copy, so the chunk can be released
        this.current.captured += take;
      }
      this.current.remaining -= take;
      this.offset += take;
      at += take;
      if (this.current.remaining === 0) this.finishBox();
    }
    return this.failure === null;
  }

  private readHeader(chunk: Uint8Array, from: number): number {
    let at = from;
    while (at < chunk.length) {
      this.header.push(chunk[at++]);
      this.offset++;
      const bytes = Uint8Array.from(this.header);
      if (bytes.length < 8) continue;
      const size32 = u32(bytes, 0);
      const wide = size32 === 1;
      if (wide && bytes.length < 16) continue;
      const headerLength = wide ? 16 : 8;
      let size = wide ? u64(bytes, 8) : size32;
      if (size === null) { this.failure = "bad_header"; return at; }
      const unbounded = size32 === 0;
      if (unbounded) size = Number.POSITIVE_INFINITY;
      if (size < headerLength) { this.failure = "bad_header"; return at; }
      const type = fourCC(bytes, 4);
      this.header = [];
      if (++this.boxes > MAX_TOP_LEVEL_BOXES) { this.failure = "bad_header"; return at; }
      if (this.offset === headerLength && type !== "ftyp") { this.failure = "bad_header"; return at; } // magic: the file must start with ftyp
      const limit = type === "ftyp" ? MAX_FTYP : type === "moov" ? MAX_MOOV : type === "uuid" || type === "meta" ? MAX_SMALL_BOX : 0;
      const payload = size - headerLength;
      if (limit > 0 && payload > limit) { this.failure = "bad_header"; return at; }
      this.current = { type, remaining: payload, capture: limit > 0 ? [] : null, captured: 0 };
      if (payload === 0) this.finishBox();
      return at;
    }
    return at;
  }

  private finishBox(): void {
    const box = this.current;
    this.current = null;
    if (!box || !box.capture) return;
    const bytes = join(box.capture, box.captured);
    switch (box.type) {
      case "ftyp":
        this.sawFtyp = true;
        this.brand = bytes.length >= 4 ? fourCC(bytes, 0) : "";
        if (this.mimeType === "video/mp4" && this.brand === "qt  ") this.failure = "bad_header"; // a QuickTime file sent as MP4
        break;
      case "moov": {
        this.sawMoov = true;
        const found: Findings = { location: false, malformed: false, durationMs: null };
        if (contains(bytes, ISO6709_KEY) || contains(bytes, XMP_GPS)) found.location = true;
        else walk(bytes, 0, bytes.length, 0, found, { left: MAX_WALK_BOXES });
        if (found.location) this.failure = "location_found";
        else if (found.malformed) this.failure = "bad_header";
        else this.durationMs = found.durationMs;
        break;
      }
      case "uuid":
        if (contains(bytes, XMP_GPS) || (startsWith(bytes, XMP_UUID) && contains(bytes, ISO6709_KEY))) this.failure = "location_found";
        break;
      case "meta":
        if (contains(bytes, ISO6709_KEY) || contains(bytes, XMP_GPS)) this.failure = "location_found";
        else {
          const found: Findings = { location: false, malformed: false, durationMs: null };
          walk(bytes, 4, bytes.length, 1, found, { left: MAX_WALK_BOXES });
          if (!found.location) walk(bytes, 0, bytes.length, 1, found, { left: MAX_WALK_BOXES });
          if (found.location) this.failure = "location_found";
        }
        break;
      default:
        break;
    }
  }

  /** The verdict at the end of the stream. */
  finish(): "bad_header" | "location_found" | null {
    if (this.failure) return this.failure;
    // Cut off in the middle of a box, or a few stray bytes at the end.
    if (this.header.length > 0) return "bad_header";
    // A box that runs "to the end of the file" (size 0) is fine for mdat. One we must read whole was refused when its header came in.
    if (this.current !== null && Number.isFinite(this.current.remaining)) return "bad_header";
    if (!this.sawFtyp || !this.sawMoov) return "bad_header";
    return null;
  }
}

/**
 * Streams `stream` to the end (or to an early verdict) and returns it. Throws `VideoCheckTimeout` when `expired()` turns true.
 * Any error the stream throws goes to the caller, which marks the asset failed and deletes the object: this function never says "ok" for
 * a stream that did not finish.
 */
export async function checkVideoStream(stream: ReadableStream<Uint8Array>, options: VideoCheckOptions): Promise<VideoVerdict> {
  const scanner = new BoxScanner(options.mimeType);
  const reader = stream.getReader();
  let bytes = 0;
  try {
    for (;;) {
      if (options.expired?.()) throw new VideoCheckTimeout();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > options.maxBytes) return { ok: false, code: "too_large", bytes };
      options.hasher.update(value);
      if (!scanner.push(value)) return { ok: false, code: scanner.failure ?? "bad_header", bytes };
    }
  } finally {
    // Stops the transfer on every exit, including an error or an early verdict.
    await reader.cancel().catch(() => undefined);
  }
  const code = scanner.finish();
  if (code) return { ok: false, code, bytes };
  return { ok: true, bytes, sha256: options.hasher.digestHex(), durationMs: scanner.durationMs };
}
