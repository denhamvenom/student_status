import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkVideoStream, VideoCheckTimeout, type Hasher, type VideoVerdict } from "./videoCheck";
import { MAX_VIDEO_BYTES } from "./mediaUpload";
import { ascii, box, concat, ftyp, good, mdat, moov, mvhd, u32 } from "../../testVideoBytes";

// Synthetic MP4/MOV bytes only (testVideoBytes.ts builds boxes the way the container does).
const nodeHasher = (): Hasher => { const hash = createHash("sha256"); return { update: chunk => { hash.update(chunk); }, digestHex: () => hash.digest("hex") }; };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const streamOf = (bytes: Uint8Array, chunk = bytes.length || 1) => new ReadableStream<Uint8Array>({ start(controller) { for (let at = 0; at < bytes.length; at += chunk) controller.enqueue(bytes.slice(at, at + chunk)); controller.close(); } });
const check = (bytes: Uint8Array, options: { chunk?: number; mimeType?: "video/mp4" | "video/quicktime"; maxBytes?: number } = {}): Promise<VideoVerdict> =>
  checkVideoStream(streamOf(bytes, options.chunk), { mimeType: options.mimeType ?? "video/mp4", maxBytes: options.maxBytes ?? MAX_VIDEO_BYTES, hasher: nodeHasher() });

describe("checkVideoStream: a clean file", () => {
  it("passes with the server's own byte count, sha256 and duration", async () => {
    const bytes = good();
    expect(await check(bytes)).toEqual({ ok: true, bytes: bytes.length, sha256: sha(bytes), durationMs: 5000 });
  });
  it("gives the same answer however the bytes are cut into chunks", async () => {
    const bytes = good();
    for (const chunk of [1, 2, 3, 5, 7, 16, 100, 1000]) expect(await check(bytes, { chunk })).toEqual({ ok: true, bytes: bytes.length, sha256: sha(bytes), durationMs: 5000 });
  });
  it("accepts a QuickTime file as video/quicktime and as an mp4 brand sent as quicktime", async () => {
    expect((await check(concat(ftyp("qt  "), mdat(), moov()), { mimeType: "video/quicktime" })).ok).toBe(true);
    expect((await check(good(), { mimeType: "video/quicktime" })).ok).toBe(true);
  });
  it("accepts an mdat that runs to the end of the file (size 0) and a 64-bit sized mdat", async () => {
    const open = concat(ftyp(), moov(), concat(u32(0), ascii("mdat"), new Uint8Array(50)));
    expect((await check(open)).ok).toBe(true);
    const wide = concat(ftyp(), concat(u32(1), ascii("mdat"), u32(0), u32(16 + 20), new Uint8Array(20)), moov());
    expect((await check(wide, { chunk: 3 })).ok).toBe(true);
  });
  it("reads version-1 mvhd durations", async () => {
    const v1 = box("mvhd", Uint8Array.from([1, 0, 0, 0]), new Uint8Array(16), u32(1000), u32(0), u32(2500), new Uint8Array(70));
    const verdict = await check(concat(ftyp(), mdat(), box("moov", v1)));
    expect(verdict).toMatchObject({ ok: true, durationMs: 2500 });
  });
});

/** The same file as a QuickTime one: only the brand in the leading ftyp changes. */
const asMov = (bytes: Uint8Array) => { const copy = bytes.slice(); copy.set(ascii("qt  "), 8); return copy; };
/** Passes as MP4 and as MOV, whole and in small chunks, with the right count, hash and duration. */
async function expectAccepted(bytes: Uint8Array, chunks = [bytes.length, 5]) {
  for (const [file, mimeType] of [[bytes, "video/mp4"], [asMov(bytes), "video/quicktime"]] as const) {
    for (const chunk of chunks) expect(await check(file, { chunk, mimeType })).toEqual({ ok: true, bytes: file.length, sha256: sha(file), durationMs: 5000 });
  }
}
/** A track whose sample description (stsd) names these formats, as deep as a real file puts it. */
const track = (stsd: Uint8Array) => box("trak", box("mdia", box("minf", box("stbl", stsd))));
const describes = (...entries: Uint8Array[]) => track(box("stsd", u32(0), u32(entries.length), ...entries));
const entry = (format: string) => box(format, new Uint8Array(6), Uint8Array.from([0, 1]));

describe("checkVideoStream: location data never refuses a file (owner decision, Dec 23, 2026)", () => {
  const xmp = (body: string) => ascii(body);
  const xmp16 = (body: string) => body;
  const utf16 = (text: string, order: "le" | "be") => Uint8Array.from([...text].flatMap(ch => (order === "le" ? [ch.charCodeAt(0), 0] : [0, ch.charCodeAt(0)])));
  const XMP_UUID = Uint8Array.from([0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac]);
  const iso6709 = ascii("com.apple.quicktime.location.ISO6709");
  const cases: Array<[string, Uint8Array]> = [
    ["a GoPro gpmd track", good(describes(entry("avc1")), describes(entry("mp4a"), entry("gpmd")))],
    ["an Android camm track", good(describes(entry("camm")))],
    ["a DJI djmd track", good(describes(entry("djmd")))],
    ["©xyz in moov > udta", good(box("udta", box("©xyz", u32(0), ascii("+40.0000-075.0000/"))))],
    ["loci (3GPP) in moov > udta", good(box("udta", box("loci", new Uint8Array(24))))],
    ["QuickTime location key in moov > meta > keys", good(box("meta", box("hdlr", new Uint8Array(20)), box("keys", u32(0), u32(1), box("mdta", iso6709))))],
    ["QuickTime location key in a meta with version and flags", good(box("meta", u32(0), box("hdlr", new Uint8Array(20)), box("keys", u32(0), u32(1), box("mdta", iso6709))))],
    ["©xyz as an ilst item under meta", good(box("meta", u32(0), box("ilst", box("©xyz", u32(0), ascii("+40.0-075.0/")))))],
    ["a top-level XMP uuid box with exif:GPS fields", concat(ftyp(), mdat(), moov(), box("uuid", XMP_UUID, xmp("<x:xmpmeta><exif:GPSLatitude>40,0.0N</exif:GPSLatitude></x:xmpmeta>")))],
    ["a top-level XMP uuid box before the moov", concat(ftyp(), box("uuid", XMP_UUID, xmp("<exif:GPSLongitude>1</exif:GPSLongitude>")), mdat(), moov())],
    ["XMP in moov > uuid", good(box("uuid", XMP_UUID, xmp("<exif:GPSLatitude>1</exif:GPSLatitude>")))],
    ["XMP_ inside a top-level meta", concat(ftyp(), mdat(), moov(), box("meta", u32(0), box("XMP_", xmp("exif:GPSLatitude=1"))))],
    // F6 / L4: the gaps the review found.
    ["©xyz in a top-level udta", concat(ftyp(), mdat(), moov(), box("udta", box("©xyz", u32(0), ascii("+40.0-075.0/"))))],
    ["loci in a top-level udta before the moov", concat(ftyp(), box("udta", box("loci", new Uint8Array(24))), mdat(), moov())],
    ["©xyz in a top-level udta, after other boxes in it", concat(ftyp(), mdat(), moov(), box("udta", box("name", ascii("clip")), box("©xyz", u32(0), ascii("+1+1/"))))],
    ["a QuickTime location key other than ISO6709", good(box("meta", u32(0), box("keys", u32(0), u32(1), box("mdta", ascii("com.apple.quicktime.location.accuracy.horizontal")))))],
    ["a QuickTime location key (name) in a top-level meta", concat(ftyp(), mdat(), moov(), box("meta", u32(0), box("keys", u32(0), u32(1), box("mdta", ascii("com.apple.quicktime.location.name"))))) ],
    ["XMP GPS fields under another prefix bound to the exif namespace", concat(ftyp(), mdat(), moov(), box("uuid", XMP_UUID, xmp('<x:xmpmeta xmlns:e="http://ns.adobe.com/exif/1.0/"><rdf:Description e:GPSLatitude="40,0.0N" e:GPSLongitude="75,0.0W"/></x:xmpmeta>')))],
    ["XMP with only GPSLongitude, as an attribute", concat(ftyp(), mdat(), moov(), box("uuid", XMP_UUID, xmp('<rdf:Description exif:GPSLongitude="75,0.0W"/>')))],
    ["XMP in UTF-16 little-endian in a uuid box", concat(ftyp(), mdat(), moov(), box("uuid", XMP_UUID, utf16(xmp16("<exif:GPSLatitude>40</exif:GPSLatitude>"), "le")))],
    ["XMP in UTF-16 big-endian in a uuid box", concat(ftyp(), mdat(), moov(), box("uuid", XMP_UUID, utf16(xmp16("<exif:GPSLatitude>40</exif:GPSLatitude>"), "be")))],
    ["XMP in UTF-16 little-endian with a byte order mark, inside moov > udta > XMP_", good(box("udta", box("XMP_", Uint8Array.from([0xff, 0xfe]), utf16(xmp16("<rdf:Description e:GPSLongitude='1'/>"), "le"))))],
    ["a QuickTime location key written in UTF-16", concat(ftyp(), mdat(), moov(), box("meta", u32(0), utf16(xmp16("com.apple.quicktime.location.ISO6709"), "be")))],
  ];
  it.each(cases)("accepts %s", async (_name, bytes) => {
    await expectAccepted(bytes);
  });
  it.each(["uuid", "meta", "udta"])("skips a top-level %s box over 2 MB, before or after the moov", async type => {
    const big = box(type, ascii("exif:GPSLatitude com.apple.quicktime.location.ISO6709"), new Uint8Array(3 * 1024 * 1024));
    await expectAccepted(concat(ftyp(), big, mdat(), moov()), [65_536]);
    await expectAccepted(concat(ftyp(), mdat(), moov(), big), [65_536]);
  });
  it("skips a top-level metadata box that runs to the end of the file (size 0), like mdat", async () => {
    await expectAccepted(concat(ftyp(), mdat(), moov(), u32(0), ascii("uuid"), new Uint8Array(40)));
  });
  it("accepts a file whose top-level udta and meta hold only other boxes", async () => {
    const harmless = concat(ftyp(), mdat(), moov(), box("udta", box("name", ascii("clip")), box("©too", u32(0), ascii("a camera app"))), box("meta", u32(0), box("hdlr", new Uint8Array(20))));
    for (const chunk of [harmless.length, 5]) expect((await check(harmless, { chunk })).ok).toBe(true);
  });
  it("does not flag a file only because 4 random bytes look like ©xyz inside sample tables", async () => {
    const stbl = box("trak", box("mdia", box("minf", box("stbl", box("stsz", Uint8Array.from([0xa9, 0x78, 0x79, 0x7a, 0, 0, 0, 1]))))));
    expect((await check(concat(ftyp(), mdat(), box("moov", mvhd(), stbl)))).ok).toBe(true);
  });
});

describe("checkVideoStream: metadata and sample tables are not read", () => {
  const broken = concat(u32(9999), ascii("junk"), new Uint8Array(4));
  const short = concat(u32(3), ascii("junk"));
  it.each<[string, Uint8Array]>([
    ["a broken child in udta", box("udta", broken)],
    ["a broken child in meta", box("meta", u32(0), broken)],
    ["a broken child in ilst", box("ilst", short)],
    ["a broken child in stbl", box("trak", box("mdia", box("minf", box("stbl", broken))))],
    ["an stsd with nothing in it", track(box("stsd"))],
    ["an stsd entry longer than the box", track(box("stsd", u32(0), u32(1), u32(400), ascii("avc1")))],
    ["an stsd entry shorter than its header", track(box("stsd", u32(0), u32(1), short))],
  ])("accepts %s, which players accept", async (_name, extra) => {
    await expectAccepted(good(extra));
  });

  it("accepts an iPhone-like file with picture, sound and a mebx timed metadata track", async () => {
    const keys = box("keys", u32(0), u32(1), box("mdta", ascii("com.apple.quicktime.still-image-time")));
    await expectAccepted(good(describes(entry("hvc1")), describes(entry("mp4a")), describes(box("mebx", new Uint8Array(6), Uint8Array.from([0, 1]), keys))));
  });
});

describe("checkVideoStream: bad files", () => {
  const cases: Array<[string, Uint8Array]> = [
    ["an empty stream", new Uint8Array(0)],
    ["text that is not a video", ascii("GIF89a this is not a video at all, just some text")],
    ["a JPEG header", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1])],
    ["a file that does not begin with ftyp", concat(mdat(), ftyp(), moov())],
    ["no moov box", concat(ftyp(), mdat())],
    ["no ftyp box at all, only moov", moov()],
    ["a file cut off inside a box", good().slice(0, good().length - 10)],
    ["a file cut off inside a box header", concat(ftyp(), mdat(), Uint8Array.from([0, 0, 1]))],
    ["a box smaller than its own header", concat(ftyp(), u32(4), ascii("free"), moov())],
    ["a 64-bit box size that is too large to hold", concat(ftyp(), u32(1), ascii("mdat"), u32(0x7fffffff), u32(0))],
    ["an empty moov, with no mvhd", concat(ftyp(), mdat(), box("moov"))],
    ["a moov filled with zeros, with no mvhd", concat(ftyp(), mdat(), box("moov", new Uint8Array(200)))],
    ["a moov with a broken child", concat(ftyp(), mdat(), box("moov", mvhd(), concat(u32(9999), ascii("trak"), new Uint8Array(4))))],
    ...["trak", "mdia", "minf", "edts", "dinf"].map((type): [string, Uint8Array] => [`a broken child in ${type}`, good(box(type, concat(u32(9999), ascii("junk"), new Uint8Array(4))))]),
    ["a child in moov smaller than its own header", good(concat(u32(3), ascii("free")))],
    ["a QuickTime brand sent as video/mp4", concat(ftyp("qt  "), mdat(), moov())],
    ["a moov bigger than the cap", concat(ftyp(), concat(u32(0xffffff00), ascii("moov")))],
    ["an ftyp bigger than the cap", concat(box("ftyp", ascii("isom"), new Uint8Array(5000)), mdat(), moov())],
    ...["uuid", "meta", "udta"].map((type): [string, Uint8Array] => [`a ${type} box that claims more than the file holds`, concat(ftyp(), mdat(), moov(), u32(0xffffff00), ascii(type))]),
  ];
  it.each(cases)("%s -> bad_header", async (_name, bytes) => {
    for (const chunk of [bytes.length || 1, 3]) expect(await check(bytes, { chunk })).toMatchObject({ ok: false, code: "bad_header" });
  });
  it("rejects too many top-level boxes", async () => {
    const frees = new Uint8Array(30_000 * 8);
    for (let i = 0; i < 30_000; i++) frees.set(concat(u32(8), ascii("free")), i * 8);
    expect(await check(concat(ftyp(), frees, moov()))).toMatchObject({ ok: false, code: "bad_header" });
  });
});

describe("checkVideoStream: the byte cap, time and stream errors", () => {
  it("stops above the cap and says too_large, however small the declared size was", async () => {
    const bytes = good();
    expect(await check(bytes, { maxBytes: bytes.length - 1 })).toMatchObject({ ok: false, code: "too_large" });
    expect((await check(bytes, { maxBytes: bytes.length })).ok).toBe(true); // the cap is inclusive
  });
  it("counts the bytes that arrive, not the sizes a box claims", async () => {
    const lying = concat(ftyp(), concat(u32(0), ascii("mdat"), new Uint8Array(5000)));
    expect(await check(lying, { maxBytes: 1000 })).toMatchObject({ ok: false, code: "too_large" });
  });
  it("does not read the rest of the stream after an early verdict", async () => {
    let pulled = 0;
    const bytes = concat(ftyp(), moov(concat(u32(9999), ascii("trak"))), mdat(100000));
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { const at = pulled * 100; if (at >= bytes.length) controller.close(); else { controller.enqueue(bytes.slice(at, at + 100)); pulled++; } } });
    expect(await checkVideoStream(stream, { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher() })).toMatchObject({ ok: false, code: "bad_header" });
    expect(pulled).toBeLessThan(10);
  });
  it("gives up on a read that never answers when the signal aborts, and cancels the stream (F3)", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined), cancel() { cancelled = true; } });
    const controller = new AbortController();
    const pending = checkVideoStream(stream, { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher(), signal: controller.signal });
    const outcome = expect(pending).rejects.toBeInstanceOf(VideoCheckTimeout);
    controller.abort();
    await outcome;
    expect(cancelled).toBe(true);
  });
  it("throws VideoCheckTimeout when the time budget is over, and cancels the stream", async () => {
    let cancelled = false;
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(sent ? new Uint8Array(10) : ftyp()); sent = true; }, cancel() { cancelled = true; } });
    let calls = 0;
    await expect(checkVideoStream(stream, { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher(), expired: () => ++calls > 3 })).rejects.toBeInstanceOf(VideoCheckTimeout);
    expect(cancelled).toBe(true);
  });
  it("passes a stream error to the caller and never reports ok", async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(ftyp()); }, pull() { throw new Error("connection reset"); } });
    await expect(checkVideoStream(stream, { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher() })).rejects.toThrow("connection reset");
  });
});

/** A lazily generated file: ftyp, an mdat of the stated payload size (zeros, 1 MiB at a time), then a clean moov. Never held in memory. */
function syntheticFile(mdatPayload: number) {
  const head = concat(ftyp(), concat(u32(1), ascii("mdat"), u32(Math.floor((16 + mdatPayload) / 0x100000000)), u32((16 + mdatPayload) >>> 0)));
  const tail = moov();
  const total = head.length + mdatPayload + tail.length;
  const stream = () => { let phase = 0, left = mdatPayload; return new ReadableStream<Uint8Array>({ pull(controller) {
    if (phase === 0) { controller.enqueue(head); phase = 1; return; }
    if (phase === 1) { const n = Math.min(left, 1024 * 1024); if (n > 0) { controller.enqueue(new Uint8Array(n)); left -= n; } if (left === 0) phase = 2; return; }
    if (phase === 2) { controller.enqueue(tail); phase = 3; return; }
    controller.close();
  } }); };
  return { total, stream };
}

describe("checkVideoStream: the 300 MB streamed check (S2), against a generated stream", () => {
  it("passes an object of exactly the cap, hashing and counting as it streams", async () => {
    const file = syntheticFile(MAX_VIDEO_BYTES - concat(ftyp(), moov()).length - 16);
    expect(file.total).toBe(MAX_VIDEO_BYTES);
    const expected = createHash("sha256");
    const reader = file.stream().getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; expected.update(value); }
    const verdict = await checkVideoStream(file.stream(), { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher() });
    expect(verdict).toEqual({ ok: true, bytes: MAX_VIDEO_BYTES, sha256: expected.digest("hex"), durationMs: 5000 });
  }, 60_000);
  it("stops one byte over the cap with too_large", async () => {
    const file = syntheticFile(MAX_VIDEO_BYTES - concat(ftyp(), moov()).length - 16 + 1);
    expect(file.total).toBe(MAX_VIDEO_BYTES + 1);
    expect(await checkVideoStream(file.stream(), { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher() })).toMatchObject({ ok: false, code: "too_large" });
  }, 60_000);
});

describe("checkVideoStream: crafted files cannot waste time (L3)", () => {
  const frees = (count: number) => { const out = new Uint8Array(count * 8); const one = concat(u32(8), ascii("free")); for (let i = 0; i < count; i++) out.set(one, i * 8); return out; };
  /** `levels` boxes inside each other, the innermost holding `inner`. */
  const nested = (levels: number, inner: Uint8Array) => { for (let level = 0; level < levels; level++) inner = box("trak", inner); return inner; };

  it("walks deeply nested boxes once: a file that is only large, not hostile, passes", async () => {
    const bytes = concat(ftyp(), mdat(), moov(nested(7, frees(6000))));
    for (const chunk of [bytes.length, 5000]) expect(await check(bytes, { chunk })).toMatchObject({ ok: true });
  });

  it("stops going down at the depth limit, so a very deep chain cannot overflow", async () => {
    expect(await check(concat(ftyp(), mdat(), moov(nested(5000, frees(1)))))).toMatchObject({ ok: true });
  });

  it("counts boxes visited over the whole file, not per box: many busy moov boxes are refused", async () => {
    const busy = moov(frees(20_000));
    expect((await check(concat(ftyp(), mdat(), busy))).ok).toBe(true);
    expect(await check(concat(ftyp(), mdat(), busy, busy, busy, busy, busy, busy))).toMatchObject({ ok: false, code: "bad_header" });
  });

  it("skips any number of large metadata boxes without keeping them", async () => {
    const payload = 2 * 1024 * 1024;
    const phases = [ftyp(), ...Array.from({ length: 60 }, () => [concat(u32(8 + payload), ascii("meta")), new Uint8Array(payload).fill(1)]).flat(), moov()];
    let next = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (next >= phases.length) controller.close(); else controller.enqueue(phases[next++].slice()); } });
    expect(await checkVideoStream(stream, { mimeType: "video/mp4", maxBytes: MAX_VIDEO_BYTES, hasher: nodeHasher() })).toMatchObject({ ok: true, durationMs: 5000 });
  }, 60_000);
});

describe("checkVideoStream: fuzz (A-Mc, 6.3 rule 4)", () => {
  // A small seeded generator, so a failing case can be replayed.
  const prng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const valid = good(box("udta", box("name", ascii("clip"))), box("trak", box("mdia", box("minf", box("stbl", box("stsd", u32(0), u32(1), box("avc1", new Uint8Array(8))))))));

  it("never throws or hangs on random bytes, and never says ok", async () => {
    const random = prng(1);
    for (let i = 0; i < 300; i++) {
      const bytes = Uint8Array.from({ length: Math.floor(random() * 200) }, () => Math.floor(random() * 256));
      expect((await check(bytes, { chunk: 1 + Math.floor(random() * 40) })).ok).toBe(false);
    }
  });
  it("never says ok for any strict prefix of a valid file", async () => {
    for (let length = 0; length < valid.length; length++) expect((await check(valid.slice(0, length), { chunk: 13 })).ok, `prefix ${length}`).toBe(false);
  });
  it("returns an answer for every one-byte mutation of a valid file, the same for any chunking", async () => {
    const random = prng(7);
    for (let i = 0; i < 400; i++) {
      const mutated = valid.slice();
      mutated[Math.floor(random() * mutated.length)] = Math.floor(random() * 256);
      const whole = await check(mutated);
      const cut = await check(mutated, { chunk: 1 + Math.floor(random() * 30) });
      // An early verdict reports the bytes read so far, which depends on the chunking; the verdict itself must not.
      expect(cut.ok).toBe(whole.ok);
      if (!cut.ok && !whole.ok) expect(cut.code).toBe(whole.code);
      if (cut.ok && whole.ok) expect(cut).toEqual(whole);
      if (whole.ok) expect(whole.bytes).toBe(mutated.length);
    }
  });
});
