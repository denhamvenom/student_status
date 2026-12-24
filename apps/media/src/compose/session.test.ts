import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
