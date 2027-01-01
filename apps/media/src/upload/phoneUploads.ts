import { ConvexError } from "convex/values";
import type { Id } from "../../../../convex/_generated/dataModel";
import { isSourceType, sourceKind } from "../../../../convex/lib/mediaLibrary";
import { MAX_POST_ITEMS } from "../../../../convex/lib/mediaPost";
import { IMAGE_SOURCE_MAX_BYTES } from "../../../../convex/lib/mediaSpec";
import { cleanAssetName, MAX_SENT_NAME_LENGTH, MAX_VIDEO_BYTES, uploadMessage } from "../../../../convex/lib/mediaUpload";
import { compose as copy } from "../compose/copy";
import { canRetry, graphicsCode } from "../compose/retrying";
import { pictureWords } from "../compose/server";
import { upload as words } from "../copy";
import type { FinishedPicture, GraphicsErrorCode } from "../graphics";
import { userFacingMessage } from "../userFacingMessage";
import { currentUser, HASHES_KEY, onStopAll } from "./liveUploads";
import { firstPartHash, readUploadError, uploadVideo, type SavedUpload, type UploadApi, type UploadCode, type UploadOptions } from "./multipart";

// Photos and videos on their way from a phone into the library. It lives outside React, so uploads carry on when the screen that started them closes.
// One file at a time, in the order chosen, so two large photos are never open together. The server decides what is taken; the checks here only save
// the person a wait. After a reload the server says what is unfinished, and only the hash of a video's first part is kept on the device, to tell
// that the same video was chosen again. Signing out stops every store (liveUploads.ts).

type UploadedVia = "share_target" | "picker";
/** A file another app shared, and the person it was read for. */
export type SharedFile = { shared: File; as: Id<"appUsers"> };
/** A file on its way into the app. One that was picked here is for whoever is signed in. */
export type Chosen = File | SharedFile;
export const fileOf = (chosen: Chosen): File => ("shared" in chosen ? chosen.shared : chosen);
export type PhoneUploadCode = UploadCode | GraphicsErrorCode | "too_many_pictures" | "daily_picture_limit";
export type PhoneUploadProblem = { code: PhoneUploadCode; message: string };

export type PhoneUploadState =
  | { status: "waiting" }
  | { status: "preparing" }
  /** `parts` is null for a photo, which goes in one call that can't be stopped. */
  | { status: "sending"; parts: { sent: number; total: number } | null }
  | { status: "finishing" }
  | { status: "added"; assetId: Id<"mediaAssets"> }
  | ({ status: "failed"; canRetry: boolean } & PhoneUploadProblem)
  | { status: "stopped" };

/** `assetId`: a video has one from the moment the server takes it on, a photo when it is added. */
export type PhoneUpload = { id: string; name: string; kind: "photo" | "video"; assetId: Id<"mediaAssets"> | null; state: PhoneUploadState };

/**
 * A video upload the server still holds that is not under way here: left by a reload, or failed. A failed one is in the list above too, and is listed
 * here so it can be reached when no screen shows its entry: it counts against how many may be unfinished.
 */
export type UnfinishedUpload = {
  sessionId: string; assetId: Id<"mediaAssets">; name: string; bytes: number; sentParts: number; totalParts: number; expiresAt: number;
  /** False where this device can't tell the video again, or the server is already putting it together. Only `discard` is left then. */
  canResume: boolean;
  /** The server has every part and is putting the video together. Nothing is to be done but wait. */
  completing: boolean;
};

/** `list` says whether `unfinished` is what the server said: before the first answer it is "unread", and "failed" when the last question got none. */
export type PhoneUploadsSnapshot = { uploads: readonly PhoneUpload[]; unfinished: readonly UnfinishedUpload[]; list: "unread" | "read" | "failed" };

/** A row of `api.media.uploads.mine`. */
export type OpenUpload = {
  sessionId: string; assetId: string; name: string; bytes: number; partSize: number; partCount: number; savedParts: number[];
  state: "uploading" | "completing"; expiresAt: number;
};

type HashStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** One of the person's own assets, as `api.media.library.myAssets` gives it. */
export type OwnAsset = { id: Id<"mediaAssets">; source: "drive" | "canvas" | "upload"; name: string; bytes: number; width: number | null; height: number | null };
/** How many of the newest are looked through for a photo whose answer was lost. */
const LOOK_BACK = 50;

export type PhoneUploadsParts = {
  /** `api.media.library.uploadPhoto`. */
  uploadPhoto(args: { name: string; uploadedVia: UploadedVia; as?: Id<"appUsers">; image: ArrayBuffer }): Promise<{ assetId: Id<"mediaAssets"> }>;
  /** The five `api.media.uploads` functions. */
  videos: UploadApi;
  preparePhonePhoto(photo: Blob, signal: AbortSignal): Promise<FinishedPicture>;
  /** `api.media.uploads.mine`, asked anew each time. */
  openUploads(): Promise<readonly OpenUpload[]>;
  /** `api.media.library.myAssets`, asked anew each time: the newest first. */
  myAssets(args: { paginationOpts: { numItems: number; cursor: null } }): Promise<{ page: readonly OwnAsset[] }>;
  /** `api.media.library.asset`: what has become of a video. Null when there is none. */
  asset(assetId: Id<"mediaAssets">): Promise<{ state: "uploading" | "checking" | "snapshotting" | "ready" | "failed" } | null>;
  /** Default: the page's localStorage. */
  storage?: HashStorage | null;
  now?: () => number;
  /** For tests. */
  video?: Pick<UploadOptions, "fetchFn" | "sleep" | "attempts">;
};

export type PhoneUploads = {
  getSnapshot(): PhoneUploadsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Takes the first 10 files and gives back how many were left out. A file that can't be used gets its own failed entry. */
  add(files: ArrayLike<Chosen> | Iterable<Chosen>): number;
  /** A failed upload that can be tried again, or a stopped one. A video the server still has carries on. */
  retry(id: string): void;
  /** While `canStop`, and after a failure that could be tried again, which `retry` then still can. A stopped video is stopped on the server too. */
  stop(id: string): void;
  /** While `canRemove`. */
  remove(id: string): void;
  /** Reads what the server says is unfinished. Rejects when it can't be read. */
  refresh(): Promise<void>;
  /** Carries on an unfinished video with the file chosen again. Gives the problem, or null when it is under way. */
  resume(sessionId: string, file: File): Promise<PhoneUploadProblem | null>;
  /** Stops an unfinished upload on the server. */
  discard(sessionId: string): Promise<PhoneUploadProblem | null>;
};

/** Until the photo or the video is handed to the server for good. */
export const canStop = ({ state }: Pick<PhoneUpload, "state">) =>
  state.status === "waiting" || state.status === "preparing" || (state.status === "sending" && state.parts !== null);
/** Everything that can be stopped, and everything that has ended. What is past stopping stays listed, because it will be added. */
export const canRemove = (upload: Pick<PhoneUpload, "state">) =>
  canStop(upload) || upload.state.status === "added" || upload.state.status === "failed" || upload.state.status === "stopped";

/** Trying the same file again gives the same answer. The picture engine's codes are judged by `canRetry`. */
const HOPELESS: ReadonlySet<PhoneUploadCode> = new Set<PhoneUploadCode>([
  "type_not_allowed", "too_large", "bad_header", "location_found", "bad_dimensions", "wrong_file", "session_closed", "phone_upload_off",
]);
/** The server no longer has the upload. */
const ENDED: ReadonlySet<PhoneUploadCode> = new Set<PhoneUploadCode>(["session_not_found", "session_closed", "upload_expired"]);

/** What went to `uploadPhoto` in a call that got no answer, as the server would have saved it: the photo may be in the library all the same. */
type Sent = { name: string; bytes: number; width: number; height: number };

/** Who a file is for and how it came. Settled once, when it is added, so a try much later still says the same. */
type From = { uploadedVia: UploadedVia; as?: Id<"appUsers"> };
const pickedHere = (): From => ({ uploadedVia: "picker", as: (currentUser() as Id<"appUsers"> | null) ?? undefined });

/** A file as one entry of the store. Its `run` is the attempt under way, and is how a late answer knows it is no longer wanted. */
type Item = Omit<PhoneUpload, "assetId"> & { from: From; file: File | null; saved: SavedUpload | null; sent: Sent | null; run: AbortController | null };

function pageStorage(): HashStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; } // a browser that blocks storage throws on reading the property
}

function readHashes(storage: HashStorage | null): Record<string, string> {
  try {
    const value: unknown = JSON.parse(storage?.getItem(HASHES_KEY) ?? "{}");
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^[0-9a-f]{64}$/.test(entry[1])));
  } catch {
    return {}; // Blocked, or not what we wrote. Only carrying on after a reload is lost.
  }
}

function writeHashes(storage: HashStorage | null, hashes: Record<string, string>): void {
  try {
    if (Object.keys(hashes).length === 0) storage?.removeItem(HASHES_KEY);
    else storage?.setItem(HASHES_KEY, JSON.stringify(hashes));
  } catch {
    // Full or blocked. The upload itself goes on; only carrying on after a reload is lost.
  }
}

/** The file's own trouble, seen before anything is opened or sent. */
export function fileProblem(file: File): PhoneUploadProblem | null {
  if (!isSourceType(file.type)) return { code: "type_not_allowed", message: copy.phone.wrongKind };
  const video = sourceKind(file.type) === "video";
  if (file.size === 0) return video ? { code: "bad_header", message: uploadMessage("bad_header") } : { code: "unreadable", message: copy.picture.unreadable };
  if (video) return file.size > MAX_VIDEO_BYTES ? { code: "too_large", message: uploadMessage("too_large") } : null;
  return file.size > IMAGE_SOURCE_MAX_BYTES ? { code: "file_too_large", message: copy.picture.file_too_large } : null;
}

const failed = ({ code, message }: PhoneUploadProblem, retry = !HOPELESS.has(code)): PhoneUploadState => ({ status: "failed", code, message, canRetry: retry });

/** A file's name as the screens show it, which is as the server saves it. The file keeps its own. */
export const shownName = (name: string, unnamed: "Video" | "Photo") => cleanAssetName(name.slice(0, MAX_SENT_NAME_LENGTH), unnamed);

/** The kinds of `ftyp` box that hold pictures (HEIC and AVIF). */
const PICTURE_KINDS: ReadonlySet<string> = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1", "avif", "avis"]);

/** An MP4 or a MOV starts with a `ftyp` box that is not a picture's. A file that only has a video's name is not sent anywhere. */
export async function startsLikeVideo(file: File): Promise<boolean> {
  const head = String.fromCharCode(...new Uint8Array(await file.slice(4, 12).arrayBuffer()));
  return head.startsWith("ftyp") && !PICTURE_KINDS.has(head.slice(4));
}

/** Why a photo was not added: the engine's words, or the server's, or that it could not be saved. */
function photoFailure(error: unknown): PhoneUploadState {
  const code = graphicsCode(error);
  if (code) return failed({ code, message: pictureWords(code) }, canRetry(error));
  if (error instanceof ConvexError && typeof error.data === "object") return failed(readUploadError(error));
  // A text answer is the server refusing this account; anything else is a lost connection.
  return failed({ code: "unknown", message: userFacingMessage(error, copy.pictureNotSaved) }, !(error instanceof ConvexError));
}

export function createPhoneUploads(parts: PhoneUploadsParts): PhoneUploads {
  /** An upload being ended is not listed again, even by an answer asked for before; if the server would not end it, it can be. */
  const videos: UploadApi = {
    ...parts.videos,
    abort: async args => {
      gone.add(args.sessionId);
      try {
        return await parts.videos.abort(args);
      } catch (error) {
        if (!ENDED.has(readUploadError(error).code)) { gone.delete(args.sessionId); publish(); }
        throw error;
      }
    },
  };
  const storage = parts.storage === undefined ? pageStorage() : parts.storage;
  const now = parts.now ?? Date.now;
  const listeners = new Set<() => void>();

  let items: Item[] = [];
  /** What the server listed last. */
  let listed: readonly OpenUpload[] = [];
  let list: PhoneUploadsSnapshot["list"] = "unread";
  /** Sessions the server has ended since this page loaded, so an older list can't bring one back. */
  const gone = new Set<string>();
  /** Assets that are an entry's, or were one's: none of them answers for another entry. */
  const claimed = new Set<Id<"mediaAssets">>();
  /** The attempt that holds the queue, until it has wound down. */
  let active: AbortController | null = null;
  /** Goes up at `stopAll`; what was asked before it is ignored. */
  let generation = 0;
  let asked = 0;
  let lastId = 0;
  let snapshot: PhoneUploadsSnapshot = { uploads: [], unfinished: [], list };

  function publish(): void {
    const hashes = listed.length ? readHashes(storage) : {};
    snapshot = {
      uploads: items.map(({ id, name, kind, state, saved }) => ({
        id, name, kind, state, assetId: state.status === "added" ? state.assetId : saved ? saved.assetId as Id<"mediaAssets"> : null,
      })),
      list,
      unfinished: listed
        .filter(row => !gone.has(row.sessionId) && !items.some(item => item.saved?.sessionId === row.sessionId && item.state.status !== "failed"))
        .map(row => ({
          sessionId: row.sessionId, assetId: row.assetId as Id<"mediaAssets">, name: row.name, bytes: row.bytes, sentParts: row.savedParts.length, totalParts: row.partCount, expiresAt: row.expiresAt,
          canResume: row.state === "uploading" && hashes[row.sessionId] !== undefined, completing: row.state === "completing",
        })),
    };
    for (const listener of listeners) listener();
  }

  function set(item: Item, state: PhoneUploadState): void {
    item.state = state;
    publish();
  }

  function remember(saved: SavedUpload): void {
    writeHashes(storage, { ...readHashes(storage), [saved.sessionId]: saved.firstPartHash });
  }

  function forget(sessionId: string): void {
    listed = listed.filter(row => row.sessionId !== sessionId);
    const hashes = readHashes(storage);
    if (!(sessionId in hashes)) return;
    delete hashes[sessionId];
    writeHashes(storage, hashes);
  }

  function added(item: Item, assetId: Id<"mediaAssets">): void {
    claimed.add(assetId);
    item.file = null;
    item.sent = null;
    set(item, { status: "added", assetId });
  }

  async function sendPhoto(item: Item, file: File, controller: AbortController): Promise<void> {
    const current = () => item.run === controller;
    set(item, { status: "preparing" });
    const { sent } = item;
    if (sent) {
      // The last call got no answer. It is not sent again before the library has been looked at.
      try {
        const { page } = await parts.myAssets({ paginationOpts: { numItems: LOOK_BACK, cursor: null } });
        if (!current()) return;
        const there = page.find(asset => asset.source === "upload" && asset.name === sent.name && asset.bytes === sent.bytes
          && asset.width === sent.width && asset.height === sent.height && !claimed.has(asset.id));
        if (there) { added(item, there.id); return; }
      } catch (error) {
        if (current()) set(item, failed({ code: "unknown", message: userFacingMessage(error, copy.pictureNotSaved) }, true));
        return;
      }
    }
    try {
      const picture = await parts.preparePhonePhoto(file, controller.signal);
      if (!current()) return;
      set(item, { status: "sending", parts: null });
      const image = picture.bytes.slice().buffer;
      const sending: Sent = { name: shownName(file.name, "Photo"), bytes: image.byteLength, width: picture.width, height: picture.height };
      try {
        const { assetId } = await parts.uploadPhoto({ name: file.name, ...item.from, image });
        if (current()) added(item, assetId);
      } catch (error) {
        // A ConvexError is the server's answer: nothing was saved.
        if (current()) item.sent = error instanceof ConvexError ? null : sending;
        throw error;
      }
    } catch (error) {
      if (current()) set(item, photoFailure(error));
    }
  }

  async function sendVideo(item: Item, file: File, controller: AbortController): Promise<void> {
    const current = () => item.run === controller;
    const resume = item.saved ?? undefined;
    set(item, resume ? { status: "sending", parts: { sent: 0, total: resume.partCount } } : { status: "preparing" });
    let video: boolean;
    try {
      video = await startsLikeVideo(file);
    } catch {
      if (current()) set(item, failed({ code: "unknown", message: words.failed }, true)); // the phone did not give the file
      return;
    }
    if (current() && !video) {
      item.run = null;
      set(item, failed({ code: "bad_header", message: uploadMessage("bad_header") }, false));
      return;
    }
    // Stopped while the file was read. An upload the server already holds still goes through `uploadVideo`, which ends it.
    if (!current() && !resume) return;
    let finishing = false;
    const result = await uploadVideo(file, videos, {
      ...parts.video,
      ...item.from,
      resume,
      signal: controller.signal,
      onSaved: saved => {
        if (!current()) return;
        item.saved = saved;
        remember(saved);
        set(item, { status: "sending", parts: { sent: 0, total: saved.partCount } });
      },
      onState: state => {
        if (!current()) return;
        if (state.status === "sending") set(item, { status: "sending", parts: { sent: state.sentParts, total: state.totalParts } });
        else if (state.status === "finishing") { finishing = true; set(item, { status: "finishing" }); }
      },
    });
    if (!current()) return;
    item.run = null; // over: from here, stopping or removing it is for the store to tell the server
    const { saved } = item;
    if (result.ok) {
      finished(item, result.assetId as Id<"mediaAssets">); // `uploadVideo` is typed for any server; ours gives an asset id
    } else if (saved && (finishing || result.code === "session_closed")) {
      await settle(item, saved, result);
    } else {
      if (item.saved && !result.saved) forget(item.saved.sessionId);
      item.saved = result.saved;
      set(item, failed(result));
    }
  }

  /** The server has the video. */
  function finished(item: Item, assetId: Id<"mediaAssets">): void {
    if (item.saved) { gone.add(item.saved.sessionId); forget(item.saved.sessionId); }
    item.saved = null;
    added(item, assetId);
  }

  /**
   * The answer to the last step was lost, or the upload had already ended: the library says what became of the video. A video the server finished is
   * added. One it may still be working on keeps what is saved. One it has not got is forgotten, so trying again starts over with the file.
   */
  async function settle(item: Item, saved: SavedUpload, problem: PhoneUploadProblem): Promise<void> {
    const assetId = saved.assetId as Id<"mediaAssets">;
    set(item, { status: "finishing" });
    let state: string | null | undefined; // undefined: the library could not be asked
    try {
      state = (await parts.asset(assetId))?.state ?? null;
    } catch {
      state = undefined;
    }
    if (item.saved !== saved) return; // signed out meanwhile
    if (state === "checking" || state === "ready") { finished(item, assetId); return; }
    if (state === null || state === "failed") { forget(saved.sessionId); item.saved = null; }
    // The tile offers Try again, so an upload that "already ended" is not said here.
    set(item, failed(problem.code === "session_closed" ? { code: "session_closed", message: words.failed } : problem, true));
  }

  /** Starts the first waiting upload, when none is under way. */
  function pump(): void {
    if (active) return;
    const item = items.find(entry => entry.state.status === "waiting");
    if (!item?.file) return;
    const controller = active = new AbortController();
    item.run = controller;
    void (item.kind === "video" ? sendVideo : sendPhoto)(item, item.file, controller).finally(() => {
      if (active !== controller) return; // `stopAll` let go of it
      active = null;
      pump();
    });
  }

  /** Ends the attempt under way and what the server holds for it. */
  function letGo(item: Item): void {
    const { run, saved } = item;
    item.run = null;
    item.saved = null;
    if (run) run.abort(); // `uploadVideo` then stops its own session
    else if (saved) void videos.abort({ sessionId: saved.sessionId }).catch(() => undefined); // best effort: the server ends what is left open
    // Gone from the list at once: a transfer that has not noticed the stop yet has not told the server.
    if (saved) { gone.add(saved.sessionId); forget(saved.sessionId); }
  }

  onStopAll(forgetHashes => {
    generation++;
    const running = items.flatMap(item => (item.run ? [item.run] : []));
    for (const item of items) { item.run = null; item.file = null; item.saved = null; item.sent = null; }
    items = [];
    listed = [];
    list = "unread";
    claimed.clear();
    active = null;
    for (const run of running) run.abort();
    if (forgetHashes) writeHashes(storage, {});
    publish();
  });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add(files) {
      const chosen = Array.from(files);
      const taken = chosen.slice(0, MAX_POST_ITEMS);
      if (taken.length === 0) return 0;
      items = [...items, ...taken.map((one): Item => {
        const file = fileOf(one);
        const problem = fileProblem(file);
        return {
          id: `phone-${++lastId}`, name: shownName(file.name, file.type.startsWith("video/") ? "Video" : "Photo"), kind: file.type.startsWith("video/") ? "video" : "photo",
          from: "shared" in one ? { uploadedVia: "share_target", as: one.as } : pickedHere(),
          file: problem ? null : file, saved: null, sent: null, run: null, state: problem ? failed(problem, false) : { status: "waiting" },
        };
      })];
      publish();
      pump();
      return chosen.length - taken.length;
    },
    retry(id) {
      const item = items.find(entry => entry.id === id);
      if (!item?.file || !(item.state.status === "stopped" || (item.state.status === "failed" && item.state.canRetry))) return;
      item.run = null;
      set(item, { status: "waiting" });
      pump();
    },
    stop(id) {
      const item = items.find(entry => entry.id === id);
      if (!item || !(canStop(item) || (item.state.status === "failed" && item.state.canRetry))) return;
      letGo(item);
      set(item, { status: "stopped" });
    },
    remove(id) {
      const item = items.find(entry => entry.id === id);
      if (!item || !canRemove(item)) return;
      letGo(item);
      items = items.filter(entry => entry !== item);
      publish();
    },
    async refresh() {
      const born = generation, mine = ++asked;
      // Only a hash saved before the question can be judged by the answer.
      const before = Object.keys(readHashes(storage));
      let rows: readonly OpenUpload[];
      try {
        rows = await parts.openUploads();
      } catch (error) {
        if (born === generation && mine === asked) { list = "failed"; publish(); }
        throw error;
      }
      if (born !== generation || mine !== asked) return;
      list = "read";
      listed = rows.filter(row => row.expiresAt > now());
      const hashes = readHashes(storage);
      const dropped = before.filter(id => !listed.some(row => row.sessionId === id) && !items.some(item => item.saved?.sessionId === id));
      if (dropped.length) {
        for (const id of dropped) delete hashes[id];
        writeHashes(storage, hashes);
      }
      publish();
    },
    async resume(sessionId, file) {
      const born = generation;
      const row = listed.find(entry => entry.sessionId === sessionId);
      // There is no Try again where these are read, so they say to add the video again.
      if (!row || gone.has(sessionId)) return { code: "session_not_found", message: copy.phone.notFound };
      if (row.expiresAt <= now()) {
        forget(sessionId);
        publish();
        return { code: "upload_expired", message: copy.phone.expired };
      }
      if (row.state !== "uploading") return { code: "session_closed", message: uploadMessage("session_closed") };
      const hash = readHashes(storage)[sessionId];
      const same = hash !== undefined && shownName(file.name, "Video") === row.name && file.size === row.bytes && hash === await firstPartHash(file, row.partSize);
      if (born !== generation || gone.has(sessionId)) return null;
      if (!same) return { code: "wrong_file", message: words.wrongFile };
      const held = items.find(item => item.saved?.sessionId === sessionId);
      if (held) {
        // A failed one carries on; anything else is under way already, as when the video was chosen twice.
        if (held.state.status === "failed") { held.run = null; set(held, { status: "waiting" }); pump(); }
        return null;
      }
      items = [...items, {
        id: `phone-${++lastId}`, name: row.name, kind: "video", from: pickedHere(), file, sent: null, run: null, state: { status: "waiting" },
        saved: { sessionId, assetId: row.assetId, partSize: row.partSize, partCount: row.partCount, name: file.name, size: file.size, firstPartHash: hash },
      }];
      publish();
      pump();
      return null;
    },
    async discard(sessionId) {
      const born = generation;
      try {
        await parts.videos.abort({ sessionId });
      } catch (error) {
        const problem = readUploadError(error);
        if (!ENDED.has(problem.code)) return born === generation ? problem : null;
      }
      if (born !== generation) return null;
      gone.add(sessionId);
      forget(sessionId);
      items = items.filter(item => !(item.saved?.sessionId === sessionId && item.state.status === "failed"));
      publish();
      return null;
    },
  };
}
