/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { action, type ActionCtx } from "../_generated/server";
import { PICTURE_LIMIT_PER_HOUR } from "../lib/mediaLibrary";
import { FAKE_R2, FAKE_R2_ENV } from "../../testR2Fake";
import { canvasJpeg, jpegSegment, png } from "../../testImageBytes";
import { ascii } from "../../testVideoBytes";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";

// `uploadGraphic`, `asset` and `videoPreview` (M6 contract). R2 is only signed for, never called; all bytes are synthetic.
const modules = import.meta.glob("/convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries({ ...FAKE_R2_ENV, CONVEX_CLOUD_URL: FAKE_R2.cloudUrl })) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const NOT_SAVED = "That picture couldn’t be saved. Reload the page and try again. If it keeps happening, contact a Coach.";
const NO_PHOTO = "We can’t find that photo. Go back to the Media library and choose it again.";
type Saved = { assetId: Id<"mediaAssets">; variantId: Id<"mediaVariants">; width: number; height: number };
type Args = { versionId?: Id<"graphicTemplateVersions"> | null; name?: string; target?: Doc<"mediaVariants">["target"]; madeFrom?: Id<"mediaAssets">[]; countsFrom?: string | null; bytes?: Uint8Array };
const upload = (f: MediaFixture, { bytes = canvasJpeg(1080, 1350), ...args }: Args = {}, who: Who = "editor") =>
  f.action<Saved>(who, "media/library:uploadGraphic", { versionId: null, name: "Match day", target: "ig_feed", madeFrom: [], countsFrom: null, ...args, image: Uint8Array.from(bytes).buffer });
const trail = async (f: MediaFixture) => (await f.rows("audit")).map(row => row.action);
async function nothingSaved(f: MediaFixture) {
  expect(await f.files()).toEqual([]);
  expect(await f.rows("mediaAssets")).toEqual([]);
  expect(await f.rows("mediaVariants")).toEqual([]);
}

type Handled = { _handler: (ctx: ActionCtx, args: unknown) => Promise<never> };
/** The real modules, with one mutation of `uploadGraphic` failing before it runs (never arrived) or after (its answer was lost). */
const failing = (when: "before" | "after", mutation: string) => ({
  ...modules,
  "/convex/media/library.ts": async () => {
    const real = await import("./library");
    const uploadGraphic = action({
      args: { versionId: v.any(), name: v.string(), target: v.any(), madeFrom: v.any(), countsFrom: v.any(), image: v.bytes() },
      handler: (ctx, args) => (real.uploadGraphic as unknown as Handled)._handler({
        ...ctx,
        runMutation: (async (ref: FunctionReference<"mutation", "internal">, given: Record<string, unknown>) => {
          const hit = getFunctionName(ref) === `media/library:${mutation}`;
          if (hit && when === "before") throw new Error("connection lost");
          const result: unknown = await ctx.runMutation(ref, given);
          if (hit) throw new Error("connection lost");
          return result;
        }) as ActionCtx["runMutation"],
      }, args),
    });
    return { ...real, uploadGraphic };
  },
});

describe("uploadGraphic", () => {
  it("makes the maker's own ready asset and its one version, with the same file", async () => {
    const f = await mediaFixture(modules);
    const source = await f.asset(f.ids.other);
    const templateId = await f.insert("graphicTemplates", { name: "T", nameKey: "t", aspect: "4:5", archived: false, revision: 1, updatedBy: f.ids.coach, updatedAt: 1 });
    const versionId = await f.insert("graphicTemplateVersions", { templateId, version: 1, layers: [], createdBy: f.ids.coach, createdAt: 1 });
    const saved = await upload(f, { versionId, madeFrom: [source, source], name: " Match\n day " });
    expect(saved).toEqual({ assetId: saved.assetId, variantId: saved.variantId, width: 1080, height: 1350 });
    const [file] = await f.files();
    const asset = (await f.row(saved.assetId))!, variant = (await f.row(saved.variantId))!;
    expect(asset).toMatchObject({ source: "canvas", state: "ready", kind: "image", mimeType: "image/jpeg", name: "Match day", createdBy: f.ids.editor, storageId: file._id, width: 1080, height: 1350, graphicTemplateVersionId: versionId, madeFrom: [source] });
    expect(variant).toMatchObject({ assetId: saved.assetId, target: "ig_feed", origin: "canvas", storageId: file._id, createdBy: f.ids.editor, sha256: asset.sha256 });
    expect(asset.deleteAfter).toBeUndefined(); // the sweeper never looks at it
    expect(await trail(f)).toEqual(["graphicUploaded"]);
  });

  it.each<[string, Args, string]>([
    ["a PNG", { bytes: png(1080, 1350) }, NOT_SAVED],
    ["EXIF", { bytes: canvasJpeg(1080, 1350, jpegSegment(0xe1, ascii("Exif\0\0synthetic"))) }, NOT_SAVED],
    ["the wrong shape for a Post", { bytes: canvasJpeg(1080, 1920) }, "That picture is the wrong shape or size for an Instagram post. Crop it again, then save."],
  ])("stores nothing of %s, and records why", async (_name, args, message) => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(upload(f, args))).toBe(message);
    await nothingSaved(f);
    expect(await trail(f)).toEqual(["graphicRejected"]);
  });

  it.each<[string, (f: MediaFixture) => Promise<Args>, string]>([
    ["no bytes", async () => ({ bytes: new Uint8Array(0) }), NOT_SAVED],
    ["a video target", async () => ({ target: "ig_reel" }), NOT_SAVED],
    ["someone else's phone upload as its source", async f => ({ madeFrom: [await f.asset(f.ids.other, { source: "upload" })] }), NO_PHOTO],
    ...["2027-02-30", "2027-13-40", "2027-1-2", "1999-12-31", "", "today", "2027-01-02T00:00:00Z"].map((countsFrom): [string, () => Promise<Args>, string] => [`the day “${countsFrom}”`, async () => ({ countsFrom }), "That posting date doesn’t work. Choose another date, then try again."]),
    ["31 sources", async f => ({ madeFrom: await Promise.all(Array.from({ length: 31 }, () => f.asset(f.ids.editor))) }), NOT_SAVED],
  ])("refuses %s before it looks at the picture", async (_name, make, message) => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(upload(f, await make(f)))).toBe(message);
    expect(await f.files()).toEqual([]);
    expect(await trail(f)).toEqual([]);
  });

  it("keeps the day its count is for, and shows it wherever the graphic is shown", async () => {
    const f = await mediaFixture(modules);
    const page = { paginationOpts: { numItems: 5, cursor: null } };
    const { assetId, variantId } = await upload(f, { countsFrom: "2028-02-29" });
    const plain = await upload(f);
    const content = { type: "post", caption: "", facebookCaption: null, items: [{ assetId, variantIds: [variantId] }], tags: [], platforms: [], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null };
    const { postId } = await f.mutation<{ postId: Id<"posts"> }>("editor", "media/posts:create", { content });
    const shown = { id: assetId, countsFrom: "2028-02-29" };
    expect(await f.query("editor", "media/library:asset", { assetId })).toMatchObject(shown);
    // Others read a post only once it was sent.
    await f.patch(postId, { status: "pending" });
    expect(await f.query("reviewer", "media/posts:get", { postId })).toMatchObject({ items: [{ asset: shown }] });
    expect(await f.query("editor", "media/library:myAssets", page)).toMatchObject({ page: [{ id: plain.assetId, countsFrom: null }, shown] });
    expect(await f.query("editor", "media/library:asset", { assetId: await f.asset(f.ids.other) })).toMatchObject({ source: "drive", countsFrom: null });
  });

  it("shares one hourly limit with uploadVariant", async () => {
    const f = await mediaFixture(modules);
    const assetId = await f.asset(f.ids.editor);
    const variant = () => f.action("editor", "media/library:uploadVariant", { assetId, target: "ig_feed", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer });
    await f.insert("mediaPictureLimits", { userId: f.ids.editor, picturesPerHour: 2, revision: 1, updatedBy: f.ids.admin, updatedAt: 1 });
    expect(PICTURE_LIMIT_PER_HOUR).toBeGreaterThan(2);
    await variant();
    await upload(f);
    const limit = "You’ve reached your hourly limit for saving pictures. Try again in an hour, or ask a Coach to raise it.";
    expect(await refusalOf(upload(f))).toBe(limit);
    expect(await refusalOf(variant())).toBe(limit);
    await upload(f, {}, "other"); // each person has their own
  });

  it("gives the graphic when it was saved and only the answer was lost: one file, one asset, one version", async () => {
    const f = await mediaFixture(failing("after", "saveGraphic"));
    const saved = await upload(f);
    expect((await f.rows("mediaAssets")).map(row => row._id)).toEqual([saved.assetId]);
    expect((await f.rows("mediaVariants")).map(row => row._id)).toEqual([saved.variantId]);
    expect(await f.files()).toHaveLength(1);
    expect(await trail(f)).toEqual(["graphicUploaded"]);
  });

  it("leaves no file when it was not saved", async () => {
    const f = await mediaFixture(failing("before", "saveGraphic"));
    expect(await refusalOf(upload(f))).toBe(NOT_SAVED);
    await nothingSaved(f);
    expect(await trail(f)).toEqual(["graphicNotSaved"]);
  });
});

describe("asset", () => {
  it.each<[string, Who, Partial<Doc<"mediaAssets">>, boolean]>([
    ["a Drive photo someone else copied", "kid", {}, true],
    ["someone else's phone upload", "editor", { source: "upload" }, false],
    ["someone else's graphic", "editor", { source: "canvas" }, false],
    ["their own phone upload", "other", { source: "upload" }, true],
    ["a Drive photo, to a Reviewer", "reviewer", {}, true],
    // A Reviewer sees other people's pictures in a post they open, not one by one (IMPLEMENTATION.md 3.5).
    ["someone else's phone upload, to a Reviewer", "reviewer", { source: "upload" }, false],
    ["someone else's graphic, to an Admin", "admin", { source: "canvas" }, false],
  ])("shows %s", async (_name, who, extra, shown) => {
    const f = await mediaFixture(modules);
    const storageId = await f.t.run(ctx => ctx.storage.store(new Blob(["original"])));
    const assetId = await f.asset(f.ids.other, { storageId, sha256: "secretsha", driveFileId: "secretdrive", ...extra });
    const view = await f.query(who, "media/library:asset", { assetId });
    if (!shown) { expect(view).toBeNull(); return; }
    expect(view).toMatchObject({ id: assetId, state: "ready", previewUrl: expect.any(String) });
    expect(JSON.stringify(view)).not.toMatch(/secret|storageId|sha256|driveFileId/);
  });
});

describe("videoPreview", () => {
  const NO_VIDEO = "We can’t find that video. Go back to the Media library and choose it again.";
  const video = { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/secret-key" } as const;
  const preview = (f: MediaFixture, assetId: Id<"mediaAssets">, who: Who = "editor") => f.action<{ url: string; expiresAt: number }>(who, "media/library:videoPreview", { assetId });

  it.each<[string, Partial<Doc<"mediaAssets">>, string]>([
    ["someone else's phone upload", { ...video, source: "upload" }, NO_VIDEO],
    ["a photo", {}, NO_VIDEO],
    ["a video still being checked", { ...video, state: "checking" }, "That video isn’t ready to play. If it’s still being added, wait a few minutes, then try again."],
    ["a video that failed", { ...video, state: "failed" }, "That video isn’t ready to play. If it’s still being added, wait a few minutes, then try again."],
  ])("refuses %s", async (_name, extra, message) => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(preview(f, await f.asset(f.ids.other, extra)))).toBe(message);
  });

  it.each<[Who, Partial<Doc<"mediaAssets">>, boolean]>([["reviewer", { source: "upload" }, false], ["admin", { source: "upload" }, false], ["reviewer", {}, true], ["other", { source: "upload" }, true]])("answers %s about %j: %s", async (who, extra, plays) => {
    const f = await mediaFixture(modules);
    const asked = preview(f, await f.asset(f.ids.other, { ...video, ...extra }), who);
    if (plays) expect(await asked).toEqual({ url: expect.any(String), expiresAt: expect.any(Number) });
    else expect(await refusalOf(asked)).toBe(NO_VIDEO);
  });

  it("gives an address for at most 15 minutes and keeps it nowhere", async () => {
    const f = await mediaFixture(modules);
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String)); });
    const assetId = await f.asset(f.ids.other, video);
    const { url, expiresAt } = await preview(f, assetId);
    expect(Number(new URL(url).searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(900);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(900_000);
    const post = await f.mutation<{ postId: string }>("editor", "media/posts:create", { content: { type: "reel", caption: "", facebookCaption: null, items: [{ assetId, variantIds: [] }], tags: [], platforms: [], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null } });
    const page = { paginationOpts: { numItems: 5, cursor: null } };
    const elsewhere = [
      logged, await f.rows("audit"), await f.query("editor", "media/library:asset", { assetId }), await f.query("other", "media/library:myAssets", page), await f.query("editor", "media/posts:get", { postId: post.postId }), await f.query("editor", "media/posts:listMine", page),
      await refusalOf(preview(f, await f.asset(f.ids.other, { ...video, source: "upload" }))), await refusalOf(preview(f, await f.asset(f.ids.other, { ...video, state: "checking" }))),
    ];
    expect(JSON.stringify(elsewhere)).not.toMatch(/secret-key|X-Amz|r2\.cloudflarestorage|r2Key/);
  });

  it("says so when video storage is not set up", async () => {
    vi.stubEnv("MEDIA_R2_BUCKET", "");
    const f = await mediaFixture(modules);
    expect(await refusalOf(preview(f, await f.asset(f.ids.other, video)))).toBe("The video can’t be played right now. Try again in a few minutes. If it keeps happening, contact a Coach.");
  });
});
