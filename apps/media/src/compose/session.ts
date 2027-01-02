import { createStore } from "zustand/vanilla";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { DriveChoice } from "../library/choosing";
import { fileOf, fileProblem, type Chosen, type PhoneUploads } from "../upload/phoneUploads";
import { compose as copy } from "./copy";
import { takeHanded, type ComposeIncoming } from "./incoming";
import { createFiles, fallbackOf, fitsType, inDraft, sameFile, type FileWork, type PostFile } from "./files";
import { endsUpload } from "./phoneFiles";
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
  online: boolean;
};

/** A file taken out of the post, and the way to have it back. */
export type Removal = { file: PostFile; undo: () => Undone };
/** `back` is false while the post is being sent: nothing can be changed then. `madeRoom` is a file that had to go for it. */
export type Undone = { back: boolean; madeRoom: Removal | null };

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
  const store = createStore<SessionState>(() => ({ words, files: startFiles, save: { status: "nothing" }, postId: stored?.postId ?? null, sending: false, online }));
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
    onNotReplaced: message => onPhoneProblem?.(message),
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
    // A replacement the new type can't hold gives way to the good file it was replacing, when that one fits.
    const keep = filesThatFit(before.files.map(file => (fitsType(file, type) ? file : fallbackOf(file, type) ?? file)), type);
    apply(type, keep);
    return {
      removed: before.files.filter(file => !keep.includes(file)).length,
      undo() {
        // Added since, but not a file that was removed and then added again, or a good file that came back: that one is there already.
        const since = files.get().filter(file => !before.files.some(old => sameFile(old, file) || (old.replaces && sameFile(old.replaces, file))));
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
        // A good file that came back when this one left goes under it again.
        const current = files.get().filter(other => !sameFile(other, file) && !(file.replaces && sameFile(other, file.replaces)));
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

  /** A video the server has taken on is in the draft, unless the draft holds the file it is replacing. The same rule as what is saved. */
  const outsideDraft = (file: PostFile) => !file.assetId || inDraft(file, store.getState().words.type) !== file;

  /**
   * Files that are not in the draft yet and still could be: in line, a photo not added, a copy not answered, a replacement not all there, or a phone
   * file that failed and can be tried again.
   */
  function waitingFiles(): boolean {
    const { status } = saver.view();
    return status !== "sent" && status !== "removed" && files.get().some(file => outsideDraft(file) && (!file.failure || (file.upload !== null && file.failure.again)));
  }

  return {
    store,
    update,
    setType,
    phone,
    discard,
    waitingFiles,
    unsavedWords: () => saver.unsaved(),
    /** The person leaves without them: what is not in the draft yet stops. A video that is in the draft goes on. */
    abandon() {
      for (const file of files.get()) if (file.upload && outsideDraft(file)) phone?.remove(file.upload.id);
    },
    /** Like `addDrive`, for photos and videos from this phone. */
    addPhone(chosen: readonly Chosen[]): number {
      const { type } = store.getState().words;
      const single = maxFiles(type) === 1;
      const room = maxFiles(type) - (single ? 0 : files.get().length);
      const sorted = chosen.map(file => ({ file, kind: fileOf(file).type.startsWith("video/") ? "video" as const : "image" as const }));
      const fitting = filesThatFit(sorted, type).slice(0, Math.max(room, 0));
      if (single && fitting.length > 0 && files.get().length > 0) {
        // The one there is stays when the new one would be refused at once.
        const problem = fileProblem(fileOf(fitting[0].file));
        if (problem) {
          const { code } = problem;
          onPhoneProblem?.(copy.phone.notReplaced[code === "type_not_allowed" || code === "too_large" || code === "file_too_large" ? code : "other"]);
          return chosen.length - fitting.length;
        }
      }
      files.addPhone(fitting.map(one => one.file), single);
      return chosen.length - fitting.length;
    },
    /**
     * Carries on an unfinished video with the video chosen again. One without a tile gets one, when the post has room. Gives what went wrong, or null.
     */
    async resumeUpload(sessionId: string, assetId: Id<"mediaAssets">, file: File): Promise<string | null> {
      if (!phone || saver.sending()) return null;
      const held = () => files.get().some(other => other.assetId === assetId);
      const full = this.noRoom(assetId);
      if (full) return full;
      try {
        const problem = await phone.resume(sessionId, file);
        if (problem) return problem.message;
      } catch {
        return copy.phone.unreadableVideo;
      }
      // The post may have filled up, or be on its way, since the question was asked. The video goes on all the same.
      if (saver.sending() || held()) return null;
      const since = this.noRoom(assetId);
      if (since) return since;
      files.addUpload(assetId);
      return null;
    },
    /** Why this video can't have a tile here, or null when it can, or has one. */
    noRoom(assetId: Id<"mediaAssets">): string | null {
      const { type } = store.getState().words;
      return files.get().length >= maxFiles(type) && !files.get().some(other => other.assetId === assetId) ? copy.phone.full[type] : null;
    },
    /** Adds the chosen files, as many as fit. A Reel and a Story hold one, so there the new one takes the old one's place. Returns how many did not fit. */
    addDrive(chosen: readonly DriveChoice[]): number {
      const { type } = store.getState().words;
      const single = maxFiles(type) === 1;
      const room = maxFiles(type) - (single ? 0 : files.get().length);
      const fitting = filesThatFit(chosen, type).slice(0, Math.max(room, 0));
      files.addDrive(fitting, single && fitting.length > 0);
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
      // The person was asked first (MediaPart), and there is nothing to bring back.
      if (endsUpload(file)) {
        void discard(file.cutOff!.sessionId!).then(problem => { if (problem) onPhoneProblem?.(problem); });
        return null;
      }
      return removalOf(file, before);
    },
    retryFile: files.retry,
    moveFile: files.move,
    setCover: files.setCover,
    editing: (): Editing => saver.editing(),
    /** Whether leaving now would lose something: words, or a file Drive has not answered about yet. */
    unsettled: () => saver.unsaved() || waitingFiles(),
    flush: saver.flush,
    send: saver.send,
    /** Deleting the draft stops its uploads, once it is gone. */
    async remove() {
      await saver.remove();
      if (saver.view().status !== "removed") return;
      for (const { upload } of files.get()) if (upload) phone?.remove(upload.id);
    },
    see: saver.see,
    setOnline(now: boolean) { store.setState({ online: now }); saver.setOnline(now); },
    start() { files.start(); saver.start(); showSaving(); },
    stop() { files.stop(); saver.stop(); },
  };
}
