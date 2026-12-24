import { createStore } from "zustand/vanilla";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { DriveChoice } from "../library/choosing";
import type { ComposeIncoming } from "./incoming";
import { createFiles, type FileWork, type PostFile } from "./files";
import { contentOf, filesThatFit, maxFiles, type Editing, type PostStatus, type Words } from "./post";
import { createSaver, type PostServer, type SaveView } from "./saving";
import type { PostType } from "../../../../convex/lib/mediaValidators";

// One post on the screen: its words, its files and its saving, joined. Every change goes through here, so every change is also saved.

export type SessionState = {
  words: Words;
  files: readonly PostFile[];
  save: SaveView;
  postId: Id<"posts"> | null;
  /** A sent post with something changed. */
  changed: boolean;
  /** From the press of Send until it has ended. Nothing can be changed meanwhile. */
  sending: boolean;
};

export type Session = ReturnType<typeof createSession>;

type Options = {
  stored: { postId: Id<"posts">; revision: number; status: PostStatus } | null;
  words: Words;
  files: readonly PostFile[];
  server: PostServer;
  work: FileWork;
  online: boolean;
  onCreated: (postId: Id<"posts">) => void;
  onDuplicate: (name: string) => void;
};

export function createSession({ stored, words, files: startFiles, server, work, online, onCreated, onDuplicate }: Options) {
  const store = createStore<SessionState>(() => ({ words, files: startFiles, save: { status: "nothing" }, postId: stored?.postId ?? null, changed: false, sending: false }));
  /** A graphic that opened a new post: a tall one makes it a Story. */
  let settlesType: Id<"mediaAssets"> | null = null;

  const showSaving = () => store.setState({ save: saver.view(), postId: saver.stored()?.postId ?? null, changed: saver.editing() === "sent" && saver.dirty(), sending: saver.sending() });
  const saver = createSaver({ server, stored, content: contentOf(words, startFiles), online, onChange: showSaving, onCreated });

  function changed() {
    const { words: now, files: all } = store.getState();
    saver.change(contentOf(now, all));
    showSaving();
  }

  const files = createFiles({
    work, type: words.type, files: startFiles, onDuplicate,
    onChange(all) {
      store.setState({ files: all });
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
        const since = files.get().filter(file => !before.files.some(old => old.key === file.key));
        apply(before.type, filesThatFit([...before.files, ...since], before.type));
      },
    };
  }
  function apply(type: PostType, keep: readonly PostFile[]) {
    if (saver.sending()) return;
    store.setState(({ words: now }) => ({ words: { ...now, type } }));
    files.setType(type, keep);
  }

  return {
    store,
    update,
    setType,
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
    receive({ driveFiles, graphic }: ComposeIncoming): number {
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
      return left + (driveFiles ? this.addDrive(driveFiles) : 0);
    },
    removeFile: files.remove,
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
