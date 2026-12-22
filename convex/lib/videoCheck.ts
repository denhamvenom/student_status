// Streaming MP4/MOV check for phone-uploaded video (IMPLEMENTATION.md 6.3 rule 3, 6.6 Videos, A-Mc).
//
// It reads an object as a stream, once, in order. Per chunk it counts the bytes, feeds the hash and walks the top-level boxes.
// Only the boxes it has to read (ftyp, moov, uuid, meta, udta) are kept in memory, each under a fixed cap. Everything else (mdat) is skipped.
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
  /** When it aborts, a read that is stuck is given up on and the check throws `VideoCheckTimeout`. */
  signal?: AbortSignal;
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
const MAX_SMALL_BOX = 2 * 1024 * 1024; // top-level uuid, meta and udta (XMP packets, location atoms)
const MAX_TOP_LEVEL_BOXES = 20_000;
const MAX_WALK_DEPTH = 8;
/** Boxes visited and bytes scanned over the whole file, not per box, so a crafted file cannot multiply the work (L3). */
const MAX_WALK_BOXES = 100_000;
const MAX_SCAN_BYTES = 96 * 1024 * 1024;

const ascii = (text: string) => Uint8Array.from(text, ch => ch.charCodeAt(0) & 0xff);
const utf16le = (text: string) => Uint8Array.from([...text].flatMap(ch => [ch.charCodeAt(0) & 0xff, 0]));
const utf16be = (text: string) => Uint8Array.from([...text].flatMap(ch => [0, ch.charCodeAt(0) & 0xff]));
/**
 * Text that means location, whatever the container. The QuickTime key prefix covers every `com.apple.quicktime.location.*` key. In XMP the exif
 * GPS fields are matched by their local names, so any prefix bound to the exif namespace is caught, and in UTF-16 as well as ASCII and UTF-8
 * (an XMP packet may be written in either UTF-16 byte order).
 */
const LOCATION_TEXT = ["com.apple.quicktime.location.", "exif:GPS", "GPSLatitude", "GPSLongitude"];
const MARKERS: Uint8Array[] = LOCATION_TEXT.flatMap(text => [ascii(text), utf16le(text), utf16be(text)]);
const MARKER_FIRST_BYTES = new Map<number, Uint8Array[]>();
for (const marker of MARKERS) MARKER_FIRST_BYTES.set(marker[0], [...(MARKER_FIRST_BYTES.get(marker[0]) ?? []), marker]);
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "udta", "meta", "ilst", "edts", "dinf"]);
/**
 * Sample formats of a track that records GPS: GoPro (gpmd), Android camera motion (camm) and DJI drones (djmd). `mebx`, Apple's timed metadata,
 * is deliberately not here: every iPhone video has it.
 */
const GPS_SAMPLE_ENTRIES = new Set(["gpmd", "camm", "djmd"]);

const fourCC = (bytes: Uint8Array, at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
const u32 = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
/** A 64-bit size as a number, or null when it is beyond what a number holds exactly. */
function u64(bytes: Uint8Array, at: number): number | null {
  const high = u32(bytes, at), low = u32(bytes, at + 4);
  return high > 0x1fffff ? null : high * 0x100000000 + low;
}

/** One pass over `bytes` for any of the location texts above. */
function containsLocationText(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const candidates = MARKER_FIRST_BYTES.get(bytes[i]);
    if (!candidates) continue;
    outer: for (const marker of candidates) {
      if (i + marker.length > bytes.length) continue;
      for (let j = 1; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
      return true;
    }
  }
  return false;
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
const freshFindings = (): Findings => ({ location: false, malformed: false, durationMs: null });
/** Shared by every walk of one file: the visit budget, whether it ran out, and the regions already walked in the box being read. */
type WalkContext = { budget: { left: number; exhausted: boolean }; seen: Set<string> };

/** The entries of an `stsd` box, one box per sample format. Only their names are read. */
function walkSampleEntries(bytes: Uint8Array, start: number, end: number, found: Findings, ctx: WalkContext): void {
  let at = start;
  while (at + 8 <= end) {
    if (--ctx.budget.left < 0) { ctx.budget.exhausted = true; found.malformed = true; return; }
    const header = readHeader(bytes, at, end);
    if (!header) { found.malformed = true; return; }
    if (GPS_SAMPLE_ENTRIES.has(header.type)) { found.location = true; return; }
    at += header.size;
  }
}

/**
 * Looks for location atoms and GPS tracks in one captured box payload. Bounded in depth and, over the whole file, in boxes visited. The location texts are
 * looked for once per captured box before the walk (containsLocationText), so the walk reads structure only and never rescans bytes.
 */
function walk(bytes: Uint8Array, start: number, end: number, depth: number, found: Findings, ctx: WalkContext): void {
  const region = `${start}:${end}`;
  if (ctx.seen.has(region)) return; // the same bytes read the same way: nothing new to find
  ctx.seen.add(region);
  let at = start;
  while (at + 8 <= end && !found.location) {
    if (--ctx.budget.left < 0) { ctx.budget.exhausted = true; found.malformed = true; return; }
    const header = readHeader(bytes, at, end);
    if (!header) { found.malformed = true; return; }
    const payload = at + header.headerLength, next = at + header.size;
    switch (header.type) {
      case "©xyz": // the ©xyz location atom
      case "loci": // 3GPP location
        found.location = true;
        return;
      case "stsd": // a version and flags, an entry count (not trusted), then the entries
        walkSampleEntries(bytes, payload + 8, next, found, ctx);
        if (found.location) return;
        break;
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
      case "meta":
        // ISO files put a 4-byte version and flags first, QuickTime files often do not. Walk both ways; a bad guess only makes one walk end early.
        if (depth < MAX_WALK_DEPTH) {
          for (const childStart of [payload + 4, payload]) {
            const scratch = freshFindings();
            walk(bytes, childStart, next, depth + 1, scratch, ctx);
            if (scratch.location) { found.location = true; return; }
          }
        }
        break;
      default:
        if (CONTAINERS.has(header.type) && depth < MAX_WALK_DEPTH) walk(bytes, payload, next, depth + 1, found, ctx);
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
  private readonly budget = { left: MAX_WALK_BOXES, exhausted: false };
  private scanLeft = MAX_SCAN_BYTES;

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
      const limit = type === "ftyp" ? MAX_FTYP : type === "moov" ? MAX_MOOV : type === "uuid" || type === "meta" || type === "udta" ? MAX_SMALL_BOX : 0;
      const payload = size - headerLength;
      if (limit > 0 && payload > limit) { this.failure = "bad_header"; return at; }
      this.current = { type, remaining: payload, capture: limit > 0 ? [] : null, captured: 0 };
      if (payload === 0) this.finishBox();
      return at;
    }
    return at;
  }

  /** A captured box: its location texts are looked for once, then its children are walked (`childOffsets` says where they may start). */
  private scanBox(bytes: Uint8Array, childOffsets: number[], depth: number): Findings | null {
    this.scanLeft -= bytes.length;
    if (this.scanLeft < 0) { this.failure = "bad_header"; return null; }
    const found = freshFindings();
    if (containsLocationText(bytes)) { found.location = true; return found; }
    const ctx: WalkContext = { budget: this.budget, seen: new Set() };
    for (const start of childOffsets) {
      const attempt = freshFindings();
      walk(bytes, start, bytes.length, depth, attempt, ctx);
      if (attempt.location) { found.location = true; return found; }
      if (childOffsets.length === 1) { found.malformed = attempt.malformed; found.durationMs = attempt.durationMs; }
    }
    if (this.budget.exhausted) { this.failure = "bad_header"; return null; } // ran out of budget: part of the file was never read
    return found;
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
        const found = this.scanBox(bytes, [0], 0);
        if (!found) break;
        if (found.location) this.failure = "location_found";
        else if (found.malformed) this.failure = "bad_header";
        else this.durationMs = found.durationMs;
        break;
      }
      case "uuid": {
        const found = this.scanBox(bytes, [], 1);
        if (found?.location) this.failure = "location_found";
        break;
      }
      case "udta": // a top-level user-data box holds child atoms (©xyz, loci) directly, like the one inside moov
      case "meta": { // a top-level meta may or may not start with version and flags
        const found = this.scanBox(bytes, box.type === "udta" ? [0] : [4, 0], 1);
        if (found?.location) this.failure = "location_found";
        break;
      }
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
      const { done, value } = await (options.signal ? abortable(reader.read(), options.signal) : reader.read());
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

/** Settles with `promise`, or rejects with `VideoCheckTimeout` as soon as `signal` aborts, so a call that never answers cannot hold the check past its budget. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new VideoCheckTimeout());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new VideoCheckTimeout());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
