/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError, v } from "convex/values";
import { exportPKCS8, generateKeyPair } from "jose";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import schema from "../schema";
import {
  COPY_LIMIT_PER_HOUR, COPY_STALE_MS, DAILY_COPY_BYTES, DAILY_PICTURE_BYTES, libraryError, MAX_COPY_RUNS, PICTURE_LIMIT_PER_HOUR, pictureError, type LibraryErrorCode,
} from "../lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES, IMAGE_SOURCE_MAX_BYTES } from "../lib/mediaSpec";
import { DAY_MS, HOUR_MS, MAX_VIDEO_BYTES, PART_SIZE, uploadMessage } from "../lib/mediaUpload";
import { FAKE_DRIVE, FakeDrive, type FakeDriveRequest } from "../../testDriveFake";
import { FAKE_R2, FAKE_R2_ENV, FakeR2, type LoggedRequest } from "../../testR2Fake";
import { ascii, box, concat, ftyp, good, mdat, moov, u32 } from "../../testVideoBytes";
import { createR2Client } from "../lib/r2";
import { cameraJpeg, canvasJpeg, jpegSegment, png } from "../../testImageBytes";

// Expected behaviour is milestones/M5.md and IMPLEMENTATION.md 6.2, 6.3 and 3.5. Google and R2 are the in-memory fakes; all bytes are synthetic.

// Some video-copy tests really wait about 3 s (retry pauses) and take close to the default 5 s. On a busy computer one can
// overrun, and its leftover copy job then takes the failure planned for the next test. Hence the longer limit.
vi.setConfig({ testTimeout: 30_000 });

// Root-relative: from this folder a relative glob would give its own files keys the test backend cannot resolve.
const modules = import.meta.glob("/convex/**/*.ts");
const { driveId, testFolderId } = FAKE_DRIVE;
const PHOTO = "filePhoto00000001", SECOND = "filePhoto00000002", VIDEO = "fileVideo00000001", OUTSIDE = "fileOutside000001";
const EVENTS = "folderEvents0000001";
/** Three parts: two whole ones and a short last one. */
const BIG_VIDEO = concat(ftyp(), mdat(2 * PART_SIZE + 1000), moov());
const PHOTO_BYTES = cameraJpeg(4000, 3000);

let key = "";
beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  key = await exportPKCS8(pair.privateKey);
});

let drive: FakeDrive;
let r2: FakeR2;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new FakeDrive();
  r2 = new FakeR2();
  drive.addFolder(testFolderId, driveId);
  drive.addFolder(EVENTS, driveId);
  drive.addFile(PHOTO, testFolderId, PHOTO_BYTES, { name: "kickoff.jpg" });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (/\.googleapis\.com\//.test(input) ? drive.fetch(input, init) : r2.fetch(input, init)));
  const env = {
    ...FAKE_R2_ENV, MEDIA_DRIVE_ID: driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: key, MEDIA_DRIVE_TEST_FOLDER_ID: testFolderId,
    MEDIA_DRIVE_SCOPE: "test", MEDIA_DRIVE_TEAM_CLOUD_URL: "", CONVEX_CLOUD_URL: FAKE_R2.cloudUrl,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** Run around the mutations an action calls: a `before` that throws is a call that never arrived, an `after` that throws is a lost answer. */
type Hooks = { before?: (name: string) => unknown; after?: (name: string) => unknown };
type Handled = { _handler: (ctx: ActionCtx, args: unknown) => Promise<never> };
const hooked = (ctx: ActionCtx, hooks: Hooks): ActionCtx => ({
  ...ctx,
  runMutation: (async (ref: FunctionReference<"mutation", "internal">, args: Record<string, unknown>) => {
    await hooks.before?.(getFunctionName(ref));
    const result: unknown = await ctx.runMutation(ref, args);
    await hooks.after?.(getFunctionName(ref));
    return result;
  }) as ActionCtx["runMutation"],
});
/** The real modules, with the two actions under test given the hooked context. */
const withHooks = (hooks: Hooks) => ({
  ...modules,
  "/convex/media/libraryNode.ts": async () => {
    const real = await import("./libraryNode");
    return { copy: internalAction({ args: { assetId: v.id("mediaAssets"), run: v.number() }, handler: (ctx, args) => (real.copy as unknown as Handled)._handler(hooked(ctx, hooks), args) }) };
  },
  "/convex/media/library.ts": async () => {
    const real = await import("./library");
    const uploadVariant = action({ args: { assetId: v.id("mediaAssets"), target: v.literal("ig_feed"), image: v.bytes() }, handler: (ctx, args) => (real.uploadVariant as unknown as Handled)._handler(hooked(ctx, hooks), args) });
    return { ...real, uploadVariant };
  },
});
/** Throws at the named mutation, and counts how often it was reached. */
function failsAt(when: keyof Hooks, mutation: string, first: () => unknown = () => {}) {
  const seen = { count: 0 };
  const hooks: Hooks = { [when]: async (name: string) => { if (name !== `media/library:${mutation}`) return; seen.count++; await first(); throw new Error("connection lost"); } };
  return { hooks, seen };
}

type Who = "editor" | "other" | "none" | "reviewer" | "kid";
async function fixture(hooks?: Hooks) {
  const t = convexTest(schema, hooks ? withHooks(hooks) : modules);
  rateLimiter.register(t);
  const person = async (name: string, role: "coach" | "mentor" | "student") => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${name}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${name}@example.invalid`, name, role, travelLead: false, financialEdit: false, active: true }));
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) };
  };
  const coach = await person("coach", "coach");
  const season = await t.run(ctx => ctx.db.insert("seasons", { name: "2026-27", year: 2026, status: "active", startsAt: 1, permissionVersion: "v1", createdBy: coach.userId }));
  const grant = (userId: Id<"appUsers">, role: "editor" | "reviewer", extra: Partial<Doc<"mediaAccess">> = {}) => t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: coach.userId, updatedAt: Date.now(), ...extra }));
  const editor = await person("editor", "mentor"); await grant(editor.userId, "editor");
  const other = await person("other", "mentor"); await grant(other.userId, "editor");
  const none = await person("none", "mentor");
  const reviewer = await person("reviewer", "mentor"); await grant(reviewer.userId, "reviewer");
  const kid = await person("kid", "student");
  const record = await t.run(ctx => ctx.db.insert("students", { seasonId: season, userId: kid.userId, legalName: "Student kid", preferredName: "kid", email: "kid@example.invalid", subteam: "Programming", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
  await grant(kid.userId, "editor", { studentId: record, seasonId: season, grantedAtAccessRevision: undefined });
  const clients: Record<Who, typeof editor.client> = { editor: editor.client, other: other.client, none: none.client, reviewer: reviewer.client, kid: kid.client };
  return { t, clients, ids: { editor: editor.userId, other: other.userId, reviewer: reviewer.userId, kid: kid.userId } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const errorData = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<{ code: string; message: string } | string>).data;
};
const refusal = (code: LibraryErrorCode) => libraryError(code).data;

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Runs the background copy and the video check it schedules. Small steps, so no time budget fires on its own. */
const finish = (f: Fixture) => f.t.finishAllScheduledFunctions(() => { vi.advanceTimersByTime(10); });
const snapshot = (f: Fixture, driveFileId: string, who: Who = "editor") => f.clients[who].action(api.media.library.snapshot, { driveFileId });
/** Snapshot, then everything it schedules. */
async function copied(f: Fixture, driveFileId: string, who: Who = "editor") {
  const started = await snapshot(f, driveFileId, who);
  await finish(f);
  return (await row(f, started.assetId))!;
}
const row = (f: Fixture, id: Id<"mediaAssets">) => f.t.run(ctx => ctx.db.get(id));
const rows = (f: Fixture) => f.t.run(ctx => ctx.db.query("mediaAssets").take(100));
const audits = (f: Fixture) => f.t.run(ctx => ctx.db.query("audit").take(200));
const actions = async (f: Fixture) => (await audits(f)).map(entry => entry.action);
const files = (f: Fixture) => f.t.run(ctx => ctx.db.system.query("_storage").collect());
const fileBytes = (f: Fixture, id: Id<"_storage">) => f.t.run(async ctx => { const blob = await ctx.storage.get(id); return blob ? sha(new Uint8Array(await blob.arrayBuffer())) : null; });
const addVideo = (bytes: Uint8Array = BIG_VIDEO, id = VIDEO) => drive.addFile(id, testFolderId, bytes, { name: "match.mp4", mimeType: "video/mp4" });

const partPut = (request: LoggedRequest, partNumber?: number) => request.method === "PUT" && (partNumber === undefined ? Boolean(request.query.partNumber) : request.query.partNumber === String(partNumber));
const partPuts = (partNumber?: number) => r2.log.filter(request => partPut(request, partNumber)).length;
const completes = (request: LoggedRequest) => request.method === "POST" && Boolean(request.query.uploadId);
const creates = () => r2.log.filter(request => request.method === "POST" && "uploads" in request.query).length;
const media = (request: FakeDriveRequest) => request.kind === "media";
const busy = () => new Response("busy", { status: 503 });
/** Nothing of a failed video is left in R2 or on its row. */
async function nothingLeft(f: Fixture, id: Id<"mediaAssets">) {
  expect(r2.openUploadCount()).toBe(0);
  expect([...r2.objects.keys()]).toEqual([]);
  const asset = (await row(f, id))!;
  expect(asset.state).toBe("failed");
  expect(asset.r2Key).toBeUndefined();
  expect(asset.r2UploadId).toBeUndefined();
  expect(asset.deleteAfter).toBeUndefined();
}
/** Rewrites the size Drive reports for one file, so the caps can be tested without hundreds of megabytes. */
function reportsSize(id: string, size: number) {
  drive.injectAfter(request => request.kind === "metadata" && request.id === id, async response => Response.json({ ...await response.json() as object, size: String(size) }));
}

describe("a photo copy", () => {
  it.each([
    ["a camera JPEG", PHOTO_BYTES, "image/jpeg", 4000, 3000],
    ["a PNG cut-out", png(800, 600), "image/png", 800, 600],
  ])("stores %s in Convex storage, checked, with the source's own bytes", async (_name, bytes, mimeType, width, height) => {
    const f = await fixture();
    drive.addFile(SECOND, testFolderId, bytes, { name: "team.pic", mimeType });
    const started = await snapshot(f, SECOND);
    expect(started).toEqual({ assetId: started.assetId, state: "snapshotting", reused: false });
    expect((await row(f, started.assetId))!.state).toBe("snapshotting");
    await finish(f);
    const asset = (await row(f, started.assetId))!;
    expect(asset).toMatchObject({ source: "drive", state: "ready", kind: "image", backend: "convex", mimeType, bytes: bytes.length, width, height, sha256: sha(bytes), createdBy: f.ids.editor });
    expect(asset.deleteAfter).toBeUndefined();
    expect(await fileBytes(f, asset.storageId!)).toBe(sha(bytes));
    expect(r2.log).toHaveLength(0);
    const log = await audits(f);
    expect(log.map(entry => entry.action)).toEqual(["snapshot", "snapshotReady"]);
    expect(log[0]).toMatchObject({ actorId: f.ids.editor, entity: "mediaAssets", entityId: asset._id });
    expect(JSON.parse(log[0].afterJson!)).toEqual({ driveFileId: SECOND, mimeType, bytes: bytes.length });
  });

  it("copies from a folder inside the test folder, and as a Student Editor", async () => {
    const f = await fixture();
    drive.addFolder("folderInTest0000001", testFolderId);
    drive.addFile(SECOND, "folderInTest0000001", PHOTO_BYTES);
    expect((await copied(f, SECOND, "kid")).state).toBe("ready");
  });
});

describe("a video copy", () => {
  it("copies part by part into R2, then passes the server check before it is ready", async () => {
    const f = await fixture();
    addVideo();
    const started = await snapshot(f, VIDEO);
    await finish(f);
    const asset = (await row(f, started.assetId))!;
    expect(asset).toMatchObject({ source: "drive", state: "ready", kind: "video", backend: "r2", bytes: BIG_VIDEO.length, sha256: sha(BIG_VIDEO) });
    expect(asset.r2UploadId).toBeUndefined();
    expect(asset.deleteAfter).toBeUndefined();
    expect(asset.storageId).toBeUndefined();
    expect([1, 2, 3].map(number => partPuts(number))).toEqual([1, 1, 1]);
    expect(sha(new Uint8Array(await new Response(r2.objects.get(asset.r2Key!)!.stream()).arrayBuffer()))).toBe(sha(BIG_VIDEO));
    expect(await actions(f)).toEqual(["snapshot", "snapshotReady"]);
    // Every Drive read was a range of at most one part.
    for (const request of drive.requests("media")) {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.range!)!;
      expect(Number(to) - Number(from) + 1).toBeLessThanOrEqual(PART_SIZE);
    }
  });

  it("tries a part again when the connection fails, and still copies it exactly", async () => {
    const f = await fixture();
    addVideo();
    r2.inject(request => partPut(request, 2), busy, 2);
    const asset = await copied(f, VIDEO);
    expect(asset).toMatchObject({ state: "ready", sha256: sha(BIG_VIDEO) });
    expect(partPuts(2)).toBe(3);
  });

  it("stops between parts when a run has used its time, and the next run resumes from what R2 has", async () => {
    const f = await fixture();
    addVideo();
    r2.injectAfter(request => partPut(request, 1), response => { later(7 * 60 * 1000); return response; });
    const started = await snapshot(f, VIDEO);
    await finish(f);
    const runs = (await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").collect())).filter(job => job.name.includes("libraryNode:copy"));
    expect(runs).toHaveLength(2);
    expect(creates()).toBe(1);
    expect([1, 2, 3].map(number => partPuts(number))).toEqual([1, 1, 1]); // part 1 was not sent again
    expect(await row(f, started.assetId)).toMatchObject({ state: "ready", sha256: sha(BIG_VIDEO) });
  });

  it(`gives up after ${MAX_COPY_RUNS} runs and leaves nothing behind`, async () => {
    const f = await fixture();
    addVideo();
    // Every look at the file takes longer than a run may, so no run ever gets to a part.
    drive.inject(request => { if (request.kind === "metadata" && request.id === VIDEO) later(7 * 60 * 1000); return false; }, busy);
    const started = await snapshot(f, VIDEO);
    await finish(f);
    const runs = (await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").collect())).filter(job => job.name.includes("libraryNode:copy"));
    expect(runs).toHaveLength(MAX_COPY_RUNS);
    expect(partPuts()).toBe(0);
    expect((await row(f, started.assetId))!.errorCode).toBe("network");
    await nothingLeft(f, started.assetId);
    expect(await actions(f)).toEqual(["snapshot", "snapshotRejected"]);
  });

  it.each<[string, () => void, string]>([
    ["R2 keeps failing on a part", () => r2.inject(request => partPut(request, 2), busy, 3), "network"],
    ["R2 refuses a part", () => r2.inject(request => partPut(request, 2), () => new Response("no", { status: 403 })), "storage"],
    ["completing the upload fails", () => r2.inject(completes, busy), "network"],
    ["R2 finishes the object but the answer is lost", () => r2.injectAfter(completes, busy), "network"],
    ["R2 lists a part it does not have", () => r2.injectAfter(request => request.method === "GET" && Boolean(request.query.uploadId), () => new Response("<ListPartsResult><IsTruncated>false</IsTruncated></ListPartsResult>")), "size_mismatch"],
    ["the file is edited in Drive during the copy", () => r2.injectAfter(request => partPut(request, 1), response => { drive.update(VIDEO, { content: concat(BIG_VIDEO, mdat()) }); return response; }), "size_mismatch"],
    ["the file is moved out of the test folder during the copy", () => r2.injectAfter(request => partPut(request, 3), response => { drive.update(VIDEO, { parents: [EVENTS] }); return response; }), "size_mismatch"],
    ["Drive hands over different bytes of the same size", () => drive.injectAfter(request => media(request) && request.range!.startsWith(`bytes=${PART_SIZE}-`), async response => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      bytes[100] ^= 1;
      return new Response(bytes, { status: 206, headers: response.headers });
    }), "size_mismatch"],
  ])("fails when %s: no object, no open upload, a failed row", async (_name, break_, code) => {
    const f = await fixture();
    addVideo();
    break_();
    const started = await snapshot(f, VIDEO);
    await finish(f);
    expect((await row(f, started.assetId))!.errorCode).toBe(code);
    await nothingLeft(f, started.assetId);
    expect(await actions(f)).toEqual(["snapshot", "snapshotRejected"]);
  });

  it.each<[string, Uint8Array]>([
    ["a location atom", concat(ftyp(), mdat(), moov(box("udta", box("©xyz", u32(0), ascii("+43.0-089.4/")))))],
    ["a GoPro GPS track", good(box("trak", box("mdia", box("minf", box("stbl", box("stsd", u32(0), u32(1), box("gpmd", new Uint8Array(8))))))))],
  ])("copies a video with %s like any other", async (_name, bytes) => {
    const f = await fixture();
    addVideo(bytes);
    const asset = await copied(f, VIDEO);
    expect(asset).toMatchObject({ state: "ready", sha256: sha(bytes), bytes: bytes.length, durationMs: 5000 });
    expect(asset.errorCode).toBeUndefined();
    expect(r2.objects.has(asset.r2Key!)).toBe(true);
    expect(await actions(f)).toEqual(["snapshot", "snapshotReady"]);
  });

  it.each<[string, Uint8Array, string]>([
    ["is not a video at all", ascii("this is only text, not a video file at all"), "bad_header"],
  ])("fails a video that %s and deletes the object", async (_name, bytes, code) => {
    const f = await fixture();
    addVideo(bytes);
    const asset = await copied(f, VIDEO);
    expect(asset.errorCode).toBe(code);
    await nothingLeft(f, asset._id);
    const page = await f.clients.editor.query(api.media.library.myAssets, { paginationOpts: { numItems: 5, cursor: null } });
    expect(page.page[0].message).toBe(libraryError(code as LibraryErrorCode).data.message);
  });

  it("is refused with `storage` while R2 is not set up, before any row is made", async () => {
    const f = await fixture();
    addVideo(good());
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", "");
    expect(await errorData(snapshot(f, VIDEO))).toEqual(refusal("storage"));
    expect(await rows(f)).toEqual([]);
    expect((await copied(f, PHOTO)).state).toBe("ready"); // a photo needs no R2
  });

  it("leaves a row the sweeper then cleans when R2 confirms nothing", async () => {
    const f = await fixture();
    addVideo();
    r2.inject(request => partPut(request, 2) || request.method === "DELETE", busy, 4);
    const started = await snapshot(f, VIDEO);
    await finish(f);
    const failed = (await row(f, started.assetId))!;
    expect(failed).toMatchObject({ state: "failed", errorCode: "network", deleteAfter: expect.any(Number) });
    expect(failed.r2Key).toBeDefined();
    expect(failed.r2UploadId).toBeDefined();
    expect(r2.openUploadCount()).toBe(1);
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    await nothingLeft(f, started.assetId);
  });
});

describe("what may be copied", () => {
  it.each<[string, () => string]>([
    ["a file outside the test folder", () => drive.addFile(OUTSIDE, EVENTS, PHOTO_BYTES).id],
    ["a file at the top of the drive", () => drive.addFile(OUTSIDE, driveId, PHOTO_BYTES).id],
    ["a file in another drive", () => drive.addFile(OUTSIDE, testFolderId, PHOTO_BYTES, { driveId: "0AnotherSharedDrive_PVA" }).id],
    ["a file in the trash", () => drive.addFile(OUTSIDE, testFolderId, PHOTO_BYTES, { trashed: true }).id],
    ["a file the account cannot read", () => drive.addFile(OUTSIDE, testFolderId, PHOTO_BYTES, { readable: false }).id],
    ["an id that is not a Drive id", () => "../about?alt=media"],
    ["the test folder itself", () => testFolderId],
  ])("refuses %s as not in the library", async (_name, file) => {
    const f = await fixture();
    expect(await errorData(snapshot(f, file()))).toEqual(refusal("not_in_library"));
    expect(await rows(f)).toEqual([]);
    expect(drive.requests("media")).toEqual([]);
  });

  it("in team scope copies the team's files and never the test folder's", async () => {
    const f = await fixture();
    vi.stubEnv("MEDIA_DRIVE_SCOPE", "team");
    vi.stubEnv("MEDIA_DRIVE_TEAM_CLOUD_URL", FAKE_R2.cloudUrl);
    drive.addFile(OUTSIDE, EVENTS, PHOTO_BYTES);
    expect(await errorData(snapshot(f, PHOTO))).toEqual(refusal("not_in_library"));
    expect((await copied(f, OUTSIDE)).state).toBe("ready");
  });

  it.each<[string, Record<string, string>]>([
    ["the key is unset", { MEDIA_DRIVE_SA_KEY: "" }],
    ["team scope has no team cloud URL", { MEDIA_DRIVE_SCOPE: "team" }],
    ["team scope names another deployment", { MEDIA_DRIVE_SCOPE: "team", MEDIA_DRIVE_TEAM_CLOUD_URL: "https://other.convex.cloud" }],
  ])("is off, and asks Google nothing, when %s", async (_name, change) => {
    const f = await fixture();
    for (const [name, value] of Object.entries(change)) vi.stubEnv(name, value);
    expect(await errorData(snapshot(f, PHOTO))).toEqual(refusal("drive_off"));
    expect(drive.log).toEqual([]);
    expect(await rows(f)).toEqual([]);
  });

  it.each([["image/gif"], ["image/heic"], ["image/svg+xml"], ["video/webm"], ["application/pdf"], ["toString"]])("refuses the type %s", async mimeType => {
    const f = await fixture();
    drive.update(PHOTO, { mimeType });
    expect(await errorData(snapshot(f, PHOTO))).toEqual(refusal("type_not_allowed"));
    expect(await rows(f)).toEqual([]);
  });

  it("refuses a Google document, which has no bytes to copy", async () => {
    const f = await fixture();
    drive.addFile(OUTSIDE, testFolderId, undefined, { mimeType: "application/vnd.google-apps.document" });
    expect(await errorData(snapshot(f, OUTSIDE))).toEqual(refusal("type_not_allowed"));
  });

  it.each<[string, string, number, LibraryErrorCode | null]>([
    ["a photo at the cap", "image/jpeg", IMAGE_SOURCE_MAX_BYTES, null],
    ["a photo one byte over", "image/jpeg", IMAGE_SOURCE_MAX_BYTES + 1, "too_large"],
    ["a video at the cap", "video/quicktime", MAX_VIDEO_BYTES, null],
    ["a video one byte over", "video/mp4", MAX_VIDEO_BYTES + 1, "too_large"],
    ["an empty file", "image/jpeg", 0, "bad_header"],
  ])("sizes: %s", async (_name, mimeType, size, code) => {
    const f = await fixture();
    drive.update(PHOTO, { mimeType });
    reportsSize(PHOTO, size);
    if (code) {
      expect(await errorData(snapshot(f, PHOTO))).toEqual(refusal(code));
      expect(await rows(f)).toEqual([]);
    } else {
      expect(await snapshot(f, PHOTO)).toMatchObject({ state: "snapshotting" });
    }
  });
});

describe("a photo copy that fails", () => {
  it.each<[string, () => void, string]>([
    ["the bytes are not the type Drive says", () => drive.update(PHOTO, { mimeType: "image/png" }), "bad_header"],
    ["Drive hands over different bytes of the same size", () => drive.injectAfter(media, async response => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      bytes[bytes.length - 3] ^= 1;
      return new Response(bytes, { status: 206, headers: response.headers });
    }), "size_mismatch"],
    ["Drive cannot be read", () => drive.inject(media, busy, 3), "network"],
    ["the file is edited while it is read", () => drive.injectAfter(media, response => { drive.update(PHOTO, { content: cameraJpeg(100, 100) }); return response; }), "size_mismatch"],
    ["the file is trashed while it is read", () => drive.injectAfter(media, response => { drive.update(PHOTO, { trashed: true }); return response; }), "size_mismatch"],
  ])("stores nothing when %s", async (_name, break_, code) => {
    const f = await fixture();
    break_();
    const asset = await copied(f, PHOTO);
    expect(asset).toMatchObject({ state: "failed", errorCode: code });
    expect(asset.storageId).toBeUndefined();
    expect(await files(f)).toEqual([]);
    expect(await actions(f)).toEqual(["snapshot", "snapshotRejected"]);
  });

  it("deletes the stored file when recording it fails", async () => {
    const f = await fixture();
    const started = await snapshot(f, PHOTO);
    // Every read succeeds; the row is gone by the time the finished copy would be recorded.
    drive.injectAfter(request => request.kind === "metadata" && request.id === PHOTO && drive.requests("media").length > 0, async response => {
      await f.t.run(ctx => ctx.db.patch(started.assetId, { state: "failed", errorCode: "unknown" }));
      return response;
    });
    await finish(f);
    expect(await files(f)).toEqual([]);
    expect(await row(f, started.assetId)).toMatchObject({ state: "failed" });
  });

  it.each<[string, Partial<{ parents: string[]; trashed: boolean; content: Uint8Array }>]>([
    ["moved out of the test folder", { parents: [EVENTS] }],
    ["trashed", { trashed: true }],
    ["changed", { content: cameraJpeg(10, 10) }],
  ])("copies nothing when the file was %s between the click and the copy", async (_name, change) => {
    const f = await fixture();
    const started = await snapshot(f, PHOTO);
    drive.update(PHOTO, change);
    await finish(f);
    expect(await row(f, started.assetId)).toMatchObject({ state: "failed", errorCode: "size_mismatch" });
    expect(drive.requests("media")).toEqual([]);
    expect(await files(f)).toEqual([]);
  });
});

describe("reuse", () => {
  it("gives every Editor the one ready copy of the same version, and records each use", async () => {
    const f = await fixture();
    const first = await copied(f, PHOTO);
    const reads = drive.requests("media").length;
    expect(await snapshot(f, PHOTO, "other")).toEqual({ assetId: first._id, state: "ready", reused: true });
    await finish(f);
    expect(drive.requests("media")).toHaveLength(reads);
    expect(await rows(f)).toHaveLength(1);
    const reused = (await audits(f)).find(entry => entry.action === "snapshotReused")!;
    expect(reused).toMatchObject({ actorId: f.ids.other, entityId: first._id });
    expect(JSON.parse(reused.afterJson!)).toEqual({ driveFileId: PHOTO, mimeType: "image/jpeg", bytes: PHOTO_BYTES.length });
  });

  it("copies again once the file changed in Drive", async () => {
    const f = await fixture();
    const first = await copied(f, PHOTO);
    drive.update(PHOTO, { content: cameraJpeg(640, 480) });
    const second = await copied(f, PHOTO);
    expect(second._id).not.toBe(first._id);
    expect(second).toMatchObject({ state: "ready", width: 640 });
  });

  it("makes one copy for a double click", async () => {
    const f = await fixture();
    const [a, b] = await Promise.all([snapshot(f, PHOTO), snapshot(f, PHOTO)]);
    expect(a.assetId).toBe(b.assetId);
    expect([a.reused, b.reused].sort()).toEqual([false, true]);
    await finish(f);
    expect(await rows(f)).toHaveLength(1);
    expect(await files(f)).toHaveLength(1);
    expect(await actions(f)).toEqual(["snapshot", "snapshotReused", "snapshotReady"]);
  });

  it("does not hand one person another person's running copy, or anyone a failed one", async () => {
    const f = await fixture();
    const mine = await snapshot(f, PHOTO);
    const theirs = await snapshot(f, PHOTO, "other");
    expect(theirs.assetId).not.toBe(mine.assetId);
    await f.t.run(async ctx => { for (const id of [mine.assetId, theirs.assetId]) await ctx.db.patch(id, { state: "failed", errorCode: "network" }); });
    expect(await snapshot(f, PHOTO)).toMatchObject({ reused: false });
  });

  it("returns a video that is still being checked to its owner", async () => {
    const f = await fixture();
    const first = await snapshot(f, PHOTO);
    await f.t.run(ctx => ctx.db.patch(first.assetId, { state: "checking" }));
    expect(await snapshot(f, PHOTO)).toEqual({ assetId: first.assetId, state: "checking", reused: true });
  });
});

describe("limits", () => {
  it(`allows ${COPY_LIMIT_PER_HOUR} copies an hour per person, and refuses the next before Drive is asked`, async () => {
    const f = await fixture();
    for (let i = 0; i < COPY_LIMIT_PER_HOUR; i++) await snapshot(f, PHOTO);
    const asked = drive.log.length;
    expect(await errorData(snapshot(f, PHOTO))).toEqual(refusal("too_many_copies"));
    expect(drive.log).toHaveLength(asked);
    await snapshot(f, PHOTO, "other");
    later(HOUR_MS + 1000);
    await snapshot(f, PHOTO);
  });

  it("stops new copies at the daily size limit per person, but still hands out ready ones", async () => {
    const f = await fixture();
    const ready = await copied(f, PHOTO, "other");
    const fitting = Math.floor(DAILY_COPY_BYTES / MAX_VIDEO_BYTES);
    const big = (i: number) => {
      const id = `fileBigVideo0000${i}`;
      addVideo(good(), id);
      reportsSize(id, MAX_VIDEO_BYTES);
      return id;
    };
    for (let i = 0; i < fitting; i++) await snapshot(f, big(i));
    expect(await errorData(snapshot(f, big(fitting)))).toEqual(refusal("daily_copy_limit"));
    expect(await rows(f)).toHaveLength(fitting + 1);
    expect(await snapshot(f, PHOTO)).toEqual({ assetId: ready._id, state: "ready", reused: true });
    await snapshot(f, big(fitting + 1), "other");
  });

  /** What `uploadVariant` asks first, without moving the bytes. */
  const gate = (f: Fixture, assetId: Id<"mediaAssets">, bytes: number, who: Who = "editor") => f.clients[who].mutation(internal.media.library.variantGate, { assetId, target: "ig_feed", bytes });

  it(`takes ${PICTURE_LIMIT_PER_HOUR} pictures an hour per person`, async () => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    for (let i = 0; i < PICTURE_LIMIT_PER_HOUR; i++) await gate(f, assetId, 1000);
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1350)))).toEqual(refusal("too_many_pictures"));
    expect(await files(f)).toEqual([]);
    expect(await variants(f)).toEqual([]);
    await variant(f, await asset(f, f.ids.other), canvasJpeg(1080, 1350), "other");
    later(HOUR_MS + 1000);
    await variant(f, assetId, canvasJpeg(1080, 1350));
  });

  it("takes 250 MB of pictures a day per person, and a refused one is not charged", async () => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    const fitting = Math.floor(DAILY_PICTURE_BYTES / CANVAS_JPEG_MAX_BYTES);
    for (let i = 0; i < fitting; i++) await gate(f, assetId, CANVAS_JPEG_MAX_BYTES);
    // More refusals than the hourly count allows: had they been charged there, the last call below would be refused.
    for (let i = 0; i < PICTURE_LIMIT_PER_HOUR; i++) expect(await errorData(gate(f, assetId, CANVAS_JPEG_MAX_BYTES))).toEqual(refusal("daily_picture_limit"));
    await gate(f, assetId, DAILY_PICTURE_BYTES - fitting * CANVAS_JPEG_MAX_BYTES); // exactly to the limit
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1350)))).toEqual(refusal("daily_picture_limit"));
    expect(await files(f)).toEqual([]);
    await gate(f, await asset(f, f.ids.other), CANVAS_JPEG_MAX_BYTES, "other");
    later(DAY_MS + 1000);
    await variant(f, assetId, canvasJpeg(1080, 1350));
  });
});

describe("the sweeper and Drive copies", () => {
  const stale = () => later(COPY_STALE_MS + 1000);

  it("fails a stale photo copy even while R2 is not set up, and leaves one still inside its time", async () => {
    const f = await fixture();
    const old = await snapshot(f, PHOTO);
    stale();
    const fresh = await snapshot(f, PHOTO, "other");
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", "");
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await row(f, old.assetId)).toMatchObject({ state: "failed", errorCode: "unknown" });
    expect((await row(f, old.assetId))!.deleteAfter).toBeUndefined();
    expect((await row(f, fresh.assetId))!.state).toBe("snapshotting");
    expect(await actions(f)).toEqual(["snapshot", "snapshot", "snapshotRejected"]);
    expect(r2.log).toEqual([]);
  });

  it("aborts a stale video copy's upload, keeping the ids and waiting while R2 refuses", async () => {
    const f = await fixture();
    addVideo();
    const started = await snapshot(f, VIDEO);
    // A run that was killed after one part: the upload is open and recorded, and nothing else happened.
    const uploadId = await r2Client().createMultipartUpload("v/killed", "video/mp4");
    await f.t.run(ctx => ctx.db.patch(started.assetId, { r2Key: "v/killed", r2UploadId: uploadId }));
    stale();
    const deletes = () => r2.log.filter(request => request.method === "DELETE").length;
    r2.inject(request => request.method === "DELETE", busy, 1);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await row(f, started.assetId)).toMatchObject({ state: "failed", r2Key: "v/killed", r2UploadId: uploadId, sweepFailures: 1 });
    const asked = deletes();
    await f.t.action(internal.media.uploads.sweep, {}); // backed off: not asked again at once
    expect(deletes()).toBe(asked);
    later(31 * 60 * 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    await nothingLeft(f, started.assetId);
  });

  it.each([["photo", PHOTO], ["video", VIDEO]])("never lets a %s copy it has failed become ready", async (kind, file) => {
    const f = await fixture();
    addVideo();
    const started = await snapshot(f, file);
    let reached = () => {};
    let release = () => {};
    const atRead = new Promise<void>(resolve => { reached = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    // The copy waits at its first read of the file (for the video, its second part) while the sweeper gives up on it.
    drive.injectAfter(request => media(request) && request.range!.startsWith(kind === "video" ? `bytes=${PART_SIZE}-` : "bytes=0-"), async response => { reached(); await released; return response; });
    const running = f.t.action(internal.media.libraryNode.copy, { assetId: started.assetId, run: 1 });
    await atRead;
    await f.t.run(ctx => ctx.db.patch(started.assetId, { deleteAfter: Date.now() - 1 }));
    await f.t.action(internal.media.uploads.sweep, {});
    release();
    await running;
    expect(await row(f, started.assetId)).toMatchObject({ state: "failed", errorCode: "unknown" });
    expect(await files(f)).toEqual([]);
    await nothingLeft(f, started.assetId);
    expect((await actions(f)).filter(action => action === "snapshotRejected")).toHaveLength(1);
  });

  it("deletes the object when the row is failed just before the finished video is recorded", async () => {
    const f = await fixture();
    addVideo(good());
    const started = await snapshot(f, VIDEO);
    let release = () => {};
    let reached = () => {};
    const atComplete = new Promise<void>(resolve => { reached = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    r2.injectAfter(completes, async response => { reached(); await released; return response; });
    const running = f.t.action(internal.media.libraryNode.copy, { assetId: started.assetId, run: 1 });
    await atComplete;
    await f.t.run(ctx => ctx.db.patch(started.assetId, { state: "failed", errorCode: "unknown" }));
    release();
    await running;
    await nothingLeft(f, started.assetId);
  });
});

describe("a copy whose bookkeeping fails", () => {
  it("keeps the object of a video that was recorded when only the answer was lost", async () => {
    const lost = failsAt("after", "finishVideoCopy");
    const f = await fixture(lost.hooks);
    addVideo();
    const asset = await copied(f, VIDEO);
    expect(lost.seen.count).toBe(1);
    expect(asset).toMatchObject({ state: "ready", sha256: sha(BIG_VIDEO) });
    expect(r2.objects.has(asset.r2Key!)).toBe(true);
    expect(await actions(f)).toEqual(["snapshot", "snapshotReady"]);
  });

  it("keeps the file of a photo that was recorded when only the answer was lost", async () => {
    const lost = failsAt("after", "finishImageCopy");
    const f = await fixture(lost.hooks);
    const asset = await copied(f, PHOTO);
    expect(lost.seen.count).toBe(1);
    expect(asset).toMatchObject({ state: "ready" });
    expect(await fileBytes(f, asset.storageId!)).toBe(sha(PHOTO_BYTES));
    expect(await actions(f)).toEqual(["snapshot", "snapshotReady"]);
  });

  it("removes the upload when it was recorded and the answer was lost", async () => {
    const lost = failsAt("after", "recordCopyUpload");
    const f = await fixture(lost.hooks);
    addVideo();
    const asset = await copied(f, VIDEO);
    expect(lost.seen.count).toBe(1);
    expect(asset.errorCode).toBe("unknown");
    await nothingLeft(f, asset._id);
  });

  it("keeps the ids on the row when the upload was never recorded and R2 will not abort it, so the sweeper does", async () => {
    const lost = failsAt("before", "recordCopyUpload");
    const f = await fixture(lost.hooks);
    addVideo();
    r2.inject(request => request.method === "DELETE", busy, 1);
    const asset = await copied(f, VIDEO);
    expect(lost.seen.count).toBe(1);
    expect(asset).toMatchObject({ state: "failed", errorCode: "unknown", r2Key: expect.any(String), r2UploadId: expect.any(String), deleteAfter: expect.any(Number) });
    expect(r2.openUploadCount()).toBe(1);
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    await nothingLeft(f, asset._id);
  });

  it("aborts its own upload and keeps the row's when the row already holds another one", async () => {
    let started: Id<"mediaAssets"> | null = null;
    let otherUpload = "";
    const hooks: Hooks = { before: async name => {
      if (name !== "media/library:recordCopyUpload") return;
      otherUpload = await r2Client().createMultipartUpload("v/other", "video/mp4");
      await f.t.run(ctx => ctx.db.patch(started!, { r2Key: "v/other", r2UploadId: otherUpload }));
    } };
    const f = await fixture(hooks);
    addVideo();
    started = (await snapshot(f, VIDEO)).assetId;
    await finish(f);
    expect(await row(f, started)).toMatchObject({ state: "failed", r2Key: "v/other", r2UploadId: otherUpload, deleteAfter: expect.any(Number) });
    expect(r2.openUploadCount()).toBe(1); // only the other one
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    await nothingLeft(f, started);
  });

  const MINE = { r2Key: "v/mine", r2UploadId: "upload-mine" };
  it.each<[string, AssetExtra, boolean]>([
    ["is being checked with this object", { state: "checking", r2Key: "v/mine" }, false],
    ["is ready with this object", { state: "ready", r2Key: "v/mine" }, false],
    ["is ready with another object", { state: "ready", r2Key: "v/good" }, true],
    ["is being copied", { state: "snapshotting" }, true],
    ["was failed already", { state: "failed", errorCode: "unknown" }, true],
  ])("says whether the upload may be deleted when the row %s", async (_name, extra, mayDelete) => {
    const f = await fixture();
    const id = await asset(f, f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2", ...extra });
    const before = (await row(f, id))!;
    expect(await f.t.mutation(internal.media.library.failCopy, { assetId: id, code: "network", upload: MINE })).toBe(mayDelete);
    const after = (await row(f, id))!;
    if (extra.state === "checking" || extra.state === "ready") expect(after).toEqual(before);
    else expect(after).toMatchObject({ state: "failed", ...MINE, deleteAfter: expect.any(Number) });
    // Only a failed row that still holds that very key forgets it.
    await f.t.mutation(internal.media.library.clearCopyUpload, { assetId: id, r2Key: "v/not-it" });
    expect(await row(f, id)).toEqual(after);
    await f.t.mutation(internal.media.library.clearCopyUpload, { assetId: id, r2Key: after.r2Key! });
    expect((await row(f, id))!.r2Key).toBe(after.state === "failed" ? undefined : after.r2Key);
  });

  it("lets the upload be deleted when the row is gone", async () => {
    const f = await fixture();
    const id = await asset(f, f.ids.editor);
    await f.t.run(ctx => ctx.db.delete(id));
    expect(await f.t.mutation(internal.media.library.failCopy, { assetId: id, code: "network", upload: MINE })).toBe(true);
  });
});

/** An R2 client as the server makes it, for setting up what a killed run leaves behind. */
function r2Client() {
  return createR2Client({ accountId: FAKE_R2.accountId, bucket: FAKE_R2.bucket, accessKeyId: FAKE_R2.accessKeyId, secretAccessKey: FAKE_R2.secretAccessKey });
}

// ---------- uploadVariant ----------

type AssetExtra = Partial<Doc<"mediaAssets">>;
const asset = (f: Fixture, createdBy: Id<"appUsers">, extra: AssetExtra = {}) => f.t.run(ctx => ctx.db.insert("mediaAssets", {
  source: "drive", name: "photo.jpg", mimeType: "image/jpeg", kind: "image", bytes: 10, backend: "convex", state: "ready", createdBy, createdAt: Date.now(), ...extra,
}));
/** A file already in storage: another feature's, or another row's. */
const stored = (f: Fixture, bytes: Uint8Array) => f.t.run(ctx => ctx.storage.store(new Blob([Uint8Array.from(bytes)], { type: "image/jpeg" })));
const variant = (f: Fixture, assetId: Id<"mediaAssets">, bytes: Uint8Array, who: Who = "editor", target: Doc<"mediaVariants">["target"] = "ig_feed") =>
  f.clients[who].action(api.media.library.uploadVariant, { assetId, target, image: Uint8Array.from(bytes).buffer });
const variants = (f: Fixture) => f.t.run(ctx => ctx.db.query("mediaVariants").take(20));
const fileIds = async (f: Fixture) => (await files(f)).map(entry => entry._id);
/** A canvas JPEG of exactly `length` bytes: the scan data is padded. */
const paddedJpeg = (length: number) => {
  const small = canvasJpeg(1080, 1350);
  return concat(small.subarray(0, small.length - 2), new Uint8Array(length - small.length).fill(1), small.subarray(small.length - 2));
};

describe("uploadVariant", () => {
  it("stores a checked picture and records the server's own size and checksum", async () => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    const bytes = canvasJpeg(1080, 1350);
    const result = await variant(f, assetId, bytes);
    expect(result).toEqual({ variantId: result.variantId, width: 1080, height: 1350, issues: [] });
    const [storageId] = await fileIds(f);
    expect(await fileIds(f)).toHaveLength(1);
    expect(await variants(f)).toEqual([expect.objectContaining({ _id: result.variantId, assetId, target: "ig_feed", origin: "canvas", storageId, mimeType: "image/jpeg", width: 1080, height: 1350, bytes: bytes.length, sha256: sha(bytes), issues: [], createdBy: f.ids.editor })]);
    expect(await fileBytes(f, storageId)).toBe(sha(bytes));
    expect(await f.t.run(async ctx => (await ctx.storage.get(storageId))!.type)).toBe("image/jpeg");
    expect(await actions(f)).toEqual(["variantUploaded"]);
  });

  it.each<[Doc<"mediaVariants">["target"], number, number, string[]]>([
    ["ig_feed", 320, 400, []], ["ig_feed", 1440, 1800, []], ["ig_feed", 1440, 754, []],
    ["ig_story", 1080, 1920, []], ["ig_story", 1080, 1080, ["not_9_16"]], ["fb_story", 1000, 1920, ["not_9_16"]], ["fb_story", 1090, 1920, []], ["fb_photo", 3000, 200, []],
  ])("accepts %s at %i by %i", async (target, width, height, issues) => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    expect((await variant(f, assetId, canvasJpeg(width, height), "editor", target)).issues).toEqual(issues);
  });

  const app = (marker: number, text: string) => canvasJpeg(1080, 1350, jpegSegment(marker, ascii(text)));
  it.each<[string, () => Uint8Array, LibraryErrorCode]>([
    ["a PNG", () => png(1080, 1350), "bad_header"],
    ["EXIF", () => app(0xe1, "Exif\0\0synthetic"), "metadata_found"],
    ["GPS in XMP", () => app(0xe1, "http://ns.adobe.com/xap/1.0/\0<exif:GPSLatitude>43,0N</exif:GPSLatitude>"), "metadata_found"],
    ["a comment", () => app(0xfe, "taken at home"), "metadata_found"],
    ["IPTC", () => app(0xed, "Photoshop 3.0\0"), "metadata_found"],
    ["text in a colour profile segment", () => app(0xe2, "ICC_PROFILE\0\u0001\u0001taken at home"), "metadata_found"],
    ["something that is not a JPEG", () => ascii("not a picture at all"), "bad_header"],
    ["a feed picture 319 wide", () => canvasJpeg(319, 319), "bad_dimensions"],
    ["a feed picture 1441 wide", () => canvasJpeg(1441, 1441), "bad_dimensions"],
    ["a feed picture too tall", () => canvasJpeg(1080, 1351), "bad_dimensions"],
    ["a feed picture too wide", () => canvasJpeg(1440, 753), "bad_dimensions"],
  ])("refuses %s, stores nothing and records why", async (_name, make, code) => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    await stored(f, ascii("another feature's file"));
    const before = await fileIds(f);
    const bytes = make();
    expect(await errorData(variant(f, assetId, bytes))).toEqual(pictureError(code).data);
    expect(await fileIds(f)).toEqual(before);
    expect(await variants(f)).toEqual([]);
    const log = await audits(f);
    expect(log.map(entry => entry.action)).toEqual(["variantRejected"]);
    expect(log[0]).toMatchObject({ actorId: f.ids.editor, entityId: assetId });
    expect(JSON.parse(log[0].afterJson!)).toEqual({ code, target: "ig_feed", bytes: bytes.length });
  });

  it.each<[string, number, LibraryErrorCode]>([
    ["no bytes", 0, "bad_header"],
    ["one byte over 8 MB", CANVAS_JPEG_MAX_BYTES + 1, "too_large"],
  ])("refuses %s before looking at it", async (_name, length, code) => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    expect(await errorData(variant(f, assetId, new Uint8Array(length)))).toEqual(pictureError(code).data);
    expect(await files(f)).toEqual([]);
    expect(await audits(f)).toEqual([]);
  });

  it("accepts a picture of exactly 8,000,000 bytes", async () => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    const bytes = paddedJpeg(CANVAS_JPEG_MAX_BYTES);
    expect(bytes.length).toBe(8_000_000);
    await variant(f, assetId, bytes);
    expect((await variants(f))[0]).toMatchObject({ bytes: 8_000_000, sha256: sha(bytes) });
  });

  it.each<["ig_reel" | "fb_reel"]>([["ig_reel"], ["fb_reel"]])("refuses the video target %s", async target => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1920), "editor", target))).toEqual(refusal("bad_target"));
    expect(await files(f)).toEqual([]);
  });

  it.each<[string, (f: Fixture) => Id<"appUsers">, AssetExtra, Who, boolean]>([
    ["another Editor's phone upload", f => f.ids.other, { source: "upload" }, "editor", false],
    ["another Editor's phone upload, as a Student Editor", f => f.ids.other, { source: "upload" }, "kid", false],
    ["another Editor's phone upload, as a Reviewer", f => f.ids.other, { source: "upload" }, "reviewer", true],
    ["their own phone upload", f => f.ids.editor, { source: "upload" }, "editor", true],
    ["a team Drive photo someone else copied, as a Student Editor", f => f.ids.other, {}, "kid", true],
    ["a photo still being copied", f => f.ids.editor, { state: "snapshotting" }, "editor", false],
    ["a video", f => f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2" }, "editor", false],
  ])("decides who may use %s", async (_name, owner, extra, who, allowed) => {
    const f = await fixture();
    const assetId = await asset(f, owner(f), extra);
    const saved = variant(f, assetId, canvasJpeg(1080, 1350), who);
    if (allowed) await saved;
    else expect(await errorData(saved)).toEqual(refusal("asset_not_found"));
    expect(await variants(f)).toHaveLength(allowed ? 1 : 0);
    expect(await files(f)).toHaveLength(allowed ? 1 : 0);
  });

  it("answers a missing asset the same way", async () => {
    const f = await fixture();
    const assetId = await asset(f, f.ids.editor);
    await f.t.run(ctx => ctx.db.delete(assetId));
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1350)))).toEqual(refusal("asset_not_found"));
  });

  it("keeps the file when the version was written and only the answer was lost", async () => {
    const lost = failsAt("after", "saveVariant");
    const f = await fixture(lost.hooks);
    const assetId = await asset(f, f.ids.editor);
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1350)))).toEqual(pictureError("unknown").data);
    expect(lost.seen.count).toBe(1);
    const [saved] = await variants(f);
    expect(await fileIds(f)).toEqual([saved.storageId]);
    expect(await actions(f)).toEqual(["variantUploaded"]);
  });

  it.each<[string, (f: Fixture, assetId: Id<"mediaAssets">) => Promise<unknown>, unknown]>([
    ["the caller's role is taken away", (f) => f.t.run(async ctx => { for (const grant of await ctx.db.query("mediaAccess").take(20)) if (grant.userId === f.ids.editor) await ctx.db.delete(grant._id); }), "You do not have access to this. Ask a Coach."],
    ["the asset is gone", (f, assetId) => f.t.run(ctx => ctx.db.delete(assetId)), refusal("asset_not_found")],
  ])("removes only the file it just stored when %s before the version is written", async (_name, change, data) => {
    // The hook runs during the call below, after both are set.
    const f: Fixture = await fixture({ before: async name => { if (name === "media/library:saveVariant") await change(f, assetId); } });
    const assetId: Id<"mediaAssets"> = await asset(f, f.ids.editor);
    const bytes = canvasJpeg(1080, 1350);
    await stored(f, bytes); // the same bytes, but not this call's file
    const before = await fileIds(f);
    expect(await errorData(variant(f, assetId, bytes))).toEqual(data);
    expect(await fileIds(f)).toEqual(before);
    expect(await variants(f)).toEqual([]);
    const log = await audits(f);
    expect(log.map(entry => entry.action)).toEqual(["variantNotSaved"]);
    expect(log[0]).toMatchObject({ actorId: f.ids.editor, entityId: assetId });
    expect(JSON.parse(log[0].afterJson!)).toEqual({ target: "ig_feed", bytes: bytes.length });
  });

  it("answers an unexpected failure with the picture message and leaves no file", async () => {
    const lost = failsAt("before", "saveVariant");
    const f = await fixture(lost.hooks);
    const assetId = await asset(f, f.ids.editor);
    expect(await errorData(variant(f, assetId, canvasJpeg(1080, 1350)))).toEqual(pictureError("unknown").data);
    expect(await files(f)).toEqual([]);
    expect(await actions(f)).toEqual(["variantNotSaved"]);
  });
});

describe("myAssets", () => {
  it("lists only the caller's own, newest first, with no server-only field", async () => {
    const f = await fixture();
    const storageId = await stored(f, canvasJpeg(1080, 1350));
    await asset(f, f.ids.editor, { createdAt: 1, source: "upload", storageId, width: 1080, height: 1350, sha256: "s".repeat(64), driveFileId: PHOTO, driveMd5: "m".repeat(32) });
    await asset(f, f.ids.editor, { createdAt: 2, source: "upload", kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/secret-key", r2UploadId: "secret-upload", state: "failed", errorCode: "location_found", durationMs: 5000 });
    await asset(f, f.ids.editor, { createdAt: 3, state: "failed", errorCode: "location_found", kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/other-key" });
    await asset(f, f.ids.other, { createdAt: 4 });
    const page = await f.clients.editor.query(api.media.library.myAssets, { paginationOpts: { numItems: 10, cursor: null } });
    expect(page.page.map(item => item.createdAt)).toEqual([3, 2, 1]);
    expect(Object.keys(page.page[2]).sort()).toEqual(["bytes", "countsFrom", "createdAt", "durationMs", "height", "id", "kind", "message", "mimeType", "name", "phoneUpload", "previewUrl", "source", "state", "width"]);
    expect(page.page.map(item => item.message)).toEqual([libraryError("location_found").data.message, uploadMessage("location_found"), null]);
    expect(page.page[2].previewUrl).toEqual(expect.any(String));
    expect(page.page.slice(0, 2).map(item => item.previewUrl)).toEqual([null, null]);
    expect(JSON.stringify(page)).not.toMatch(/secret|other-key|sssss|mmmmm|filePhoto/);
  });

  it("gives a ready team Drive photo a preview address, to its owner only", async () => {
    const f = await fixture();
    expect((await copied(f, PHOTO)).storageId).toBeDefined();
    const list = (who: Who) => f.clients[who].query(api.media.library.myAssets, { paginationOpts: { numItems: 10, cursor: null } });
    expect((await list("editor")).page).toEqual([expect.objectContaining({ source: "drive", state: "ready", previewUrl: expect.any(String) })]);
    expect((await list("other")).page).toEqual([]);
  });

  it.each(["snapshotting", "failed"] as const)("gives a %s team Drive photo no preview address, even with a stored file", async state => {
    const f = await fixture();
    await asset(f, f.ids.editor, { source: "drive", state, storageId: await stored(f, PHOTO_BYTES) });
    const page = await f.clients.editor.query(api.media.library.myAssets, { paginationOpts: { numItems: 10, cursor: null } });
    expect(page.page).toEqual([expect.objectContaining({ source: "drive", state, previewUrl: null })]);
  });
});

describe("what a refusal says", () => {
  const PICTURE = "That picture couldn’t be saved. Reload the page and try again. If it keeps happening, contact a Coach.";
  it.each<[LibraryErrorCode, string]>([
    ["drive_off", "Files can’t be added from the Team Library right now. Ask a Coach."],
    ["not_in_library", "That file can’t be used from the Team Library. Choose another one, or ask a Coach."],
    ["too_many_copies", "You’ve tried to add a lot of files this hour. Wait a little while, then try again."],
    ["too_many_pictures", "You’ve reached your hourly limit for saving pictures. Try again in an hour, or ask a Coach to raise it."],
    ["daily_copy_limit", "You’ve reached your daily limit for adding files from the Team Library. Try again in 24 hours."],
    ["daily_picture_limit", "You’ve reached your daily limit for saving pictures. Try again in 24 hours, or ask a Coach to raise it."],
    ["bad_target", PICTURE],
    ["too_large", "That file is too big (photos up to 25 MB, videos up to 300 MB). Choose a smaller one, or ask a Coach."],
    ["location_found", "This video wasn’t added. Choose it again."],
    ["metadata_found", PICTURE],
    ["size_mismatch", "The file may have changed or moved in Drive while it was being added. Choose it again."],
    ["storage", "The file couldn’t be added right now. Try again in a few minutes. If it keeps happening, contact a Coach."],
    ["network", "The file couldn’t be added because a connection failed. Choose it again in a few minutes."],
  ])("for %s", (code, message) => {
    expect(libraryError(code).data).toEqual({ code, message });
  });

  it.each<[LibraryErrorCode]>([["type_not_allowed"], ["too_large"], ["bad_header"], ["metadata_found"], ["bad_target"], ["unknown"]])("about a picture, for %s", code => {
    expect(pictureError(code).data).toEqual({ code, message: PICTURE });
  });
});

describe("nothing secret leaves the server", () => {
  it("in a return value, an error, an audit row or the console", async () => {
    const f = await fixture();
    const seen: unknown[] = [];
    const logged = (["log", "info", "warn", "error", "debug"] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { seen.push(args.map(String)); }));
    const call = async (promise: Promise<unknown>) => seen.push(await promise.catch((error: unknown) => (error instanceof ConvexError ? { data: error.data, message: error.message } : { thrown: String(error) })));
    addVideo();
    await call(snapshot(f, PHOTO));
    await call(snapshot(f, VIDEO));
    await finish(f);
    // And a copy that fails on R2, with everything R2 says ignored.
    addVideo(concat(BIG_VIDEO, mdat()), SECOND);
    r2.inject(request => partPut(request, 1), () => new Response("<Error><Code>AccessDenied</Code><Message>https://leak.invalid/?X-Amz-Signature=abc</Message></Error>", { status: 403 }));
    await call(snapshot(f, SECOND));
    await finish(f);
    await call(snapshot(f, "fileNotThere00001"));
    await call(f.clients.editor.query(api.media.library.myAssets, { paginationOpts: { numItems: 10, cursor: null } }));
    const keys = r2.log.map(request => request.key);
    const uploadIds = r2.log.map(request => request.query.uploadId).filter(Boolean);
    expect(keys.length).toBeGreaterThan(0);
    expect(uploadIds.length).toBeGreaterThan(0);
    const secrets = [...keys, ...uploadIds, key.split("\n")[1], FAKE_DRIVE.token, FAKE_R2.secretAccessKey, "googleapis", "r2.cloudflarestorage", "X-Amz-Signature", "leak.invalid"];
    const audit = await audits(f);
    const outside = JSON.stringify(seen);
    for (const secret of secrets) {
      expect(outside).not.toContain(secret);
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
    // The Drive file id is kept in the audit row and nowhere else.
    expect(JSON.stringify(audit)).toContain(PHOTO);
    for (const id of [PHOTO, VIDEO, SECOND]) expect(outside).not.toContain(id);
    expect(seen.length).toBeGreaterThanOrEqual(5);
    for (const spy of logged) spy.mockRestore();
  });
});
