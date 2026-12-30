import { createStore } from "zustand/vanilla";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { DriveChoice } from "../library/choosing";
import { upload as uploadWords } from "../copy";
import type { PhoneUploads } from "../upload/phoneUploads";
import { compose as copy } from "./copy";
import { takeHanded, type ComposeIncoming } from "./incoming";
import { createFiles, type FileWork, type PostFile } from "./files";
import { contentOf, filesThatFit, maxFiles, type Editing, type PostContent, type PostStatus, type Words } from "./post";
import { createSaver, type PostServer, type SaveView } from "./saving";
import { pictureTargetFor } from "../../../../convex/lib/mediaPost";
import type { PostType } from "../../../../convex/lib/mediaValidators";

// One post on the screen: its words, its files and its saving, joined. Every change goes through here, so every change is also saved.

export type SessionState = {
  words: Words;
  files: readonly PostFile[];
  save: SaveView;
  postId: Id<"posts"> | null;
  /** From the press of Send until it has ended. Nothing can be changed meanwhile. */
  sending: boolean;
};

/** A file taken out of the post, and the way to have it back. */
export type Removal = { file: PostFile; undo: () => Undone };
/** `back` is false while the post is being sent: nothing can be changed then. `madeRoom` is a file that had to go for it. */
export type Undone = { back: boolean; madeRoom: Removal | null };

const sameFile = (a: PostFile, b: PostFile) => a.key === b.key || (a.assetId !== null && a.assetId === b.assetId) || (a.driveFileId !== null && a.driveFileId === b.driveFileId);

export type Session = ReturnType<typeof createSession>;

type Options = {
  stored: { postId: Id<"posts">; revision: number; status: PostStatus } | null;
  /** What the server has of it. Null for a new post. */
  saved: PostContent | null;
  words: Words;
  files: readonly PostFile[];
  server: PostServer;
  work: FileWork;
  online: boolean;
  onDuplicate: (name: string) => void;
  /** The app's store of phone uploads. */
  phone?: PhoneUploads;
  /** Something about an upload that has no tile to say it on. */
  onPhoneProblem?: (message: string) => void;
};

export function createSession({ stored, saved, words, files: startFiles, server, work, online, onDuplicate, phone, onPhoneProblem }: Options) {
  const store = createStore<SessionState>(() => ({ words, files: startFiles, save: { status: "nothing" }, postId: stored?.postId ?? null, sending: false }));
  /** A graphic that opened a new post: a tall one makes it a Story. */
  let settlesType: Id<"mediaAssets"> | null = null;

  const showSaving = () => store.setState({ save: saver.view(), postId: saver.stored()?.postId ?? null, sending: saver.sending() });
  const saver = createSaver({ server, stored, content: contentOf(words, startFiles), saved, online, onChange: showSaving });

  function changed() {
    const { words: now, files: all } = store.getState();
    saver.change(contentOf(now, all));
    showSaving();
  }

  const files = createFiles({
    work, type: words.type, files: startFiles, phone, onDuplicate,
    onChange(all, progressOnly) {
      store.setState({ files: all });
      // How far an upload is changes nothing that is saved, and must not keep putting the next save off.
      if (progressOnly) return;
      const graphic = settlesType && all.find(file => file.assetId === settlesType);
      if (graphic && graphic.asset?.state === "ready") {
        settlesType = null;
        if (graphic.pictures.ig_story && all.length === 1 && store.getState().words.type === "post") { setType("story"); return; }
      }
      changed();
    },
  });

  function update(change: Partial<Omit<Words, "type">>) {
    if (saver.sending()) return;
    store.setState(({ words: now }) => ({ words: { ...now, ...change } }));
    changed();
  }

  /** Files the new type can't hold go. Returns how many, and how to have everything back. */
  function setType(type: PostType): { removed: number; undo: () => void } {
    const before = { type: store.getState().words.type, files: files.get() };
    const keep = filesThatFit(before.files, type);
    apply(type, keep);
    return {
      removed: before.files.length - keep.length,
      undo() {
        // Added since, but not a file that was removed and then added again: that one is back already.
        const since = files.get().filter(file => !before.files.some(old => sameFile(old, file)));
        apply(before.type, filesThatFit([...before.files, ...since], before.type));
      },
    };
  }
  function apply(type: PostType, keep: readonly PostFile[]) {
    if (saver.sending()) return;
    store.setState(({ words: now }) => ({ words: { ...now, type } }));
    files.setType(type, keep);
  }

  /** `before`: the files as they were with this one, which is how its place is found again. */
  function removalOf(file: PostFile, before: readonly PostFile[]): Removal {
    const place = before.indexOf(file);
    const { type: typeThen } = store.getState().words;
    return {
      file,
      undo() {
        if (saver.sending()) return { back: false, madeRoom: null };
        const typeNow = store.getState().words.type;
        // A photo can't go in a Reel, so then the post becomes what it was.
        const type = filesThatFit([file], typeNow).length > 0 ? typeNow : typeThen;
        // The same file may have been added again meanwhile. The one that comes back has its pictures and its cover.
        const current = files.get().filter(other => !sameFile(other, file));
        // A full post gives up what was added last.
        const added = current.filter(other => !before.some(old => old.key === other.key));
        const extra = current.length < maxFiles(type) ? undefined : added.at(-1) ?? current.at(-1);
        const madeRoom = extra ? removalOf(extra, current) : null;
        const others = current.filter(other => other !== extra);
        const indexOf = (old: PostFile) => others.findIndex(other => other.key === old.key);
        const previous = before.slice(0, place).map(indexOf).filter(at => at >= 0).at(-1);
        const following = before.slice(place + 1).map(indexOf).find(at => at >= 0);
        const at = previous === undefined ? following ?? 0 : previous + 1;
        // A picture that failed in the shape of another type is tried again in the one that is needed now.
        const reshaped = pictureTargetFor(typeThen) !== pictureTargetFor(type) && file.failure?.again && file.asset?.state === "ready";
        apply(type, [...others.slice(0, at), reshaped ? { ...file, failure: null } : file, ...others.slice(at)]);
        return { back: true, madeRoom };
      },
    };
  }

  /** Takes a video the server no longer needs to keep off it. Gives the problem, or null. */
  async function discard(sessionId: string): Promise<string | null> {
    const problem = await phone?.discard(sessionId);
    return problem ? (problem.code === "unknown" ? copy.phone.notRemoved : problem.message) : null;
  }

  return {
    store,
    update,
    setType,
    phone,
    discard,
    readList: files.readList,
    /** Like `addDrive`, for photos and videos from this phone. */
    addPhone(chosen: readonly File[]): number {
      const { type } = store.getState().words;
      const single = maxFiles(type) === 1;
      const room = maxFiles(type) - (single ? 0 : files.get().length);
      const sorted = chosen.map(file => ({ file, kind: file.type.startsWith("video/") ? "video" as const : "image" as const }));
      const fitting = filesThatFit(sorted, type).slice(0, Math.max(room, 0));
      if (single && fitting.length > 0) files.setType(type, []);
      files.addPhone(fitting.map(one => one.file));
      return chosen.length - fitting.length;
    },
    /**
     * Carries on an unfinished video with the video chosen again. One without a tile gets one, when the post has room. Gives what went wrong, or null.
     */
    async resumeUpload(sessionId: string, assetId: Id<"mediaAssets">, file: File): Promise<string | null> {
      if (!phone || saver.sending()) return null;
      const held = () => files.get().some(other => other.assetId === assetId);
      const { type } = store.getState().words;
      if (!held() && files.get().length >= maxFiles(type)) return copy.didNotFit[type](1);
      try {
        const problem = await phone.resume(sessionId, file);
        if (problem) return problem.message;
      } catch {
        return uploadWords.failed; // the video could not be read from the phone
      }
      if (!held()) files.addUpload(assetId);
      return null;
    },
    /** Adds the chosen files, as many as fit. A Reel and a Story hold one, so there the new one takes the old one's place. Returns how many did not fit. */
    addDrive(chosen: readonly DriveChoice[]): number {
      const { type } = store.getState().words;
      const single = maxFiles(type) === 1;
      const room = maxFiles(type) - (single ? 0 : files.get().length);
      const fitting = filesThatFit(chosen, type).slice(0, Math.max(room, 0));
      if (single && fitting.length > 0) files.setType(type, []);
      files.addDrive(fitting);
      return chosen.length - fitting.length;
    },
    /** Takes in what another screen handed over. Returns how many files did not fit. */
    receive({ driveFiles, graphic, phone: handed }: ComposeIncoming): number {
      let left = 0;
      if (graphic) {
        const { type } = store.getState().words;
        const current = files.get();
        // A Reel is one video, so a graphic can't go in it.
        if (type === "reel" || (type === "post" && current.length >= maxFiles(type))) left++;
        else {
          if (type === "story") files.setType(type, []);
          if (!saver.stored() && current.length === 0) settlesType = graphic.assetId;
          files.addGraphic(graphic);
        }
      }
      return left + (driveFiles ? this.addDrive(driveFiles) : 0) + (handed ? this.addPhone(takeHanded(handed)) : 0);
    },
    /** Null when it is not in the post anymore, or when there is nothing to bring back. */
    removeFile(key: string): Removal | null {
      const before = files.get();
      const file = before.find(other => other.key === key);
      if (!file || saver.sending()) return null;
      files.remove(key);
      // A video this device can't carry on is of no more use. It still counts against the two that may be unfinished, so it is taken off the server.
      if (file.cutOff && !file.cutOff.canResume) {
        const { sessionId } = file.cutOff;
        if (sessionId) void discard(sessionId).then(problem => { if (problem) onPhoneProblem?.(problem); });
        return null;
      }
      return removalOf(file, before);
    },
    retryFile: files.retry,
    moveFile: files.move,
    setCover: files.setCover,
    editing: (): Editing => saver.editing(),
    /** Whether leaving now would lose something: words, or a file Drive has not answered about yet. */
    unsettled: () => saver.unsaved() || (saver.view().status !== "sent" && saver.view().status !== "removed" && files.get().some(file => !file.assetId && !file.failure)),
    flush: saver.flush,
    send: saver.send,
    remove: saver.remove,
    see: saver.see,
    setOnline: saver.setOnline,
    start() { files.start(); saver.start(); showSaving(); },
    stop() { files.stop(); saver.stop(); },
  };
}
