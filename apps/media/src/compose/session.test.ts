import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Asset } from "./files";
import { createSession } from "./session";
import { asset, calls, id, readyPhoto, readyVideo, settled, words } from "./testing";
import type { PostFile } from "./files";
import { contentOf, type PostContent, type Words } from "./post";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup(files: PostFile[] = [], extra: Partial<Words> = {}, isNew = false, saved: PostContent | null = null) {
  const update = calls<[Id<"posts">, number, PostContent], { revision: number }>();
  const submit = calls<[Id<"posts">, number], { revision: number }>();
  const copy = calls<[string], Id<"mediaAssets">>();
  const prepare = calls<unknown[], Blob>();
  const watched = new Map<string, (asset: Asset | null) => void>();
  const session = createSession({
    stored: isNew ? null : { postId: id("p"), revision: 1, status: "draft" }, words: words(extra), files, saved, online: true, onDuplicate() {},
    server: { create: () => new Promise(() => {}), update: update.call, submit: submit.call, resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: copy.call, prepare: prepare.call, save: () => new Promise(() => {}), explain: () => "failed", gone: "gone", watch(assetId, onAsset) { watched.set(assetId, onAsset); return () => { watched.delete(assetId); }; } },
  });
  session.start();
  const state = () => session.store.getState();
  return { session, update, submit, copy, prepare, watched, state, names: () => state().files.map(item => item.name) };
}

it("removes what a new type can’t hold, and Undo brings it back with what was added since", async () => {
  const { session, state, names } = setup([readyPhoto("a"), readyVideo("b"), readyVideo("c")], { caption: "Hello" });
  const { removed, undo } = session.setType("reel");
  expect([removed, names()]).toEqual([2, ["b"]]);
  session.update({ caption: "Hello again" });
  session.addDrive([{ driveFileId: "d", name: "d", kind: "video" }]);
  expect(names()).toEqual(["d"]);
  undo();
  expect(names()).toEqual(["a", "b", "c", "d"]);
  expect(state().words).toMatchObject({ type: "post", caption: "Hello again" });
});

it.each(["Drive file", "graphic"])("does not bring back twice what was added again since: a %s", async kind => {
  const graphic = kind === "graphic";
  const first = { ...readyPhoto("a"), driveFileId: graphic ? null : "a" };
  const { session, names, watched, copy } = setup([first, readyVideo("b")]);
  const { undo } = session.setType("reel");
  session.setType("post");
  if (graphic) session.receive({ graphic: { assetId: id("a-a"), variantId: id("v-a") } });
  else { session.addDrive([{ driveFileId: "a", name: "a", kind: "image" }]); await copy.made[0].resolve(id("a-a")); }
  watched.get("a-a")?.(asset("a"));
  expect(names()).toEqual(["b", "a"]);
  undo();
  expect(names()).toEqual(["a", "b"]);
});

it("saves the cover the screen shows before a Reel is sent, though nothing was changed", async () => {
  const reel = readyVideo("clip", { durationMs: 20_000 });
  const extra = { type: "reel", caption: "Hello" } as const;
  const { session, update, submit } = setup([reel], extra, false, { ...contentOf(words(extra), [reel]), items: [{ assetId: id("a-clip"), variantIds: [] }] });
  void session.send();
  expect(update.made[0].args[2].items).toEqual([{ assetId: "a-clip", variantIds: [], coverMs: 2000 }]);
  await update.made[0].resolve({ revision: 2 });
  expect(submit.made[0].args).toEqual(["p", 2]);
});

it("adds as many files as fit and says how many did not", () => {
  const { session, names } = setup(Array.from({ length: 9 }, (_, i) => readyPhoto(`p${i}`)));
  expect(session.addDrive([{ driveFileId: "x", name: "x", kind: "image" }, { driveFileId: "y", name: "y", kind: "image" }])).toBe(1);
  expect(names()).toHaveLength(10);
});

it("counts a file Drive has not answered about as something to lose, and saves it once it has", async () => {
  const { session, update, copy } = setup();
  session.addDrive([{ driveFileId: "x", name: "x", kind: "image" }]);
  expect(session.unsettled()).toBe(true);
  await copy.made[0].resolve(id("a-x"));
  void session.flush();
  expect(update.made[0].args[2].items).toEqual([{ assetId: "a-x", variantIds: [] }]);
  await update.made[0].resolve({ revision: 2 });
  expect(session.unsettled()).toBe(false);
});

it("changes nothing while the post is being sent", async () => {
  const { session, state, submit } = setup([readyPhoto("a")], { caption: "Hello" });
  void session.send();
  session.update({ caption: "Too late" });
  session.setType("story");
  await settled();
  expect(state().words).toMatchObject({ type: "post", caption: "Hello" });
  expect(submit.made).toHaveLength(1);
});

it.each([["a tall graphic", 1920, "story"], ["any other graphic", 1350, "post"]])("opens a new post from %s as the type it was made for", async (_name, height, type) => {
  const { session, state, prepare, watched } = setup([], {}, true);
  session.receive({ graphic: { assetId: id("a-poster"), variantId: id("v") } });
  watched.get("a-poster")?.(asset("poster", { width: 1080, height }));
  await settled();
  expect(state().words.type).toBe(type);
  expect(prepare.made).toHaveLength(0);
});

describe("Undo after a file was removed", () => {
  const drive = (name: string, kind: "image" | "video" = "image") => ({ driveFileId: name, name, kind });
  /** A finished graphic: nothing but this post knows which picture it was. */
  const graphic = (name: string) => ({ ...readyPhoto(name), asset: asset(name, { source: "canvas" }) });
  const keyed = (count: number) => Array.from({ length: count }, (_, i) => readyPhoto(`p${i}`));

  it("puts it back in its place with its picture and its photo marks, after a save has run", async () => {
    const files = [readyPhoto("a"), graphic("b"), readyPhoto("c")];
    const tags = [{ orgId: id<"directoryOrgs">("o"), name: "Org", inPhoto: true }];
    const { session, state, update, prepare } = setup(files, { tags });
    const before = contentOf(state().words, files);
    const removal = session.removeFile("b");
    void session.flush();
    expect(update.made[0].args[2].items.map(item => item.assetId)).toEqual(["a-a", "a-c"]);
    await update.made[0].resolve({ revision: 2 });
    expect(removal?.undo()).toEqual({ back: true, madeRoom: null });
    expect(state().files).toEqual(files);
    void session.flush();
    expect(update.made[1].args.slice(1)).toEqual([2, before]);
    expect(prepare.made).toHaveLength(0);
  });

  it("brings the marks in the only photo back with it", () => {
    const { session, state } = setup([readyPhoto("a")], { tags: [{ orgId: id("o"), name: "Org", inPhoto: true }] });
    const saved = () => contentOf(state().words, state().files).tags;
    const removal = session.removeFile("a");
    expect(saved()).toEqual([{ orgId: "o" }]);
    removal?.undo();
    expect(saved()).toEqual([{ orgId: "o", inPhoto: true }]);
  });

  it("keeps the order when several are brought back, whichever comes first", () => {
    for (const first of [0, 1]) {
      const { session, names } = setup([readyPhoto("a"), readyPhoto("b"), readyPhoto("c")]);
      const removals = [session.removeFile("a"), session.removeFile("b")];
      removals[first]?.undo();
      removals[1 - first]?.undo();
      expect(names()).toEqual(["a", "b", "c"]);
    }
  });

  it("leaves a file that was added meanwhile", () => {
    const { session, names } = setup([readyPhoto("a"), readyPhoto("b")]);
    const removal = session.removeFile("a");
    session.addDrive([drive("new")]);
    removal?.undo();
    expect(names()).toEqual(["a", "b", "new"]);
  });

  it("has it once when it was added again meanwhile", () => {
    const { session, names, state } = setup([readyPhoto("a"), graphic("b")]);
    const removal = session.removeFile("b");
    session.receive({ graphic: { assetId: id("a-b"), variantId: id("v-b") } });
    removal?.undo();
    expect(names()).toEqual(["a", "b"]);
    expect(state().files[1].key).toBe("b");
  });

  it("makes room in a full Post by taking out what was added last, which can be undone too", () => {
    const { session, names } = setup(keyed(10));
    const removal = session.removeFile("p3");
    session.addDrive([drive("new")]);
    const { madeRoom } = removal!.undo();
    expect(names()).toEqual(keyed(10).map(item => item.name));
    expect(madeRoom?.file.name).toBe("new");
    expect(madeRoom!.undo().madeRoom).not.toBeNull();
    expect(names()).toContain("new");
    expect(names()).toHaveLength(10);
  });

  it("brings a Reel’s video back with its cover, in the place of another that was added", () => {
    const { session, names, state } = setup([{ ...readyVideo("a"), coverMs: 5000 }], { type: "reel" });
    const removal = session.removeFile("a");
    session.addDrive([drive("new", "video")]);
    const { madeRoom } = removal!.undo();
    expect([names(), state().files[0].coverMs, madeRoom?.file.name]).toEqual([["a"], 5000, "new"]);
    madeRoom!.undo();
    expect(names()).toEqual(["new"]);
  });

  it("makes only the picture a new type needs when the type changed meanwhile", async () => {
    const { session, names, state, prepare } = setup([readyPhoto("a")]);
    const removal = session.removeFile("a");
    session.setType("story");
    removal?.undo();
    await settled();
    expect([state().words.type, names(), prepare.made.length]).toEqual(["story", ["a"], 1]);
    expect(state().files[0].pictures.ig_feed).toBeDefined();
  });

  it("goes back to the type it was removed from when the type now can’t hold it", () => {
    const { session, names, state } = setup([readyPhoto("a"), readyVideo("b")]);
    const removal = session.removeFile("a");
    session.setType("reel");
    expect(removal?.undo()).toEqual({ back: true, madeRoom: null });
    expect([state().words.type, names()]).toEqual(["post", ["a", "b"]]);
  });

  it("waits while the post is being sent", async () => {
    const { session, names } = setup([readyPhoto("a"), readyPhoto("b")], { caption: "Hello" });
    const removal = session.removeFile("a");
    void session.send();
    expect(removal?.undo()).toEqual({ back: false, madeRoom: null });
    expect(names()).toEqual(["b"]);
  });
});
