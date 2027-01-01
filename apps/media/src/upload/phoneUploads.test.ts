import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { phonePhotoError, pictureLimitError } from "../../../../convex/lib/mediaLibrary";
import { cleanAssetName, uploadError, uploadMessage } from "../../../../convex/lib/mediaUpload";
import { compose as copy } from "../compose/copy";
import { upload as words } from "../copy";
import type { FinishedPicture } from "../graphics";
import { GraphicsError } from "../graphics/jobs";
import { HASHES_KEY, sawUser, stopAll } from "./liveUploads";
import { firstPartHash, type PartUrl, type StartResult } from "./multipart";
import { canRemove, canStop, createPhoneUploads, type OpenUpload, type OwnAsset, type PhoneUploads, type PhoneUploadsParts, type PhoneUploadState } from "./phoneUploads";

// The server, the picture engine and the network are stand-ins that answer only when the test says so, so the order of everything is chosen here.

/** A call that waits for the test. `next` gives the oldest one not yet taken, waiting for it to be made. */
function held<Args, Result>() {
  type Call = { args: Args; resolve: (result: Result) => void; reject: (error: unknown) => void };
  const made: Call[] = [];
  const takers: ((call: Call) => void)[] = [];
  let count = 0;
  return {
    call: (args: Args) => new Promise<Result>((resolve, reject) => {
      count++;
      const call = { args, resolve, reject }, taker = takers.shift();
      if (taker) taker(call); else made.push(call);
    }),
    next: () => new Promise<Call>(resolve => { const call = made.shift(); if (call) resolve(call); else takers.push(resolve); }),
    get count() { return count; },
  };
}

/** Waits for the store to say something that matches. */
const until = (store: PhoneUploads, matches: () => boolean) => new Promise<void>(resolve => {
  if (matches()) { resolve(); return; }
  const stop = store.subscribe(() => { if (matches()) { stop(); resolve(); } });
});
/** Lets every answer already given be handled. */
const settled = async () => { for (let turn = 0; turn < 100; turn++) await Promise.resolve(); };

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  };
}

const PART = 10;
const NOW = 1_000_000;
const jpegFile = (name: string, size = 3) => new File([new Uint8Array(size)], name, { type: "image/jpeg" });
/** Made-up bytes that start as a video does, with `ftyp` at bytes 4 to 7. */
const videoBytes = (size: number, fill: number) => {
  const bytes = new Uint8Array(size).fill(fill);
  if (size >= 8) bytes.set(new TextEncoder().encode("ftyp"), 4);
  return bytes;
};
const videoFile = (name: string, size = 2 * PART, fill = 7) => new File([videoBytes(size, fill)], name, { type: "video/mp4" });
/** A file of a declared size, without the memory. */
const sized = (name: string, type: string, size: number) => Object.defineProperty(new File(["x"], name, { type }), "size", { value: size });
const PICTURE: FinishedPicture = { bytes: Uint8Array.from([1, 2, 3]), width: 4000, height: 3000 };
const assetId = (n: number) => `asset-${n}` as Id<"mediaAssets">;

function setup(extra: Partial<PhoneUploadsParts> = {}) {
  const prepare = held<{ photo: Blob; signal: AbortSignal }, FinishedPicture>();
  const upload = held<Parameters<PhoneUploadsParts["uploadPhoto"]>[0], { assetId: Id<"mediaAssets"> }>();
  const start = held<{ name: string; bytes: number; uploadedVia?: string }, StartResult>();
  const put = held<{ url: string; signal?: AbortSignal }, { ok: boolean; headers: Headers }>();
  const complete = held<{ sessionId: string }, { assetId: string; state: "checking" }>();
  const open = held<undefined, readonly OpenUpload[]>();
  const abort = vi.fn<(args: { sessionId: string }) => Promise<null>>(() => Promise.resolve(null));
  const partUrls = vi.fn((args: { sessionId: string; partNumbers: number[] }) => Promise.resolve({
    urls: args.partNumbers.map((partNumber): PartUrl => ({ partNumber, url: `https://r2.invalid/${args.sessionId}/${partNumber}`, contentLength: PART, expiresAt: NOW })),
    savedParts: [] as number[],
  }));
  /** The person's library, newest first. */
  const library: OwnAsset[] = [];
  const myAssets = vi.fn<PhoneUploadsParts["myAssets"]>(() => Promise.resolve({ page: [...library] }));
  const storage = memoryStorage();
  /** What the library says of a video. */
  const asset = vi.fn<PhoneUploadsParts["asset"]>(() => Promise.resolve({ state: "uploading" }));
  const store = createPhoneUploads({
    preparePhonePhoto: (photo, signal) => prepare.call({ photo, signal }),
    uploadPhoto: upload.call,
    videos: { start: start.call, partUrls, recordPart: () => Promise.resolve(null), complete: complete.call, abort },
    openUploads: () => open.call(undefined),
    myAssets,
    asset,
    storage,
    now: () => NOW,
    video: { fetchFn: (url, init) => put.call({ url, signal: init.signal }), attempts: 1 },
    ...extra,
  });
  const states = () => store.getSnapshot().uploads.map(entry => entry.state.status);
  const state = (at = 0): PhoneUploadState => store.getSnapshot().uploads[at].state;
  const id = (at = 0) => store.getSnapshot().uploads[at].id;
  const becomes = (at: number, status: PhoneUploadState["status"]) => until(store, () => store.getSnapshot().uploads[at]?.state.status === status);
  const hashes = () => JSON.parse(storage.values.get(HASHES_KEY) ?? "{}") as Record<string, string>;
  const session = (n = 1, size = 2 * PART): StartResult => ({ sessionId: `session-${n}`, assetId: `asset-${n}`, partSize: PART, partCount: Math.ceil(size / PART), expiresAt: NOW + 1 });
  const sent = { ok: true, headers: new Headers({ etag: '"e"' }) };
  return { store, prepare, upload, start, put, complete, open, abort, partUrls, library, myAssets, asset, storage, states, state, id, becomes, hashes, session, sent };
}

async function unfinishedRow(file: File, extra: Partial<OpenUpload> = {}): Promise<{ row: OpenUpload; hash: string }> {
  const row: OpenUpload = {
    sessionId: "session-1", assetId: "asset-1", name: file.name, bytes: file.size, partSize: PART, partCount: Math.ceil(file.size / PART), savedParts: [1],
    state: "uploading", expiresAt: NOW + 1, ...extra,
  };
  return { row, hash: await firstPartHash(file, PART) };
}

/** A store after a reload: the server lists `rows`, and this device kept `hashes`. */
async function reloaded(rows: readonly OpenUpload[], hashes: Record<string, string>) {
  const all = setup();
  all.storage.values.set(HASHES_KEY, JSON.stringify(hashes));
  const done = all.store.refresh();
  (await all.open.next()).resolve(rows);
  await done;
  return all;
}

afterEach(() => { stopAll(); vi.unstubAllGlobals(); });

describe("who a file is for and how it came", () => {
  const ana = "ana" as Id<"appUsers">;

  it("belongs to the file from the moment it is added, also on a later try", async () => {
    sawUser("ben");
    const { store, start, becomes, id } = setup();
    store.add([{ shared: videoFile("shared.mp4"), as: ana }, videoFile("picked.mp4")]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const call = await start.next();
      expect(call.args).toMatchObject({ name: "shared.mp4", uploadedVia: "share_target", as: "ana" });
      if (attempt === 0) {
        call.reject(new Error("no signal"));
        await becomes(0, "failed");
        const picked = await start.next();
        expect(picked.args).toMatchObject({ name: "picked.mp4", uploadedVia: "picker", as: "ben" });
        picked.reject(new Error("no signal"));
        await becomes(1, "failed");
        store.retry(id(0));
      }
    }
  });

  it("says the same for a photo that is sent again", async () => {
    sawUser("ben");
    const { store, prepare, upload, becomes, id } = setup();
    store.add([{ shared: jpegFile("a.jpg"), as: ana }]);
    (await prepare.next()).resolve(PICTURE);
    (await upload.next()).reject(new Error("no signal"));
    await becomes(0, "failed");
    store.retry(id(0));
    (await prepare.next()).resolve(PICTURE);
    expect((await upload.next()).args).toMatchObject({ uploadedVia: "share_target", as: "ana" });
  });

  it("sends nothing of a shared file once someone else is signed in", async () => {
    sawUser("ana");
    const { store, prepare, upload, start } = setup();
    store.add([{ shared: jpegFile("a.jpg"), as: ana }, { shared: videoFile("b.mp4"), as: ana }]);
    const first = await prepare.next();
    sawUser("ben");
    first.resolve(PICTURE);
    await settled();
    expect([upload.count, start.count, store.getSnapshot().uploads]).toEqual([0, 0, []]);
  });
});

describe("choosing files", () => {
  it("gives a file that can't be used its own failed entry, and carries on with the others", async () => {
    const { store, prepare, start, states } = setup();
    const left = store.add([
      new File(["x"], "live.heic", { type: "image/heic" }),
      jpegFile("empty.jpg", 0),
      sized("huge.png", "image/png", 25_000_001),
      sized("long.mov", "video/quicktime", 300_000_001),
      videoFile("empty.mp4", 0),
      sized("just.jpg", "image/jpeg", 25_000_000),
      sized("just.mp4", "video/mp4", 300_000_000),
    ]);
    expect(left).toBe(0);
    expect(states()).toEqual(["failed", "failed", "failed", "failed", "failed", "preparing", "waiting"]);
    expect(store.getSnapshot().uploads.map(({ name, kind, state }) => [name, kind, state.status === "failed" && [state.code, state.message, state.canRetry]])).toEqual([
      ["live.heic", "photo", ["type_not_allowed", copy.phone.wrongKind, false]],
      ["empty.jpg", "photo", ["unreadable", copy.picture.unreadable, false]],
      ["huge.png", "photo", ["file_too_large", copy.picture.file_too_large, false]],
      ["long.mov", "video", ["too_large", uploadMessage("too_large"), false]],
      ["empty.mp4", "video", ["bad_header", uploadMessage("bad_header"), false]],
      ["just.jpg", "photo", false],
      ["just.mp4", "video", false],
    ]);
    expect((await prepare.next()).args.photo).toMatchObject({ name: "just.jpg" });
    expect(start.count).toBe(0);
  });

  it("takes the first ten and says how many were left out", () => {
    const { store } = setup();
    expect(store.add(Array.from({ length: 13 }, (_, n) => jpegFile(`${n}.jpg`)))).toBe(3);
    expect(store.getSnapshot().uploads.map(entry => entry.name)).toEqual(Array.from({ length: 10 }, (_, n) => `${n}.jpg`));
    expect(new Set(store.getSnapshot().uploads.map(entry => entry.id)).size).toBe(10);
  });

  it("sends one file at a time, in the order chosen", async () => {
    const { store, prepare, upload, start, put, complete, states, becomes, session, sent } = setup();
    store.add([jpegFile("a.jpg"), videoFile("b.mp4", PART), jpegFile("c.jpg")].map(shared => ({ shared, as: "ana" as Id<"appUsers"> })));
    const first = await prepare.next();
    expect(states()).toEqual(["preparing", "waiting", "waiting"]);
    first.resolve(PICTURE);
    const sending = await upload.next();
    expect(sending.args).toEqual({ name: "a.jpg", uploadedVia: "share_target", as: "ana", image: Uint8Array.from([1, 2, 3]).buffer });
    expect(states()).toEqual(["sending", "waiting", "waiting"]);
    expect(start.count).toBe(0);
    sending.resolve({ assetId: assetId(1) });
    const video = await start.next();
    expect(video.args).toMatchObject({ name: "b.mp4", uploadedVia: "share_target", as: "ana" });
    expect(prepare.count).toBe(1);
    video.resolve(session(2, PART));
    (await put.next()).resolve(sent);
    const finishing = await complete.next();
    expect(states()).toEqual(["added", "finishing", "waiting"]);
    finishing.resolve({ assetId: "asset-2", state: "checking" });
    await becomes(2, "preparing");
    expect(states()).toEqual(["added", "added", "preparing"]);
    expect(store.getSnapshot().uploads[1].state).toEqual({ status: "added", assetId: "asset-2" });
  });

  it("shows how far a video has got, and keeps only the hash of its first part while it goes", async () => {
    const { store, start, put, complete, state, becomes, hashes, session, sent, storage } = setup();
    const file = videoFile("b.mp4");
    store.add([file]);
    (await start.next()).resolve(session());
    const one = await put.next();
    expect(state()).toEqual({ status: "sending", parts: { sent: 0, total: 2 } });
    expect(hashes()).toEqual({ "session-1": await firstPartHash(file, PART) });
    expect([...storage.values.keys()]).toEqual([HASHES_KEY]);
    one.resolve(sent);
    const two = await put.next();
    expect(state()).toEqual({ status: "sending", parts: { sent: 1, total: 2 } });
    two.resolve(sent);
    (await complete.next()).resolve({ assetId: "asset-1", state: "checking" });
    await becomes(0, "added");
    expect(storage.values.size).toBe(0);
  });
});

describe("what went wrong", () => {
  it.each([
    ["the server's refusal of the photo", phonePhotoError("bad_dimensions"), "bad_dimensions", phonePhotoError("bad_dimensions").data.message, false],
    ["phone uploads turned off", uploadError("phone_upload_off"), "phone_upload_off", uploadMessage("phone_upload_off"), false],
    ["a picture limit", pictureLimitError("too_many_pictures", false), "too_many_pictures", pictureLimitError("too_many_pictures", false).data.message, true],
    ["an account that may not", new ConvexError("You do not have access to this. Ask a Coach."), "unknown", "You do not have access to this. Ask a Coach.", false],
    ["a lost connection", new Error("Failed to fetch https://deployment.invalid"), "unknown", copy.pictureNotSaved, true],
  ])("says %s, and goes on to the next file", async (_name, error, code, message, retry) => {
    const { store, prepare, upload, state, becomes } = setup();
    store.add([jpegFile("a.jpg"), jpegFile("b.jpg")]);
    (await prepare.next()).resolve(PICTURE);
    (await upload.next()).reject(error);
    await becomes(1, "preparing");
    expect(state()).toEqual({ status: "failed", code, message, canRetry: retry });
  });

  it.each([
    ["bad_dimensions", copy.picture.bad_dimensions, false],
    ["unreadable", copy.picture.unreadable, false],
    ["assets_failed", copy.pictureNotLoaded, true],
    ["failed", copy.picture.other, true],
  ] as const)("says why a photo could not be prepared: %s", async (code, message, retry) => {
    const { store, prepare, upload, state, becomes } = setup();
    store.add([jpegFile("a.jpg")]);
    (await prepare.next()).reject(new GraphicsError(code));
    await becomes(0, "failed");
    expect(state()).toEqual({ status: "failed", code, message, canRetry: retry });
    expect(upload.count).toBe(0);
  });

  it("uses the server's own sentence for a photo that can't fit", () => {
    expect(copy.picture.bad_dimensions).toBe(phonePhotoError("bad_dimensions").data.message);
  });
});

describe("a photo whose answer was lost", () => {
  /** What the server saves of `PICTURE` under this name. */
  const asset = (n: number, name: string, extra: Partial<OwnAsset> = {}): OwnAsset => ({ id: assetId(n), source: "upload", name, bytes: 3, width: 4000, height: 3000, ...extra });
  const offline = () => new Error("Connection lost while action was in flight");

  /** Takes the waiting entry as far as `uploadPhoto`, and loses the answer. `saved` is what the server had written by then. */
  async function loseAnswer(all: ReturnType<typeof setup>, at: number, saved?: OwnAsset) {
    (await all.prepare.next()).resolve(PICTURE);
    const call = await all.upload.next();
    if (saved) all.library.unshift(saved);
    call.reject(offline());
    await all.becomes(at, "failed");
  }

  it("is found in the library on retry: one asset, and nothing sent again", async () => {
    const all = setup();
    all.store.add([jpegFile("Pit\n walk.jpg")]);
    await loseAnswer(all, 0, asset(1, "Pit walk.jpg")); // the server cleans the name
    all.store.retry(all.id());
    await all.becomes(0, "added");
    expect(all.state()).toEqual({ status: "added", assetId: "asset-1" });
    expect([all.upload.count, all.prepare.count]).toEqual([1, 1]);
    expect(all.myAssets.mock.calls).toEqual([[{ paginationOpts: { numItems: 50, cursor: null } }]]);
  });

  it.each<[string, Partial<OwnAsset>]>([
    ["nothing was saved", { source: "drive" }],
    ["the name differs", { name: "b.jpg" }],
    ["the size differs", { bytes: 4 }],
    ["the width differs", { width: 3000 }],
    ["the height differs", { height: 4000 }],
  ])("is sent again when %s", async (_name, other) => {
    const all = setup();
    all.library.push(asset(9, "a.jpg", other));
    all.store.add([jpegFile("a.jpg")]);
    await loseAnswer(all, 0);
    all.store.retry(all.id());
    (await all.prepare.next()).resolve(PICTURE);
    (await all.upload.next()).resolve({ assetId: assetId(1) });
    await all.becomes(0, "added");
    expect(all.upload.count).toBe(2);
    expect(all.myAssets).toHaveBeenCalledTimes(1);
  });

  it("does not take the asset another entry has, though the picture is the same", async () => {
    const all = setup();
    all.store.add([jpegFile("a.jpg"), jpegFile("a.jpg")]);
    await loseAnswer(all, 0); // never saved
    (await all.prepare.next()).resolve(PICTURE);
    const second = await all.upload.next();
    all.library.unshift(asset(2, "a.jpg"));
    second.resolve({ assetId: assetId(2) });
    await all.becomes(1, "added");
    all.store.remove(all.id(1)); // taken off the list, it is still that entry's
    all.store.retry(all.id(0));
    (await all.prepare.next()).resolve(PICTURE);
    (await all.upload.next()).resolve({ assetId: assetId(3) });
    await all.becomes(0, "added");
    expect(all.state()).toEqual({ status: "added", assetId: "asset-3" });
  });

  it("gives two entries with the same picture one asset each", async () => {
    const all = setup();
    all.store.add([jpegFile("a.jpg"), jpegFile("a.jpg")]);
    await loseAnswer(all, 0, asset(1, "a.jpg"));
    await loseAnswer(all, 1, asset(2, "a.jpg"));
    all.store.retry(all.id(0));
    all.store.retry(all.id(1));
    await all.becomes(1, "added");
    expect(all.store.getSnapshot().uploads.map(entry => entry.state.status === "added" && entry.state.assetId).sort()).toEqual(["asset-1", "asset-2"]);
    expect(all.upload.count).toBe(2);
  });

  it("is not sent blindly when the library can't be read, and can be tried again", async () => {
    const all = setup();
    all.store.add([jpegFile("a.jpg")]);
    await loseAnswer(all, 0, asset(1, "a.jpg"));
    all.myAssets.mockRejectedValueOnce(offline());
    all.store.retry(all.id());
    await all.becomes(0, "failed");
    expect(all.state()).toEqual({ status: "failed", code: "unknown", message: copy.pictureNotSaved, canRetry: true });
    expect([all.upload.count, all.prepare.count]).toEqual([1, 1]);
    all.store.retry(all.id());
    await all.becomes(0, "added");
    expect(all.upload.count).toBe(1);
  });

  it("is still looked for when stopped during the look and tried again", async () => {
    const answer = held<undefined, { page: readonly OwnAsset[] }>();
    const all = setup({ myAssets: () => answer.call(undefined) });
    all.store.add([jpegFile("a.jpg")]);
    await loseAnswer(all, 0);
    all.store.retry(all.id());
    const first = await answer.next();
    all.store.stop(all.id());
    first.resolve({ page: [] });
    await settled();
    expect(all.states()).toEqual(["stopped"]);
    all.store.retry(all.id());
    (await answer.next()).resolve({ page: [asset(1, "a.jpg")] });
    await all.becomes(0, "added");
    expect(all.upload.count).toBe(1);
  });

  it.each([["the photo is there", [1]], ["it is not", []]])("brings nothing back after stopAll during the look, where %s", async (_name, found) => {
    const answer = held<undefined, { page: readonly OwnAsset[] }>();
    const all = setup({ myAssets: () => answer.call(undefined) });
    all.store.add([jpegFile("a.jpg"), jpegFile("b.jpg")]);
    await loseAnswer(all, 0);
    (await all.prepare.next()).reject(new GraphicsError("unreadable"));
    await all.becomes(1, "failed");
    all.store.retry(all.id(0));
    const look = await answer.next();
    stopAll();
    look.resolve({ page: found.map(n => asset(n, "a.jpg")) });
    await settled();
    expect(all.store.getSnapshot().uploads).toEqual([]);
    expect([all.upload.count, all.prepare.count]).toEqual([1, 2]);
  });

  it.each<[string, (all: ReturnType<typeof setup>) => Promise<void>]>([
    ["the server said why", async all => { (await all.prepare.next()).resolve(PICTURE); (await all.upload.next()).reject(pictureLimitError("too_many_pictures", false)); }],
    ["nothing had been sent", async all => { (await all.prepare.next()).reject(new GraphicsError("assets_failed")); }],
  ])("is not what a failure is where %s: the retry sends without looking", async (_name, fail) => {
    const all = setup();
    all.store.add([jpegFile("a.jpg")]);
    await fail(all);
    await all.becomes(0, "failed");
    all.store.retry(all.id());
    (await all.prepare.next()).resolve(PICTURE);
    (await all.upload.next()).resolve({ assetId: assetId(1) });
    await all.becomes(0, "added");
    expect(all.myAssets).not.toHaveBeenCalled();
  });
});

describe("stopping, trying again and removing", () => {
  it("never starts a waiting file that was stopped", async () => {
    const { store, prepare, upload, states, id, becomes } = setup();
    store.add([jpegFile("a.jpg"), jpegFile("b.jpg"), jpegFile("c.jpg")]);
    store.stop(id(1));
    (await prepare.next()).resolve(PICTURE);
    (await upload.next()).resolve({ assetId: assetId(1) });
    await becomes(2, "preparing");
    expect(states()).toEqual(["added", "stopped", "preparing"]);
    expect((await prepare.next()).args.photo).toMatchObject({ name: "c.jpg" });
  });

  it("stops a photo while it is prepared, sends nothing, and can be tried again", async () => {
    const { store, prepare, upload, states, id } = setup();
    store.add([jpegFile("a.jpg")]);
    const first = await prepare.next();
    store.stop(id());
    expect(first.args.signal.aborted).toBe(true);
    expect(states()).toEqual(["stopped"]);
    first.resolve(PICTURE); // an encode that ends after the stop
    await settled();
    expect(upload.count).toBe(0);
    expect(states()).toEqual(["stopped"]);
    store.retry(id());
    (await prepare.next()).resolve(PICTURE);
    (await upload.next()).resolve({ assetId: assetId(1) });
    await settled();
    expect(states()).toEqual(["added"]);
  });

  it("does not offer to stop or remove a photo that is on its way, because it will be added", async () => {
    const { store, prepare, upload, states, id } = setup();
    store.add([jpegFile("a.jpg")]);
    (await prepare.next()).resolve(PICTURE);
    const sending = await upload.next();
    expect([canStop(store.getSnapshot().uploads[0]), canRemove(store.getSnapshot().uploads[0])]).toEqual([false, false]);
    store.stop(id());
    store.remove(id());
    expect(states()).toEqual(["sending"]);
    sending.resolve({ assetId: assetId(1) });
    await settled();
    expect(states()).toEqual(["added"]);
    store.remove(id());
    expect(states()).toEqual([]);
  });

  it("stops a video while it is sent: the server is told once, nothing completes, and the next file starts", async () => {
    const { store, start, put, complete, prepare, abort, states, id, storage, session, sent } = setup();
    store.add([videoFile("a.mp4"), jpegFile("b.jpg")]);
    (await start.next()).resolve(session());
    const one = await put.next();
    store.stop(id());
    expect(one.args.signal?.aborted).toBe(true);
    expect(states()).toEqual(["stopped", "waiting"]);
    expect(storage.values.size).toBe(0);
    one.resolve(sent); // a PUT that ends after the stop
    await prepare.next();
    expect(abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    expect(complete.count).toBe(0);
    expect(states()).toEqual(["stopped", "preparing"]);
  });

  it("does not complete a video stopped during its last part", async () => {
    const { store, start, put, complete, abort, id, session, sent } = setup();
    store.add([videoFile("a.mp4", PART)]);
    (await start.next()).resolve(session(1, PART));
    const only = await put.next();
    store.stop(id());
    only.resolve(sent);
    await settled();
    expect(complete.count).toBe(0);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("starts again after a stop, not on the stopped upload, once that one has wound down", async () => {
    const { store, start, put, states, id, session } = setup();
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session(1));
    const one = await put.next();
    store.stop(id());
    store.retry(id());
    expect(states()).toEqual(["waiting"]);
    expect(start.count).toBe(1);
    one.reject(new DOMException("aborted", "AbortError"));
    (await start.next()).resolve(session(2));
    expect((await put.next()).args.url).toContain("session-2");
  });

  it("carries a failed video on where it stopped when it is tried again", async () => {
    const { store, start, put, complete, partUrls, state, id, becomes, hashes, session, sent } = setup();
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session());
    (await put.next()).reject(new TypeError("offline"));
    await becomes(0, "failed");
    expect(state()).toEqual({ status: "failed", code: "connection_lost", message: words.connectionLost, canRetry: true });
    expect(Object.keys(hashes())).toEqual(["session-1"]);
    partUrls.mockImplementationOnce(args => Promise.resolve({ urls: args.partNumbers.map(partNumber => ({ partNumber, url: `again/${partNumber}`, contentLength: PART, expiresAt: NOW })), savedParts: [1] }));
    store.retry(id());
    const two = await put.next();
    expect(two.args.url).toBe("again/2");
    two.resolve(sent);
    (await complete.next()).resolve({ assetId: "asset-1", state: "checking" });
    await becomes(0, "added");
    expect(start.count).toBe(1);
  });

  it("starts a video over when the server no longer has it", async () => {
    const { store, start, put, partUrls, state, id, becomes, storage, session } = setup();
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session(1));
    (await put.next()).reject(new TypeError("offline"));
    await becomes(0, "failed");
    partUrls.mockRejectedValueOnce(uploadError("upload_expired"));
    store.retry(id());
    await becomes(0, "failed");
    expect(state()).toMatchObject({ code: "upload_expired", canRetry: true });
    expect(storage.values.size).toBe(0);
    store.retry(id());
    (await start.next()).resolve(session(2));
    expect((await put.next()).args.url).toContain("session-2");
  });

  it("stops a failed video on the server when it is removed", async () => {
    const { store, start, put, abort, states, id, becomes, storage, session } = setup();
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session());
    (await put.next()).reject(new TypeError("offline"));
    await becomes(0, "failed");
    store.remove(id());
    expect(states()).toEqual([]);
    expect(abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    expect(storage.values.size).toBe(0);
  });
});

describe("what a screen needs to follow an upload", () => {
  it("names a video’s asset once the server takes it on, keeps it through a lost connection, and lets go when stopped", async () => {
    const { store, start, put, abort, id, becomes, session } = setup();
    const asset = () => store.getSnapshot().uploads[0].assetId;
    store.add([videoFile("a.mp4")]);
    expect(asset()).toBeNull();
    (await start.next()).resolve(session());
    const one = await put.next();
    expect(asset()).toBe("asset-1");
    one.reject(new TypeError("offline"));
    await becomes(0, "failed");
    expect(asset()).toBe("asset-1");
    store.stop(id());
    expect(store.getSnapshot().uploads[0]).toMatchObject({ assetId: null, state: { status: "stopped" } });
    expect(abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    // Stopped after a failure, it can still be started again, as a new upload.
    store.retry(id());
    (await start.next()).resolve(session(2));
    expect((await put.next()).args.url).toContain("session-2");
    expect(asset()).toBe("asset-2");
  });

  it("does not stop a failure that trying again can’t help", async () => {
    const { store, id, states } = setup();
    store.add([sized("long.mov", "video/quicktime", 400_000_000)]);
    store.stop(id());
    expect(states()).toEqual(["failed"]);
  });

  it("lists a failed video the server still holds, which can be carried on or removed from there", async () => {
    const { store, start, put, open, abort, becomes, states, session } = setup();
    const file = videoFile("a.mp4");
    const { row } = await unfinishedRow(file);
    store.add([file]);
    (await start.next()).resolve(session());
    (await put.next()).reject(new TypeError("offline"));
    await becomes(0, "failed");
    const read = store.refresh();
    (await open.next()).resolve([row]);
    await read;
    expect(store.getSnapshot().unfinished).toMatchObject([{ sessionId: "session-1", canResume: true }]);
    await expect(store.resume("session-1", file)).resolves.toBeNull();
    await put.next();
    expect(states()).toEqual(["sending"]);
    expect(store.getSnapshot().unfinished).toEqual([]);
    expect(start.count).toBe(1);
    expect(abort).not.toHaveBeenCalled();
  });

  it("drops a failed entry when its video is removed from that list", async () => {
    const { store, start, put, open, abort, becomes, states, session } = setup();
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session());
    (await put.next()).reject(new TypeError("offline"));
    await becomes(0, "failed");
    const read = store.refresh();
    (await open.next()).resolve([row]);
    await read;
    await expect(store.discard("session-1")).resolves.toBeNull();
    expect([states(), store.getSnapshot().unfinished]).toEqual([[], []]);
    expect(abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
  });

  it("says whether the list of unfinished videos is what the server said", async () => {
    const { store, open } = setup();
    expect(store.getSnapshot().list).toBe("unread");
    const refused = store.refresh();
    (await open.next()).reject(new Error("no connection"));
    await expect(refused).rejects.toThrow("no connection");
    expect(store.getSnapshot().list).toBe("failed");
    const answered = store.refresh();
    (await open.next()).resolve([]);
    await answered;
    expect(store.getSnapshot().list).toBe("read");
  });
});

describe("after a reload", () => {
  it("lists what the server says is unfinished, leaves out what has run out, and drops hashes it no longer lists", async () => {
    const file = videoFile("a.mp4");
    const { row, hash } = await unfinishedRow(file);
    const { store, storage, hashes } = await reloaded(
      [row, { ...row, sessionId: "old", expiresAt: NOW }, { ...row, sessionId: "other-device" }],
      { "session-1": hash, old: hash, "long-gone": hash },
    );
    expect(store.getSnapshot().unfinished).toEqual([
      { sessionId: "session-1", assetId: "asset-1", name: "a.mp4", bytes: 20, sentParts: 1, totalParts: 2, expiresAt: NOW + 1, canResume: true, completing: false },
      { sessionId: "other-device", assetId: "asset-1", name: "a.mp4", bytes: 20, sentParts: 1, totalParts: 2, expiresAt: NOW + 1, canResume: false, completing: false },
    ]);
    expect(hashes()).toEqual({ "session-1": hash });
    expect(storage.values.size).toBe(1);
  });

  it("does not drop the hash of an upload that started after the server was asked", async () => {
    const { store, open, start, put, hashes, session } = setup();
    const done = store.refresh();
    const asked = await open.next();
    store.add([videoFile("a.mp4")]);
    (await start.next()).resolve(session());
    await put.next();
    asked.resolve([]);
    await done;
    expect(Object.keys(hashes())).toEqual(["session-1"]);
  });

  it("carries on when the same video is chosen again", async () => {
    const file = videoFile("a.mp4");
    const { row, hash } = await unfinishedRow(file);
    const { store, start, put, complete, partUrls, states, becomes, storage, sent } = await reloaded([row], { "session-1": hash });
    partUrls.mockImplementationOnce(args => Promise.resolve({ urls: args.partNumbers.map(partNumber => ({ partNumber, url: `again/${partNumber}`, contentLength: PART, expiresAt: NOW })), savedParts: [1] }));
    expect(await store.resume("session-1", videoFile("a.mp4"))).toBeNull();
    expect(store.getSnapshot().unfinished).toEqual([]);
    const two = await put.next();
    expect(two.args.url).toBe("again/2");
    two.resolve(sent);
    (await complete.next()).resolve({ assetId: "asset-1", state: "checking" });
    await becomes(0, "added");
    expect(states()).toEqual(["added"]);
    expect(start.count).toBe(0);
    expect(store.getSnapshot().unfinished).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it.each([
    ["another name", videoFile("b.mp4")],
    ["another size", videoFile("a.mp4", 2 * PART + 1)],
    ["other contents", videoFile("a.mp4", 2 * PART, 9)],
  ])("refuses %s, and keeps the upload to carry on", async (_name, other) => {
    const { row, hash } = await unfinishedRow(videoFile("a.mp4"));
    const { store, partUrls, abort, hashes } = await reloaded([row], { "session-1": hash });
    expect(await store.resume("session-1", other)).toEqual({ code: "wrong_file", message: words.wrongFile });
    expect(store.getSnapshot().uploads).toEqual([]);
    expect(store.getSnapshot().unfinished).toMatchObject([{ canResume: true }]);
    expect(hashes()).toEqual({ "session-1": hash });
    expect(partUrls).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });

  it("stops an unfinished upload on the server, and keeps it listed when that fails", async () => {
    const { row, hash } = await unfinishedRow(videoFile("a.mp4"));
    const { store, abort, storage } = await reloaded([row], { "session-1": hash });
    abort.mockRejectedValueOnce(uploadError("storage"));
    expect(await store.discard("session-1")).toEqual({ code: "storage", message: uploadMessage("storage") });
    expect(store.getSnapshot().unfinished).toHaveLength(1);
    expect(await store.discard("session-1")).toBeNull();
    expect(store.getSnapshot().unfinished).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it("forgets an upload the server has already ended", async () => {
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    const { store, abort } = await reloaded([row], {});
    abort.mockRejectedValueOnce(uploadError("session_not_found"));
    expect(await store.discard("session-1")).toBeNull();
    expect(store.getSnapshot().unfinished).toEqual([]);
  });
});

describe("when the last answer about a video is lost", () => {
  /** A video whose every piece is on the server, where the answer to `complete` never comes. */
  async function lost(all: ReturnType<typeof setup>) {
    all.store.add([videoFile("a.mp4")]);
    (await all.start.next()).resolve(all.session());
    (await all.put.next()).resolve(all.sent);
    (await all.put.next()).resolve(all.sent);
    return all.complete.next();
  }
  const connectionDropped = () => new Error("Connection lost while action was in flight");

  it.each(["checking", "ready"] as const)("asks the library, and takes a video that is %s as added", async answered => {
    const all = setup();
    const call = await lost(all);
    all.asset.mockResolvedValueOnce({ state: answered });
    call.reject(connectionDropped());
    await all.becomes(0, "added");
    expect(all.asset.mock.calls).toEqual([["asset-1"]]);
    expect(all.store.getSnapshot().uploads[0].assetId).toBe("asset-1");
    expect(all.storage.values.size).toBe(0);
    expect(all.abort).not.toHaveBeenCalled();
  });

  it("keeps what is saved while the server may still be working, and takes the video once a retry finds it done", async () => {
    const all = setup();
    (await lost(all)).reject(connectionDropped());
    await all.becomes(0, "failed");
    expect(all.state()).toEqual({ status: "failed", code: "unknown", message: words.failed, canRetry: true });
    expect(all.store.getSnapshot().uploads[0].assetId).toBe("asset-1");
    expect(Object.keys(all.hashes())).toEqual(["session-1"]);
    // Trying again finds the upload already ended: by then the server has the video.
    all.partUrls.mockRejectedValueOnce(uploadError("session_closed"));
    all.asset.mockResolvedValueOnce({ state: "ready" });
    all.store.retry(all.id());
    await all.becomes(0, "added");
    expect(all.start.count).toBe(1);
  });

  it("says Try again, not that it already ended, while a retry finds the server still working", async () => {
    const all = setup();
    (await lost(all)).reject(connectionDropped());
    await all.becomes(0, "failed");
    all.partUrls.mockRejectedValueOnce(uploadError("session_closed"));
    all.store.retry(all.id());
    await until(all.store, () => all.partUrls.mock.calls.length === 2 && all.state().status === "failed");
    expect(all.state()).toEqual({ status: "failed", code: "session_closed", message: words.failed, canRetry: true });
    expect(all.store.getSnapshot().uploads[0].assetId).toBe("asset-1");
  });

  it.each([["has no such video", null], ["gave up on it", { state: "failed" as const }]])("starts over with the file when the library %s", async (_name, answered) => {
    const all = setup();
    const call = await lost(all);
    all.asset.mockResolvedValueOnce(answered);
    call.reject(connectionDropped());
    await all.becomes(0, "failed");
    expect(all.state()).toMatchObject({ canRetry: true });
    expect(all.store.getSnapshot().uploads[0].assetId).toBeNull();
    expect(all.storage.values.size).toBe(0);
    all.store.retry(all.id());
    (await all.start.next()).resolve(all.session(2));
    expect((await all.put.next()).args.url).toContain("session-2");
  });

  it("keeps what is saved when the library can’t be asked", async () => {
    const all = setup();
    const call = await lost(all);
    all.asset.mockRejectedValueOnce(connectionDropped());
    call.reject(connectionDropped());
    await all.becomes(0, "failed");
    expect(all.state()).toMatchObject({ canRetry: true });
    expect(Object.keys(all.hashes())).toEqual(["session-1"]);
  });

  it("drops the answer of the library that comes after sign-out", async () => {
    const all = setup();
    let answer: (value: { state: "ready" }) => void = () => {};
    const asked = new Promise<void>(resolve => {
      all.asset.mockImplementationOnce(() => new Promise(done => { answer = done; resolve(); }));
    });
    const call = await lost(all);
    call.reject(connectionDropped());
    await asked;
    stopAll();
    answer({ state: "ready" });
    await settled();
    expect(all.store.getSnapshot().uploads).toEqual([]);
  });
});

describe("a video that was stopped", () => {
  /** A video that is stopped after the server was asked what is unfinished, and before it answered. */
  async function stoppedAfterAsking() {
    const all = setup();
    all.store.add([videoFile("a.mp4")]);
    (await all.start.next()).resolve(all.session());
    const part = await all.put.next();
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    const done = all.store.refresh();
    const asked = await all.open.next();
    return { all, row, done, asked, part };
  }

  it("does not come back from a list asked for before", async () => {
    const { all, row, done, asked } = await stoppedAfterAsking();
    all.store.stop(all.id());
    await settled();
    asked.resolve([row]);
    await done;
    expect(all.store.getSnapshot().unfinished).toEqual([]);
  });

  it("does not come back when it was stopped before the server had said it started", async () => {
    const all = setup();
    all.store.add([videoFile("a.mp4")]);
    const started = await all.start.next();
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    const done = all.store.refresh();
    const asked = await all.open.next();
    all.store.stop(all.id());
    const ended = new Promise<void>(resolve => { all.abort.mockImplementationOnce(async () => { resolve(); return null; }); });
    started.resolve(all.session());
    await ended;
    asked.resolve([row]);
    await done;
    expect(all.store.getSnapshot().unfinished).toEqual([]);
  });

  it("is listed again when the server would not end it", async () => {
    const { all, row, done, asked, part } = await stoppedAfterAsking();
    all.abort.mockRejectedValueOnce(uploadError("storage"));
    all.store.stop(all.id());
    // As `fetch` does when stopped; then the server is asked to end the upload, and will not.
    part.reject(new DOMException("aborted", "AbortError"));
    await settled();
    expect(all.abort).toHaveBeenCalledTimes(1);
    asked.resolve([row]);
    await done;
    expect(all.store.getSnapshot().unfinished.map(entry => entry.sessionId)).toEqual(["session-1"]);
  });
});

describe("what the list says", () => {
  it("marks a video the server is putting together, which can only be waited for", async () => {
    const { row, hash } = await unfinishedRow(videoFile("a.mp4"), { state: "completing" });
    const { store } = await reloaded([row], { "session-1": hash });
    expect(store.getSnapshot().unfinished).toMatchObject([{ completing: true, canResume: false }]);
  });

  it("takes the answer of the question asked last, whichever comes first", async () => {
    const { store, open } = setup();
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    const first = store.refresh();
    const older = await open.next();
    const second = store.refresh();
    (await open.next()).resolve([]);
    await second;
    older.resolve([row]);
    await first;
    expect(store.getSnapshot()).toMatchObject({ unfinished: [], list: "read" });
  });

  it("says to add the video again where there is no Try again: run out, or unknown", async () => {
    const file = videoFile("a.mp4");
    const { row, hash } = await unfinishedRow(file);
    let time = NOW;
    const all = setup({ now: () => time });
    all.storage.values.set(HASHES_KEY, JSON.stringify({ "session-1": hash }));
    const done = all.store.refresh();
    (await all.open.next()).resolve([row]);
    await done;
    time = NOW + 1;
    expect(await all.store.resume("session-1", file)).toEqual({ code: "upload_expired", message: copy.phone.expired });
    expect(all.store.getSnapshot().unfinished).toEqual([]);
    expect(await all.store.resume("session-1", file)).toEqual({ code: "session_not_found", message: copy.phone.notFound });
  });

  it("makes one entry of a video chosen twice at once", async () => {
    const file = videoFile("a.mp4");
    const { row, hash } = await unfinishedRow(file);
    const { store, partUrls } = await reloaded([row], { "session-1": hash });
    expect(await Promise.all([store.resume("session-1", file), store.resume("session-1", file)])).toEqual([null, null]);
    expect(store.getSnapshot().uploads).toHaveLength(1);
    await settled();
    expect(partUrls.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe("an answer to start that is lost", () => {
  // A known limit: the server may have opened an upload this device was never told of. It counts against the two until it runs out, and shows in the
  // list on the next read, where it can be removed.
  it("opens a second upload when tried again", async () => {
    const { store, start, state, id, storage, becomes, session } = setup();
    store.add([videoFile("a.mp4")]);
    (await start.next()).reject(new Error("Connection lost while action was in flight"));
    await becomes(0, "failed");
    expect(state()).toEqual({ status: "failed", code: "unknown", message: words.failed, canRetry: true });
    expect(store.getSnapshot().uploads[0].assetId).toBeNull();
    expect(storage.values.size).toBe(0);
    store.retry(id());
    (await start.next()).resolve(session(2));
    await settled();
    expect(start.count).toBe(2);
  });
});

describe("what a video has to be", () => {
  /** A photo's first bytes under a video's name. */
  const disguised = () => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])], "clip.mp4", { type: "video/mp4" });

  it("never starts a file that only has a video's name, and carries on with the next", async () => {
    const { store, start, state } = setup();
    store.add([disguised(), videoFile("b.mp4")]);
    expect((await start.next()).args.name).toBe("b.mp4");
    expect(start.count).toBe(1);
    expect(state()).toEqual({ status: "failed", code: "bad_header", message: uploadMessage("bad_header"), canRetry: false });
  });

  /** A video's name over a `ftyp` box of this kind. */
  const boxed = (kind: string) => new File([`\0\0\0\u0018ftyp${kind}\0\0\0\0`], "clip.mp4", { type: "video/mp4" });

  it.each(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1", "avif", "avis"])("never starts a picture that has a video's name (%s)", async kind => {
    const { store, start, state } = setup();
    store.add([boxed(kind), videoFile("b.mp4")]);
    expect((await start.next()).args.name).toBe("b.mp4");
    expect(start.count).toBe(1);
    expect(state()).toMatchObject({ status: "failed", code: "bad_header", canRetry: false });
  });

  it.each(["qt  ", "mp42", "isom", "M4V "])("starts a video of the kind %s", async kind => {
    const { store, start } = setup();
    store.add([boxed(kind)]);
    expect((await start.next()).args.name).toBe("clip.mp4");
  });

  it("sends nothing of one chosen to carry an upload on", async () => {
    const { row, hash } = await unfinishedRow(disguised());
    const { store, partUrls, state, becomes } = await reloaded([row], { "session-1": hash });
    expect(await store.resume("session-1", disguised())).toBeNull();
    await becomes(0, "failed");
    expect(state()).toMatchObject({ code: "bad_header", canRetry: false });
    expect(partUrls).not.toHaveBeenCalled();
  });

  it("starts nothing for a video stopped while its first bytes are read", async () => {
    const { store, start, id } = setup();
    store.add([videoFile("a.mp4"), videoFile("b.mp4")]);
    store.stop(id());
    expect((await start.next()).args.name).toBe("b.mp4");
    expect(start.count).toBe(1);
  });

  it("still ends an upload on the server that was stopped while the first bytes of its video were read", async () => {
    const { row, hash } = await unfinishedRow(videoFile("a.mp4"));
    const { store, abort, partUrls, id } = await reloaded([row], { "session-1": hash });
    expect(await store.resume("session-1", videoFile("a.mp4"))).toBeNull();
    const ended = new Promise<{ sessionId: string }>(resolve => { abort.mockImplementationOnce(args => { resolve(args); return Promise.resolve(null); }); });
    store.stop(id());
    expect(await ended).toEqual({ sessionId: "session-1" });
    expect(partUrls).not.toHaveBeenCalled();
  });
});

describe("names", () => {
  it("shows a name as the server saves it, and sends the file's own", async () => {
    const own = "clips/\u202Eone\ntwo.mp4";
    const { store, start } = setup();
    store.add([videoFile(own), jpegFile("x".repeat(300))]);
    const shown = cleanAssetName(own, "Video");
    expect(shown).not.toContain("\n");
    expect(shown).not.toContain("clips");
    expect(store.getSnapshot().uploads.map(entry => entry.name)).toEqual([shown, "x".repeat(120)]);
    expect((await start.next()).args.name).toBe(own);
  });
});

describe("stopAll, at sign-out", () => {
  /** Everything is gone and stays gone: no entry, no saved hash, no new work and no write. */
  function expectSilent(all: ReturnType<typeof setup>) {
    expect(all.store.getSnapshot()).toEqual({ uploads: [], unfinished: [], list: "unread" });
    expect(all.storage.values.size).toBe(0);
    expect(all.storage.setItem).toHaveBeenCalledTimes(0);
  }

  it("during an encode: the late picture is not sent and the next file never starts", async () => {
    const all = setup();
    all.store.add([jpegFile("a.jpg"), jpegFile("b.jpg")]);
    const encode = await all.prepare.next();
    stopAll();
    expect(encode.args.signal.aborted).toBe(true);
    expectSilent(all);
    encode.resolve(PICTURE);
    await settled();
    expect(all.upload.count).toBe(0);
    expect(all.prepare.count).toBe(1);
    expectSilent(all);
  });

  it.each([
    ["an answer", (call: { resolve: (value: { assetId: Id<"mediaAssets"> }) => void; reject: (error: unknown) => void }) => call.resolve({ assetId: assetId(1) })],
    ["a failure", (call: { resolve: (value: { assetId: Id<"mediaAssets"> }) => void; reject: (error: unknown) => void }) => call.reject(new Error("signed out"))],
  ])("during uploadPhoto: %s that comes later brings nothing back", async (_name, answer) => {
    const all = setup();
    all.store.add([jpegFile("a.jpg"), jpegFile("b.jpg")]);
    (await all.prepare.next()).resolve(PICTURE);
    const sending = await all.upload.next();
    stopAll();
    answer(sending);
    await settled();
    expect(all.prepare.count).toBe(1);
    expectSilent(all);
  });

  it("during a PUT: the transfer is stopped, the late answer completes nothing and writes nothing", async () => {
    const all = setup();
    all.store.add([videoFile("a.mp4", PART), jpegFile("b.jpg")]);
    (await all.start.next()).resolve(all.session(1, PART));
    const transfer = await all.put.next();
    expect(all.storage.values.size).toBe(1);
    all.storage.setItem.mockClear();
    stopAll();
    expect(transfer.args.signal?.aborted).toBe(true);
    expectSilent(all);
    transfer.resolve(all.sent);
    await settled();
    expect(all.complete.count).toBe(0);
    expect(all.prepare.count).toBe(0);
    expectSilent(all);
  });

  it("while a video is being started: the late session is not saved", async () => {
    const all = setup();
    all.store.add([videoFile("a.mp4")]);
    const starting = await all.start.next();
    stopAll();
    starting.resolve(all.session());
    await vi.waitFor(() => { expect(all.abort).toHaveBeenCalledWith({ sessionId: "session-1" }); });
    expect(all.put.count).toBe(0);
    expectSilent(all);
  });

  it("while a video is being completed: the late answer is ignored", async () => {
    const all = setup();
    all.store.add([videoFile("a.mp4", PART)]);
    (await all.start.next()).resolve(all.session(1, PART));
    (await all.put.next()).resolve(all.sent);
    const completing = await all.complete.next();
    all.storage.setItem.mockClear();
    stopAll();
    completing.resolve({ assetId: "asset-1", state: "checking" });
    await settled();
    expectSilent(all);
  });

  it("while the server is being asked what is unfinished, or a file is being compared: the answer is ignored", async () => {
    const file = videoFile("a.mp4");
    const { row, hash } = await unfinishedRow(file);
    const all = await reloaded([row], { "session-1": hash });
    const comparing = all.store.resume("session-1", file);
    const asking = all.store.refresh();
    const asked = await all.open.next();
    stopAll();
    asked.resolve([row]);
    expect(await comparing).toBeNull();
    await asking;
    expectSilent(all);
  });

  it("twice, and then uploads work again", async () => {
    const all = setup();
    all.store.add([jpegFile("a.jpg")]);
    await all.prepare.next();
    stopAll();
    stopAll();
    all.store.add([jpegFile("b.jpg")]);
    (await all.prepare.next()).resolve(PICTURE);
    (await all.upload.next()).resolve({ assetId: assetId(2) });
    await settled();
    expect(all.states()).toEqual(["added"]);
  });

  it("removes the hashes a page load before this one left, with no store open", () => {
    const storage = memoryStorage();
    storage.values.set(HASHES_KEY, "{}");
    storage.values.set("something-else", "kept");
    vi.stubGlobal("localStorage", storage);
    expect(() => { stopAll(); stopAll(); }).not.toThrow();
    expect([...storage.values.keys()]).toEqual(["something-else"]);
  });
});

describe("storage that fails", () => {
  const broken = {
    getItem: () => { throw new Error("SecurityError"); },
    setItem: () => { throw new Error("QuotaExceededError"); },
    removeItem: () => { throw new Error("SecurityError"); },
  };

  it("does not stop an upload, a retry that carries on, or stopAll", async () => {
    const all = setup({ storage: broken });
    all.store.add([videoFile("a.mp4", PART)]);
    (await all.start.next()).resolve(all.session(1, PART));
    (await all.put.next()).reject(new TypeError("offline"));
    await all.becomes(0, "failed");
    all.store.retry(all.id());
    (await all.put.next()).resolve(all.sent);
    (await all.complete.next()).resolve({ assetId: "asset-1", state: "checking" });
    await all.becomes(0, "added");
    expect(all.start.count).toBe(1);
    expect(() => stopAll()).not.toThrow();
    expect(all.states()).toEqual([]);
  });

  it("reads what is not ours as nothing saved", async () => {
    const { row } = await unfinishedRow(videoFile("a.mp4"));
    for (const text of ["not json", "null", "[1]", '{"session-1":5}']) {
      const all = setup();
      all.storage.values.set(HASHES_KEY, text);
      const done = all.store.refresh();
      (await all.open.next()).resolve([row]);
      await done;
      expect(all.store.getSnapshot().unfinished, text).toMatchObject([{ canResume: false }]);
    }
  });
});

it("gives the same snapshot until something changes", async () => {
  const { store, prepare, id } = setup();
  const empty = store.getSnapshot();
  expect(store.getSnapshot()).toBe(empty);
  const listener = vi.fn();
  const stop = store.subscribe(listener);
  expect(store.add([])).toBe(0);
  store.stop("nothing");
  store.retry("nothing");
  store.remove("nothing");
  expect(store.getSnapshot()).toBe(empty);
  expect(listener).not.toHaveBeenCalled();
  store.add([jpegFile("a.jpg")]);
  const one = store.getSnapshot();
  expect(one).not.toBe(empty);
  await prepare.next();
  store.retry(id()); // it is not failed
  expect(store.getSnapshot()).toBe(one);
  stop();
  listener.mockClear();
  store.stop(id());
  expect(listener).not.toHaveBeenCalled();
  expect(store.getSnapshot()).not.toBe(one);
});
