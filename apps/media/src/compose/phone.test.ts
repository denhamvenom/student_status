import { ConvexError } from "convex/values";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { uploadError } from "../../../../convex/lib/mediaUpload";
import { upload as uploadWords } from "../copy";
import type { FinishedPicture } from "../graphics";
import { GraphicsError } from "../graphics/jobs";
import { HASHES_KEY, stopAll } from "../upload/liveUploads";
import { firstPartHash, type PartUrl, type StartResult } from "../upload/multipart";
import { createPhoneUploads, type OpenUpload, type PhoneUploadsParts } from "../upload/phoneUploads";
import { sendBlock } from "./checks";
import { compose as copy } from "./copy";
import type { DriveChoice } from "../library/choosing";
import { filesOf, stageOf, type Asset, type PostFile } from "./files";
import { openComposeFromPhone, type ComposeIncoming } from "./incoming";
import { MediaPart, RemoveQuestion } from "./MediaPart";
import { removeTile } from "./removing";
import { takeChosen } from "./PhoneButtons";
import { PhoneUnfinished } from "./PhoneUnfinished";
import { createLeaving } from "./leaving";
import { progressWords } from "./phoneFiles";
import { contentOf, type PostContent, type Words } from "./post";
import { createVideoAddresses } from "./video";
import { SAVE_AFTER_MS } from "./saving";
import { createSession, type Session } from "./session";
import { asset, calls, file, id, readyPhoto, readyVideo, settled, videoAsset, words } from "./testing";

type PhoneUnfinishedProps = Parameters<typeof import("./PhoneUnfinished").PhoneUnfinished>[0];

/** What `api.media.uploads.allowed` answers on the screen: undefined while it is asked. */
const permission = vi.hoisted(() => ({ answer: undefined as { allowed: boolean } | undefined }));
vi.mock("convex/react", async importOriginal => ({ ...await importOriginal<typeof import("convex/react")>(), useQueries: () => ({ allowed: permission.answer }) }));
/** The list of unfinished videos as the screen was given it, so that its buttons can be pressed. It is drawn as it is. */
const list = vi.hoisted(() => ({ given: null as null | PhoneUnfinishedProps }));
vi.mock("./PhoneUnfinished", async importOriginal => {
  const real = await importOriginal<typeof import("./PhoneUnfinished")>();
  return { PhoneUnfinished: (props: PhoneUnfinishedProps) => { list.given = props; return createElement(real.PhoneUnfinished, props); } };
});

// Photos and videos from the phone as tiles of New post. The upload store is the real one; the server, the picture engine and the network are
// stand-ins that answer when the test says so.

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const PART = 10;
const NOW = 1_000_000;
const PICTURE: FinishedPicture = { bytes: Uint8Array.from([1, 2, 3]), width: 4000, height: 3000 };
const photo = (name: string) => new File([new Uint8Array(3)], name, { type: "image/jpeg" });
/** Made-up bytes that start as a video does, with `ftyp` at bytes 4 to 7. */
const video = (name: string, fill = 7) => {
  const bytes = new Uint8Array(2 * PART).fill(fill);
  bytes.set(new TextEncoder().encode("ftyp"), 4);
  return new File([bytes], name, { type: "video/mp4" });
};
const session1 = (n = 1): StartResult => ({ sessionId: `session-${n}`, assetId: `asset-${n}`, partSize: PART, partCount: 2, expiresAt: NOW + 1 });
const sent = { ok: true, headers: new Headers({ etag: '"e"' }) };

/** The real clock, also while a test holds the time. */
const clock = performance.now.bind(performance);
/** Reading a file and making a hash happen on another thread, which takes as long as the computer is busy: so it waits for what it is asked, not for a number of turns. */
async function until(matches: () => boolean) {
  for (const end = clock() + 4000; clock() < end && !matches();) {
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
  /** What the library says of a video. */
  const library: { video: "uploading" | "checking" | null } = { video: "uploading" };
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
    asset: () => Promise.resolve(library.video === null ? null : { state: library.video }),
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } },
    now: () => NOW,
    // Like fetch, a transfer that is stopped ends at once.
    video: { fetchFn: (url, init) => Promise.race([put.call(url), new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))]), attempts: 1 },
  };
  return { store: createPhoneUploads(parts), prepare, upload, start, put, complete, open, abort, library };
}
type Server = ReturnType<typeof phoneServer>;

/** With `kept`, the post is a draft already and the server takes every save, so that `draft` can say what it holds. */
function screen(server: Server, startFiles: PostFile[] = [], extra: Partial<Words> = {}, kept = false) {
  const create = calls<[PostContent], { postId: Id<"posts">; revision: number }>();
  const update = calls<[Id<"posts">, number, PostContent], { revision: number }>();
  const watched = new Map<string, (asset: Asset | null) => void>();
  const watchErrors = new Map<string, (error: unknown) => void>();
  const problems: string[] = [];
  const copies = calls<[string], Id<"mediaAssets">>();
  let held = contentOf(words(extra), startFiles);
  let revision = 1;
  const save = (_: Id<"posts">, __: number, content: PostContent) => { held = content; return Promise.resolve({ revision: ++revision }); };
  const session = createSession({
    stored: kept ? { postId: id("p"), revision, status: "draft" } : null, saved: kept ? held : null,
    words: words(extra), files: startFiles, online: true, onDuplicate() {}, phone: server.store, onPhoneProblem: message => problems.push(message),
    server: { create: create.call, update: kept ? save : update.call, submit: () => new Promise(() => {}), resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: copies.call, prepare: () => new Promise(() => {}), save: () => new Promise(() => {}), explain: () => "failed", gone: "gone", watch(assetId, onAsset, onError) { watched.set(assetId, onAsset); watchErrors.set(assetId, onError); return () => { watched.delete(assetId); }; } },
  });
  session.start();
  const files = () => session.store.getState().files;
  const at = (place = 0) => files()[place];
  const names = () => files().map(file => file.name);
  /** What each tile says under it. */
  const says = () => files().map(file => {
    const stage = stageOf(file, session.store.getState().words.type);
    return stage.at === "failed" ? stage.message : progressWords(file, session.store.getState().online) ?? stage.at;
  });
  const answer = (name: string, extra_: Partial<Asset> = {}) => watched.get(name)?.(asset(name, { id: id(name), source: "upload", ...extra_ }));
  /** The files of the saved draft, once the save that is due has gone out. It is what a reload would open. */
  const draft = async () => { await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS); return held.items.map(item => String(item.assetId)); };
  const block = () => sendBlock(session.store.getState().words, files(), NOW);
  return { session, create, update, copies, watched, watchErrors, problems, files, at, names, says, answer, draft, block };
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
    expect(says()).toEqual([copy.phone.uploading, copy.phone.inLine]);
    expect(create.made).toHaveLength(0);
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    expect(at().assetId).toBe("asset-1");
    // Until the library has said what it has, the tile does not go back to "Adding…".
    expect(says()[0]).toBe(copy.phone.checking);
    answer("asset-1", { state: "checking" });
    expect(at().upload).toBeNull();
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
    expect(says()).toEqual([copy.phone.uploadingPercent(0)]);
    expect(at().assetId).toBe("asset-1");
    await server.put.made[0].resolve(sent);
    await until(() => server.put.made.length === 2);
    expect(says()).toEqual([copy.phone.uploadingPercent(50)]);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(create.made[0].args[0].items).toEqual([{ assetId: "asset-1", variantIds: [] }]);
    await server.put.made[1].resolve(sent);
    await until(() => server.complete.made.length === 1);
    expect(says()).toEqual([copy.phone.checking]);
    await server.complete.made[0].resolve({ assetId: "asset-1", state: "checking" });
    expect(says()).toEqual([copy.phone.checking]);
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
    expect(says()).toEqual([copy.file.preparing, copy.phone.wrongKind, copy.phone.inLine]);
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
    expect(says()).toEqual([copy.phone.uploadingPercent(0)]);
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
    expect(at()).toMatchObject({ assetId: "asset-1", upload: { state: { status: "added" } }, failure: null });
  });

  it("when the type changes during an upload: the video that no longer fits stops, and Undo starts it", async () => {
    const server = phoneServer();
    const { session, names, says } = screen(server);
    session.addPhone([video("a.mp4"), video("b.mp4", 1)]);
    await sending(server);
    const change = session.setType("reel");
    expect([change.removed, names()]).toEqual([1, ["a.mp4"]]);
    expect(says()).toEqual([copy.phone.uploadingPercent(0)]);
    expect(server.store.getSnapshot().uploads[1].state).toEqual({ status: "stopped" });
    change.undo();
    expect(names()).toEqual(["a.mp4", "b.mp4"]);
    expect(says()).toEqual([copy.phone.uploadingPercent(0), copy.phone.inLine]);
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
    expect(again.says()).toEqual([copy.phone.uploadingPercent(0)]);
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
    expect(at().cutOff).toEqual({ sessionId: "session-1", canResume: true, completing: false });
    expect(sendBlock(session.store.getState().words, session.store.getState().files, NOW)?.words).toBe(copy.block.failed);
    await expect(session.resumeUpload("session-1", id("asset-1"), video("a.mp4", 3))).resolves.toBe(uploadWords.wrongFile);
    expect(says()).toEqual([copy.phone.cutOff]);
    await expect(session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBeNull();
    await until(() => server.put.made.length === 1);
    expect(says()).toEqual([copy.phone.uploadingPercent(0)]);
    expect(at().cutOff).toBeNull();
    expect(server.start.made).toHaveLength(0);
  });

  it("says when the chosen video can’t be read, and to choose it again", async () => {
    const { server, draft, file } = await cutOff(true);
    const { session } = screen(server, [draft]);
    await settled();
    Object.defineProperty(file, "slice", { value: () => { throw new Error("The phone did not give the file."); } });
    await expect(session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBe("This video couldn’t be read. Choose it again. If it keeps happening, contact a Coach.");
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
    expect(says()).toEqual([copy.phone.lost]);
    // Nothing on the server ends with it, so it can be had back.
    const removal = session.removeFile(at().key);
    expect(removal).not.toBeNull();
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
    await expect(full.session.resumeUpload("session-1", id("asset-1"), file)).resolves.toBe(copy.phone.full.post);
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

describe("a video the server has finished", () => {
  it("stays in the draft when the answer that said so is lost", async () => {
    const server = phoneServer();
    const { session, at, says, create, update, answer } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    await create.made[0].resolve({ postId: id("p"), revision: 1 });
    await server.put.made[0].resolve(sent);
    await until(() => server.put.made.length === 2);
    await server.put.made[1].resolve(sent);
    await until(() => server.complete.made.length === 1);
    server.library.video = "checking";
    await server.complete.made[0].reject(new Error("Connection lost while action was in flight"));
    await until(() => server.store.getSnapshot().uploads[0].state.status === "added");
    answer("asset-1", { state: "checking", kind: "video" });
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(at()).toMatchObject({ assetId: "asset-1", failure: null });
    expect(says()).toEqual([copy.phone.checking]);
    expect(update.made).toHaveLength(0); // nothing of the draft changed
  });
});

describe("removing what would end an upload on the server", () => {
  function remove(session: Session, file: PostFile) {
    const asked: (() => void)[] = [], undos: unknown[] = [], said: string[] = [];
    removeTile(file, { session, ask: run => asked.push(run), offerUndo: removal => undos.push(removal), say: message => said.push(message), after() {} });
    return { asked, undos, said };
  }

  it("asks first about a video that can’t be carried on here, and then says it is gone, with no Undo", async () => {
    const { server, draft } = await cutOff(false);
    const { session, at, names } = screen(server, [draft]);
    await settled();
    const { asked, undos, said } = remove(session, at());
    expect(asked).toHaveLength(1);
    expect(names()).toEqual(["a.mp4"]);
    expect(server.abort).not.toHaveBeenCalled();
    asked[0]();
    await settled();
    expect(names()).toEqual([]);
    expect(server.abort.mock.calls).toEqual([[{ sessionId: "session-1" }]]);
    expect([undos, said]).toEqual([[], [copy.file.removed("a.mp4")]]);
  });

  it.each([["the server has no upload left for", false, []], ["can be carried on", true, null]] as const)("asks nothing about a video that %s, and offers Undo", async (_name, kept, rows) => {
    const { server, draft } = await cutOff(kept);
    if (rows) server.open.rows = [...rows];
    const { session, at, names } = screen(server, [draft]);
    await settled();
    const { asked, undos, said } = remove(session, at());
    expect([asked.length, undos.length, said.length, names().length]).toEqual([0, 1, 0, 0]);
    expect(server.abort).not.toHaveBeenCalled();
  });

  it("asks it as written, with the safe answer first and focused", () => {
    const html = renderToStaticMarkup(createElement(RemoveQuestion, { onRemove() {}, onClose() {} }));
    expect(html).toContain("Remove this video?");
    expect(html).toContain("You can’t undo this. If another draft or another device is using this video, it’s removed there too.");
    expect(html.indexOf("Keep it")).toBeLessThan(html.indexOf(">Remove</button>"));
    expect(html).toMatch(/<button[^>]*data-autofocus[^>]*>Keep it<\/button>/);
  });
});

describe("leaving before the files are in the post", () => {
  const here = { pathname: "/compose", search: "" }, there = { pathname: "/mine", search: "" };

  it("asks in its own words, and on Leave stops what is not in the draft", async () => {
    const server = phoneServer();
    const { session, create } = screen(server);
    session.addPhone([video("a.mp4"), video("b.mp4", 1), photo("c.jpg")]);
    await sending(server);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    await create.made[0].resolve({ postId: id("p"), revision: 1 });
    const leaving = createLeaving(session);
    expect(leaving.asks(here, there)).toBe(true);
    expect(leaving.step()).toBeNull();
    expect(leaving.question()).toEqual({ title: "Leave before your files are added?", notes: ["Some photos or videos aren’t in this post yet. If you leave now, they won’t be added."] });
    leaving.leave();
    // The video the draft has goes on; the two in line never start.
    expect(server.store.getSnapshot().uploads.map(entry => entry.name)).toEqual(["a.mp4"]);
    expect(server.abort).not.toHaveBeenCalled();
    await finish(server);
    await until(() => server.store.getSnapshot().uploads[0].state.status === "added");
    expect(server.start.made).toHaveLength(1);
    expect(server.prepare.made).toHaveLength(0);
  });

  it("keeps the usual title, with both notes, while words are unsaved too", () => {
    const { session } = screen(phoneServer());
    session.addPhone([photo("a.jpg")]);
    session.update({ caption: "Kickoff" });
    expect(createLeaving(session).question()).toEqual({ title: copy.leave.title, notes: [copy.leave.note, copy.leave.filesNote] });
  });

  it("asks about a file that failed and could be tried again, and not about one that can’t be", async () => {
    const server = phoneServer();
    const { session, at } = screen(server);
    session.addPhone([new File(["x"], "live.heic", { type: "image/heic" })]);
    expect(session.waitingFiles()).toBe(false);
    session.addPhone([photo("a.jpg")]);
    await server.prepare.made[0].resolve(PICTURE);
    await server.upload.made[0].reject(new ConvexError({ code: "daily_picture_limit", message: "Too many today." }));
    expect(at(1).failure?.again).toBe(true);
    expect(session.waitingFiles()).toBe(true);
    createLeaving(session).leave();
    expect(server.store.getSnapshot().uploads).toEqual([]);
  });

  it("stops the uploads of a draft that is deleted", async () => {
    const server = phoneServer();
    const { session, create } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    await create.made[0].resolve({ postId: id("p"), revision: 1 });
    await session.remove();
    expect(server.store.getSnapshot().uploads).toEqual([]);
    await server.put.made[0].resolve(sent);
    await until(() => server.abort.mock.calls.length === 1);
  });
});

describe("a file that would be refused, in a post that holds one", () => {
  it.each([
    ["story", readyPhoto("old"), new File(["x"], "live.heic", { type: "image/heic" }), "type_not_allowed"],
    ["story", readyPhoto("old"), new File([], "empty.jpg", { type: "image/jpeg" }), "other"],
    ["reel", readyVideo("old"), Object.defineProperty(video("long.mp4"), "size", { value: 300_000_001 }), "too_large"],
    ["story", readyPhoto("old"), Object.defineProperty(photo("huge.jpg"), "size", { value: 25_000_001 }), "file_too_large"],
  ] as const)("keeps the one a %s has and says why (%#)", (type, held, refused, code) => {
    const server = phoneServer();
    const { session, names, problems } = screen(server, [held], { type });
    expect(session.addPhone([refused])).toBe(0);
    expect(names()).toEqual(["old"]);
    expect(problems).toEqual([copy.phone.notReplaced[code]]);
    expect(server.store.getSnapshot().uploads).toEqual([]);
  });
});

describe("replacing the file of a Story or a Reel", () => {
  const oldPhoto = () => file("old", { pictures: { ig_story: { variantId: id("v-old"), url: "", width: 1080, height: 1920 } } });
  const oldVideo = () => readyVideo("old");
  const story = (server: Server) => screen(server, [oldPhoto()], { type: "story" }, true);
  const reel = (server: Server) => screen(server, [oldVideo()], { type: "reel" }, true);
  const KEPT = ["a-old"];
  /** A tile that was taken out stops its upload; the store keeps it, so that Undo can start it again. */
  const states = (server: Server) => server.store.getSnapshot().uploads.map(entry => entry.state.status);
  /** A video whose first piece has just failed: the phone has lost the connection. */
  async function lost(server: Server) {
    await sending(server);
    await server.put.made[0].reject(new Error("offline"));
  }

  it("gives the Story its photo back, and says why, when the new one can’t be read", async () => {
    const server = phoneServer();
    const { session, names, says, problems, draft, block } = story(server);
    session.addPhone([photo("new.jpg")]);
    expect(names()).toEqual(["new.jpg"]);
    expect(await draft()).toEqual(KEPT);
    expect(block()?.words).toBe(copy.block.adding);
    await server.prepare.made[0].reject(new GraphicsError("unreadable"));
    expect(names()).toEqual(["old"]);
    expect(says()).toEqual(["ready"]);
    expect(problems).toEqual(["That file is empty or can’t be read, so nothing was replaced. Add another one."]);
    expect(await draft()).toEqual(KEPT);
    expect(block()?.place).not.toBe("media");
    expect(server.store.getSnapshot().uploads).toEqual([]);
    expect(session.unsettled()).toBe(false);
  });

  it("gives the Reel its video back when the new file is not a video", async () => {
    const server = phoneServer();
    const { session, names, problems, draft } = reel(server);
    session.addPhone([new File(["just some words, not a video"], "notes.mp4", { type: "video/mp4" })]);
    expect(await draft()).toEqual(KEPT);
    await until(() => names()[0] === "old");
    expect(problems).toEqual([copy.phone.notReplaced.other]);
    expect(await draft()).toEqual(KEPT);
    expect(server.start.made).toHaveLength(0);
    expect(server.store.getSnapshot().uploads).toEqual([]);
  });

  it.each([
    ["too_many_pixels", "That photo is too large to open here, so nothing was replaced. Add a smaller one."],
    ["bad_dimensions", "That photo is too small, or too long and narrow, so nothing was replaced. Add another one."],
    ["unsupported", "This browser is too old to prepare photos, so nothing was replaced. Update it, or use another browser."],
  ] as const)("says why in words of its own (%s)", async (code, sentence) => {
    const server = phoneServer();
    const { session, names, problems } = story(server);
    session.addPhone([photo("new.jpg")]);
    await server.prepare.made[0].reject(new GraphicsError(code));
    expect(names()).toEqual(["old"]);
    expect(problems).toEqual([sentence]);
  });

  it("holds the old video in the draft until all of the new one has arrived, so a reload loses nothing", async () => {
    const server = phoneServer();
    const { session, at, answer, draft, block } = reel(server);
    session.addPhone([video("new.mp4")]);
    expect(await draft()).toEqual(KEPT);
    await sending(server);
    expect(at().assetId).toBe("asset-1");
    expect(await draft()).toEqual(KEPT);
    expect(session.waitingFiles()).toBe(true);
    expect(block()?.words).toBe(copy.block.adding);
    await finish(server);
    // Arrived and not yet looked at: it is saved now, not only once the library has answered.
    expect(await draft()).toEqual(["asset-1"]);
    expect(session.waitingFiles()).toBe(false);
    answer("asset-1", { kind: "video", durationMs: 20_000 });
    expect(at().replaces).toBeNull();
    expect(await draft()).toEqual(["asset-1"]);
  });

  it("holds the old photo in the draft while the new one is prepared and uploaded", async () => {
    const server = phoneServer();
    const { session, draft } = story(server);
    session.addPhone([photo("new.jpg")]);
    expect(await draft()).toEqual(KEPT);
    await server.prepare.made[0].resolve(PICTURE);
    expect(await draft()).toEqual(KEPT);
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    expect(await draft()).toEqual(["asset-1"]);
  });

  it("keeps Try again after a lost connection, and takes the new video once it gets through", async () => {
    const server = phoneServer();
    const { session, at, names, problems, draft, block } = reel(server);
    session.addPhone([video("new.mp4")]);
    await lost(server);
    await until(() => at().failure !== null);
    expect(at().failure?.again).toBe(true);
    expect(names()).toEqual(["new.mp4"]);
    expect(problems).toEqual([]);
    expect(await draft()).toEqual(KEPT);
    expect(block()?.words).toBe(copy.block.failed);
    expect(session.waitingFiles()).toBe(true);
    session.retryFile(at().key);
    await until(() => server.put.made.length === 2);
    await server.put.made[1].resolve(sent);
    await until(() => server.put.made.length === 3);
    await server.put.made[2].resolve(sent);
    await until(() => server.complete.made.length === 1);
    await server.complete.made[0].resolve({ assetId: "asset-1", state: "checking" });
    expect(await draft()).toEqual(["asset-1"]);
  });

  it("brings the old video back when the new one is removed after a lost connection, and Undo keeps it safe", async () => {
    const server = phoneServer();
    const { session, at, names, draft } = reel(server);
    session.addPhone([video("new.mp4")]);
    await lost(server);
    await until(() => at().failure !== null);
    const removal = session.removeFile(at().key)!;
    expect(names()).toEqual(["old"]);
    expect(states(server)).toEqual(["stopped"]);
    await until(() => server.abort.mock.calls.length === 1);
    expect(await draft()).toEqual(KEPT);
    expect(removal.undo()).toEqual({ back: true, madeRoom: null });
    expect(names()).toEqual(["new.mp4"]);
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
  });

  it("brings the old photo back when the new one is removed while it is still going, without sending it", async () => {
    const server = phoneServer();
    const { session, at, names, draft } = story(server);
    session.addPhone([photo("new.jpg")]);
    session.removeFile(at().key);
    expect(names()).toEqual(["old"]);
    await server.prepare.made[0].resolve(PICTURE);
    expect(server.upload.made).toHaveLength(0);
    expect(await draft()).toEqual(KEPT);
  });

  it.each([
    ["is still going", async () => {}],
    ["failed and could be tried again", async (server: Server) => { await server.prepare.made[0].resolve(PICTURE); await server.upload.made[0].reject(new ConvexError({ code: "daily_picture_limit", message: "Too many today." })); }],
  ] as const)("does not lose the good photo when a second one is chosen while the first %s", async (_, first) => {
    const server = phoneServer();
    const { session, at, names, problems, draft } = story(server);
    session.addPhone([photo("first.jpg")]);
    await first(server);
    session.addPhone([photo("second.jpg")]);
    expect(names()).toEqual(["second.jpg"]);
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
    // Photos are prepared one at a time, so the first one’s answer is still to come.
    await server.prepare.made[0].resolve(PICTURE);
    await until(() => server.prepare.made.length === 2);
    await server.prepare.made[1].reject(new GraphicsError("unreadable"));
    expect(names()).toEqual(["old"]);
    expect(problems).toEqual([copy.phone.notReplaced.other]);
    expect(await draft()).toEqual(KEPT);
  });

  it("keeps the good file through a second replacement that is refused at once", async () => {
    const server = phoneServer();
    const { session, at, names, draft } = story(server);
    session.addPhone([photo("first.jpg")]);
    session.addPhone([new File(["x"], "live.heic", { type: "image/heic" })]);
    expect(names()).toEqual(["first.jpg"]);
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
  });

  it("leaves the draft with the old video when the person signs out in between", async () => {
    const server = phoneServer();
    const { session, problems, draft } = reel(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    stopAll(null);
    expect(server.store.getSnapshot().uploads).toEqual([]);
    await server.put.made[0].resolve(sent);
    expect(await draft()).toEqual(KEPT);
    expect(problems).toEqual([]);
  });

  it("asks before leaving while the new video is not all there, and leaving stops it", async () => {
    const server = phoneServer();
    const { session, draft } = reel(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    const leaving = createLeaving(session);
    expect(leaving.asks({ pathname: "/compose", search: "" }, { pathname: "/mine", search: "" })).toBe(true);
    leaving.leave();
    expect(server.store.getSnapshot().uploads).toEqual([]);
    await until(() => server.abort.mock.calls.length === 1);
    expect(await draft()).toEqual(KEPT);
  });

  it.each([
    ["bad_header", "That file is empty or can’t be read, so nothing was replaced. Add another one."],
    ["upload_expired", "That video didn’t finish uploading, so nothing was replaced. Add it again."],
  ] as const)("brings the old video back when the server turns the new one down after it arrived (%s)", async (code, sentence) => {
    const server = phoneServer();
    const { session, names, problems, answer, draft } = reel(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    await finish(server);
    expect(await draft()).toEqual(["asset-1"]);
    answer("asset-1", { kind: "video", state: "checking" });
    expect(names()).toEqual(["asset-1"]);
    answer("asset-1", { kind: "video", state: "failed", message: uploadError(code).data.message });
    expect(names()).toEqual(["old"]);
    expect(problems).toEqual([sentence]);
    expect(await draft()).toEqual(KEPT);
  });

  it("gives the old file up for good once a good one is ready", async () => {
    const server = phoneServer();
    const { session, at, names, answer } = reel(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    await finish(server);
    answer("asset-1", { kind: "video", durationMs: 20_000 });
    const removal = session.removeFile(at().key)!;
    expect(names()).toEqual([]);
    removal.undo();
    expect(names()).toEqual(["asset-1"]);
    expect(at().replaces).toBeNull();
  });

  it("holds the old file until a file from the library has been copied", async () => {
    const server = phoneServer();
    const { session, copies, draft, at } = story(server);
    session.addDrive([{ driveFileId: "new", name: "new", kind: "image" }]);
    expect(await draft()).toEqual(KEPT);
    await copies.made[0].resolve(id("asset-9"));
    expect(at().assetId).toBe("asset-9");
    expect(await draft()).toEqual(["asset-9"]);
  });

  it("keeps the good photo under a file from the library chosen while a phone photo is going, and Remove brings it back", async () => {
    const server = phoneServer();
    const { session, copies, at, names, draft } = story(server);
    session.addPhone([photo("first.jpg")]);
    session.addDrive([{ driveFileId: "new", name: "new", kind: "image" }]);
    expect(at().replaces?.name).toBe("old");
    await copies.made[0].reject(new Error("no"));
    expect(names()).toEqual(["new"]);
    expect(await draft()).toEqual(KEPT);
    session.removeFile(at().key);
    expect(names()).toEqual(["old"]);
    expect(states(server)).toEqual(["stopped"]);
  });

  it("gives a Reel its video back when the type changes while a photo is replacing it, and Undo restores both", async () => {
    const server = phoneServer();
    const { session, at, names, draft } = screen(server, [oldVideo()], { type: "story" }, true);
    session.addPhone([photo("new.jpg")]);
    const change = session.setType("reel");
    expect(change.removed).toBe(1);
    expect(names()).toEqual(["old"]);
    expect(await draft()).toEqual(KEPT);
    change.undo();
    expect(names()).toEqual(["new.jpg"]);
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
  });

  it("lets the video that has become the Reel’s own go on when the person leaves", async () => {
    const server = phoneServer();
    const { session, draft } = story(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    session.setType("reel");
    expect(await draft()).toEqual(["asset-1"]);
    expect(session.waitingFiles()).toBe(false);
    const leaving = createLeaving(session);
    expect(leaving.question().notes).not.toContain(copy.leave.filesNote);
    leaving.leave();
    expect(states(server)).toEqual(["sending"]);
    await finish(server);
    expect(server.abort).not.toHaveBeenCalled();
  });

  it("keeps that video whole for the draft through a reload, with nothing to warn of", async () => {
    const server = phoneServer();
    const { session, draft } = story(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    session.setType("reel");
    expect(await draft()).toEqual(["asset-1"]);
    expect(createLeaving(session).holdsPage()).toBe(false);
    session.stop();
    expect(server.abort).not.toHaveBeenCalled();
  });

  it("keeps the Story’s photo through a second video chosen while the post is a Reel", async () => {
    const server = phoneServer();
    const { session, at, names, draft } = story(server);
    session.addPhone([video("first.mp4")]);
    session.setType("reel");
    session.addPhone([video("second.mp4", 1)]);
    session.setType("story");
    expect(names()).toEqual(["second.mp4"]);
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
    session.removeFile(at().key);
    expect(names()).toEqual(["old"]);
  });

  it("gives the good photo back when an Undo brings a tile whose upload is gone", async () => {
    const server = phoneServer();
    const { session, at, names, says } = story(server);
    session.addPhone([video("new.mp4")]);
    await sending(server);
    const removal = session.removeFile(at().key)!;
    server.store.remove(server.store.getSnapshot().uploads[0].id);
    removal.undo();
    expect(names()).toEqual(["old"]);
    expect(says()).toEqual(["ready"]);
  });

  it("does not put a photo into a Reel when the video that was replacing it fails, and has it again as a Story", async () => {
    const server = phoneServer();
    const { session, at, names, problems, draft } = story(server);
    session.addPhone([video("new.mp4")]);
    session.setType("reel");
    expect(names()).toEqual(["new.mp4"]);
    expect(await draft()).toEqual([]);
    await sending(server);
    session.setType("story");
    expect(at().replaces?.name).toBe("old");
    expect(await draft()).toEqual(KEPT);
    expect(problems).toEqual([]);
  });
});

describe("a tile that comes back after its upload is gone from the store", () => {
  const forget = (server: Server) => server.store.remove(server.store.getSnapshot().uploads[0].id);

  it("says the file is gone, and does not go on saying that it is on its way", () => {
    const server = phoneServer();
    const { session, at, says, block } = screen(server);
    session.addPhone([photo("a.jpg")]);
    const removal = session.removeFile(at().key)!;
    forget(server);
    removal.undo();
    expect(says()).toEqual(["gone"]);
    expect(at().failure?.again).toBe(false);
    expect(block()?.words).toBe(copy.block.failed);
  });

  it("is watched by its asset when all of it was sent", async () => {
    const server = phoneServer();
    const { session, at, says, answer } = screen(server);
    session.addPhone([photo("a.jpg")]);
    await server.prepare.made[0].resolve(PICTURE);
    await server.upload.made[0].resolve({ assetId: id("asset-1") });
    const removal = session.removeFile(at().key)!;
    forget(server);
    removal.undo();
    answer("asset-1");
    await settled();
    expect(says()).toEqual(["preparing"]);
  });
});

describe("a video that has all arrived and can’t be watched", () => {
  async function arrived() {
    const server = phoneServer();
    const shown = screen(server);
    shown.session.addPhone([video("a.mp4")]);
    await sending(server);
    await finish(server);
    return shown;
  }

  it("says it is gone, and does not keep asking", async () => {
    const { watched, says } = await arrived();
    watched.get("asset-1")!(null);
    expect(says()).toEqual(["gone"]);
    expect(watched.size).toBe(0);
  });

  it("keeps saying why until Try again, which watches it again", async () => {
    const { session, at, watched, watchErrors, says, answer } = await arrived();
    watchErrors.get("asset-1")!(new Error("offline"));
    expect(says()).toEqual(["failed"]);
    expect(watched.size).toBe(0);
    session.retryFile(at().key);
    answer("asset-1", { kind: "video", durationMs: 20_000 });
    expect(says()).toEqual(["ready"]);
  });
});

describe("a video the server is putting together", () => {
  it("shows Checking…, with nothing to remove and no question, on its tile", async () => {
    const { server, draft } = await cutOff(true, { state: "completing" });
    const { session, at, says } = screen(server, [draft]);
    await settled();
    expect(says()).toEqual([copy.phone.checking]);
    session.removeFile(at().key);
    expect(server.abort).not.toHaveBeenCalled();
  });
});

describe("a draft whose video is uploading on another device", () => {
  it("says what can be done, and shows the video once that device finishes", async () => {
    const { server, draft } = await cutOff(false, { savedParts: [1] });
    const { says, answer, at } = screen(server, [draft]);
    await settled();
    expect(says()).toEqual(["This video was started on another device or was cut off. If it’s still uploading there, wait. If not, remove it and add it again."]);
    answer("asset-1", { kind: "video", durationMs: 20_000 });
    expect(says()).toEqual(["ready"]);
    expect(at().cutOff).toBeNull();
  });
});

describe("a draft whose video the server gave up on", () => {
  it.each(["upload_expired", "size_mismatch"] as const)("says to remove it and add it again, not to try again (%s)", code => {
    const gaveUp = { state: "failed" as const, message: uploadError(code).data.message };
    const draft: PostFile = { ...readyVideo("gone", { id: id("gone"), source: "upload", state: "uploading" }), assetId: id("gone") };
    const { says, answer } = screen(phoneServer(), [draft]);
    answer("gone", { kind: "video", ...gaveUp });
    expect(says()).toEqual([copy.phone.lost]);
    // The same when the draft is opened and the server says it at once.
    const post = { type: "post" as const, items: [{ assetId: id("gone") as Id<"mediaAssets">, variantIds: [], coverMs: null, picture: null, asset: asset("gone", { id: id("gone"), source: "upload", kind: "video", ...gaveUp }) }] };
    expect(filesOf(post, "gone")[0].failure).toEqual({ message: copy.phone.lost, again: false });
  });
});

describe("carrying on from the list", () => {
  it("looks at the post again after the video is checked: full now, or on its way", async () => {
    const full = await cutOff(true);
    const nine = screen(full.server, Array.from({ length: 9 }, (_, n) => readyPhoto(`p${n}`)));
    await settled();
    const late = nine.session.resumeUpload("session-1", id("asset-1"), full.file);
    nine.session.addDrive([{ driveFileId: "d1", name: "d.jpg", kind: "image" }]);
    await expect(late).resolves.toBe("This Post is full. Remove a file, then choose the video again.");
    expect(nine.files()).toHaveLength(10);

    const other = await cutOff(true);
    const sendingIt = screen(other.server, [readyPhoto("p")]);
    sendingIt.session.update({ caption: "Kickoff" });
    await settled();
    const answer = sendingIt.session.resumeUpload("session-1", id("asset-1"), other.file);
    void sendingIt.session.send();
    expect(sendingIt.session.store.getState().sending).toBe(true);
    await expect(answer).resolves.toBeNull();
    expect(sendingIt.names()).toEqual(["p"]);
  });

  it("gives one tile to a video chosen twice at once", async () => {
    const { server, file } = await cutOff(true);
    const { session, names } = screen(server);
    await settled();
    await Promise.all([session.resumeUpload("session-1", id("asset-1"), file), session.resumeUpload("session-1", id("asset-1"), file)]);
    expect(names()).toEqual(["a.mp4"]);
    expect(server.store.getSnapshot().uploads).toHaveLength(1);
  });

  it.each([["post", "This Post is full. Remove a file, then choose the video again."], ["reel", "This Reel already has a video. Remove it, then choose the video again."], ["story", "This Story already has a file. Remove it, then choose the video again."]] as const)("has no room in a full %s, and says so", (type, words_) => {
    const held = type === "reel" ? [readyVideo("v")] : Array.from({ length: type === "post" ? 10 : 1 }, (_, n) => readyPhoto(`p${n}`));
    const { session } = screen(phoneServer(), held, { type });
    expect(session.noRoom(id("asset-1"))).toBe(words_);
    expect(screen(phoneServer(), [], { type }).session.noRoom(id("asset-1"))).toBeNull();
  });
});

describe("a screen that stops and starts again", () => {
  it("follows the uploads once, and reads the list again", async () => {
    const server = phoneServer();
    const { session, at, says } = screen(server);
    session.addPhone([video("a.mp4")]);
    await sending(server);
    session.stop();
    session.start();
    session.stop();
    session.start();
    await settled();
    expect(server.open.asked).toBe(3);
    await server.put.made[0].resolve(sent);
    await until(() => server.put.made.length === 2);
    expect(says()).toEqual([copy.phone.uploadingPercent(50)]);
    expect(at().assetId).toBe("asset-1");
    expect(server.store.getSnapshot().uploads).toHaveLength(1);
  });
});

describe("from the Team Library screen", () => {
  function handOver(chosen: File[], driveFiles?: DriveChoice[]): ComposeIncoming {
    let handed: ComposeIncoming | null = null;
    const navigate = ((to: string, options: { state: { compose: ComposeIncoming } }) => { expect(to).toBe("/compose"); handed = options.state.compose; }) as never;
    openComposeFromPhone(navigate, chosen, driveFiles);
    return handed!;
  }

  it("takes along what was chosen in the library, ahead of the phone’s files, and says what did not fit", () => {
    const { session, names } = screen(phoneServer());
    const drive: DriveChoice[] = Array.from({ length: 9 }, (_, n) => ({ driveFileId: `d${n}`, name: `drive ${n}`, kind: "image" }));
    expect(session.receive(handOver([photo("a.jpg"), photo("b.jpg")], drive))).toBe(1);
    expect(names()).toEqual([...drive.map(choice => choice.name), "a.jpg"]);
  });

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
  function drawn({ session, files }: ReturnType<typeof screen>, type: Words["type"] = "post", say: (message: string, tone?: "ok" | "error") => void = () => {}) {
    const videos = createVideoAddresses(() => new Promise(() => {}), () => NOW);
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(MediaPart, { files: files(), type, session, videos, say })));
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

  it("has no Add from phone for someone who may not upload, and one that can’t be pressed while that is asked", () => {
    permission.answer = { allowed: false };
    const refused = drawn(screen(phoneServer()));
    expect(refused).not.toContain(copy.phone.add);
    expect(picker(refused)).toBeNull();
    permission.answer = undefined;
    expect(drawn(screen(phoneServer()))).toMatch(new RegExp(`aria-disabled="true"[^>]*>(?:<svg.*?</svg>)?${copy.phone.checking}`));
    permission.answer = { allowed: true };
    expect(drawn(screen(phoneServer()))).not.toContain("aria-disabled=\"true\"");
  });

  it("gives what was chosen and empties the input, so the same file can be chosen again", () => {
    const one = photo("a.jpg");
    const input = { files: [one] as unknown as FileList, value: "C:/fakepath/a.jpg" };
    expect(takeChosen(input)).toEqual([one]);
    expect(input.value).toBe("");
    expect(takeChosen({ files: null, value: "" })).toEqual([]);
  });

  it("shows the percent of a video, and a tile reads out only what goes wrong", async () => {
    const server = phoneServer();
    const all = screen(server);
    all.session.addPhone([video("a.mp4")]);
    await sending(server);
    const html = drawn(all);
    expect(html).toContain(`>${copy.phone.uploadingPercent(0)}</span>`);
    // Its place is there already, so that words put in it are read.
    expect(html).toContain('<span class="sr" role="status"></span>');
    expect(html).not.toContain("a.mp4: ");
    await server.put.made[0].reject(new TypeError("offline"));
    await until(() => all.at().failure !== null);
    expect(drawn(all)).toContain(`<span class="sr" role="status">${copy.phone.said("a.mp4", uploadWords.connectionLost)}</span>`);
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
    expect(drawn(cannot)).toContain(copy.phone.cantCarryOn);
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

  it("removes nothing from the list before the question is answered", async () => {
    const { server } = await cutOff(true);
    const all = screen(server);
    await settled();
    drawn(all);
    list.given!.onRemove(server.store.getSnapshot().unfinished[0]);
    await settled();
    expect(server.abort).not.toHaveBeenCalled();
  });

  it("refuses Choose video on a full post at the press", async () => {
    const { server } = await cutOff(true);
    const all = screen(server, Array.from({ length: 10 }, (_, n) => readyPhoto(`p${n}`)));
    await settled();
    drawn(all);
    expect(list.given!.mayChoose(server.store.getSnapshot().unfinished[0])).toBe(false);
    const room = screen(server);
    await settled();
    drawn(room);
    expect(list.given!.mayChoose(server.store.getSnapshot().unfinished[0])).toBe(true);
  });

  it("says in a message when an upload ran out of time, its row being gone", async () => {
    const { server, file } = await cutOff(true);
    const all = screen(server);
    await settled();
    const messages: unknown[] = [];
    drawn(all, "post", (message, tone) => messages.push([message, tone]));
    const row = server.store.getSnapshot().unfinished[0];
    server.open.rows = [];
    await server.store.refresh();
    list.given!.onResume(row, file);
    await until(() => messages.length === 1);
    expect(messages).toEqual([[copy.phone.notFound, "error"]]);
  });

  it("names a long video in full on its row, says what to do, and shows that it is being removed", async () => {
    const { server } = await cutOff(true);
    const all = screen(server);
    await settled();
    const html = drawn(all);
    expect(html).toContain('<span class="np-tile-name" title="a.mp4">a.mp4</span>');
    expect(html).toContain("Choose the same video to finish it.");
    expect(html).toContain("Finish or remove these. With two unfinished videos, you can’t upload another.");
    const busy = renderToStaticMarkup(createElement(PhoneUnfinished, { ...list.given!, removing: new Set(["session-1"]) }));
    expect(busy).toMatch(/aria-disabled="true">Removing…<\/button>/);
  });

  it("shows only Checking… on the row of a video the server is putting together", async () => {
    const { server } = await cutOff(true, { state: "completing" });
    const all = screen(server);
    await settled();
    const html = drawn(all);
    expect(html).toContain(`>${copy.phone.checking}</span>`);
    expect(html).not.toContain(`>${copy.file.remove}</button>`);
    expect(html).not.toContain(copy.phone.chooseVideo);
  });

  it.each(["reel", "story"] as const)("says Replace from phone on a %s that has a file", type => {
    const held = type === "reel" ? readyVideo("v") : readyPhoto("p");
    expect(drawn(screen(phoneServer(), [held], { type }), type)).toContain("Replace from phone");
    expect(drawn(screen(phoneServer(), [], { type }), type)).not.toContain("Replace from phone");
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
