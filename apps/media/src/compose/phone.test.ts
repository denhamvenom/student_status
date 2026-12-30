import { ConvexError } from "convex/values";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { libraryError } from "../../../../convex/lib/mediaLibrary";
import { uploadError } from "../../../../convex/lib/mediaUpload";
import { upload as uploadWords } from "../copy";
import type { FinishedPicture } from "../graphics";
import { HASHES_KEY, stopAll } from "../upload/liveUploads";
import { firstPartHash, type PartUrl, type StartResult } from "../upload/multipart";
import { createPhoneUploads, type OpenUpload, type PhoneUploadsParts } from "../upload/phoneUploads";
import { sendBlock } from "./checks";
import { compose as copy } from "./copy";
import { stageOf, type Asset, type PostFile } from "./files";
import { openComposeFromPhone, type ComposeIncoming } from "./incoming";
import { MediaPart } from "./MediaPart";
import { takeChosen } from "./PhoneButtons";
import { createLeaving } from "./leaving";
import { progressWords } from "./phoneFiles";
import type { PostContent, Words } from "./post";
import { createVideoAddresses } from "./video";
import { SAVE_AFTER_MS } from "./saving";
import { createSession } from "./session";
import { asset, calls, id, readyPhoto, readyVideo, settled, videoAsset, words } from "./testing";

/** What `api.media.uploads.allowed` answers on the screen: undefined while it is asked. */
const permission = vi.hoisted(() => ({ answer: undefined as { allowed: boolean } | undefined }));
vi.mock("convex/react", async importOriginal => ({ ...await importOriginal<typeof import("convex/react")>(), useQuery: () => permission.answer }));

// Photos and videos from the phone as tiles of New post. The upload store is the real one; the server, the picture engine and the network are
// stand-ins that answer when the test says so.

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const PART = 10;
const NOW = 1_000_000;
const PICTURE: FinishedPicture = { bytes: Uint8Array.from([1, 2, 3]), width: 4000, height: 3000 };
const photo = (name: string) => new File([new Uint8Array(3)], name, { type: "image/jpeg" });
const video = (name: string, fill = 7) => new File([new Uint8Array(2 * PART).fill(fill)], name, { type: "video/mp4" });
const session1 = (n = 1): StartResult => ({ sessionId: `session-${n}`, assetId: `asset-${n}`, partSize: PART, partCount: 2, expiresAt: NOW + 1 });
const sent = { ok: true, headers: new Headers({ etag: '"e"' }) };

/** A step that reads a file or makes a hash takes more than a few turns of the queue. */
async function until(matches: () => boolean) {
  for (let turn = 0; turn < 5000 && !matches(); turn++) {
    await settled();
    await new Promise<void>(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(null); });
  }
  expect(matches()).toBe(true);
}

function phoneServer(hashes: Record<string, string> = {}) {
  const prepare = calls<[Blob], FinishedPicture>();
  const upload = calls<[{ name: string }], { assetId: Id<"mediaAssets"> }>();
  const start = calls<[{ name: string }], StartResult>();
  const put = calls<[string], typeof sent>();
  const complete = calls<[string], { assetId: string; state: "checking" }>();
  const open = { rows: [] as OpenUpload[], asked: 0, fails: false };
  const abort = vi.fn<(args: { sessionId: string }) => Promise<null>>(() => Promise.resolve(null));
  const values = new Map<string, string>(Object.keys(hashes).length ? [[HASHES_KEY, JSON.stringify(hashes)]] : []);
  const parts: PhoneUploadsParts = {
    preparePhonePhoto: file => prepare.call(file),
    uploadPhoto: upload.call,
    videos: {
      start: start.call,
      partUrls: args => Promise.resolve({ urls: args.partNumbers.map((partNumber): PartUrl => ({ partNumber, url: `${args.sessionId}/${partNumber}`, contentLength: PART, expiresAt: NOW })), savedParts: [] }),
      recordPart: () => Promise.resolve(null),
      complete: args => complete.call(args.sessionId),
      abort,
    },
    openUploads: () => { open.asked++; return open.fails ? Promise.reject(new Error("no connection")) : Promise.resolve([...open.rows]); },
    myAssets: () => Promise.resolve({ page: [] }),
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } },
    now: () => NOW,
    // Like fetch, a transfer that is stopped ends at once.
    video: { fetchFn: (url, init) => Promise.race([put.call(url), new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))]), attempts: 1 },
  };
  return { store: createPhoneUploads(parts), prepare, upload, start, put, complete, open, abort };
}
type Server = ReturnType<typeof phoneServer>;

function screen(server: Server, startFiles: PostFile[] = [], extra: Partial<Words> = {}) {
  const create = calls<[PostContent], { postId: Id<"posts">; revision: number }>();
  const update = calls<[Id<"posts">, number, PostContent], { revision: number }>();
  const watched = new Map<string, (asset: Asset | null) => void>();
  const problems: string[] = [];
  const session = createSession({
    stored: null, saved: null, words: words(extra), files: startFiles, online: true, onDuplicate() {}, phone: server.store, onPhoneProblem: message => problems.push(message),
    server: { create: create.call, update: update.call, submit: () => new Promise(() => {}), resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: () => new Promise(() => {}), prepare: () => new Promise(() => {}), save: () => new Promise(() => {}), explain: () => "failed", gone: "gone", watch(assetId, onAsset) { watched.set(assetId, onAsset); return () => { watched.delete(assetId); }; } },
  });
  session.start();
  const files = () => session.store.getState().files;
  const at = (place = 0) => files()[place];
  const names = () => files().map(file => file.name);
  /** What each tile says under it. */
  const says = () => files().map(file => {
    const stage = stageOf(file, session.store.getState().words.type);
    return stage.at === "failed" ? stage.message : progressWords(file)?.shown ?? stage.at;
  });
  const answer = (name: string, extra_: Partial<Asset> = {}) => watched.get(name)?.(asset(name, { id: id(name), source: "upload", ...extra_ }));
  return { session, create, update, watched, problems, files, at, names, says, answer };
}

/** A video whose upload is under way: the server has taken it on and the first piece is on its way. */
async function sending(server: Server, n = 1) {
  await until(() => server.start.made.length >= n);
  await server.start.made[n - 1].resolve(session1(n));
  await until(() => server.put.made.some(call => call.args[0].startsWith(`session-${n}/`)));
}
async function finish(server: Server, n = 1) {
  const puts = () => server.put.made.filter(call => call.args[0].startsWith(`session-${n}/`));
  await puts()[0].resolve(sent);
  await until(() => puts().length === 2);
  await puts()[1].resolve(sent);
  await until(() => server.complete.made.some(call => call.args[0] === `session-${n}`));
  await server.complete.made.find(call => call.args[0] === `session-${n}`)!.resolve({ assetId: `asset-${n}`, state: "checking" });
}

describe("a tile from the phone", () => {
  it("shows each step of a photo, and takes it into the post when it is added", async () => {
    const server = phoneServer();
    const { session, at, says, answer, create, names } = screen(server);
    expect(session.addPhone([photo("a.jpg"), photo("b.jpg")])).toBe(0);
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect(says()).toEqual([copy.file.preparing, copy.phone.inLine]);
    // Nothing of them can be saved yet, so leaving would lose them.
    expect(session.unsettled()).toBe(true);
    expect(sendBlock(session.store.getState().words, session.store.getState().files, NOW)?.words).toBe(copy.block.adding);
    await server.prepare.made[0].resolve(PICTURE);
    expect(says()).toEqual([copy.phone.sending, copy.phone.inLine]);
    expect(create.made).toHaveLength(0);
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    expect(at().upload).toBeNull();
    expect(at().assetId).toBe("asset-1");
    answer("asset-1", { state: "checking" });
    expect(says()[0]).toBe(copy.phone.checking);
    answer("asset-1");
    await settled();
    expect(says()[0]).toBe("preparing");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(create.made[0].args[0].items).toEqual([{ assetId: "asset-1", variantIds: [] }]);
  });

  it("shows each step of a video, with its percent, and takes it into the draft as soon as the server has it", async () => {
    const server = phoneServer();
    const { session, at, says, answer, create } = screen(server);
    session.addPhone([video("a.mp4")]);
    expect(says()).toEqual([copy.file.preparing]);
    expect(session.unsettled()).toBe(true);
    await sending(server);
    expect(says()).toEqual(["Sending 0%"]);
    expect(progressWords(at())?.said).toBe(copy.phone.sending);
    expect(at().assetId).toBe("asset-1");
    await server.put.made[0].resolve(sent);
    await until(() => server.put.made.length === 2);
    expect(says()).toEqual(["Sending 50%"]);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(create.made[0].args[0].items).toEqual([{ assetId: "asset-1", variantIds: [] }]);
    await server.put.made[1].resolve(sent);
    await until(() => server.complete.made.length === 1);
    expect(says()).toEqual([copy.phone.checking]);
    await server.complete.made[0].resolve({ assetId: "asset-1", state: "checking" });
    answer("asset-1", { state: "checking", kind: "video" });
    expect(says()).toEqual([copy.phone.checking]);
    answer("asset-1", { kind: "video", durationMs: 20_000 });
    expect(says()).toEqual(["ready"]);
  });

  it("does not put the next save off while only the percent moves", async () => {
    const server = phoneServer();
    const { session, create } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS - 1);
    await server.put.made[0].resolve(sent);
    await until(() => server.put.made.length === 2);
    await vi.advanceTimersByTimeAsync(1);
    expect(create.made).toHaveLength(1);
  });

  it("gives a file that can’t be used its own tile with the reason, and the others carry on, in the order chosen", () => {
    const server = phoneServer();
    const { session, names, at, says } = screen(server);
    session.addPhone([photo("a.jpg"), new File(["x"], "live.heic", { type: "image/heic" }), video("c.mp4")]);
    expect(names()).toEqual(["a.jpg", "live.heic", "c.mp4"]);
    expect(says()).toEqual([copy.file.preparing, libraryError("type_not_allowed").data.message, copy.phone.inLine]);
    expect(at(1).failure?.again).toBe(false);
    session.moveFile(at(2).key, 0);
    expect(names()).toEqual(["c.mp4", "a.jpg", "live.heic"]);
    session.removeFile(at(2).key);
    expect(names()).toEqual(["c.mp4", "a.jpg"]);
  });

  it("leaves out what does not fit before anything is sent", () => {
    const server = phoneServer();
    const { session, names } = screen(server, Array.from({ length: 9 }, (_, n) => readyPhoto(`p${n}`)));
    expect(session.addPhone([photo("x.jpg"), photo("y.jpg"), photo("z.jpg")])).toBe(2);
    expect(names().slice(9)).toEqual(["x.jpg"]);
    expect(server.store.getSnapshot().uploads.map(entry => entry.name)).toEqual(["x.jpg"]);
  });

  it.each(["reel", "story"] as const)("puts the new video in the old one’s place in a %s, and stops the old upload", async type => {
    const server = phoneServer();
    const { session, names } = screen(server, [], { type });
    session.addPhone([video("old.mp4")]);
    await sending(server);
    expect(session.addPhone([video("new.mp4", 1), video("more.mp4", 2)])).toBe(1);
    expect(names()).toEqual(["new.mp4"]);
    await until(() => server.abort.mock.calls.length === 1);
    expect(server.abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    await until(() => server.start.made.length === 2);
  });

  it("takes no photo into a Reel", () => {
    const server = phoneServer();
    const { session, names } = screen(server, [readyVideo("old")], { type: "reel" });
    expect(session.addPhone([photo("a.jpg")])).toBe(1);
    expect(names()).toEqual(["old"]);
    expect(server.store.getSnapshot().uploads).toEqual([]);
  });

  it("can be tried again after a failure", async () => {
    const server = phoneServer();
    const { session, at, says } = screen(server);
    session.addPhone([photo("a.jpg")]);
    await server.prepare.made[0].resolve(PICTURE);
    await server.upload.made[0].reject(new ConvexError({ code: "daily_picture_limit", message: "Too many today." }));
    expect(says()).toEqual(["Too many today."]);
    expect(at().failure?.again).toBe(true);
    session.retryFile(at().key);
    await settled();
    expect(says()).toEqual([copy.file.preparing]);
    expect(server.prepare.made).toHaveLength(2);
  });
});

describe("removing a tile and Undo", () => {
  it("while it waits in line: it never starts, and starts after Undo", async () => {
    const server = phoneServer();
    const { session, at, names, says } = screen(server);
    session.addPhone([photo("a.jpg"), photo("b.jpg")]);
    const removal = session.removeFile(at(1).key)!;
    expect(server.store.getSnapshot().uploads[1].state).toEqual({ status: "stopped" });
    removal.undo();
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect(says()).toEqual([copy.file.preparing, copy.phone.inLine]);
    await server.prepare.made[0].resolve(PICTURE);
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    await until(() => server.prepare.made.length === 2);
  });

  it("while a video is being sent: the server is told, and after Undo it starts again", async () => {
    const server = phoneServer();
    const { session, at, says } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    const removal = session.removeFile(at().key)!;
    await server.put.made[0].resolve(sent);
    await until(() => server.abort.mock.calls.length === 1);
    removal.undo();
    expect(at().assetId).toBeNull();
    await sending(server, 2);
    expect(at().assetId).toBe("asset-2");
    expect(says()).toEqual(["Sending 0%"]);
  });

  it("after a failure: the server is told, and after Undo it starts again", async () => {
    const server = phoneServer();
    const { session, at, says } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    await server.put.made[0].reject(new TypeError("offline"));
    await until(() => at().failure !== null);
    expect(says()).toEqual([uploadWords.connectionLost]);
    const removal = session.removeFile(at().key)!;
    expect(server.abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    removal.undo();
    await until(() => server.start.made.length === 2);
    expect(at().failure).toBeNull();
    expect(at().assetId).toBeNull();
  });

  it("while a photo is on its way: its tile goes and nothing else happens, and Undo finds it added", async () => {
    const server = phoneServer();
    const { session, at, names } = screen(server);
    session.addPhone([photo("a.jpg")]);
    await server.prepare.made[0].resolve(PICTURE);
    const removal = session.removeFile(at().key)!;
    expect(server.store.getSnapshot().uploads[0].state.status).toBe("sending");
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    expect(names()).toEqual([]);
    removal.undo();
    expect(at()).toMatchObject({ assetId: "asset-1", upload: null, failure: null });
  });

  it("when the type changes during an upload: the video that no longer fits stops, and Undo starts it", async () => {
    const server = phoneServer();
    const { session, names, says } = screen(server);
    session.addPhone([video("a.mp4"), video("b.mp4", 1)]);
    await sending(server);
    const change = session.setType("reel");
    expect([change.removed, names()]).toEqual([1, ["a.mp4"]]);
    expect(says()).toEqual(["Sending 0%"]);
    expect(server.store.getSnapshot().uploads[1].state).toEqual({ status: "stopped" });
    change.undo();
    expect(names()).toEqual(["a.mp4", "b.mp4"]);
    expect(says()).toEqual(["Sending 0%", copy.phone.inLine]);
  });
});

describe("leaving and coming back", () => {
  const here = { pathname: "/compose", search: "" }, there = { pathname: "/mine", search: "" };

  it("asks while a photo is on its way", () => {
    const { session } = screen(phoneServer());
    session.addPhone([photo("a.jpg")]);
    expect(createLeaving(session).asks(here, there)).toBe(true);
  });

  it("saves a video’s draft first and goes, and the upload carries on", async () => {
    const server = phoneServer();
    const { session, create } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    const leaving = createLeaving(session);
    expect(leaving.step()).toBe("save");
    void session.flush();
    await create.made[0].resolve({ postId: id("p"), revision: 1 });
    expect(leaving.step()).toBe("go");
    session.stop();
    expect(server.abort).not.toHaveBeenCalled();
    await finish(server);
    await until(() => server.store.getSnapshot().uploads[0].state.status === "added");
  });

  it("shows a running upload again on a draft that is reopened", async () => {
    const server = phoneServer();
    const first = screen(server);
    first.session.addPhone([video("a.mp4")]);
    await sending(server);
    first.session.stop();
    const reopened = readyVideo("asset-1", { id: id("asset-1"), source: "upload", state: "uploading" });
    const again = screen(server, [{ ...reopened, assetId: id("asset-1") }]);
    expect(again.says()).toEqual(["Sending 0%"]);
    await finish(server);
    await until(() => again.at().upload === null);
    again.answer("asset-1", { kind: "video" });
    expect(again.says()).toEqual(["ready"]);
  });
});

/** A draft's video as the server gives it after a reload cut its upload off, with what the server and this device kept of it. */
async function cutOff(kept: boolean, extra: Partial<OpenUpload> = {}) {
  const file = video("a.mp4");
  const row: OpenUpload = { sessionId: "session-1", assetId: "asset-1", name: "a.mp4", bytes: file.size, partSize: PART, partCount: 2, savedParts: [], state: "uploading", expiresAt: NOW + 1, ...extra };
  const server = phoneServer(kept ? { "session-1": await firstPartHash(file, PART) } : {});
  server.open.rows = [row];
  const draft: PostFile = { ...readyVideo("a.mp4", { id: id("asset-1"), source: "upload", state: "uploading" }), key: "saved0", assetId: id("asset-1") };
  return { server, draft, file };
}

describe("after a reload", () => {
  it("says a video was cut off, refuses a wrong one, and carries on with the same one", async () => {
    const { server, draft, file } = await cutOff(true);
    const { session, at, says } = screen(server, [draft]);
    await settled();
    expect(says()).toEqual([copy.phone.cutOff]);
    expect(at().cutOff).toEqual({ sessionId: "session-1", canResume: true });
    expect(sendBlock(session.store.getState().words, session.store.getState().files, NOW)?.words).toBe(copy.block.failed);
    await expect(session.resumeUpload("session-1", id("asset-1"), video("a.mp4", 3))).resolves.toBe(uploadWords.wrongFile);
    expect(says()).toEqual([copy.phone.cutOff]);
    await expect(session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBeNull();
    await until(() => server.put.made.length === 1);
    expect(says()).toEqual(["Sending 0%"]);
    expect(at().cutOff).toBeNull();
    expect(server.start.made).toHaveLength(0);
  });

  it("says when this device can’t carry it on, and Remove takes it off the server with nothing to undo", async () => {
    const { server, draft } = await cutOff(false);
    const { session, at, says, names, problems } = screen(server, [draft]);
    await settled();
    expect(says()).toEqual([copy.phone.cantCarryOn]);
    expect(session.removeFile(at().key)).toBeNull();
    await settled();
    expect(names()).toEqual([]);
    expect(server.abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    expect(problems).toEqual([]);
  });

  it("says when the server has no upload left for it, and asks the server nothing on Remove", async () => {
    const { server, draft } = await cutOff(true);
    server.open.rows = [];
    const { session, at, says } = screen(server, [draft]);
    await settled();
    expect(says()).toEqual([copy.phone.cantCarryOn]);
    session.removeFile(at().key);
    expect(server.abort).not.toHaveBeenCalled();
  });

  it("says when a discard fails", async () => {
    const { server, draft } = await cutOff(false);
    server.abort.mockRejectedValue(new Error("no connection"));
    const { session, at, problems } = screen(server, [draft]);
    await settled();
    session.removeFile(at().key);
    await settled();
    expect(problems).toEqual([copy.phone.notRemoved]);
    server.abort.mockRejectedValue(uploadError("phone_upload_off"));
    await expect(session.discard("session-1")).resolves.toBe(uploadError("phone_upload_off").data.message);
  });

  it("leaves a cut-off video that can be carried on in the list when its tile goes, and Undo brings the tile back", async () => {
    const { server, draft } = await cutOff(true);
    const { session, at, says } = screen(server, [draft]);
    await settled();
    const removal = session.removeFile(at().key)!;
    expect(server.abort).not.toHaveBeenCalled();
    expect(server.store.getSnapshot().unfinished.map(row => row.sessionId)).toEqual(["session-1"]);
    removal.undo();
    expect(says()).toEqual([copy.phone.cutOff]);
  });

  it("adds a tile for a video carried on from the list, and refuses when the post is full", async () => {
    const { server, file } = await cutOff(true);
    const full = screen(server, Array.from({ length: 10 }, (_, n) => readyPhoto(`p${n}`)));
    await settled();
    await expect(full.session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBe(copy.didNotFit.post(1));
    expect(server.store.getSnapshot().uploads).toEqual([]);
    full.session.stop();
    const room = screen(server);
    await settled();
    await expect(room.session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBeNull();
    expect(room.names()).toEqual(["a.mp4"]);
    expect(room.at().assetId).toBe("asset-1");
  });

  it("reads the list once when the screen opens and once after a video’s upload ends", async () => {
    const server = phoneServer();
    const { session } = screen(server);
    await settled();
    expect(server.open.asked).toBe(1);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    await finish(server);
    await until(() => server.store.getSnapshot().uploads[0].state.status === "added");
    await settled();
    expect(server.open.asked).toBe(2);
    session.readList();
    expect(server.open.asked).toBe(3);
  });

  it("says nothing about a draft’s video when the list can’t be read", async () => {
    const { server, draft } = await cutOff(true);
    server.open.fails = true;
    const { says } = screen(server, [draft]);
    await settled();
    expect(server.store.getSnapshot().list).toBe("failed");
    expect(says()).toEqual(["adding"]);
  });
});

describe("from the Media library", () => {
  function handOver(chosen: File[]): ComposeIncoming {
    let handed: ComposeIncoming | null = null;
    const navigate = ((to: string, options: { state: { compose: ComposeIncoming } }) => { expect(to).toBe("/compose"); handed = options.state.compose; }) as never;
    openComposeFromPhone(navigate, chosen);
    return handed!;
  }

  it("adds the chosen files to New post, once, and says how many did not fit", () => {
    const server = phoneServer();
    const { session, names } = screen(server);
    const incoming = handOver(Array.from({ length: 11 }, (_, n) => photo(`${n}.jpg`)));
    // Only a name goes on the history entry, which is all a reload keeps.
    expect(Object.values(incoming)).toEqual([expect.any(String)]);
    expect(session.receive(incoming)).toBe(1);
    expect(names()).toHaveLength(10);
  });

  it("does nothing after a reload, or a second time", () => {
    const server = phoneServer();
    const { session, names } = screen(server);
    expect(session.receive({ phone: "phone-from-before" })).toBe(0);
    const incoming = handOver([photo("a.jpg")]);
    session.receive(incoming);
    session.receive(incoming);
    expect(names()).toEqual(["a.jpg"]);
  });
});

it("drops everything at sign-out, and a late answer brings nothing back", async () => {
  const server = phoneServer();
  const { session, at } = screen(server);
  session.addPhone([photo("a.jpg")]);
  await server.prepare.made[0].resolve(PICTURE);
  stopAll(null);
  expect(server.store.getSnapshot().uploads).toEqual([]);
  await server.upload.made[0].resolve({ assetId: id("asset-1") });
  expect(at().assetId).toBeNull();
});

it("ties a reopened video to nothing when it is ready already", () => {
  const server = phoneServer();
  const { says, at } = screen(server, [{ ...readyVideo("done"), asset: videoAsset("done", { source: "upload" }) }]);
  expect(says()).toEqual(["ready"]);
  expect(at()).toMatchObject({ upload: null, cutOff: null });
});

describe("on the screen", () => {
  beforeEach(() => { permission.answer = { allowed: true }; });

  /** The Media part of New post as it is drawn. */
  function drawn({ session, files }: ReturnType<typeof screen>, type: Words["type"] = "post") {
    const videos = createVideoAddresses(() => new Promise(() => {}), () => NOW);
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(MediaPart, { files: files(), type, session, videos, say: () => {} })));
  }
  const picker = (html: string) => html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? null;

  it.each([
    ["post", "image/jpeg,image/png,video/mp4,video/quicktime", true],
    ["reel", "video/mp4,video/quicktime", false],
    ["story", "image/jpeg,image/png,video/mp4,video/quicktime", false],
  ] as const)("opens the phone’s own picker for a %s", (type, accept, multiple) => {
    const html = drawn(screen(phoneServer(), [], { type }), type);
    expect(html).toContain(copy.phone.add);
    expect(picker(html)).toContain(`accept="${accept}"`);
    expect(picker(html)?.includes("multiple")).toBe(multiple);
    expect(picker(html)).not.toContain("capture");
  });

  it("has no Add from phone for someone who may not upload, and keeps its place unseen while that is asked", () => {
    permission.answer = { allowed: false };
    const refused = drawn(screen(phoneServer()));
    expect(refused).not.toContain(copy.phone.add);
    expect(picker(refused)).toBeNull();
    permission.answer = undefined;
    expect(drawn(screen(phoneServer()))).toMatch(new RegExp(`class="btn np-unseen"[^>]*>(?:<svg.*?</svg>)?${copy.phone.add}`));
    permission.answer = { allowed: true };
    expect(drawn(screen(phoneServer()))).not.toContain("np-unseen");
  });

  it("gives what was chosen and empties the input, so the same file can be chosen again", () => {
    const one = photo("a.jpg");
    const input = { files: [one] as unknown as FileList, value: "C:/fakepath/a.jpg" };
    expect(takeChosen(input)).toEqual([one]);
    expect(input.value).toBe("");
    expect(takeChosen({ files: null, value: "" })).toEqual([]);
  });

  it("shows the percent of a video, and reads out where it is without it", async () => {
    const server = phoneServer();
    const all = screen(server);
    all.session.addPhone([video("a.mp4")]);
    await sending(server);
    const html = drawn(all);
    expect(html).toContain(">Sending 0%</span>");
    expect(html).toContain(`<span class="sr" role="status">${copy.phone.said("a.mp4", copy.phone.sending)}</span>`);
  });

  it("offers to choose a cut-off video again, and only Remove where this device can’t carry on", async () => {
    const kept = await cutOff(true);
    const can = screen(kept.server, [kept.draft]);
    const lost = await cutOff(false);
    const cannot = screen(lost.server, [lost.draft]);
    await settled();
    expect(drawn(can)).toContain(copy.phone.cutOff);
    expect(drawn(can)).toContain(`aria-label="${copy.phone.chooseVideoFor("a.mp4")}"`);
    // Its tile stands for it, so it is not listed a second time.
    expect(drawn(can)).not.toContain(copy.phone.unfinished);
    expect(drawn(cannot)).toContain("This video can’t carry on from this device.");
    expect(drawn(cannot)).toContain(`>${copy.file.remove}</button>`);
    expect(drawn(cannot)).not.toContain(copy.phone.chooseVideo);
  });

  it("lists the unfinished videos that have no tile here", async () => {
    const { server } = await cutOff(true);
    const all = screen(server);
    await settled();
    const html = drawn(all);
    expect(html).toContain(copy.phone.unfinished);
    expect(html).toContain(copy.phone.unfinishedNote);
    expect(html).toContain(`aria-label="${copy.phone.chooseVideoFor("a.mp4")}"`);
    expect(html).toContain(`aria-label="${copy.file.removeNamed("a.mp4")}"`);
  });

  it("says when the list could not be read, with Try again", async () => {
    const server = phoneServer();
    server.open.fails = true;
    const all = screen(server);
    await settled();
    expect(drawn(all)).toContain("We couldn’t check for unfinished videos.");
    expect(drawn(all)).toContain(`>${copy.file.tryAgain}</button>`);
  });
});
