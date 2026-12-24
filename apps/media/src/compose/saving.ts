import type { Id } from "../../../../convex/_generated/dataModel";
import { editingFor, sameContent, worthSaving, type Editing, type PostContent, type PostStatus } from "./post";

// The order in which a post is saved and sent. One request at a time, each from the number the last one returned (`revision`), so two saves never
// cross; what is typed meanwhile goes with the next one, and the newest always wins. A post that was already sent is only saved by sending it again.

type PostId = Id<"posts">;
export type Stored = { postId: PostId; revision: number; status: PostStatus };

export type PostServer = {
  create: (content: PostContent) => Promise<{ postId: PostId; revision: number }>;
  update: (postId: PostId, revision: number, content: PostContent) => Promise<{ revision: number }>;
  submit: (postId: PostId, revision: number) => Promise<{ revision: number }>;
  resubmit: (postId: PostId, revision: number, content: PostContent) => Promise<{ revision: number }>;
  remove: (postId: PostId, revision: number) => Promise<unknown>;
  /** The post as it is now, or null when it is gone. */
  read: (postId: PostId) => Promise<{ revision: number; status: PostStatus } | null>;
  /** The sentence for a refusal or a failure. */
  explain: (error: unknown, during: During) => string;
};

export type During = "save" | "send" | "remove";
type Phase =
  | { at: "idle" }
  | { at: "saving" }
  | { at: "sending" }
  | { at: "removing" }
  | { at: "failed"; during: During; message: string }
  /** Changed from somewhere else since it was opened here. Nothing is saved until the person chooses. */
  | { at: "conflict" }
  | { at: "sent" }
  /** Sent again, but the server found nothing new in it. */
  | { at: "unchanged" }
  | { at: "removed" };

export type SaveView =
  | { status: "nothing" } | { status: "saved" } | { status: "unsaved" } | { status: "saving" } | { status: "sending" } | { status: "removing" }
  | { status: "offline" } | { status: "failed"; during: During; message: string } | { status: "conflict" } | { status: "sent" } | { status: "unchanged" } | { status: "removed" };

export type Saver = ReturnType<typeof createSaver>;

/** Long enough for a word to be finished, short enough that little is lost. */
export const SAVE_AFTER_MS = 800;

type Options = {
  server: PostServer;
  /** Null for a post that has not been saved yet. */
  stored: Stored | null;
  /** What is on the screen before anything is changed. */
  content: PostContent;
  /** What the server has, when that is not the same. */
  saved?: PostContent | null;
  online: boolean;
  onChange: () => void;
};

export function createSaver({ server, stored: opened, content: start, saved: startSaved, online: startOnline, onChange }: Options) {
  let stored = opened;
  const editing: Editing = opened ? editingFor(opened.status) : "draft";
  let latest = start;
  let saved = startSaved ?? start;
  let phase: Phase = { at: "idle" };
  let online = startOnline;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  /** From the press of Send until the last save before it has ended. */
  let sendWaits = false;
  /** The newest number the server has shown, whoever made it. */
  let seen = opened?.revision ?? 0;

  const dirty = () => !sameContent(latest, saved);
  /** Nothing on its way, and nothing that stops the next save. */
  const free = () => phase.at === "idle" || phase.at === "failed" || phase.at === "unchanged";
  const wantsSave = () => editing === "draft" && dirty() && (stored !== null || worthSaving(latest));

  function move(next: Phase) { phase = next; onChange(); }

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (free() && online && !running && wantsSave()) timer = setTimeout(() => { void flush(); }, SAVE_AFTER_MS);
  }

  function settle(revision: number) {
    if (stored) stored = { ...stored, revision };
    if (seen > revision) move({ at: "conflict" });
  }

  /** One save of what is there now. */
  async function saveOnce(): Promise<void> {
    const sending = latest;
    move({ at: "saving" });
    try {
      if (stored) {
        const { revision } = await server.update(stored.postId, stored.revision, sending);
        saved = sending;
        settle(revision);
      } else {
        const { postId, revision } = await server.create(sending);
        stored = { postId, revision, status: "draft" };
        saved = sending;
        settle(revision);
      }
      if (phase.at === "saving") move({ at: "idle" });
    } catch (error) {
      move(await afterRefusal(error, "save"));
    }
  }

  /** A refusal because the post changed elsewhere looks like any other, so the post itself is asked. */
  async function afterRefusal(error: unknown, during: During): Promise<Phase> {
    const failed: Phase = { at: "failed", during, message: server.explain(error, during) };
    if (!stored) return failed;
    try {
      const now = await server.read(stored.postId);
      return now && now.revision === stored.revision && editingFor(now.status) === editing ? failed : { at: "conflict" };
    } catch {
      return failed; // Asking failed too, so what is known is that the save did.
    }
  }

  /** Saves until nothing newer is left. Resolves to whether everything is saved. Calls that come meanwhile share the same run. */
  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    timer = undefined;
    if (!running && online && free() && wantsSave()) {
      running = (async () => {
        do await saveOnce(); while (phase.at === "idle" && online && wantsSave());
      })().finally(() => {
        running = null;
        // Only now is nothing unsaved anymore, which is what a screen that waits to be left wants to know.
        onChange();
      });
    }
    await running;
    return free() && !wantsSave() && !(editing === "sent" && dirty());
  }

  return {
    stored: () => stored,
    editing: () => editing,
    dirty,
    /** Whether leaving now would lose something. */
    unsaved: () => phase.at !== "sent" && phase.at !== "removed" && (running !== null || sendWaits || phase.at === "sending" || phase.at === "removing" || (editing === "sent" ? dirty() : wantsSave())),
    view(): SaveView {
      switch (phase.at) {
        case "sending": case "removing": case "conflict": case "sent": case "unchanged": case "removed": return { status: phase.at };
        case "saving": return online ? { status: "saving" } : { status: "offline" };
        case "failed": if (online && (phase.during !== "save" || dirty())) return { status: "failed", during: phase.during, message: phase.message }; break;
        case "idle": break;
        default: { const unreachable: never = phase; throw new Error(`Unknown phase: ${String(unreachable)}`); }
      }
      if (editing === "sent" ? dirty() : wantsSave()) return online ? { status: "unsaved" } : { status: "offline" };
      return { status: stored && editing !== "closed" ? "saved" : "nothing" };
    },
    change(content: PostContent) {
      latest = content;
      // What was wrong with sending or deleting was about the post before this change.
      if ((phase.at === "failed" && phase.during !== "save") || (phase.at === "unchanged" && dirty())) phase = { at: "idle" };
      schedule();
    },
    setOnline(value: boolean) {
      if (online === value) return;
      online = value;
      onChange();
      if (online) void flush();
    },
    /** What the live post says. Ahead of us while nothing of ours is on its way: someone else, or another tab, changed it. */
    see(revision: number) {
      seen = Math.max(seen, revision);
      if (stored && seen > stored.revision && free()) { clearTimeout(timer); move({ at: "conflict" }); }
    },
    flush,
    /** Sends the newest content, once however often it is asked. */
    async send(): Promise<void> {
      if (sendWaits || !(free() || phase.at === "saving")) return;
      if (editing === "sent" && stored) {
        const { postId, revision } = stored, sending = latest;
        move({ at: "sending" });
        await finishSend(async () => {
          const answer = await server.resubmit(postId, revision, sending);
          saved = sending;
          return answer.revision === revision ? "unchanged" : "sent";
        });
        return;
      }
      if (editing !== "draft") return;
      sendWaits = true;
      onChange();
      try {
        if (!await flush() || !stored) return;
        const { postId, revision } = stored;
        move({ at: "sending" });
        await finishSend(async () => { await server.submit(postId, revision); return "sent"; });
      } finally {
        sendWaits = false;
        onChange();
      }
    },
    /** True from the press until the send has ended, also while the last save is still on its way. */
    sending: () => sendWaits || phase.at === "sending",
    async remove(): Promise<void> {
      if (editing !== "draft" || sendWaits || !(free() || phase.at === "saving")) return;
      clearTimeout(timer);
      // A save on its way changes the number this has to start from.
      await running;
      if (!stored || !free()) return;
      const target = stored;
      move({ at: "removing" });
      try {
        await server.remove(target.postId, target.revision);
        move({ at: "removed" });
      } catch (error) {
        move(await afterRefusal(error, "remove"));
      }
    },
    stop() { clearTimeout(timer); timer = undefined; },
    /** Carries on after `stop`. */
    start() { schedule(); },
  };

  async function finishSend(request: () => Promise<"sent" | "unchanged">) {
    try {
      move({ at: await request() });
    } catch (error) {
      move(await afterRefusal(error, "send"));
    }
  }
}
