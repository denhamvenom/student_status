import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { PostContent, PostStatus } from "./post";
import { createSaver, SAVE_AFTER_MS, type Stored } from "./saving";
import { calls, content, id, settled } from "./testing";

// The rules are the M6 brief, points 9 to 11: one save at a time, each from the number the last one returned, the newest words win, nothing sent twice.

type PostId = Id<"posts">;
const postId: PostId = id("p1");
const stored = (status: PostStatus = "draft", revision = 3): Stored => ({ postId, revision, status });

function setup(opened: Stored | null, start = "old") {
  const create = calls<[PostContent], { postId: PostId; revision: number }>();
  const update = calls<[PostId, number, PostContent], { revision: number }>();
  const submit = calls<[PostId, number], { revision: number }>();
  const resubmit = calls<[PostId, number, PostContent], { revision: number }>();
  const remove = calls<[PostId, number], null>();
  /** The post as the server has it, for a refused save. */
  const now = { revision: opened?.revision ?? 0, status: opened?.status ?? ("draft" as PostStatus) };
  /** What a screen that asks at every report is told. */
  const unsavedSeen: boolean[] = [];
  const saver = createSaver({
    server: { create: create.call, update: update.call, submit: submit.call, resubmit: resubmit.call, remove: remove.call, read: async () => ({ ...now }), explain: (_error, during) => `${during} failed` },
    stored: opened, content: content(opened ? start : ""), online: true, onChange() { unsavedSeen.push(saver.unsaved()); },
  });
  const type = (text: string) => saver.change(content(text));
  const pause = async () => { await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS); await settled(); };
  const captions = () => update.made.map(({ args: [, revision, { caption }] }) => [revision, caption]);
  return { saver, create, update, submit, resubmit, remove, now, type, pause, captions, unsavedSeen };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("saving a draft", () => {
  it("reports the end of a save when nothing is unsaved anymore, so a screen that waits to be left can go", async () => {
    const { update, type, pause, unsavedSeen } = setup(stored());
    type("new");
    await pause();
    await update.made[0].resolve({ revision: 4 });
    expect(unsavedSeen.at(-1)).toBe(false);
  });

  it("makes the draft with the first real content, not before", async () => {
    const { saver, create, type, pause } = setup(null);
    type("  ");
    await pause();
    expect(create.made).toHaveLength(0);
    expect(saver.view()).toEqual({ status: "nothing" });
    type("Hello");
    await pause();
    expect(create.made).toHaveLength(1);
    await create.made[0].resolve({ postId, revision: 1 });
    expect(saver.stored()).toEqual({ postId, revision: 1, status: "draft" });
    expect(saver.view()).toEqual({ status: "saved" });
  });

  it("saves two quick changes once, with the newer words", async () => {
    const { type, pause, captions } = setup(stored());
    type("a");
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS / 2);
    type("ab");
    await pause();
    expect(captions()).toEqual([[3, "ab"]]);
  });

  it("holds a newer change until a slow save has ended, then saves it from the new number", async () => {
    const { saver, update, type, pause, captions } = setup(stored());
    type("a");
    await pause();
    type("ab");
    await pause();
    type("abc");
    await pause();
    expect(captions()).toEqual([[3, "a"]]);
    await update.made[0].resolve({ revision: 4 });
    expect(captions()).toEqual([[3, "a"], [4, "abc"]]);
    expect(saver.view()).toEqual({ status: "saving" });
    await update.made[1].resolve({ revision: 5 });
    expect(saver.view()).toEqual({ status: "saved" });
  });

  it("keeps changes made while the draft is being made for a second save, and never makes two drafts", async () => {
    const { create, type, pause, captions } = setup(null);
    type("a");
    await pause();
    type("ab");
    await pause();
    expect(create.made).toHaveLength(1);
    await create.made[0].resolve({ postId, revision: 1 });
    expect(captions()).toEqual([[1, "ab"]]);
  });

  it("stops at a refusal because the post changed elsewhere, and overwrites nothing", async () => {
    const { saver, update, now, type, pause } = setup(stored());
    type("mine");
    await pause();
    now.revision = 9;
    await update.made[0].reject(new Error("stale"));
    expect(saver.view()).toEqual({ status: "conflict" });
    expect(saver.unsaved()).toBe(true);
    type("mine, longer");
    await pause();
    await saver.send();
    expect(update.made).toHaveLength(1);
  });

  it("says so when the live post is ahead, but not for its own save", async () => {
    const { saver, update, type, pause } = setup(stored());
    type("a");
    await pause();
    saver.see(4); // the live answer comes before the save's own
    await update.made[0].resolve({ revision: 4 });
    expect(saver.view()).toEqual({ status: "saved" });
    saver.see(5);
    expect(saver.view()).toEqual({ status: "conflict" });
  });

  it("says what failed, keeps the words, and saves them when asked again", async () => {
    const { saver, update, type, pause, captions } = setup(stored());
    type("a");
    await pause();
    await update.made[0].reject(new Error("no"));
    expect(saver.view()).toEqual({ status: "failed", during: "save", message: "save failed" });
    expect(saver.unsaved()).toBe(true);
    const again = saver.flush();
    await update.made[1].resolve({ revision: 4 });
    expect(await again).toBe(true);
    expect(captions()).toEqual([[3, "a"], [3, "a"]]);
    expect(saver.view()).toEqual({ status: "saved" });
  });

  it("waits while offline and saves when the connection is back", async () => {
    const { saver, type, pause, captions } = setup(stored());
    saver.setOnline(false);
    type("a");
    await pause();
    expect(captions()).toEqual([]);
    expect(saver.view()).toEqual({ status: "offline" });
    saver.setOnline(true);
    expect(captions()).toEqual([[3, "a"]]);
  });
});

describe("sending", () => {
  it("waits for a running save and for what was typed meanwhile, then sends once", async () => {
    const { saver, update, submit, type, pause, captions } = setup(stored());
    type("a");
    await pause();
    type("ab");
    void saver.send();
    void saver.send(); // a double tap
    expect(submit.made).toHaveLength(0);
    await update.made[0].resolve({ revision: 4 });
    void saver.send();
    await update.made[1].resolve({ revision: 5 });
    expect(captions()).toEqual([[3, "a"], [4, "ab"]]);
    expect(submit.made.map(call => call.args)).toEqual([[postId, 5]]);
    void saver.send();
    await submit.made[0].resolve({ revision: 6 });
    expect(saver.view()).toEqual({ status: "sent" });
    expect(saver.unsaved()).toBe(false);
    await saver.send();
    expect(submit.made).toHaveLength(1);
  });

  it("does not send when the save before it failed", async () => {
    const { saver, update, submit, type } = setup(stored());
    type("a");
    void saver.send();
    await update.made[0].reject(new Error("no"));
    expect(submit.made).toHaveLength(0);
    expect(saver.sending()).toBe(false);
    expect(saver.view()).toEqual({ status: "failed", during: "save", message: "save failed" });
  });

  it("can be sent again after a refusal, with nothing changed", async () => {
    const { saver, submit } = setup(stored());
    void saver.send();
    await settled();
    await submit.made[0].reject(new Error("no"));
    expect(saver.view()).toEqual({ status: "failed", during: "send", message: "send failed" });
    void saver.send();
    await settled();
    expect(submit.made).toHaveLength(2);
  });

  it("saves a post that was already sent only by sending it again", async () => {
    const { saver, update, resubmit, type, pause } = setup(stored("approved"));
    type("new words");
    await pause();
    expect(await saver.flush()).toBe(false);
    expect(update.made).toHaveLength(0);
    expect(saver.view()).toEqual({ status: "unsaved" });
    void saver.send();
    void saver.send();
    expect(resubmit.made.map(call => call.args)).toEqual([[postId, 3, content("new words")]]);
    await resubmit.made[0].resolve({ revision: 4 });
    expect(saver.view()).toEqual({ status: "sent" });
  });
});

describe("a sent post with nothing changed", () => {
  it("can be sent again, because the event it names may have changed", async () => {
    const { saver, resubmit } = setup(stored("approved"));
    void saver.send();
    expect(resubmit.made.map(call => call.args)).toEqual([[postId, 3, content("old")]]);
    await resubmit.made[0].resolve({ revision: 4 });
    expect(saver.view()).toEqual({ status: "sent" });
  });

  it("says so when the server found nothing new, and goes on from there", async () => {
    const { saver, resubmit, type } = setup(stored("approved"));
    void saver.send();
    await resubmit.made[0].resolve({ revision: 3 });
    expect(saver.view()).toEqual({ status: "unchanged" });
    expect(saver.unsaved()).toBe(false);
    type("new");
    expect(saver.view()).toEqual({ status: "unsaved" });
    void saver.send();
    expect(resubmit.made[1].args).toEqual([postId, 3, content("new")]);
  });
});

describe("deleting", () => {
  it("starts from the number of the save that was still on its way", async () => {
    const { saver, update, remove, type, pause } = setup(stored());
    type("a");
    await pause();
    void saver.remove();
    await update.made[0].resolve({ revision: 4 });
    expect(remove.made.map(call => call.args)).toEqual([[postId, 4]]);
    await remove.made[0].resolve(null);
    expect(saver.view()).toEqual({ status: "removed" });
    expect(saver.unsaved()).toBe(false);
  });

  it("says when it did not work", async () => {
    const { saver, remove } = setup(stored("changes"));
    void saver.remove();
    await settled();
    await remove.made[0].reject(new Error("no"));
    expect(saver.view()).toEqual({ status: "failed", during: "remove", message: "remove failed" });
  });
});
