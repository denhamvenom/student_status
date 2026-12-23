// Streaming MP4/MOV check for video from a phone upload or a team Drive copy (IMPLEMENTATION.md 6.6 Videos).
//
// It reads an object as a stream, once, in order. Per chunk it counts the bytes, feeds the hash and walks the top-level boxes.
// Only ftyp and moov are kept in memory, each under a fixed cap. Everything else (mdat, and metadata boxes such as uuid, meta and udta) is skipped.
// It never buffers the file. The byte count is its own, not the declared size and not HEAD's, so it stops above the cap whatever
// anyone declared. Pure: no I/O, no clock reads except through the injected `expired` check, and no runtime-specific hash.
// Location data is not looked for and never refuses a file (owner decision, Dec 23, 2026).

export type Hasher = { update(chunk: Uint8Array): void; digestHex(): string };

export type VideoVerdict =
  | { ok: true; bytes: number; sha256: string; durationMs: number | null }
  | { ok: false; code: "bad_header" | "too_large"; bytes: number };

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
const MAX_TOP_LEVEL_BOXES = 20_000;
const MAX_WALK_DEPTH = 8;
/** Boxes visited over the whole file, not per box, so many moov boxes cannot multiply the work (L3). */
const MAX_WALK_BOXES = 100_000;
/** The boxes inside moov that make up the movie's structure. Metadata (udta, meta) and the sample tables are not read. */
const CONTAINERS = new Set(["trak", "mdia", "minf", "edts", "dinf"]);

const fourCC = (bytes: Uint8Array, at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
const u32 = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
/** A 64-bit size as a number, or null when it is beyond what a number holds exactly. */
function u64(bytes: Uint8Array, at: number): number | null {
  const high = u32(bytes, at), low = u32(bytes, at + 4);
  return high > 0x1fffff ? null : high * 0x100000000 + low;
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

type Movie = { hasHeader: boolean; durationMs: number | null };

/** Walks the structure of one moov payload for its header (mvhd) and the duration. False when a box is broken or the visit budget ran out. */
function walk(bytes: Uint8Array, start: number, end: number, depth: number, movie: Movie, budget: { left: number }): boolean {
  let at = start;
  while (at + 8 <= end) {
    if (--budget.left < 0) return false;
    const header = readHeader(bytes, at, end);
    if (!header) return false;
    const payload = at + header.headerLength, next = at + header.size;
    if (header.type === "mvhd") {
      movie.hasHeader = true;
      const version = bytes[payload];
      if (version === 0 && payload + 20 <= next) {
        const scale = u32(bytes, payload + 12), duration = u32(bytes, payload + 16);
        if (scale > 0) movie.durationMs = Math.round((duration / scale) * 1000);
      } else if (version === 1 && payload + 32 <= next) {
        const scale = u32(bytes, payload + 20), duration = u64(bytes, payload + 24);
        if (scale > 0 && duration !== null) movie.durationMs = Math.round((duration / scale) * 1000);
      }
    } else if (CONTAINERS.has(header.type) && depth < MAX_WALK_DEPTH && !walk(bytes, payload, next, depth + 1, movie, budget)) {
      return false;
    }
    at = next;
  }
  return true;
}

function join(parts: Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** Top-level box reader that survives chunk boundaries. */
class BoxScanner {
  failure: "bad_header" | null = null;
  durationMs: number | null = null;
  private offset = 0; // bytes consumed so far
  private boxes = 0;
  private header: number[] = [];
  private current: { type: string; remaining: number; capture: Uint8Array[] | null; captured: number } | null = null;
  private sawFtyp = false;
  private sawMoov = false;
  private brand = "";
  private readonly budget = { left: MAX_WALK_BOXES };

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
      const limit = type === "ftyp" ? MAX_FTYP : type === "moov" ? MAX_MOOV : 0; // 0: skipped, not kept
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
    if (box.type === "ftyp") {
      this.sawFtyp = true;
      this.brand = bytes.length >= 4 ? fourCC(bytes, 0) : "";
      if (this.mimeType === "video/mp4" && this.brand === "qt  ") this.failure = "bad_header"; // a QuickTime file sent as MP4
    } else {
      this.sawMoov = true;
      const movie: Movie = { hasHeader: false, durationMs: null };
      // Every playable MP4 and MOV has an mvhd, so a moov without one (empty, or zeros) is damaged.
      if (walk(bytes, 0, bytes.length, 0, movie, this.budget) && movie.hasHeader) this.durationMs = movie.durationMs;
      else this.failure = "bad_header";
    }
  }

  /** The verdict at the end of the stream. */
  finish(): "bad_header" | null {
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
