/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, makeFunctionReference, type FunctionReference } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { action, type ActionCtx } from "./_generated/server";
import { DAILY_PICTURE_BYTES, PHONE_PHOTO_LIMITS, phonePhotoFits, PICTURE_LIMIT_PER_HOUR } from "./lib/mediaLibrary";
import { FAKE_R2, FAKE_R2_ENV, FakeR2 } from "../testR2Fake";
import { canvasJpeg, jpegSegment, png } from "../testImageBytes";
import { ascii, concat } from "../testVideoBytes";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../testMediaFixture";
import { START_LIMIT_PER_HOUR } from "./lib/mediaUpload";

// `library.uploadPhoto`, the phone-upload setting in both ways in (`uploads.start` too), and `phoneUpload` on an asset (M6a; IMPLEMENTATION.md 3.5,
// 6.3 rule 2, 6.6). All bytes are synthetic and the clock stands still. A phone video with location data is in convex/mediaUploads.test.ts.
const modules = import.meta.glob("/convex/**/*.ts");
let r2: FakeR2;
beforeEach(() => {
  vi.useFakeTimers();
  r2 = new FakeR2();
  vi.stubGlobal("fetch", r2.fetch);
  for (const [name, value] of Object.entries({ ...FAKE_R2_ENV, CONVEX_CLOUD_URL: FAKE_R2.cloudUrl })) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const NOT_ADDED = "This photo couldn’t be added. Try again. If it keeps happening, contact a Coach.";
/** For bytes that would be refused again, where the tile offers only Remove. */
const REFUSED = "This photo couldn’t be added. Remove it, then add it again. If it keeps happening, contact a Coach.";
const WRONG_SIZE = "This photo is too small, or too long and narrow, to use in a post. Remove it, then add another one.";
const OFF = "Phone uploads aren’t turned on for you. Ask a Coach.";
const NO_ACCESS = "You do not have access to this. Ask a Coach.";
const HOURLY = "You’ve reached your hourly limit for saving pictures. Try again in an hour, or ask a Coach to raise it.";
const DAILY = "You’ve reached your daily limit for saving pictures. Try again in 24 hours, or ask a Coach to raise it.";

type Photo = { assetId: Id<"mediaAssets">; width: number; height: number };
type Setting = Doc<"mediaSettings">["phoneUpload"];
const args = (bytes: Uint8Array = canvasJpeg(3000, 4000), extra: { name?: string; uploadedVia?: "picker" | "share_target" } = {}) => ({ name: "IMG_0001.jpg", uploadedVia: "picker", ...extra, image: Uint8Array.from(bytes).buffer });
const upload = (f: MediaFixture, who: Who = "editor", ...given: Parameters<typeof args>) => f.action<Photo>(who, "media/library:uploadPhoto", args(...given));
const startVideo = (f: MediaFixture, who: Who) => f.action(who, "media/uploads:start", { name: "clip.mp4", mimeType: "video/mp4", bytes: 1000, uploadedVia: "picker" });
const codeOf = (promise: Promise<unknown>) => promise.then(() => null, (error: { data: { code: string } }) => error.data.code);
const trail = async (f: MediaFixture) => (await f.rows("audit")).map(row => row.action);
/** A valid canvas JPEG of exactly this many bytes: the picture data is padded. */
const jpegOfSize = (size: number) => { const base = canvasJpeg(3000, 4000); return concat(base.slice(0, -2), new Uint8Array(size - base.length), base.slice(-2)); };
async function nothingSaved(f: MediaFixture) {
  expect(await f.files()).toEqual([]);
  expect(await f.rows("mediaAssets")).toEqual([]);
}
const setRule = async (f: MediaFixture, phoneUpload: Setting) => {
  const [row] = await f.rows("mediaSettings");
  if (row) await f.patch(row._id, { phoneUpload });
  else await f.insert("mediaSettings", { key: "team", flags: { fbMultiPhoto: false, fbStories: false, fbMentionLinks: false }, publishingPaused: false, metaAppLive: false, phoneUpload, updatedBy: f.ids.coach, updatedAt: 1 });
};
const setGrant = async (f: MediaFixture, who: Who, role: Doc<"mediaAccess">["role"]) => {
  const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids[who]);
  await f.patch(grant!._id, { role });
};

type Handled = { _handler: (ctx: ActionCtx, args: unknown) => Promise<never> };
/** The real modules, with a step put in just before or just after `savePhoto` runs. A step that throws is a lost request, or a lost answer. */
const aroundSave = (when: "before" | "after", step: (saving: Record<string, unknown>) => Promise<void>) => ({
  ...modules,
  "/convex/media/library.ts": async () => {
    const real = await import("./media/library");
    const uploadPhoto = action({
      args: { name: v.string(), uploadedVia: v.any(), image: v.bytes() },
      handler: (ctx, given) => (real.uploadPhoto as unknown as Handled)._handler({
        ...ctx,
        runMutation: (async (ref: FunctionReference<"mutation", "internal">, values: Record<string, unknown>) => {
          const hit = getFunctionName(ref) === "media/library:savePhoto";
          if (hit && when === "before") await step(values);
          const result: unknown = await ctx.runMutation(ref, values);
          if (hit && when === "after") await step(values);
          return result;
        }) as ActionCtx["runMutation"],
      }, given),
    });
    return { ...real, uploadPhoto };
  },
});
const lost = () => Promise.reject(new Error("connection lost"));

describe("uploadPhoto", () => {
  it.each(["picker", "share_target"] as const)("makes the caller's own ready photo from %s, whole, and hands back no server-only field", async uploadedVia => {
    const f = await mediaFixture(modules);
    const bytes = canvasJpeg(3000, 4000);
    const saved = await upload(f, "editor", bytes, { name: "DCIM/Camera/ Match\n day.jpg", uploadedVia });
    expect(saved).toEqual({ assetId: saved.assetId, width: 3000, height: 4000 });
    const [file] = await f.files();
    const row = (await f.row(saved.assetId))!;
    expect(row).toMatchObject({ source: "upload", uploadedVia, kind: "image", mimeType: "image/jpeg", backend: "convex", state: "ready", name: "Match day.jpg", bytes: bytes.length, width: 3000, height: 4000, storageId: file._id, createdBy: f.ids.editor });
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.deleteAfter).toBeUndefined(); // the sweeper never looks at it
    expect(await f.rows("mediaVariants")).toEqual([]);
    const [entry] = await f.rows("audit");
    expect(entry).toMatchObject({ action: "photoUploaded", actorId: f.ids.editor, entity: "mediaAssets", entityId: saved.assetId });
    expect(JSON.parse(entry.afterJson!)).toEqual({ uploadedVia, bytes: bytes.length, sha256: row.sha256 });
  });

  it("calls a photo without a usable name “Photo”", async () => {
    const f = await mediaFixture(modules);
    const { assetId } = await upload(f, "editor", undefined, { name: " \n " });
    expect((await f.row(assetId))!.name).toBe("Photo");
  });

  it("cuts a very long name before passing it on, and saves the same 120 characters as ever", async () => {
    const passedOn: unknown[] = [];
    const f = await mediaFixture(aroundSave("before", saving => { passedOn.push(saving.name); return Promise.resolve(); }));
    const long = "abcdefghij".repeat(10_000);
    const { assetId } = await upload(f, "editor", undefined, { name: long });
    expect((await f.row(assetId))!.name).toBe(long.slice(0, 120));
    expect(passedOn).toEqual([long.slice(0, 1000)]);
    // A plain slice, which costs nothing for a huge name: 1,000 code units are 500 of these, not 1,000.
    await upload(f, "editor", undefined, { name: `${"😀".repeat(600)}/a.jpg` });
    expect(passedOn[1]).toBe("😀".repeat(500));
  });

  const app = (marker: number, text: string) => canvasJpeg(3000, 4000, jpegSegment(marker, ascii(text)));
  it.each<[string, Uint8Array, string, string]>([
    ["APP1 (Exif, where a phone puts its location)", app(0xe1, "Exif\0\0synthetic"), "metadata_found", NOT_ADDED],
    ["APP13 (Photoshop, IPTC)", app(0xed, "Photoshop 3.0\0"), "metadata_found", NOT_ADDED],
    ["a comment", app(0xfe, "synthetic"), "metadata_found", NOT_ADDED],
    ["something after the end", concat(canvasJpeg(3000, 4000), ascii("extra")), "metadata_found", NOT_ADDED],
    ["a PNG", png(3000, 4000), "bad_header", REFUSED],
    ["a broken header", canvasJpeg(3000, 4000).slice(1), "bad_header", REFUSED],
    ["a photo cut short", canvasJpeg(3000, 4000).slice(0, -2), "bad_header", REFUSED],
    ["a side of 4097", canvasJpeg(3000, 4097), "bad_dimensions", WRONG_SIZE],
    ["a width of 4097", canvasJpeg(4097, 3000), "bad_dimensions", WRONG_SIZE],
    ["a short side of 319", canvasJpeg(4000, 319), "bad_dimensions", WRONG_SIZE],
    ["a width of 319", canvasJpeg(319, 4000), "bad_dimensions", WRONG_SIZE],
  ])("stores nothing of %s, and records why", async (_name, bytes, code, message) => {
    const f = await mediaFixture(modules);
    const error: unknown = await upload(f, "editor", bytes).catch((thrown: unknown) => thrown);
    expect((error as { data: unknown }).data).toEqual({ code, message });
    await nothingSaved(f);
    const [entry, ...more] = await f.rows("audit");
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ action: "photoRejected", actorId: f.ids.editor, entity: "appUsers", entityId: f.ids.editor });
    expect(JSON.parse(entry.afterJson!)).toEqual({ code, bytes: bytes.length });
  });

  it("takes 8,000,000 bytes and refuses one more, or none, before it looks at them", async () => {
    expect(PHONE_PHOTO_LIMITS.maxBytes).toBe(8_000_000);
    const f = await mediaFixture(modules);
    for (const [bytes, code] of [[jpegOfSize(8_000_001), "too_large"], [new Uint8Array(0), "bad_header"]] as const) expect(await codeOf(upload(f, "editor", bytes))).toBe(code);
    await nothingSaved(f);
    expect(await trail(f)).toEqual([]); // refused at the gate: a photo that was looked at would be recorded
    await upload(f, "editor", jpegOfSize(8_000_000));
    expect(await f.rows("mediaAssets")).toMatchObject([{ bytes: 8_000_000 }]);
  });

  it.each([[320, 320, true], [4096, 4096, true], [4096, 320, true], [320, 4096, true], [319, 320, false], [320, 319, false], [4097, 320, false], [320, 4097, false]])("finds that %i by %i fits: %s", (width, height, fits) => {
    expect(phonePhotoFits({ width, height })).toBe(fits);
  });

  it("refuses someone signed out and someone with no Media role, and stores nothing", async () => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(upload(f, "none"))).toBe(NO_ACCESS);
    expect(await refusalOf(f.t.action(makeFunctionReference<"action">("media/library:uploadPhoto"), args()))).toBe("You are not signed in. Sign in to continue.");
    await nothingSaved(f);
    expect(await trail(f)).toEqual([]);
  });
});

describe("the per-person limits", () => {
  const charge = (f: MediaFixture, bytes: number) => f.mutation("editor", "media/library:photoGate", { bytes });

  it("take the 120th picture of an hour and refuse the 121st; the next person has their own", async () => {
    expect(PICTURE_LIMIT_PER_HOUR).toBe(120);
    const f = await mediaFixture(modules);
    for (let i = 0; i < 119; i++) await charge(f, 1);
    await upload(f);
    expect(await refusalOf(upload(f))).toBe(HOURLY);
    expect(await f.rows("mediaAssets")).toHaveLength(1);
    await upload(f, "other");
  });

  it("take the picture that fills the day's 250 MB exactly and refuse the next", async () => {
    expect(DAILY_PICTURE_BYTES).toBe(250_000_000);
    const f = await mediaFixture(modules);
    const photo = canvasJpeg(3000, 4000);
    for (let i = 0; i < 31; i++) await charge(f, 8_000_000);
    await charge(f, 2_000_000 - photo.length);
    await upload(f, "editor", photo);
    expect(await refusalOf(upload(f, "editor", photo))).toBe(DAILY);
    expect(await f.rows("mediaAssets")).toHaveLength(1);
  });

  it("follow a person's own numbers, and are shared with the pictures a post is made of", async () => {
    const f = await mediaFixture(modules);
    await f.insert("mediaPictureLimits", { userId: f.ids.editor, picturesPerHour: 2, revision: 1, updatedBy: f.ids.admin, updatedAt: 1 });
    const { assetId } = await upload(f);
    const variant = () => f.action("editor", "media/library:uploadVariant", { assetId, target: "ig_feed", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer });
    await variant(); // the same photo in a post is the second picture
    expect(await refusalOf(upload(f))).toBe(HOURLY);
    expect(await refusalOf(variant())).toBe(HOURLY);
  });

  it("let only one of two photos sent at once have the last place", async () => {
    const f = await mediaFixture(modules);
    await f.insert("mediaPictureLimits", { userId: f.ids.editor, picturesPerHour: 1, revision: 1, updatedBy: f.ids.admin, updatedAt: 1 });
    const answers = await Promise.all([upload(f), upload(f)].map(sent => sent.then(() => "added", (error: { data: { message: string } }) => error.data.message)));
    expect(answers.sort()).toEqual([HOURLY, "added"].sort());
    expect(await f.files()).toHaveLength(1);
    expect(await f.rows("mediaAssets")).toHaveLength(1);
  });
});

describe("who may add from a phone (Q24, A-L3)", () => {
  // The Media role of each, and whether "editors", "reviewers" and "adults" allow them.
  const people: Array<[string, Who, "editor" | "reviewer" | null, Record<Setting, boolean>]> = [
    ["a Student Editor", "kid", "editor", { editors: true, reviewers: false, adults: false }],
    ["a Student Reviewer", "kid", "reviewer", { editors: true, reviewers: true, adults: false }],
    ["a Mentor Editor", "editor", "editor", { editors: true, reviewers: false, adults: true }],
    ["a Mentor Reviewer", "reviewer", "reviewer", { editors: true, reviewers: true, adults: true }],
    ["a Coach", "coach", null, { editors: true, reviewers: true, adults: true }],
    ["a Parent Editor with staff access", "parent", "editor", { editors: true, reviewers: false, adults: true }],
    ["a Parent Reviewer with staff access", "parent", "reviewer", { editors: true, reviewers: true, adults: true }],
  ];
  const cases = people.flatMap(([name, who, role, rules]) => (["editors", "reviewers", "adults"] as const).map(setting => ({ name, who, role, setting, may: rules[setting] })));
  it.each(cases)("$setting: $name may: $may, for a photo and for a video", async ({ who, role, setting, may }) => {
    const f = await mediaFixture(modules);
    if (role) await setGrant(f, who, role);
    await setRule(f, setting);
    expect(await f.query(who, "media/uploads:allowed")).toEqual({ allowed: may });
    if (may) {
      await upload(f, who);
      await startVideo(f, who);
      return;
    }
    for (const refused of [upload(f, who), startVideo(f, who)]) await expect(refused).rejects.toMatchObject({ data: { code: "phone_upload_off", message: OFF } });
    await nothingSaved(f);
    expect(r2.log).toEqual([]);
  });

  it("is Editors and up while nothing is set", async () => {
    const f = await mediaFixture(modules);
    expect(await f.query("kid", "media/uploads:allowed")).toEqual({ allowed: true });
    await upload(f, "kid");
    await startVideo(f, "kid");
  });

  it("does not count a refused photo", async () => {
    const f = await mediaFixture(modules);
    await f.insert("mediaPictureLimits", { userId: f.ids.kid, picturesPerHour: 1, revision: 1, updatedBy: f.ids.admin, updatedAt: 1 });
    await setRule(f, "adults");
    expect(await refusalOf(upload(f, "kid"))).toBe(OFF);
    await setRule(f, "editors");
    await upload(f, "kid");
  });

  const changes: Array<[string, (f: MediaFixture) => Promise<void>, string]> = [
    ["the role is removed", f => setGrant(f, "kid", "none"), NO_ACCESS],
    ["the rule changes", f => setRule(f, "adults"), OFF],
  ];
  it.each(changes)("keeps no photo when %s between the check and the save", async (_name, change, message) => {
    let step = () => Promise.resolve();
    const f = await mediaFixture(aroundSave("before", () => step()));
    step = () => change(f);
    expect(await refusalOf(upload(f, "kid"))).toBe(message);
    await nothingSaved(f);
    expect(await trail(f)).toEqual(["photoNotSaved"]);
  });

  it.each(changes)("opens no video upload when %s between the check and the save", async (_name, change, message) => {
    const f = await mediaFixture(modules);
    let changed = false;
    // R2 is asked between the two.
    vi.stubGlobal("fetch", async (...request: Parameters<FakeR2["fetch"]>) => {
      if (!changed) { changed = true; await change(f); }
      return r2.fetch(...request);
    });
    expect(await refusalOf(startVideo(f, "kid"))).toBe(message);
    expect(changed).toBe(true);
    expect(await f.rows("uploadSessions")).toEqual([]);
    expect(await f.rows("mediaAssets")).toEqual([]);
    expect(r2.openUploadCount()).toBe(0);
  });
});

describe("an answer that is lost", () => {
  it("gives the photo when it was saved after all: one file, one asset", async () => {
    const f = await mediaFixture(aroundSave("after", lost));
    const saved = await upload(f);
    expect(saved).toMatchObject({ width: 3000, height: 4000 });
    expect((await f.rows("mediaAssets")).map(row => row._id)).toEqual([saved.assetId]);
    expect(await f.files()).toHaveLength(1);
    expect(await trail(f)).toEqual(["photoUploaded"]);
  });

  it("leaves no file when it was not saved, and says so in plain words", async () => {
    const f = await mediaFixture(aroundSave("before", lost));
    await expect(upload(f)).rejects.toMatchObject({ data: { code: "unknown", message: NOT_ADDED } });
    await nothingSaved(f);
    expect(await trail(f)).toEqual(["photoNotSaved"]);
  });

  it("keeps the one charge of a save that failed, and no file", async () => {
    const f = await mediaFixture(aroundSave("before", lost));
    await f.insert("mediaPictureLimits", { userId: f.ids.editor, picturesPerHour: 2, revision: 1, updatedBy: f.ids.admin, updatedAt: 1 });
    expect(await codeOf(upload(f))).toBe("unknown");
    await nothingSaved(f);
    const charge = () => f.mutation("editor", "media/library:photoGate", { bytes: 1 });
    await charge(); // the second of the two
    expect(await refusalOf(charge())).toBe(HOURLY);
  });
});

describe("the uploader's kind", () => {
  const shown = (f: MediaFixture, who: Who, assetId: Id<"mediaAssets">) => f.query<{ phoneUpload: unknown }>(who, "media/library:asset", { assetId });
  it.each<[Who, string]>([["kid", "student"], ["editor", "mentor"], ["coach", "coach"], ["parent", "parent"]])("of a photo and a video from %s is %s", async (who, uploaderKind) => {
    const f = await mediaFixture(modules);
    const { assetId } = await upload(f, who);
    const { assetId: video } = await startVideo(f, who) as { assetId: Id<"mediaAssets"> };
    for (const id of [assetId, video]) expect((await shown(f, who, id)).phoneUpload).toEqual({ uploaderKind });
  });

  it.each(["drive", "canvas"] as const)("is not given for a file from %s", async source => {
    const f = await mediaFixture(modules);
    expect((await shown(f, "editor", await f.asset(f.ids.editor, { source }))).phoneUpload).toBeNull();
  });

  // The only view another role can be chosen for is a Parent's with staff access: that session is a Mentor to `viewer()`.
  it("stays Parent for one who works as a Mentor in their session, to themself and to the Coach who reviews", async () => {
    const f = await mediaFixture(modules);
    const account = (await f.row(f.ids.parent))!;
    const sessionId = await f.insert("authSessions", { userId: account.authUserId!, expirationTime: Date.now() + 86_400_000 });
    await f.insert("operatingRoles", { sessionId, userId: account._id, role: "mentor", accessRevision: 0 });
    const asMentor = f.t.withIdentity({ subject: `${account.authUserId}|${sessionId}` });
    const { assetId } = await asMentor.action(makeFunctionReference<"action">("media/library:uploadPhoto"), args()) as Photo;
    expect(await asMentor.query(makeFunctionReference<"query">("media/library:asset"), { assetId })).toMatchObject({ phoneUpload: { uploaderKind: "parent" } });
    const { variantId } = await f.action<{ variantId: Id<"mediaVariants"> }>("parent", "media/library:uploadVariant", { assetId, target: "ig_feed", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer });
    const draft = await f.mutation<{ postId: Id<"posts">; revision: number }>("parent", "media/posts:create", { content: { ...post, items: [{ assetId, variantIds: [variantId] }] } });
    await f.mutation("parent", "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
    // Reviewers and Admins read the copy that was sent. The post as it stands is its author's alone.
    for (const reader of ["coach", "reviewer", "admin"] as const) {
      expect(await f.query(reader, "media/review:get", { postId: draft.postId, now: Date.now() })).toMatchObject({ items: [{ file: { source: "upload", uploaderRole: "parent" } }] });
      expect(await f.query(reader, "media/posts:get", { postId: draft.postId })).toBeNull();
    }
  });
});

const post = { type: "post", caption: "Go Venom", facebookCaption: null, tags: [], platforms: ["instagram"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null };

describe("after a post is sent", () => {
  it("leaves the photo, its file and what was sent as they were, whatever is added later", async () => {
    const f = await mediaFixture(modules);
    const { assetId } = await upload(f);
    const version = () => f.action<{ variantId: Id<"mediaVariants"> }>("editor", "media/library:uploadVariant", { assetId, target: "ig_feed", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer });
    const { variantId } = await version();
    const draft = await f.mutation<{ postId: Id<"posts">; revision: number }>("editor", "media/posts:create", { content: { ...post, items: [{ assetId, variantIds: [variantId] }] } });
    await f.mutation("editor", "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
    const state = async () => ({ asset: await f.row(assetId), variant: await f.row(variantId), post: await f.row(draft.postId), sent: await f.rows("postReviews") });
    const before = await state();
    expect(before.sent).toMatchObject([{ decision: "submitted", snapshot: { items: [{ assetId, variantIds: [variantId] }] } }]);
    const again = await upload(f, "editor", canvasJpeg(4000, 3000)); // the same name
    await version();
    expect(again.assetId).not.toBe(assetId);
    expect(await state()).toEqual(before);
    const kept = (await f.files()).map(file => file._id);
    expect(kept).toEqual(expect.arrayContaining([before.asset!.storageId, before.variant!.storageId]));
  });
});

describe("a call that names the person it is for", () => {
  const photoFor = (f: MediaFixture, who: Who, as: Id<"appUsers">) => f.action<Photo>(who, "media/library:uploadPhoto", { ...args(), as });
  const videoFor = (f: MediaFixture, who: Who, as: Id<"appUsers">) => f.action(who, "media/uploads:start", { name: "clip.mp4", mimeType: "video/mp4", bytes: 1000, uploadedVia: "picker", as });

  it("refuses a photo made for someone else, and stores and charges nothing", async () => {
    const f = await mediaFixture(modules);
    for (let i = 0; i < PICTURE_LIMIT_PER_HOUR; i++) expect(await codeOf(photoFor(f, "reviewer", f.ids.editor))).toBe("unknown");
    await nothingSaved(f);
    expect(await trail(f)).not.toContain("photoUploaded");
    await upload(f, "reviewer"); // none of those counted
  });

  it("refuses a video made for someone else, and opens nothing", async () => {
    const f = await mediaFixture(modules);
    for (let i = 0; i < START_LIMIT_PER_HOUR; i++) expect(await codeOf(videoFor(f, "reviewer", f.ids.editor))).toBe("unknown");
    expect(r2.log).toEqual([]);
    expect(await f.rows("uploadSessions")).toEqual([]);
    expect(await f.rows("mediaAssets")).toEqual([]);
    await startVideo(f, "reviewer"); // none of those counted
  });

  it("takes the caller's own id, and no id", async () => {
    const f = await mediaFixture(modules);
    await photoFor(f, "reviewer", f.ids.reviewer);
    await upload(f, "reviewer");
    await videoFor(f, "reviewer", f.ids.reviewer);
    await startVideo(f, "reviewer");
    expect(await f.rows("uploadSessions")).toHaveLength(2);
  });

  it("grants nothing: naming someone who may upload does not help someone who may not", async () => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(photoFor(f, "none", f.ids.editor))).toBe(NO_ACCESS);
    expect(await refusalOf(videoFor(f, "none", f.ids.editor))).toBe(NO_ACCESS);
  });
});
