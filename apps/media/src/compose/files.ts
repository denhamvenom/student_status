import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { pictureTargetFor } from "../../../../convex/lib/mediaPost";
import type { PostType } from "../../../../convex/lib/mediaValidators";
import type { PhotoTarget } from "../graphics/jobs";
import type { DriveChoice } from "../library/choosing";
import type { PhoneUploads, PhoneUploadState } from "../upload/phoneUploads";
import { chicagoDateString } from "../../../../shared/chicago-time";
import { compose as copy } from "./copy";
import { assetFailure, linked, notReplacedWords, release, restored } from "./phoneFiles";
import type { Planned, ServerPost } from "./post";
import { canRetry, copyCanRetry } from "./retrying";

// The photos and videos of the post being written. Each goes its own way: copied from Drive or uploaded from this phone, watched until it is ready, and
// for a photo made into the picture that is posted. What a file still needs follows from what it has, so leaving, coming back, a new type and Try again
// are all the same step: look at what is missing and do that. One file's failure never touches another. An upload itself is the upload store's work
// (upload/phoneUploads.ts), which goes on when this screen closes; phoneFiles.ts says how a file follows it.

export type Asset = NonNullable<FunctionReturnType<typeof api.media.library.asset>>;
export type SavedPicture = { variantId: Id<"mediaVariants">; url: string; width: number; height: number };

export type PostFile = {
  /** Stays the same for as long as the screen is open. */
  key: string;
  name: string;
  kind: "image" | "video";
  /** Known only for a file chosen here, not for one of a reopened post. */
  driveFileId: string | null;
  assetId: Id<"mediaAssets"> | null;
  asset: Asset | null;
  /** The pictures already saved, by shape: going from Post to Story and back makes none twice. */
  pictures: Partial<Record<PhotoTarget, SavedPicture>>;
  coverMs: number | null;
  failure: Failure | null;
  /** A photo or video from this phone while the upload store has it: its id there and where it is. */
  upload: { id: string; state: PhoneUploadState } | null;
  /**
   * A video of a draft that a reload cut off. `sessionId` is null when the server has no upload left to carry on. While `completing`, the server is
   * putting it together and there is only to wait.
   */
  cutOff: { sessionId: string | null; canResume: boolean; completing: boolean } | null;
  /**
   * The good file this one is taking the place of, in a post that holds one. It stays in the saved draft until this one has made it there, comes back
   * when this one is removed or can't be used, and is given up once this one is ready.
   */
  replaces: PostFile | null;
};
/** `again` is false when trying again can't help: the file has to be removed. */
export type Failure = { message: string; again: boolean };

export type Stage = { at: "adding" } | { at: "preparing" } | { at: "ready" } | ({ at: "failed" } & Failure);

export function stageOf(file: PostFile, type: PostType): Stage {
  if (file.failure) return { at: "failed", ...file.failure };
  if (file.cutOff && !file.cutOff.completing) return { at: "failed", message: cutOffWords(file.cutOff), again: false };
  if (file.upload || file.asset?.state !== "ready") return { at: "adding" };
  return file.kind === "video" || file.pictures[pictureTargetFor(type)] ? { at: "ready" } : { at: "preparing" };
}

/** A Reel is a video; a Post and a Story take both. */
export const fitsType = (file: Pick<PostFile, "kind">, type: PostType) => type !== "reel" || file.kind === "video";

/** Whether two tiles are of the same photo or video. */
export const sameFile = (a: PostFile, b: PostFile) => a.key === b.key || (a.assetId !== null && a.assetId === b.assetId) || (a.driveFileId !== null && a.driveFileId === b.driveFileId);

/** The server has all of it, and nothing is wrong with it. */
const holds = (file: PostFile) => file.assetId !== null && !file.failure && !file.cutOff && (!file.upload || file.upload.state.status === "added");

/** The good file that can come back to this tile, if the post's type can hold it. */
export const fallbackOf = (file: PostFile, type: PostType) => (file.replaces && fitsType(file.replaces, type) ? file.replaces : null);

/** What the saved draft holds for this tile. */
export const inDraft = (file: PostFile, type: PostType): PostFile => (holds(file) ? file : fallbackOf(file, type) ?? file);

/** The file a replacement of this tile must not lose. One the post’s type can’t hold now is still kept, for when the type changes back. */
function keptBy(file: PostFile, type: PostType): PostFile | null {
  const kept = fallbackOf(file, type) ?? (holds(file) ? file : file.replaces);
  return kept && { ...kept, replaces: null };
}

export const stillAdding = (files: readonly PostFile[], type: PostType) => files.some(file => ["adding", "preparing"].includes(stageOf(file, type).at));

const cutOffWords = ({ sessionId, canResume }: NonNullable<PostFile["cutOff"]>) => (canResume ? copy.phone.cutOff : sessionId ? copy.phone.cantCarryOn : copy.phone.lost);

/** A tenth, half and nine tenths of the way in: far enough apart to differ, and clear of a black first frame. */
export const coverTimes = (durationMs: number): [number, number, number] => [Math.round(durationMs * 0.1), Math.round(durationMs * 0.5), Math.round(durationMs * 0.9)];

/** The cover of a Reel: the chosen one, else the first of the three on offer. Unknown while the length is. */
export const coverOf = (file: Pick<PostFile, "coverMs" | "asset">) => file.coverMs ?? (file.asset?.durationMs ? coverTimes(file.asset.durationMs)[0] : null);

/** How the file is saved, or null while Drive has not answered. Its picture may still be missing: a post that is opened again carries on from there. */
export function itemOf(file: PostFile, type: PostType): ServerPostItem | null {
  if (!file.assetId) return null;
  const picture = file.kind === "image" ? file.pictures[pictureTargetFor(type)] : undefined;
  const coverMs = type === "reel" && file.kind === "video" ? coverOf(file) : null;
  return { assetId: file.assetId, variantIds: picture ? [picture.variantId] : [], ...(coverMs === null ? {} : { coverMs }) };
}
type ServerPostItem = { assetId: Id<"mediaAssets">; variantIds: Id<"mediaVariants">[]; coverMs?: number };

/** Whether something of the photo was cut off. A camera may store a photo lying on its side, so the source counts either way up. */
export function wasCropped(asset: Pick<Asset, "width" | "height"> | null, picture: Pick<SavedPicture, "width" | "height"> | undefined): boolean {
  if (!asset?.width || !asset.height || !picture) return false;
  const saved = picture.width / picture.height, source = asset.width / asset.height;
  return [source, 1 / source].every(shape => Math.abs(shape / saved - 1) > 0.02);
}

/** The Central day a graphic counts its days from, and whether the post goes out on another one. A date without a time is a day already. */
export function dayCountOf(countsFrom: string | null, planned: Planned, date: string): { day: string; off: boolean } | null {
  if (countsFrom === null) return null;
  const posted = planned.status === "set" ? chicagoDateString(planned.at) : planned.status === "unfinished" && planned.missing === "time" ? date : null;
  return { day: countsFrom, off: posted !== null && posted !== countsFrom };
}

/** Which shape a picture was saved in. A Story's is 9:16, a Post's never narrower than 4:5. */
export const shapeOf = ({ width, height }: { width: number; height: number }): PhotoTarget => (width / height < 0.7 ? "ig_story" : "ig_feed");

/** What the files need from outside. */
export type FileWork = {
  copy: (driveFileId: string) => Promise<Id<"mediaAssets">>;
  /** Calls back with the asset now and after every change; null when there is none. Returns how to stop. */
  watch: (assetId: Id<"mediaAssets">, onAsset: (asset: Asset | null) => void, onError: (error: unknown) => void) => () => void;
  /** Loads the copy and makes the picture. Heavy, so asked for one at a time. */
  prepare: (asset: Asset, target: PhotoTarget, signal: AbortSignal) => Promise<Blob>;
  save: (assetId: Id<"mediaAssets">, target: PhotoTarget, picture: Blob) => Promise<SavedPicture>;
  /** The sentence for a failure. */
  explain: (error: unknown, during: "copy" | "prepare" | "save") => string;
  /** The sentence for a file that is gone. */
  gone: string;
};

export type Files = ReturnType<typeof createFiles>;

type Task = { kind: "copy" | "watch" } | { kind: "picture"; target: PhotoTarget };
type Running = { task: Task; stop: AbortController };

const sameTask = (a: Task, b: Task | null) => a.kind === b?.kind && (a.kind !== "picture" || (b.kind === "picture" && a.target === b.target));

/** `progressOnly`: nothing changed but how far an upload is, so there is nothing to save. */
type Options = {
  work: FileWork; type: PostType; files: readonly PostFile[]; phone?: PhoneUploads;
  onChange: (files: readonly PostFile[], progressOnly?: boolean) => void; onDuplicate: (name: string) => void;
  /** A replacement from this phone can't be used, and the good file is back on its tile. */
  onNotReplaced: (message: string) => void;
};

export function createFiles({ work, type: startType, files: startFiles, phone, onChange, onDuplicate, onNotReplaced }: Options) {
  let files: readonly PostFile[] = startFiles;
  let type = startType;
  let open = false;
  let nextKey = 0;
  const running = new Map<string, Running>();
  /** The saved picture that came with a graphic, by file, until its asset says how large it is. */
  const graphicPictures = new Map<string, Id<"mediaVariants">>();
  let lastPicture: Promise<unknown> = Promise.resolve();
  let unsubscribe = () => {};
  /** Uploads that have ended, one way or the other, so each is noticed once. */
  const ended = new Set<string>();

  const find = (key: string) => files.find(file => file.key === key);

  /** Every change of the list goes through here: each file is tied to its upload, and a tile that left or came back stops or starts it. */
  function set(next: readonly PostFile[], progressOnly = false) {
    const before = files;
    const again: string[] = [];
    const snapshot = phone?.getSnapshot();
    const { kept, refused } = settle(snapshot ? next.map(file => {
      if (before.some(old => old.key === file.key)) return linked(file, snapshot);
      const lost = forgotten(file, snapshot.uploads);
      if (lost) return lost;
      const back = restored(file, snapshot);
      if (back?.upload) again.push(back.upload.id);
      return back ?? linked(file, snapshot);
    }) : next);
    files = kept;
    advance();
    onChange(files, progressOnly && refused.length === 0);
    for (const file of refused) {
      onNotReplaced(notReplacedWords(file));
      if (file.upload) phone?.remove(file.upload.id);
    }
    if (!phone) return;
    for (const id of again) phone.retry(id);
    for (const { key, upload } of before) if (upload && !find(key)) release(phone, upload.id);
  }

  /** A replacement that is ready has done its job. One from this phone that can't be used gives the good file its place back. */
  function settle(next: readonly PostFile[]) {
    const refused: PostFile[] = [];
    const kept = next.map(file => {
      if (!file.replaces) return file;
      if (stageOf(file, type).at === "ready") return { ...file, replaces: null };
      const back = fallbackOf(file, type);
      const fromPhone = file.upload !== null || file.asset?.source === "upload";
      if (!back || !fromPhone || !file.failure || file.failure.again || next.some(other => other !== file && sameFile(other, back))) return file;
      refused.push(file);
      return back;
    });
    return { kept, refused };
  }

  /** A tile that comes back after the store has dropped its upload, so that nothing would ever move it again. Null when the store still has it. */
  function forgotten(file: PostFile, uploads: ReturnType<PhoneUploads["getSnapshot"]>["uploads"]): PostFile | null {
    if (!file.upload || uploads.some(entry => entry.id === file.upload?.id)) return null;
    // What was all sent is watched by its asset alone.
    if (file.upload.state.status === "added") return { ...file, upload: null };
    const old = fallbackOf(file, type);
    return old ? forgotten(old, uploads) ?? old : { ...file, assetId: null, asset: null, upload: null, failure: { message: work.gone, again: false } };
  }
  const patch = (key: string, change: Partial<PostFile>) => set(files.map(file => (file.key === key ? { ...file, ...change } : file)));

  function needs(file: PostFile): Task | null {
    // While it is being uploaded, the store says where it is. Once it is added, its asset is watched.
    if (file.failure || (file.upload && file.upload.state.status !== "added")) return null;
    if (!file.assetId) return { kind: "copy" };
    if (file.asset?.state !== "ready") return { kind: "watch" };
    const target = pictureTargetFor(type);
    return file.kind === "image" && !file.pictures[target] ? { kind: "picture", target } : null;
  }

  /** Stops what is no longer needed and starts what is. Safe to call at any time. */
  function advance() {
    for (const [key, { task, stop }] of running) {
      const file = find(key);
      if (!open || !file || !sameTask(task, needs(file))) { running.delete(key); stop.abort(); }
    }
    if (!open) return;
    for (const { key } of files) {
      // Read again each time: an answer that comes at once has already changed the list.
      const file = find(key);
      const task = file ? needs(file) : null;
      if (!file || !task || running.has(key)) continue;
      const stop = new AbortController();
      running.set(file.key, { task, stop });
      start(file, task, stop.signal);
    }
  }

  function start(file: PostFile, task: Task, signal: AbortSignal) {
    switch (task.kind) {
      case "copy": void copy(file, signal); break;
      case "watch": watch(file, signal); break;
      case "picture": void makePicture(file, task.target, signal); break;
      default: { const unreachable: never = task; throw new Error(`Unknown task: ${String(unreachable)}`); }
    }
  }

  /** The answer of work that was stopped is dropped, whatever it is. Work that has its answer is ended too: a live watch would answer again. */
  function finish(key: string, signal: AbortSignal, change: Partial<PostFile>) {
    if (signal.aborted) return;
    running.get(key)?.stop.abort();
    running.delete(key);
    patch(key, change);
  }

  async function copy(file: PostFile, signal: AbortSignal) {
    if (!file.driveFileId) return finish(file.key, signal, { failure: { message: work.gone, again: false } });
    try {
      const assetId = await work.copy(file.driveFileId);
      if (signal.aborted) return;
      // One that a tile is replacing is still the post’s: it may be what is saved, and may come back.
      if (files.some(other => other.key !== file.key && (other.assetId === assetId || other.replaces?.assetId === assetId))) {
        remove(file.key);
        onDuplicate(file.name);
      } else finish(file.key, signal, { assetId });
    } catch (error) {
      finish(file.key, signal, { failure: { message: work.explain(error, "copy"), again: canRetry(error) } });
    }
  }

  function watch(file: PostFile, signal: AbortSignal) {
    const { assetId, key } = file;
    if (!assetId) return;
    // A file of a reopened post does not say which Drive file it was, so its copy can't be made again from here.
    const again = file.driveFileId !== null;
    const stop = work.watch(assetId, asset => {
      if (signal.aborted) return;
      if (!asset) finish(key, signal, { failure: { message: work.gone, again: false } });
      else if (asset.state === "failed") finish(key, signal, { asset, failure: { message: assetFailure(asset, work.gone), again: again && copyCanRetry(asset.message) } });
      else if (asset.state === "ready") finish(key, signal, { asset, name: asset.name, ...firstPicture(key, asset) });
      else patch(key, { asset, name: asset.name });
    }, error => finish(key, signal, { failure: { message: work.explain(error, "copy"), again: canRetry(error) } }));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  }

  function firstPicture(key: string, { width, height, previewUrl }: Asset): Pick<PostFile, "pictures"> | null {
    const variantId = graphicPictures.get(key);
    graphicPictures.delete(key);
    return variantId && width && height && previewUrl ? { pictures: { [shapeOf({ width, height })]: { variantId, url: previewUrl, width, height } } } : null;
  }

  async function makePicture({ key, asset }: PostFile, target: PhotoTarget, signal: AbortSignal) {
    if (!asset) return;
    let during: "prepare" | "save" = "prepare";
    try {
      // One photo in memory at a time: several large ones at once is too much for a phone.
      const mine = lastPicture.then(() => (signal.aborted ? null : work.prepare(asset, target, signal)));
      lastPicture = mine.catch(() => undefined);
      const picture = await mine;
      if (!picture || signal.aborted) return;
      during = "save";
      const saved = await work.save(asset.id, target, picture);
      const file = find(key);
      // Saved but no longer needed now, because the type changed meanwhile: kept for if it changes back.
      if (signal.aborted) { if (file) patch(key, { pictures: { ...file.pictures, [target]: saved } }); return; }
      finish(key, signal, { pictures: { ...file?.pictures, [target]: saved } });
    } catch (error) {
      finish(key, signal, { failure: { message: work.explain(error, during), again: canRetry(error) } });
    }
  }

  /** A replacement that is removed gives the good file its place back. */
  function remove(key: string) {
    set(files.flatMap(file => {
      if (file.key !== key) return [file];
      const back = fallbackOf(file, type);
      return back && !files.some(other => other !== file && sameFile(other, back)) ? [back] : [];
    }));
  }

  /** The list with new files in the place of the one a post holds. */
  function inPlace(added: readonly PostFile[]) {
    const kept = files[0] ? keptBy(files[0], type) : null;
    return added.map(file => ({ ...file, replaces: kept }));
  }

  /** Asks the server what is unfinished. When it can't be read, the store says so and the screen offers Try again. */
  const readList = () => { phone?.refresh().catch(() => undefined); };

  function hear() {
    if (!phone) return;
    const snapshot = phone.getSnapshot();
    const next = files.map(file => linked(file, snapshot));
    if (next.some((file, at) => file !== files[at])) {
      set(next, next.every((file, at) => {
        const old = files[at];
        // A replacement that has just arrived changes what is saved.
        return file === old || (file.assetId === old.assetId && file.asset === old.asset && file.upload?.id === old.upload?.id && !file.failure && !old.failure && !file.cutOff && !old.cutOff && (!file.replaces || holds(file) === holds(old)));
      }));
    }
    // After a video's upload ends, what the server holds is different: it is read once more.
    let videoEnded = false;
    for (const { id, kind, state } of snapshot.uploads) {
      if (state.status !== "added" && state.status !== "failed") ended.delete(id);
      else if (!ended.has(id)) { ended.add(id); videoEnded ||= kind === "video"; }
    }
    if (videoEnded) readList();
  }

  const blank = (file: Pick<PostFile, "name" | "kind">): PostFile => ({ key: `new${nextKey++}`, driveFileId: null, assetId: null, asset: null, pictures: {}, coverMs: null, failure: null, upload: null, cutOff: null, replaces: null, ...file });
  const uploading = ({ id, name, kind, state }: ReturnType<PhoneUploads["getSnapshot"]>["uploads"][number]): PostFile => ({ ...blank({ name, kind: kind === "video" ? "video" : "image" }), upload: { id, state } });

  return {
    get: () => files,
    /** Starts, or carries on after `stop`. */
    start() {
      open = true;
      if (phone) {
        for (const { id, state } of phone.getSnapshot().uploads) if (state.status === "added" || state.status === "failed") ended.add(id);
        unsubscribe = phone.subscribe(hear);
        hear();
        readList();
      }
      advance();
    },
    /** Ends all work of this screen. Answers still on their way are dropped. Uploads go on. */
    stop() { open = false; unsubscribe(); advance(); },
    /** Hands photos and videos from this phone to the upload store, each with its tile at once, in the order chosen. `replace` as in `addDrive`. */
    addPhone(chosen: readonly File[], replace = false) {
      if (!phone || chosen.length === 0) return;
      const left = phone.add(chosen, "picker");
      const added = phone.getSnapshot().uploads.slice(left - chosen.length).map(uploading);
      set(replace ? inPlace(added) : [...files, ...added]);
    },
    /** A video the store carries on that has no tile here yet. */
    addUpload(assetId: Id<"mediaAssets">) {
      const entry = phone?.getSnapshot().uploads.find(other => other.assetId === assetId);
      if (entry && !files.some(file => file.assetId === assetId || file.upload?.id === entry.id)) set([...files, uploading(entry)]);
    },
    /** With `replace`, the chosen file takes the place of the one a Reel or a Story holds. */
    addDrive(chosen: readonly DriveChoice[], replace = false) {
      const fresh = chosen.filter(choice => replace || !files.some(file => file.driveFileId === choice.driveFileId));
      const added = fresh.map(({ driveFileId, name, kind }) => ({ ...blank({ name, kind }), driveFileId }));
      set(replace ? inPlace(added) : [...files, ...added]);
    },
    /** A finished graphic: its picture is saved already, and is used as it is when its shape fits the post. */
    addGraphic({ assetId, variantId }: { assetId: Id<"mediaAssets">; variantId: Id<"mediaVariants"> }) {
      if (files.some(file => file.assetId === assetId)) return;
      const file = blank({ name: "", kind: "image" });
      graphicPictures.set(file.key, variantId);
      set([...files, { ...file, assetId }]);
    },
    remove,
    retry(key: string) {
      const file = find(key);
      if (!file?.failure?.again) return;
      // The store's answer then changes the tile. An upload that is all sent failed at being watched, which is done again here.
      if (file.upload && file.upload.state.status !== "added") { phone?.retry(file.upload.id); return; }
      // A copy that failed is made anew; a photo whose copy is there only needs its picture.
      patch(key, file.asset?.state === "ready" ? { failure: null } : file.driveFileId ? { failure: null, assetId: null, asset: null } : { failure: null });
    },
    move(key: string, to: number) {
      const from = files.findIndex(file => file.key === key);
      const target = Math.min(Math.max(to, 0), files.length - 1);
      if (from < 0 || from === target) return;
      const next = [...files];
      next.splice(target, 0, ...next.splice(from, 1));
      set(next);
    },
    setCover(key: string, coverMs: number) { patch(key, { coverMs }); },
    /**
     * The type, and the files it keeps, which may be some from before (Undo). The shape every photo is needed in follows the type; a photo whose
     * picture failed in the old shape is tried again in the new one.
     */
    setType(next: PostType, keep: readonly PostFile[]) {
      const reshaped = pictureTargetFor(next) !== pictureTargetFor(type);
      type = next;
      set(keep.map(kept => {
        const file = find(kept.key) ?? kept;
        return reshaped && file.failure?.again && file.asset?.state === "ready" ? { ...file, failure: null } : file;
      }));
    },
  };
}

/** The files of a post that is opened again. What is not finished carries on once `start` is called. */
export function filesOf(post: Pick<ServerPost, "type" | "items">, gone: string): PostFile[] {
  return post.items.map((item, index) => {
    const { asset, picture } = item;
    const variantId = item.variantIds.at(0);
    return {
      key: `saved${index}`, name: asset?.name ?? "", kind: asset?.kind ?? (item.variantIds.length > 0 ? "image" : "video"), driveFileId: null, assetId: item.assetId, asset,
      pictures: variantId && picture ? { [shapeOf(picture)]: { variantId, ...picture } } : {},
      coverMs: item.coverMs, failure: asset === null ? { message: gone, again: false } : asset.state === "failed" ? { message: assetFailure(asset, gone), again: false } : null,
      upload: null, cutOff: null, replaces: null,
    };
  });
}
