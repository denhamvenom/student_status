import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { assetMessage, type LibraryErrorCode } from "../../../../convex/lib/mediaLibrary";
import type { MediaAssetErrorCode, PostType } from "../../../../convex/lib/mediaValidators";
import { GraphicsError, type GraphicsErrorCode, type PhotoTarget } from "../graphics/jobs";
import { createFiles, dayCountOf, filesOf, stageOf, wasCropped, type Asset, type PostFile, type SavedPicture } from "./files";
import { filesThatFit } from "./post";
import { asset, calls, file, id, readyPhoto, readyVideo, settled, videoAsset } from "./testing";

// The rules are the M6 brief, point 4: copy, wait until the copy is ready, make the picture, save it; one failure never blocks the others.

type AssetId = Id<"mediaAssets">;

function setup(startFiles: PostFile[] = [], type: PostType = "post") {
  const copy = calls<[string], AssetId>();
  const prepare = calls<[Asset, PhotoTarget, AbortSignal], Blob>();
  const save = calls<[AssetId, PhotoTarget, Blob], SavedPicture>();
  const watched = new Map<AssetId, (asset: Asset | null) => void>();
  const duplicates: string[] = [];
  const files = createFiles({
    work: {
      copy: copy.call, prepare: prepare.call, save: save.call, gone: "gone", explain: (_error, during) => `${during} failed`,
      watch(assetId, onAsset) { watched.set(assetId, onAsset); return () => { watched.delete(assetId); }; },
    },
    type, files: startFiles, onChange() {}, onDuplicate: name => duplicates.push(name), onNotReplaced() {},
  });
  files.start();
  let now = type;
  return {
    files, copy, prepare, save, watched, duplicates,
    setType(next: PostType) { now = next; files.setType(next, filesThatFit(files.get(), next)); },
    stages: () => files.get().map(item => { const stage = stageOf(item, now); return stage.at === "failed" ? `${item.name}: ${stage.message}` : `${item.name}: ${stage.at}`; }),
    answer: (name: string, extra: Partial<Asset> = {}) => watched.get(id("a-" + name))?.(asset(name, extra)),
  };
}
const drive = (name: string, kind: "image" | "video" = "image") => ({ driveFileId: name, name, kind });

describe("a file that is being replaced", () => {
  it("comes back when the same library file was chosen to replace it, and that one is removed", async () => {
    const { files, copy } = setup([file("old", { driveFileId: "old" })], "story");
    files.addDrive([drive("old")], true);
    await copy.made[0].reject(new Error("offline"));
    files.remove(files.get()[0].key);
    expect(files.get().map(item => item.key)).toEqual(["old"]);
  });

  it("is not added a second time once the post holds more than one", async () => {
    const { files, copy, duplicates, setType } = setup([file("old")], "story");
    files.addDrive([drive("new")], true);
    setType("post");
    files.addDrive([drive("again")]);
    await copy.made[1].resolve(id("a-old"));
    expect(files.get().map(item => item.name)).toEqual(["new"]);
    expect(duplicates).toEqual(["again"]);
  });
});
const saved = (name: string, width = 1000, height = 1000): SavedPicture => ({ variantId: id("v-" + name), url: "", width, height });
const picture = new Blob(["jpeg"]);

describe("adding files", () => {
  it("takes a photo from Drive to its saved picture", async () => {
    const { files, copy, prepare, save, stages, answer } = setup();
    files.addDrive([drive("one")]);
    expect(stages()).toEqual(["one: adding"]);
    await copy.made[0].resolve(id("a-one"));
    answer("one", { state: "checking" });
    expect(stages()).toEqual(["one: adding"]);
    answer("one");
    await settled();
    expect(stages()).toEqual(["one: preparing"]);
    expect(prepare.made[0].args[1]).toBe("ig_feed");
    await prepare.made[0].resolve(picture);
    expect(save.made[0].args).toEqual(["a-one", "ig_feed", picture]);
    await save.made[0].resolve(saved("one"));
    expect(stages()).toEqual(["one: ready"]);
  });

  it("stops watching a copy that is ready, so a later answer does not make its picture again", async () => {
    const { files, copy, prepare, watched, answer } = setup();
    files.addDrive([drive("one")]);
    await copy.made[0].resolve(id("a-one"));
    const late = watched.get(id("a-one"))!;
    answer("one");
    await settled();
    expect(watched.size).toBe(0);
    late(asset("one", { previewUrl: "newer" }));
    await settled();
    expect(prepare.made).toHaveLength(1);
  });

  it("needs no picture for a video", async () => {
    const { files, copy, watched, prepare, stages } = setup();
    files.addDrive([drive("clip", "video")]);
    await copy.made[0].resolve(id("a-clip"));
    watched.get(id("a-clip"))?.(videoAsset("clip"));
    await settled();
    expect(stages()).toEqual(["clip: ready"]);
    expect(prepare.made).toHaveLength(0);
  });

  it("prepares one photo at a time, and a failure does not hold up the next", async () => {
    const { files, prepare, save, stages } = setup([file("one"), file("two")]);
    await settled();
    expect(prepare.made).toHaveLength(1);
    await prepare.made[0].reject(new Error("no"));
    expect(prepare.made).toHaveLength(2);
    await prepare.made[1].resolve(picture);
    await save.made[0].resolve(saved("two"));
    expect(stages()).toEqual(["one: prepare failed", "two: ready"]);
    files.retry("one");
    await settled();
    expect(prepare.made).toHaveLength(3);
  });

  it("does not add the same photo twice when two Drive files are the same copy", async () => {
    const { files, copy, stages, duplicates } = setup([readyPhoto("one")]);
    files.addDrive([drive("again")]);
    await copy.made[0].resolve(id("a-one"));
    expect(stages()).toEqual(["one: ready"]);
    expect(duplicates).toEqual(["again"]);
  });

  it("carries on with what is not finished when the post is opened again", async () => {
    const { prepare, watched, stages } = setup(filesOf({
      type: "post",
      items: [
        { assetId: id("a-made"), variantIds: [id("v-made")], coverMs: null, asset: asset("made"), picture: { url: "made", width: 1000, height: 800 } },
        { assetId: id("a-copied"), variantIds: [], coverMs: null, asset: asset("copied"), picture: null },
        { assetId: id("a-copying"), variantIds: [], coverMs: null, asset: asset("copying", { state: "snapshotting" }), picture: null },
        { assetId: id("a-gone"), variantIds: [], coverMs: null, asset: null, picture: null },
      ],
    }, "gone"));
    await settled();
    expect(stages()).toEqual(["made: ready", "copied: preparing", "copying: adding", ": gone"]);
    expect(prepare.made.map(call => call.args[0].name)).toEqual(["copied"]);
    expect([...watched.keys()]).toEqual(["a-copying"]);
  });
});

describe("a step that fails", () => {
  it.each<[string, (s: ReturnType<typeof setup>) => Promise<void>, string]>([
    ["the copy is refused", async s => { await s.copy.made[0].reject(new Error("no")); }, "one: copy failed"],
    ["the copy fails later", async s => { await s.copy.made[0].resolve(id("a-one")); s.answer("one", { state: "failed", message: "damaged" }); }, "one: damaged"],
    ["the photo can’t be prepared", async s => { await s.copy.made[0].resolve(id("a-one")); s.answer("one"); await settled(); await s.prepare.made[0].reject(new Error("no")); }, "one: prepare failed"],
    ["the picture is not saved", async s => { await s.copy.made[0].resolve(id("a-one")); s.answer("one"); await settled(); await s.prepare.made[0].resolve(picture); await s.save.made[0].reject(new Error("no")); }, "one: save failed"],
  ])("%s: it says so, and Try again carries on", async (_name, fail, words) => {
    const s = setup();
    s.files.addDrive([drive("one")]);
    await fail(s);
    expect(s.stages()).toEqual([words]);
    const { key } = s.files.get()[0];
    s.files.retry(key);
    await settled();
    // A copy that is there is not made again.
    const copied = words.startsWith("one: prepare") || words.startsWith("one: save");
    expect(s.copy.made).toHaveLength(copied ? 1 : 2);
    expect(s.stages()).toEqual([copied ? "one: preparing" : "one: adding"]);
  });

  const refused = (code: LibraryErrorCode) => new ConvexError({ code, message: "words" });
  it.each<[string, unknown, boolean]>([
    ["is not in the library", refused("not_in_library"), false], ["is of the wrong kind", refused("type_not_allowed"), false], ["is too large", refused("too_large"), false],
    ["is damaged", refused("bad_header"), false], ["holds a location", refused("location_found"), false],
    ["is over the hourly limit", refused("too_many_copies"), true], ["is over the daily limit", refused("daily_copy_limit"), true], ["changed while it was copied", refused("size_mismatch"), true],
    ["did not arrive", new Error("network"), true],
  ])("offers Try again only when that can help: a file that %s", async (_name, error, again) => {
    const { files, copy } = setup();
    files.addDrive([drive("one")]);
    await copy.made[0].reject(error);
    expect(files.get()[0].failure).toEqual({ message: "copy failed", again });
  });

  it.each<[GraphicsErrorCode, boolean]>([
    ["file_too_large", false], ["too_many_pixels", false], ["unreadable", false], ["unsupported", false], ["assets_failed", true], ["failed", true],
  ])("offers Try again only when that can help: a photo that was refused as %s", async (code, again) => {
    const { files, prepare } = setup([file("one")]);
    await settled();
    await prepare.made[0].reject(new GraphicsError(code));
    expect(files.get()[0].failure).toEqual({ message: "prepare failed", again });
  });

  it.each<[MediaAssetErrorCode, boolean]>([["bad_header", false], ["too_large", false], ["type_not_allowed", false], ["size_mismatch", true], ["storage", true], ["unknown", true]])("offers Try again only when that can help: a copy that ended as %s", async (code, again) => {
    const { files, copy, answer } = setup();
    files.addDrive([drive("one")]);
    await copy.made[0].resolve(id("a-one"));
    const message = assetMessage("drive", code);
    answer("one", { state: "failed", message });
    expect(files.get()[0].failure).toEqual({ message, again });
  });

  it("can’t be tried again when the photo is gone by the time its picture is saved", async () => {
    const { files, prepare, save } = setup([file("one")]);
    await settled();
    await prepare.made[0].resolve(picture);
    await save.made[0].reject(refused("asset_not_found"));
    expect(files.get()[0].failure).toEqual({ message: "save failed", again: false });
  });

  it("can’t be tried again when the file is gone", () => {
    const { files, watched, copy } = setup([file("one", { asset: null })]);
    watched.get(id("a-one"))?.(null);
    expect(files.get()[0].failure).toEqual({ message: "gone", again: false });
    files.retry("one");
    expect(copy.made).toHaveLength(0);
    expect(files.get()[0].failure).not.toBeNull();
  });
});

describe("changes while a file is being added", () => {
  it("drops the answer for a file that was removed", async () => {
    const { files, copy, watched, stages } = setup();
    files.addDrive([drive("one"), drive("two")]);
    files.remove(files.get()[0].key);
    await copy.made[0].resolve(id("a-one"));
    expect(watched.size).toBe(0);
    expect(stages()).toEqual(["two: adding"]);
  });

  it("makes the picture again in the other shape, and none twice", async () => {
    const { prepare, save, stages, setType } = setup([file("one")]);
    await settled();
    setType("story");
    const [, , signal] = prepare.made[0].args;
    expect(signal.aborted).toBe(true);
    await prepare.made[0].reject(new Error("cancelled"));
    expect(prepare.made[1].args[1]).toBe("ig_story");
    await prepare.made[1].resolve(picture);
    await save.made[0].resolve(saved("tall", 900, 1600));
    expect(stages()).toEqual(["one: ready"]);
    setType("post");
    await settled();
    await prepare.made[2].resolve(picture);
    // Saved just as the type changes back: kept, for if it changes once more.
    setType("story");
    await save.made[1].resolve(saved("wide"));
    setType("post");
    await settled();
    expect(stages()).toEqual(["one: ready"]);
    expect(prepare.made).toHaveLength(3);
  });

  it("keeps working on what stays when others go", async () => {
    const { copy, watched, stages, setType } = setup([readyVideo("clip")]);
    expect(stages()).toEqual(["clip: ready"]);
    setType("reel");
    expect(stages()).toEqual(["clip: ready"]);
    expect(copy.made.length + watched.size).toBe(0);
  });
});

describe("a finished graphic", () => {
  it.each<[string, PostType, number, number, PhotoTarget | null]>([
    ["is used as it is when it fits a Post", "post", 1080, 1350, null],
    ["is used as it is when it fits a Story", "story", 1080, 1920, null],
    ["is made to fit when it does not", "story", 1080, 1350, "ig_story"],
  ])("%s", async (_name, type, width, height, made) => {
    const { files, watched, prepare, stages } = setup([], type);
    files.addGraphic({ assetId: id("a-poster"), variantId: id("v-poster") });
    watched.get(id("a-poster"))?.(asset("poster", { source: "canvas", width, height }));
    await settled();
    expect(prepare.made.map(call => call.args[1])).toEqual(made ? [made] : []);
    expect(stages()).toEqual([made ? "poster: preparing" : "poster: ready"]);
  });
});

it("reorders within the ends", () => {
  const { files } = setup([readyPhoto("a"), readyPhoto("b"), readyPhoto("c")]);
  const order = () => files.get().map(item => item.name).join("");
  files.move("a", 2);
  expect(order()).toBe("bca");
  files.move("a", 9);
  files.move("b", -1);
  expect(order()).toBe("bca");
  files.move("a", 0);
  expect(order()).toBe("abc");
});

it.each<[string, [number, number], [number, number], boolean]>([
  ["a photo that keeps its shape", [4000, 3000], [1440, 1080], false],
  ["a photo stored on its side", [4000, 3200], [1152, 1440], false],
  ["a wide panorama", [4000, 1000], [1440, 754], true],
  ["a tall photo", [3000, 4000], [1080, 1350], true],
])("says %s is cropped: %s to %s", (_name, [width, height], [savedWidth, savedHeight], cropped) => {
  expect(wasCropped({ width, height }, { width: savedWidth, height: savedHeight })).toBe(cropped);
});

describe("the day a graphic counts from", () => {
  const evening = Date.UTC(2027, 0, 3, 5, 30); // Saturday, January 2, 11:30 pm Central
  it.each([
    ["a post on the same day, late in the evening", "2027-01-02", { status: "set", at: evening }, "", false],
    ["a post on another day", "2027-01-02", { status: "set", at: Date.UTC(2027, 0, 3, 18) }, "", true],
    ["a post with only another date so far", "2027-01-02", { status: "unfinished", missing: "time" }, "2027-01-05", true],
    ["a date that is still being typed", "2027-01-02", { status: "unfinished", missing: "date" }, "0202-01-05", false],
    ["a post without a date", "2027-01-02", { status: "none" }, "", false],
  ] as const)("for %s", (_name, day, planned, date, off) => { expect(dayCountOf(day, planned, date)).toEqual({ day, off }); });
  it("is nothing for a file that counts no days", () => { expect(dayCountOf(null, { status: "none" }, "")).toBeNull(); });
});
