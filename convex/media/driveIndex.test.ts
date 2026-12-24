/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { v } from "convex/values";
import { exportPKCS8, generateKeyPair } from "jose";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import schema from "../schema";
import {
  INDEX_LEASE_MS, LOOK_BATCH, LOOKS_AT_ONCE, MAX_FOLDER_PAGES, MAX_FOLDER_TRIES, MAX_INDEX_FOLDERS, MAX_INDEX_RUNS, MAX_LOOK_FAILURES, MAX_PREVIEW_TRIES, MAX_UNMET_LOOKS,
  PREVIEW_RETRIES_PER_RUN, PURGE_AFTER_MS, SIGN_IN_GRACE_MS, walkWaitMs,
} from "../lib/mediaLibrary";
import { driveError, FAKE_DRIVE, FakeDrive, type FakeDriveItem, type FakeDriveRequest } from "../../testDriveFake";
import { canvasJpeg, jpegSegment } from "../../testImageBytes";
import { ascii } from "../../testVideoBytes";

// Expected behaviour is milestones/M5a.md and IMPLEMENTATION.md 6.5. Google is the in-memory fake, which answers as the real Drive did for the dev
// account (S8): the changes feed is a hint, and a listing is one folder at a time. All bytes are synthetic, and the clock is the test's.

vi.setConfig({ testTimeout: 20_000 });
const modules = import.meta.glob("/convex/**/*.ts");
const { driveId, testFolderId: TOP } = FAKE_DRIVE;
const PHOTO = "filePhoto00000001", ROBOT = "fileRobot00000001", VIDEO = "fileVideo00000001", PNG = "filePicture000001", DOC = "fileNotes00000001";
const EVENTS = "folderEvents0000001", DAY = "folderDayOne0000001", OUT = "folderOutside00001", OUTSIDE = "fileOutside000001", SHARED = "fileShared0000001";
const ALL = [PHOTO, ROBOT, VIDEO, PNG];
const MINUTE = 60_000, DAY_MS = 24 * 60 * MINUTE;
const bytes = (text: string) => ascii(text);
/** What Google might send: a picture with data in it that must not be kept. */
const PREVIEW = canvasJpeg(400, 300, jpegSegment(0xe1, ascii("Exif\0\0SECRET-PLACE")), jpegSegment(0xfe, ascii("SECRET-NOTE")));

let key = "";
beforeAll(async () => { key = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey); });

let drive: FakeDrive;
/** Milliseconds the clock moves at each turn while a sync runs. Tests that wait out the pauses between tries take bigger steps. */
let step = 50;
beforeEach(() => {
  step = 50;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
  drive = new FakeDrive();
  drive.addFolder(TOP, driveId, { name: "Test media" });
  drive.addFolder(EVENTS, TOP, { name: "Events" });
  drive.addFolder(DAY, EVENTS, { name: "Day 1" });
  drive.addFolder(OUT, driveId, { name: "Private" });
  drive.addFile(PHOTO, TOP, bytes("photo"), { name: "kickoff.jpg", width: 4000, height: 3000, modifiedTime: "2026-12-20T10:00:00.000Z" });
  drive.addFile(ROBOT, EVENTS, bytes("robot"), { name: "RobotReveal.jpg" });
  drive.addFile(VIDEO, DAY, bytes("video"), { name: "match.mp4", mimeType: "video/mp4", width: 1920, height: 1080, durationMs: 12_345 });
  drive.addFile(PNG, DAY, bytes("png"), { name: "logo.png", mimeType: "image/png" });
  drive.addFile(DOC, EVENTS, bytes("pdf"), { name: "notes.pdf", mimeType: "application/pdf" });
  drive.addFile(OUTSIDE, OUT, bytes("outside"));
  drive.addFile(SHARED, "x", bytes("shared"), { parents: [], driveId: null });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => drive.fetch(input, init));
  const env = {
    MEDIA_DRIVE_ID: driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: key, MEDIA_DRIVE_TEST_FOLDER_ID: TOP, MEDIA_DRIVE_SCOPE: "test",
    MEDIA_DRIVE_TEAM_CLOUD_URL: "", CONVEX_CLOUD_URL: FAKE_DRIVE.cloudUrl,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function teamScope() {
  drive.member = true;
  vi.stubEnv("MEDIA_DRIVE_SCOPE", "team");
  vi.stubEnv("MEDIA_DRIVE_TEAM_CLOUD_URL", FAKE_DRIVE.cloudUrl);
}

/** Texts in `value` that hold half a character, which `JSON.stringify` writes as an escape. The real database refuses them; the one in tests may not. */
const halfCharacters = (value: unknown) => JSON.stringify(value, (_, item: unknown) => (typeof item === "bigint" ? String(item) : item))?.match(/[^"]{0,20}\\ud[89a-f][0-9a-f]{2}/gi) ?? [];
/** Runs around the mutations of a sync, by name. A `before` that throws is a call that never arrived; an `after` that throws is a lost answer. */
type Hooks = { before?: (name: string, args: Record<string, unknown>) => unknown; after?: (name: string) => unknown };
type Handled = { _handler: (ctx: ActionCtx, args: unknown) => Promise<null> };
function backend(hooks: Hooks = {}) {
  const t = convexTest(schema, {
    ...modules,
    "/convex/media/driveIndex.ts": async () => {
      const real = await import("./driveIndex");
      const hooked = (ctx: ActionCtx): ActionCtx => ({
        ...ctx,
        runMutation: (async (ref: FunctionReference<"mutation", "internal">, args: Record<string, unknown>) => {
          const name = getFunctionName(ref).split(":")[1];
          if (halfCharacters(args).length > 0) throw new Error("the database refuses half a character");
          await hooks.before?.(name, args);
          const result: unknown = await ctx.runMutation(ref, args);
          await hooks.after?.(name);
          return result;
        }) as ActionCtx["runMutation"],
      });
      return { ...real, run: internalAction({ args: { leaseId: v.string(), run: v.number(), walked: v.boolean() }, handler: (ctx, args) => (real.run as unknown as Handled)._handler(hooked(ctx), args) }) };
    },
  });
  rateLimiter.register(t);
  return t;
}
type T = ReturnType<typeof backend>;
const fns = internal.media.driveIndex;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const finish = (t: T) => t.finishAllScheduledFunctions(() => { vi.advanceTimersByTime(step); });
/** One timer, and everything it set going. */
const poll = async (t: T) => { await t.mutation(fns.poll, {}); await finish(t); };
const nightly = async (t: T) => { await t.mutation(fns.nightly, {}); await finish(t); };
/** The next 10-minute timer. */
const nextPoll = async (t: T) => { later(10 * MINUTE); await poll(t); };
/** A library that has been read once, with the log of that emptied. */
async function indexed(hooks?: Hooks): Promise<T> {
  const t = backend(hooks);
  await poll(t);
  drive.log.length = 0;
  return t;
}

const rows = (t: T) => t.run(ctx => ctx.db.query("driveFiles").take(500));
const row = async (t: T, id: string) => (await rows(t)).find(file => file.driveFileId === id);
const shown = async (t: T) => (await rows(t)).filter(file => !file.removed).map(file => file.driveFileId).sort();
const state = async (t: T) => (await t.run(ctx => ctx.db.query("driveIndexState").take(5)))[0];
const pictures = (t: T) => t.run(ctx => ctx.db.system.query("_storage").collect());
const everything = (t: T) => t.run(async ctx => ({
  files: await ctx.db.query("driveFiles").take(500), folders: await ctx.db.query("driveFolders").take(500), state: await ctx.db.query("driveIndexState").take(5),
  stored: await ctx.db.system.query("_storage").collect(), jobs: await ctx.db.system.query("_scheduled_functions").collect(),
}));
/** How many runs ended in an error, which is what a developer sees. */
const faults = async (t: T) => (await everything(t)).jobs.filter(job => job.state.kind === "failed").length;
const sorted = (...ids: string[]) => [...ids].sort();
const listsOf = (id: string) => (request: FakeDriveRequest) => request.kind === "list" && request.query.q === `'${id}' in parents`;
const looksAt = (id: string) => (request: FakeDriveRequest) => request.kind === "metadata" && request.id === id;
const nonsense = () => new Response("<html>", { status: 200 });
/** Every try of one call fails to connect. */
const offline = () => driveError(503, "backendError");
const fileFacts = (id: string) => ({ driveFileId: id, driveId, name: "x.jpg", folderId: TOP, folderPath: "", mimeType: "image/jpeg" as const, bytes: 1, md5: "0".repeat(32), modifiedTime: 1, width: null, height: null, durationMs: null });
/** Rows put straight in the table, for what is about many of them. */
const insertRows = (t: T, count: number, extra: Partial<Doc<"driveFiles">> = {}) => t.run(async ctx => {
  for (let at = 0; at < count; at++) {
    await ctx.db.insert("driveFiles", {
      driveFileId: `fileMany${String(at).padStart(8, "0")}`, driveId, name: "many.jpg", folderId: TOP, folderPath: "", mimeType: "image/jpeg", kind: "image", bytes: 1, md5: "0".repeat(32),
      modifiedTime: at, thumbState: "failed", thumbTries: 8, thumbAfter: 0, removed: false, seenWalk: 0, searchText: "many", indexedAt: 0, ...extra,
    });
  }
});
/** Every file has a preview, so no update has a reason of its own to ask about one. */
const withPreviews = () => { for (const id of ALL) drive.update(id, { thumb: PREVIEW }); };
/** The process is gone: from the named mutation on (its `nth` call) nothing of this run reaches the database. */
function dying(at: string, nth = 1) {
  let seen = 0, dead = false, armed = true;
  return {
    before: (name: string) => { if (armed && (dead ||= name === at && ++seen === nth)) throw new Error("the process died"); },
    revive: () => { armed = false; },
  };
}

describe("what is indexed", () => {
  it("in test scope: only the photos and videos in the test folder, with their facts and folders", async () => {
    const t = await indexed();
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await rows(t)).every(file => file.driveId === driveId)).toBe(true);
    expect(await row(t, VIDEO)).toMatchObject({
      name: "match.mp4", folderId: DAY, folderPath: "Events / Day 1", kind: "video", mimeType: "video/mp4", bytes: 5, width: 1920, height: 1080, durationMs: 12_345, removed: false,
    });
    expect(await row(t, PHOTO)).toMatchObject({ folderId: TOP, folderPath: "", kind: "image", width: 4000, height: 3000, modifiedTime: Date.parse("2026-12-20T10:00:00Z") });
    const folders = await t.run(ctx => ctx.db.query("driveFolders").take(20));
    expect(folders.map(({ folderId, name, path }) => [folderId, name, path])).toEqual([[TOP, "", ""], [EVENTS, "Events", "Events"], [DAY, "Day 1", "Events / Day 1"]]);
    expect(await state(t)).toMatchObject({ pageToken: "change-0", rootRefused: false, lastFullSyncAt: expect.any(Number) });
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("in team scope: the whole Shared Drive, without the test folder and all that is in it", async () => {
    teamScope();
    const t = await indexed();
    expect(await shown(t)).toEqual([OUTSIDE]);
    for (const id of [PHOTO, VIDEO]) drive.edit(id, { name: "renamed.jpg" });
    await nextPoll(t);
    await nightly(t);
    expect((await rows(t)).map(file => file.driveFileId)).toEqual([OUTSIDE]);
  });

  it("never a file outside the folder that the feed names, nor one shared directly with the account", async () => {
    const t = await indexed();
    for (const id of [OUTSIDE, SHARED, OUT]) drive.edit(id, { name: "changed.jpg" });
    await nextPoll(t);
    expect(drive.requests("metadata").map(request => request.id)).toEqual(expect.arrayContaining([OUTSIDE, SHARED, OUT])); // asked about, and refused
    expect((await rows(t)).map(file => file.driveFileId).sort()).toEqual(sorted(...ALL));
    expect((await state(t)).pageToken).toBe("change-3");
  });

  it("nothing outside the folder when an internal function is called directly with an outside id", async () => {
    const t = backend();
    await t.mutation(fns.poll, {}); // only takes the lease: the run has not started
    const { leaseId } = await state(t);
    await t.mutation(fns.begin, { leaseId: leaseId!, libraryKey: `test:${driveId}:${TOP}` });
    await t.mutation(fns.startWalk, { leaseId: leaseId!, token: "change-0", rootId: OUT });
    await finish(t);
    expect(await rows(t)).toEqual([]);
    expect(drive.log.some(listsOf(OUT))).toBe(false);
  });

  it("no other kinds of file, also when a photo is replaced by one", async () => {
    drive.addFile("fileShortcut00001", TOP, undefined, { mimeType: "application/vnd.google-apps.shortcut" });
    drive.addFile("fileGif0000000001", TOP, bytes("gif"), { mimeType: "image/gif" });
    drive.addFile("fileHeic000000001", TOP, bytes("heic"), { mimeType: "image/heif" });
    const t = await indexed();
    expect((await rows(t)).map(file => file.driveFileId).sort()).toEqual(sorted(...ALL));
    drive.edit(PHOTO, { mimeType: "application/pdf" });
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
  });

  it("nothing at all, and no write, call, job or error, while Drive is not set up", async () => {
    vi.stubEnv("MEDIA_DRIVE_SA_KEY", "");
    const t = backend();
    const before = await everything(t);
    await poll(t);
    await nightly(t);
    expect(await everything(t)).toEqual(before);
    expect(drive.log).toEqual([]);
  });

  it("in team scope: a folder that goes into the test folder leaves the library, and one that comes out of it is found", async () => {
    teamScope();
    drive.addFolder("folderTrip00000001", driveId, { name: "Trip" });
    drive.addFile("fileTrip000000001", "folderTrip00000001", bytes("trip"));
    const t = await indexed();
    expect(await shown(t)).toEqual(sorted(OUTSIDE, "fileTrip000000001"));
    drive.edit("folderTrip00000001", { parents: [TOP] });
    await nextPoll(t);
    expect(await shown(t)).toEqual([OUTSIDE]);
    drive.edit(DAY, { parents: [driveId] });
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(OUTSIDE, VIDEO, PNG));
    expect(await row(t, VIDEO)).toMatchObject({ folderPath: "Day 1" });
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("only the file facts we need: no owner, sharing or place, and no link, reaches the database", async () => {
    drive.update(PHOTO, { thumb: PREVIEW, raw: { owners: [{ emailAddress: "SECRET@example.invalid" }], permissions: ["SECRET"], imageMediaMetadata: { width: 4, height: 3, location: { latitude: 12.345678 } } } });
    const t = await indexed();
    const stored = JSON.stringify(await everything(t));
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready", width: 4, height: 3 });
    for (const forbidden of ["SECRET", "12.345", "googleusercontent", FAKE_DRIVE.token]) expect(stored).not.toContain(forbidden);
  });
});

describe("names", () => {
  const written = async (t: T) => { const { files, folders, state: states } = await everything(t); return { files, folders, states }; };
  const HALF = "\ud83d", OTHER_HALF = "\ude00", ROBOT_FACE = "🤖";

  it("with half a character, hidden characters or an emoji at the cut are stored whole and clean, in names, folders, paths and search words", async () => {
    drive.update(ROBOT, { name: `Robot${HALF} \u061clift\u0085.jpg` });
    drive.update(PNG, { name: `${"a".repeat(119)}${ROBOT_FACE}${ROBOT_FACE}.png` });
    drive.update(PHOTO, { name: `${OTHER_HALF}${HALF}` });
    drive.update(EVENTS, { name: `${"e".repeat(119)}${ROBOT_FACE}${ROBOT_FACE}` });
    drive.update(DAY, { name: `Day${OTHER_HALF}\u009f 1` });
    const t = await indexed();
    expect(await faults(t)).toBe(0);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    expect(await shown(t)).toEqual(sorted(...ALL));
    const events = `${"e".repeat(119)}${ROBOT_FACE}`;
    expect(await row(t, ROBOT)).toMatchObject({ name: "Robot lift.jpg", folderPath: events });
    expect(await row(t, PNG)).toMatchObject({ name: `${"a".repeat(119)}${ROBOT_FACE}`, folderPath: `${events} / Day 1` });
    expect((await row(t, PHOTO))!.name).not.toBe("");
    expect((await written(t)).folders.map(folder => folder.path)).toEqual(["", events, `${events} / Day 1`]);
    expect(halfCharacters(await written(t))).toEqual([]);
    // And in the feed, which looks each file up.
    drive.edit(VIDEO, { name: `${HALF}new\u202e.mp4` });
    await nextPoll(t);
    expect(await row(t, VIDEO)).toMatchObject({ name: "new.mp4" });
    expect(await faults(t)).toBe(0);
  });

  // Seeded, so a failure repeats.
  it("made of anything at all never stop a sync, and nothing broken is stored", async () => {
    let seed = 8044;
    const random = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % below; };
    const PIECES = [HALF, OTHER_HALF, ROBOT_FACE, "👩‍👩‍👧", "\u0000", "\u0085", "\u061c", "\u202e", "\u2028", "\ufeff", "\ufdfa", "é", "e\u0301", "İ", " / ", "\\", "/", ".jpg", "_", "Robot", "2026", " ", "x".repeat(118)];
    const name = () => Array.from({ length: random(9) }, () => PIECES[random(PIECES.length)]).join("");
    for (let at = 0; at < 12; at++) {
      drive.addFolder(`folderOdd${String(at).padStart(9, "0")}`, at % 3 === 0 ? TOP : `folderOdd${String(at - 1).padStart(9, "0")}`, { name: name() });
      for (let file = 0; file < 8; file++) drive.addFile(`fileOdd${at}x${String(file).padStart(9, "0")}`, `folderOdd${String(at).padStart(9, "0")}`, bytes("odd"), { name: name() });
    }
    const t = await indexed();
    for (let round = 0; round < 3; round++) {
      for (const id of [...drive.items.keys()].filter(item => item.includes("Odd"))) drive.edit(id, { name: name() });
      await nextPoll(t);
    }
    const data = await written(t);
    expect(data.files.filter(file => !file.removed)).toHaveLength(ALL.length + 96);
    expect(halfCharacters(data)).toEqual([]);
    for (const { name: text } of [...data.files, ...data.folders.filter(folder => folder.path !== "")]) {
      expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/); // eslint-disable-line no-control-regex -- must not be there
      expect(Array.from(text).length).toBeGreaterThan(0);
      expect(Array.from(text).length).toBeLessThanOrEqual(120);
    }
    expect(await faults(t)).toBe(0);
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });
});

describe("one thing that cannot be saved", () => {
  /** An error of our own whenever `id` is in what a mutation is given. */
  const poison = (id: string, ...names: string[]) => ({ on: true, count: 0, before(name: string, args: Record<string, unknown>) {
    if (!this.on || (names.length > 0 && !names.includes(name)) || !JSON.stringify(args.items ?? []).includes(`"name":"${id}`)) return;
    this.count++;
    throw new Error("a bug");
  } });

  it("in a folder: after a few tries the walk goes on without that folder, says so, and does it again later", async () => {
    const bad = poison("match");
    const t = await indexed({ before: (name, args) => bad.before(name, args) });
    expect(await shown(t)).toEqual(sorted(PHOTO, ROBOT)); // all but the folder that holds it
    expect(bad.count).toBe(MAX_FOLDER_TRIES);
    expect(await state(t)).toMatchObject({ lastErrorCode: "unknown", walkProblem: "unknown", pageToken: "change-0", walkDueAt: expect.any(Number) });
    expect(await state(t)).not.toHaveProperty("leaseId");
    expect(await faults(t)).toBe(1); // still seen by a developer
    // Everything else goes on meanwhile.
    drive.edit(PHOTO, { name: "after.jpg" });
    await nextPoll(t);
    expect(await row(t, PHOTO)).toMatchObject({ name: "after.jpg" });
    bad.on = false;
    later(DAY_MS);
    await poll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("among files the walk did not meet: the others are settled, and it stays", async () => {
    const bad = poison("match", "settleUnmet");
    const t = await indexed({ before: (name, args) => bad.before(name, args) });
    drive.update(PNG, { parents: [OUT] });
    drive.inject(listsOf(DAY), nonsense, 1);
    await nightly(t);
    expect(bad.count).toBeGreaterThan(0);
    expect(await shown(t)).toEqual(sorted(PHOTO, ROBOT, VIDEO));
    expect((await state(t)).walk).toBeUndefined();
    expect(await state(t)).toMatchObject({ lastErrorCode: "unknown", walkDueAt: expect.any(Number) });
    expect(await faults(t)).toBe(1);
  });

  it("in the feed: the cursor goes past it together with the walk that is owed instead", async () => {
    const saved: unknown[] = [];
    const bad = poison("poison", "saveChanges");
    const t = await indexed({ before: (name, args) => { bad.before(name, args); if (name === "saveChanges") saved.push(args); } });
    saved.length = 0;
    drive.edit(ROBOT, { name: "poison.jpg" });
    drive.edit(PHOTO, { name: "after.jpg" });
    await nextPoll(t);
    expect(bad.count).toBe(1);
    expect(saved[0]).toMatchObject({ items: [], owesWalk: true, pageToken: "change-0", nextToken: "change-2" });
    expect((await rows(t)).map(file => file.name)).toEqual(expect.arrayContaining(["poison.jpg", "after.jpg"])); // the walk brought both
    expect(await state(t)).toMatchObject({ pageToken: "change-2" });
    expect(await faults(t)).toBe(1);
    await nextPoll(t);
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("in a preview: it costs that file a try, and the others get theirs", async () => {
    withPreviews();
    let first: unknown;
    const t = await indexed({ before: (name, args) => { if (name === "savePreview" && (args.outcome as { kind: string }).kind === "picture" && (first ??= args.driveFileId) === args.driveFileId) throw new Error("a bug"); } });
    const files = await rows(t);
    expect(files.filter(file => file.thumbState === "ready")).toHaveLength(3);
    expect(files.find(file => file.driveFileId === first)).toMatchObject({ thumbState: "none", thumbTries: 1 });
    expect(await pictures(t)).toHaveLength(3);
    expect(await faults(t)).toBe(1);
  });
});

describe("what happens in Drive", () => {
  /** What must be shown: worked out from the folder tree, not from the index. */
  const truth = () => drive.tree(TOP).map(id => drive.items.get(id)!).filter(item => item.readable && !item.trashed && ["image/jpeg", "image/png", "video/mp4", "video/quicktime"].includes(item.mimeType)).map(item => item.id).sort();
  const move = (id: string, parent: string) => drive.edit(id, { parents: [parent] });
  const addOutside = () => {
    drive.addFolder("folderCamp00000001", OUT, { name: "Camp" });
    drive.addFolder("folderCampInner001", "folderCamp00000001", { name: "Inner" });
    drive.addFile("fileCamp000000001", "folderCamp00000001", bytes("camp"));
    drive.addFile("fileCampInner0001", "folderCampInner001", bytes("inner"));
  };

  it.each<[string, () => void, string[]]>([
    ["a file is moved in", () => move(OUTSIDE, EVENTS), [...ALL, OUTSIDE]],
    ["a file is moved out", () => move(ROBOT, OUT), [PHOTO, VIDEO, PNG]],
    ["a file is trashed", () => drive.edit(ROBOT, { trashed: true }), [PHOTO, VIDEO, PNG]],
    ["a file is deleted for ever", () => { drive.items.delete(ROBOT); drive.changes.push({ fileId: ROBOT, removed: true }); }, [PHOTO, VIDEO, PNG]],
    ["access to a file is taken away", () => { drive.update(ROBOT, { readable: false }); drive.changes.push({ fileId: ROBOT, removed: true }); }, [PHOTO, VIDEO, PNG]],
    ["a folder with folders in it is moved in", () => move("folderCamp00000001", EVENTS), [...ALL, "fileCamp000000001", "fileCampInner0001"]],
    ["a folder with folders in it is moved out", () => move(EVENTS, OUT), [PHOTO]],
    ["a folder is trashed", () => drive.edit(DAY, { trashed: true }), [PHOTO, ROBOT]],
    ["access to a folder inside is taken away", () => { for (const id of drive.tree(DAY)) drive.update(id, { readable: false }); drive.changes.push({ fileId: DAY, removed: true }); }, [PHOTO, ROBOT]],
    ["an entry names nothing", () => { drive.update(ROBOT, { parents: [OUT] }); drive.changes.push({ removed: false }); }, [PHOTO, VIDEO, PNG]],
  ])("%s: the next update shows exactly what is there, and back again", async (_, change, expected) => {
    addOutside();
    const t = await indexed();
    const before = new Map([...drive.items].map(([id, item]) => [id, structuredClone(item)] as [string, FakeDriveItem]));
    change();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...expected));
    expect((await state(t)).lastErrorCode).toBeUndefined();
    // Undone in Drive: everything is as it was.
    drive.items.clear();
    for (const [id, item] of before) drive.items.set(id, item);
    drive.changes.push(...[EVENTS, DAY, ROBOT, OUTSIDE, "folderCamp00000001"].map(fileId => ({ fileId, removed: false })));
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
  });

  it("access that is lost without a word in the feed is found by the nightly walk", async () => {
    withPreviews();
    const t = await indexed();
    for (const id of drive.tree(DAY)) drive.update(id, { readable: false });
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL)); // nothing told us
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(PHOTO, ROBOT));
  });

  it("a renamed or new file is updated from the feed alone, without listing a folder", async () => {
    const t = await indexed();
    drive.edit(PHOTO, { name: "opening-day.jpg" });
    drive.addFile("fileNew0000000001", DAY, bytes("new"));
    drive.edit("fileNew0000000001", {});
    await nextPoll(t);
    expect(await row(t, PHOTO)).toMatchObject({ name: "opening-day.jpg", searchText: "opening day" });
    expect(await row(t, "fileNew0000000001")).toMatchObject({ folderPath: "Events / Day 1", removed: false });
    expect(drive.requests("list")).toEqual([]);
    expect((await state(t)).lastChangesAt).toBeGreaterThan((await state(t)).lastFullSyncAt! + 9 * MINUTE);
  });

  it("a renamed folder renames it for every file inside", async () => {
    const t = await indexed();
    drive.edit(EVENTS, { name: "Competitions" });
    await nextPoll(t);
    expect(await row(t, ROBOT)).toMatchObject({ folderPath: "Competitions", searchText: expect.stringContaining("competitions") });
    expect(await row(t, VIDEO)).toMatchObject({ folderPath: "Competitions / Day 1" });
    expect((await t.run(ctx => ctx.db.query("driveFolders").take(9))).map(folder => folder.path)).toEqual(["", "Competitions", "Competitions / Day 1"]);
  });

  it.each([["into a folder that was already listed", ROBOT, TOP], ["out of the library", ROBOT, OUT]])("a file moved %s during a walk ends up right", async (_, id, to) => {
    let armed = false;
    const t = await indexed({ after: name => { if (armed && name === "saveListing") { armed = false; move(id, to); } } }); // after the top was listed, before Events is
    armed = true;
    await nightly(t);
    expect(await shown(t)).toEqual(truth());
    await nextPoll(t);
    expect(await shown(t)).toEqual(truth());
    expect((await row(t, ROBOT))?.folderId).toBe(to === TOP ? TOP : EVENTS);
  });

  it("a file that a listing leaves out by mistake is looked up, and stays", async () => {
    const t = await indexed();
    drive.injectAfter(listsOf(EVENTS), async original => { const body = await original.json() as { files: Array<{ id: string }> }; return Response.json({ files: body.files.filter(file => file.id !== ROBOT) }); });
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });
});

describe("the changes cursor", () => {
  it("resumes where it was", async () => {
    const t = await indexed();
    drive.edit(PHOTO, { name: "one.jpg" });
    await nextPoll(t);
    drive.edit(PHOTO, { name: "two.jpg" });
    await nextPoll(t);
    expect(drive.requests("changes").map(request => request.query.pageToken)).toEqual(["change-0", "change-1"]);
    expect(await state(t)).toMatchObject({ pageToken: "change-2" });
  });

  it("is not moved past a page whose changes were not saved: the next update reads it again", async () => {
    const death = dying("saveChanges", 4);
    const t = await indexed({ before: death.before });
    drive.pageLimit = 1;
    for (const id of [PHOTO, ROBOT, PNG, VIDEO]) drive.edit(id, { name: `new-${id}.jpg` });
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ pageToken: "change-2", leaseId: expect.any(String) });
    expect((await row(t, PNG))?.name).toBe("logo.png");
    death.revive();
    drive.log.length = 0;
    await nextPoll(t); // the dead run's lease still holds
    expect(drive.log).toEqual([]);
    await nextPoll(t);
    expect(drive.requests("changes").map(request => request.query.pageToken)).toEqual(["change-2", "change-3"]);
    expect((await rows(t)).map(file => file.name).sort()).toEqual([PHOTO, ROBOT, PNG, VIDEO].map(id => `new-${id}.jpg`).sort());
  });

  it("moves together with the walk that the page owes, also when the run dies right after", async () => {
    const death = dying("startWalk");
    const t = backend({ before: name => { if (primed) death.before(name); } });
    let primed = false;
    await poll(t);
    primed = true;
    drive.edit(EVENTS, { parents: [OUT] });
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ pageToken: "change-1", walkDueAt: expect.any(Number) }); // past the change, and the walk is owed
    expect(await shown(t)).toEqual(sorted(...ALL));
    death.revive();
    later(INDEX_LEASE_MS);
    await poll(t);
    expect(await shown(t)).toEqual([PHOTO]);
    expect((await state(t)).walkDueAt).toBeUndefined();
  });

  it("that Drive refuses is replaced by a full walk with a new one", async () => {
    const t = await indexed();
    drive.update(ROBOT, { parents: [OUT] }); // happened in the part that is lost
    drive.changes.push(...Array.from({ length: 5 }, () => ({ fileId: PHOTO, removed: false })));
    drive.oldestChange = 5;
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(PHOTO, VIDEO, PNG));
    expect(await state(t)).toMatchObject({ pageToken: "change-5" });
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("one file that Drive answers with nonsense for blocks neither the feed nor the walk, and keeps its row", async () => {
    const t = await indexed();
    drive.edit(ROBOT, { raw: { modifiedTime: "yesterday" } });
    drive.edit(PHOTO, { name: "after.jpg" });
    drive.edit(PNG, { parents: [OUT] });
    drive.update(VIDEO, { parents: [OUT] }); // only the walk can find this
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ pageToken: "change-3" });
    expect(await shown(t)).toEqual(sorted(PHOTO, ROBOT));
    expect((await row(t, PHOTO))?.name).toBe("after.jpg");
    drive.log.length = 0;
    await nextPoll(t); // and it does not start over every time
    expect(drive.requests("list")).toEqual([]);
  });

  it("is read to its end before a full walk begins, so a new file that Drive's listings do not show yet is not missed", async () => {
    const t = await indexed();
    drive.pageLimit = 1;
    for (const id of [ROBOT, PNG]) drive.edit(id, {});
    drive.addFile("fileNew0000000001", TOP, bytes("new"));
    drive.edit("fileNew0000000001", {});
    drive.injectAfter(listsOf(TOP), async original => { const body = await original.json() as { files: Array<{ id: string }> }; return Response.json({ ...body, files: body.files.filter(file => file.id !== "fileNew0000000001") }); }, 99);
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(...ALL, "fileNew0000000001"));
    const kinds = drive.log.map(request => request.kind);
    expect(kinds.slice(0, kinds.indexOf("startToken")).filter(kind => kind === "changes")).toHaveLength(3);
    expect(drive.requests("startToken")).toHaveLength(1);
  });

  it("that is refused again after every full walk leads to fewer and fewer walks, and says so", async () => {
    withPreviews();
    const t = await indexed();
    drive.oldestChange = 1_000; // Drive refuses every cursor, also a new one
    let updates = 0;
    const walksAt: number[] = [], start = Date.now();
    for (let at = 0; at < 2 * 24 * 6; at++) {
      later(10 * MINUTE);
      const before = drive.requests("startToken").length;
      await poll(t);
      updates++;
      if (drive.requests("startToken").length > before) walksAt.push(Math.round((Date.now() - start) / MINUTE));
    }
    expect(updates).toBe(288);
    expect(walksAt.length).toBeGreaterThan(8);
    expect(walksAt.length).toBeLessThan(16);
    expect(walksAt.at(-1)! - walksAt.at(-2)!).toBeGreaterThanOrEqual(6 * 60); // the longest wait
    expect(await state(t)).toMatchObject({ lastErrorCode: "cursor_refused" });
    expect(await shown(t)).toEqual(sorted(...ALL));
    drive.oldestChange = 0;
    later(DAY_MS);
    await poll(t);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    expect(await state(t)).toMatchObject({ pageToken: "change-0" });
  });

  it("in a feed that answers nonsense is given up after a few updates, so the full walk is not held up for ever", async () => {
    withPreviews();
    const t = await indexed();
    drive.update(PHOTO, { parents: [OUT] });
    drive.inject(request => request.kind === "changes", nonsense, 1_000);
    for (let at = 0; at < 2; at++) await nextPoll(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "unknown", pageToken: "change-0" });
    expect(drive.requests("startToken")).toHaveLength(0);
    await nextPoll(t);
    expect(drive.requests("startToken")).toHaveLength(1);
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
  });

  it("no more than one full walk is made in one update, however busy the feed", async () => {
    const t = await indexed({ after: name => { if (name === "finishWalk") drive.edit(DAY, {}); } });
    drive.edit(DAY, {});
    await nextPoll(t);
    expect(drive.requests("startToken")).toHaveLength(1);
    expect((await state(t)).walkDueAt).toBeDefined(); // the rest is owed to the next one
  });
});

describe("the full walk", () => {
  it("reads long folders page by page", async () => {
    drive.pageLimit = 1;
    const t = await indexed();
    expect(await shown(t)).toEqual(sorted(...ALL));
  });

  it("goes on in a new run when one has used its time, without starting over", async () => {
    const runs: string[] = [];
    drive.pageLimit = 1;
    const t = backend({ after: name => { if (name === "saveListing") later(5 * MINUTE); if (name === "continueRun") runs.push(name); } });
    await poll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(runs.length).toBeGreaterThan(3);
    const pages = drive.requests("list").map(request => `${request.query.q} ${request.query.pageToken ?? ""}`);
    expect(new Set(pages).size).toBe(pages.length); // no page was read twice
    expect(drive.requests("startToken")).toHaveLength(1);
    expect(await state(t)).toMatchObject({ lastFullSyncAt: expect.any(Number) });
  });

  it("takes the new cursor before it lists anything", async () => {
    const t = backend();
    await poll(t);
    const kinds = drive.log.map(request => request.kind);
    expect(kinds.indexOf("startToken")).toBeLessThan(kinds.indexOf("list"));
  });

  // Drive says itself that the moved photo is out, so it goes whatever else is wrong. Nothing else is hidden, because Drive says it is there.
  it.each<[string, () => void, string]>([
    ["one folder answers nonsense", () => drive.inject(listsOf(DAY), nonsense, 9), "unknown"],
    ["something in a folder has no usable id", () => { drive.addFile("fileStrange000001", EVENTS, bytes("?"), { raw: { id: 12 } }); }, "unreadable_item"],
    ["one folder cannot be reached", () => drive.inject(listsOf(DAY), offline, 99), "network"],
  ])("hides only what Drive refuses when %s, says so, and is done again later", async (_, trouble, code) => {
    step = 500;
    withPreviews();
    const t = await indexed();
    drive.update(PHOTO, { parents: [OUT] });
    trouble();
    await nightly(t);
    for (let at = 0; at < 3; at++) await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
    expect(await state(t)).toMatchObject({ lastErrorCode: code });
    expect((await state(t)).walk ?? (await state(t)).walkDueAt).toBeDefined();
    // The trouble is over.
    drive.items.delete("fileStrange000001");
    drive.calm();
    for (let at = 0; at < 6; at++) { later(6 * 60 * MINUTE); await poll(t); }
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("goes on at the folder where the connection failed", async () => {
    step = 500;
    const t = await indexed();
    drive.inject(listsOf(EVENTS), offline, 3);
    await nightly(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "network", walk: { token: "change-0" } });
    drive.log.length = 0;
    await nextPoll(t);
    expect(drive.log.filter(listsOf(TOP))).toEqual([]);
    expect(drive.requests("startToken")).toEqual([]);
    expect((await state(t)).walk).toBeUndefined();
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("starts a folder over when Drive refuses its page token", async () => {
    drive.pageLimit = 1;
    drive.inject(request => listsOf(TOP)(request) && request.query.pageToken !== undefined, () => driveError(400, "invalid"));
    const t = await indexed();
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("keeps a known file whose details make no sense, skips an unknown one, and still finds what is gone", async () => {
    const t = await indexed();
    drive.update(ROBOT, { raw: { modifiedTime: "yesterday" } });
    drive.addFile("fileStrange000001", EVENTS, bytes("?"), { raw: { size: "lots" } });
    drive.update(PHOTO, { trashed: true });
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
    expect(await row(t, "fileStrange000001")).toBeUndefined();
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("stops at its depth: what is above is shown, and the reason is kept", async () => {
    let parent: string = TOP;
    for (let at = 1; at <= 21; at++) {
      const id = `folderDeep${String(at).padStart(8, "0")}`;
      drive.addFolder(id, parent);
      drive.addFile(`fileDeep${String(at).padStart(9, "0")}`, id, bytes("deep"));
      parent = id;
    }
    const t = await indexed();
    const files = await shown(t);
    expect(files).toEqual(expect.arrayContaining([...ALL, "fileDeep000000001", "fileDeep000000019"]));
    expect(files).not.toContain("fileDeep000000021");
    expect(await state(t)).toMatchObject({ lastErrorCode: "too_deep", walkDueAt: expect.any(Number) });
  });

  it.each([["folders", "too_many_folders"], ["pages", "too_many_files"]] as const)("a bound on %s hides only what Drive refuses, and is recorded", async (bound, code) => {
    drive.pageLimit = 1;
    let armed = false;
    const t: T = await indexed({
      after: async name => {
        if (!armed || name !== "startWalk") return;
        await t.run(async ctx => {
          const { walk, _id } = (await ctx.db.query("driveIndexState").first())!;
          if (bound === "folders") await ctx.db.patch(_id, { walk: { ...walk!, folders: MAX_INDEX_FOLDERS } });
          else await ctx.db.patch((await ctx.db.query("driveFolders").withIndex("by_folderId", q => q.eq("folderId", TOP)).unique())!._id, { pages: MAX_FOLDER_PAGES - 1 });
        });
      },
    });
    armed = true;
    drive.update(PNG, { trashed: true });
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(PHOTO, ROBOT, VIDEO));
    expect(await state(t)).toMatchObject({ lastErrorCode: code });
  });

  const leftOut = (id: string) => async (original: Response) => { const body = await original.json() as { files: Array<{ id: string }> }; return Response.json({ ...body, files: body.files.filter(file => file.id !== id) }); };

  it("keeps a folder that a listing leaves out, reads it too, and is done again", async () => {
    const t = await indexed();
    drive.addFile("fileNew0000000001", DAY, bytes("new")); // the feed says nothing of it
    drive.injectAfter(listsOf(EVENTS), leftOut(DAY));
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(...ALL, "fileNew0000000001"));
    const paths = async () => (await everything(t)).folders.map(folder => folder.path).sort();
    expect(await paths()).toEqual(["", "Events", "Events / Day 1"]);
    expect(await state(t)).toMatchObject({ lastErrorCode: "unlisted_folder", walkDueAt: expect.any(Number) });
    await nextPoll(t);
    expect(await paths()).toEqual(["", "Events", "Events / Day 1"]);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    expect((await state(t)).walkDueAt).toBeUndefined();
  });

  it("is owed when the feed names a file in a folder that no listing has shown", async () => {
    const t = await indexed();
    drive.addFolder("folderNew000000001", EVENTS, { name: "New" });
    drive.addFile("fileNew0000000001", "folderNew000000001", bytes("new"));
    drive.edit("fileNew0000000001", {});
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL, "fileNew0000000001"));
    expect((await everything(t)).folders.map(folder => folder.path)).toContain("Events / New");
    expect((await state(t)).walkDueAt).toBeUndefined(); // done in the same update
  });

  /** From here on, every full walk has met something it could not take in. */
  const spoiled = (t: T) => t.run(async ctx => { const { _id, walk } = (await ctx.db.query("driveIndexState").first())!; await ctx.db.patch(_id, { walk: { ...walk!, problem: "too_many_folders", looks: MAX_UNMET_LOOKS - LOOK_BATCH } }); });

  it("that can never be finished looks up only so many files each time, and still gets round to all of them", async () => {
    let armed = false;
    const t: T = await indexed({ after: async name => { if (armed && name === "startWalk") await spoiled(t); } });
    await insertRows(t, 60); // none of them is in Drive
    armed = true;
    const left = async () => (await shown(t)).length - ALL.length;
    await nightly(t);
    expect(await left()).toBe(60 - LOOK_BATCH);
    await nightly(t);
    expect(await left()).toBe(60 - 2 * LOOK_BATCH);
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ lastErrorCode: "too_many_folders" });
  });

  it("stops looking files up when the connection fails, and hides none of them", async () => {
    step = 500;
    const t = await indexed();
    await insertRows(t, 60);
    const many = (request: FakeDriveRequest) => request.kind === "metadata" && request.id.startsWith("fileMany");
    drive.inject(many, offline, 10_000);
    await nightly(t);
    expect(await shown(t)).toHaveLength(ALL.length + 60);
    expect(new Set(drive.log.filter(many).map(request => request.id)).size).toBeLessThanOrEqual(MAX_LOOK_FAILURES + LOOKS_AT_ONCE);
    expect(await state(t)).toMatchObject({ lastErrorCode: "network", walkDueAt: expect.any(Number) });
    expect((await state(t)).walk).toBeUndefined();
    drive.calm();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it("gets round to every file when the files of one folder always fail, and keeps those", async () => {
    step = 500;
    withPreviews();
    const BAD = "folderBad0000000001", TRIP = "folderTrip00000001", bad = Array.from({ length: 12 }, (_, at) => `fileBad${String(at).padStart(9, "0")}`);
    drive.addFolder(BAD, TOP, { name: "Bad" });
    for (const id of bad) drive.addFile(id, BAD, bytes(id), { thumb: PREVIEW });
    const t = await indexed();
    drive.addFolder(TRIP, TOP, { name: "Trip" });
    drive.addFile("fileTrip000000001", TRIP, bytes("trip"), { thumb: PREVIEW });
    await nightly(t);
    expect(await shown(t)).toEqual(sorted(...ALL, ...bad, "fileTrip000000001"));
    drive.inject(looksAt(BAD), offline, 100_000);
    drive.update(TRIP, { parents: [OUT] }); // moved out with its picture, which comes after the failing ones
    for (let at = 0; at < 14; at++) { later(6 * 60 * MINUTE); await poll(t); if (at === 0) await nightly(t); }
    expect(await shown(t)).toEqual(sorted(...ALL, ...bad));
    expect(await state(t)).toMatchObject({ rootRefused: false, lastErrorCode: "network" });
  });

  it("waits longer after each one that could not take in everything", async () => {
    withPreviews();
    const t = await indexed();
    drive.inject(listsOf(DAY), nonsense, 10_000);
    drive.edit(DAY, {});
    await nextPoll(t);
    for (let failures = 1; failures <= 8; failures++) {
      const { walkDueAt, lastErrorCode } = await state(t);
      expect(lastErrorCode).toBe("unknown");
      const wait = walkDueAt! - Date.now();
      expect(wait).toBeLessThanOrEqual(walkWaitMs(failures));
      expect(wait).toBeGreaterThan(walkWaitMs(failures) - MINUTE);
      const before = drive.requests("startToken").length;
      later(wait - MINUTE);
      await poll(t);
      expect(drive.requests("startToken")).toHaveLength(before); // not yet
      later(MINUTE);
      await poll(t);
      expect(drive.requests("startToken")).toHaveLength(before + 1);
    }
    expect(walkWaitMs(8)).toBe(6 * 60 * MINUTE);
  });

  it("stops after so many runs, and the next timer goes on where it was", async () => {
    drive.pageLimit = 1;
    for (let at = 0; at < MAX_INDEX_RUNS + 10; at++) drive.addFile(`fileLong${String(at).padStart(8, "0")}`, TOP, bytes("long"));
    let runs = 0;
    const t = backend({ before: name => { if (name === "begin") runs++; }, after: name => { if (name === "saveListing") later(5 * MINUTE); } });
    await poll(t);
    expect(runs).toBe(MAX_INDEX_RUNS);
    expect(await state(t)).toMatchObject({ walk: { token: "change-0" } });
    expect((await state(t)).leaseId).toBeUndefined();
    await nextPoll(t);
    expect(await shown(t)).toHaveLength(ALL.length + MAX_INDEX_RUNS + 10);
    expect(drive.requests("startToken")).toHaveLength(1);
    const pages = drive.requests("list").map(request => `${request.query.q} ${request.query.pageToken ?? ""}`);
    expect(new Set(pages).size).toBe(pages.length);
  });

  it("is followed by a long feed and many previews over several runs, each read once", async () => {
    let slow = false, runs = 0;
    const t = await indexed({ before: name => { if (slow && name === "begin") runs++; }, after: name => { if (slow && (name === "saveChanges" || name === "savePreview")) later(MINUTE); } });
    for (let at = 0; at < 20; at++) drive.addFile(`fileMore${String(at).padStart(8, "0")}`, DAY, bytes(`more ${at}`), { thumb: PREVIEW });
    for (let at = 0; at < 20; at++) drive.edit(`fileMore${String(at).padStart(8, "0")}`, {});
    drive.pageLimit = 1;
    slow = true;
    await nextPoll(t);
    expect(runs).toBeGreaterThan(5);
    expect(drive.requests("changes").map(request => request.query.pageToken).slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, at) => `change-${at}`));
    expect((await rows(t)).filter(file => file.thumbState === "ready")).toHaveLength(20);
    const asked = drive.requests("thumbnail").map(request => request.id);
    expect(new Set(asked).size).toBe(asked.length);
    expect(drive.requests("startToken")).toEqual([]);
  });

  it("hides the old files, batch by batch, when the settings name another folder", async () => {
    const t = await indexed();
    await insertRows(t, 120);
    vi.stubEnv("MEDIA_DRIVE_TEST_FOLDER_ID", OUT);
    await nextPoll(t);
    expect(await shown(t)).toEqual([OUTSIDE]);
    expect((await t.run(ctx => ctx.db.query("driveFolders").take(9))).map(folder => folder.folderId)).toEqual([OUT]);
  });
});

describe("the library's own folder", () => {
  it("that Drive refuses hides every file and preview, and comes back with everything", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    const t = await indexed();
    await insertRows(t, 120, { seenWalk: 1 });
    expect(await pictures(t)).toHaveLength(1);
    drive.update(TOP, { readable: false });
    await nextPoll(t);
    expect(await shown(t)).toEqual([]);
    expect(await pictures(t)).toEqual([]);
    expect(await state(t)).toMatchObject({ rootRefused: true, lastErrorCode: "not_in_library", walkDueAt: expect.any(Number) });
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ rootRefused: true });
    drive.update(TOP, { readable: true });
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready" });
    expect(await state(t)).toMatchObject({ rootRefused: false });
    expect((await state(t)).lastErrorCode).toBeUndefined();
  });

  it.each<[string, () => void]>([
    ["is trashed", () => drive.update(TOP, { trashed: true })],
    ["is moved to another drive", () => drive.update(TOP, { driveId: "0AAnotherSharedDrive" })],
    ["is no longer shared (403)", () => drive.inject(looksAt(TOP), () => driveError(403, "insufficientFilePermissions"), 99)],
  ])("hides everything when it %s", async (_, change) => {
    const t = await indexed();
    change();
    await nextPoll(t);
    expect(await shown(t)).toEqual([]);
  });

  it.each<[string, () => Response, string]>([
    ["the connection fails", offline, "network"],
    ["the daily limit is used up", () => driveError(403, "dailyLimitExceeded"), "unknown"],
    ["the quota is used up", () => driveError(403, "quotaExceeded"), "unknown"],
    ["calls come too fast", () => driveError(403, "rateLimitExceeded"), "network"],
    ["one person's calls come too fast", () => driveError(403, "userRateLimitExceeded"), "network"],
    ["the Drive service is switched off", () => driveError(403, "accessNotConfigured"), "unknown"],
    ["the sign-in is refused", () => driveError(401, "authError"), "drive_off"],
    ["the answer makes no sense", nonsense, "unknown"],
  ])("hides nothing when %s, wherever it happens", async (_, answer, code) => {
    step = 500;
    withPreviews();
    const t = await indexed();
    const kinds: Array<(request: FakeDriveRequest) => boolean> = [looksAt(TOP), request => request.kind === "startToken", request => request.kind === "list", request => request.kind === "changes", request => request.kind === "metadata" && request.id !== TOP];
    for (const when of kinds) {
      drive.edit(DAY, {}); // so a walk is owed too
      drive.inject(when, answer, 1_000);
      await nextPoll(t);
      expect(await shown(t)).toEqual(sorted(...ALL));
      drive.calm();
    }
    drive.inject(looksAt(TOP), answer, 1_000);
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: code, rootRefused: false });
    expect((await state(t)).leaseId).toBeUndefined();
  });
});

describe("a library that is taken down", () => {
  const off = () => vi.stubEnv("MEDIA_DRIVE_SA_KEY", ""), on = () => vi.stubEnv("MEDIA_DRIVE_SA_KEY", key);
  const refuseSignIn = () => drive.inject(request => request.kind === "token", () => driveError(400, "invalid_grant"), 10_000);
  const forgotten = async (t: T) => {
    expect(await shown(t)).toEqual([]);
    expect(await pictures(t)).toEqual([]);
    expect((await everything(t)).folders).toEqual([]);
    for (const field of ["libraryKey", "pageToken", "walk", "lastFullSyncAt", "lastChangesAt"] as const) expect((await state(t))[field]).toBeUndefined();
  };

  it("when Drive is switched off: the next timer hides everything in batches, and after that there is nothing to do", async () => {
    withPreviews();
    const t = await indexed();
    await insertRows(t, 230, { seenWalk: 1 });
    off();
    await nextPoll(t);
    await forgotten(t);
    expect(drive.log).toEqual([]); // nothing was asked of Google
    const before = await everything(t);
    await nextPoll(t);
    expect(await everything(t)).toEqual(before); // no write and no job
    later(PURGE_AFTER_MS);
    await nightly(t);
    expect(await rows(t)).toEqual([]); // the night still deletes old rows
    // Set up again: from the beginning, and all is back.
    on();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(drive.requests("startToken")).toHaveLength(1);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready" });
  });

  it("only by the night, when the timer has not come round", async () => {
    const t = await indexed();
    off();
    await nightly(t);
    await forgotten(t);
  });

  it("when Drive is set up again half way: the taking down stops, and the owed walk brings all back", async () => {
    const t = await indexed();
    await insertRows(t, 230, { seenWalk: 1 });
    off();
    later(10 * MINUTE);
    await t.mutation(fns.poll, {}); // the first batch, with the next one planned
    on();
    await finish(t);
    expect((await shown(t)).length).toBeGreaterThan(100);
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
  });

  it("while a sync is under way: that sync writes nothing more", async () => {
    let armed = true;
    const t: T = backend({ after: async name => { if (name === "saveListing" && armed) { armed = false; off(); await t.mutation(fns.poll, {}); } } });
    await poll(t);
    await forgotten(t);
    expect((await rows(t)).length).toBeGreaterThan(0); // it had begun
    expect((await state(t)).leaseId).toBeUndefined();
    on();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
  });

  it("when the settings name another folder half way a sync: the next run takes it down, and the next timer starts over there", async () => {
    let armed = true;
    const t: T = backend({ after: name => { if (name === "saveListing" && armed) { armed = false; vi.stubEnv("MEDIA_DRIVE_TEST_FOLDER_ID", OUT); later(5 * MINUTE); } } });
    await poll(t);
    expect(await shown(t)).toEqual([]);
    await nextPoll(t);
    expect(await shown(t)).toEqual([OUTSIDE]);
    expect((await everything(t)).folders.map(folder => folder.folderId)).toEqual([OUT]);
    expect((await state(t)).libraryKey).toBe(`test:${driveId}:${OUT}`);
  });

  it("when Google has refused the sign-in on every update for a day, not sooner, and the next good sign-in brings it back", async () => {
    withPreviews();
    const t = await indexed();
    await insertRows(t, 120, { seenWalk: 1 });
    const count = ALL.length + 120;
    refuseSignIn();
    await nextPoll(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "drive_off", signInRefusedAt: expect.any(Number), rootRefused: false });
    for (let hours = 0; hours < 23; hours++) { later(60 * MINUTE); await poll(t); }
    expect(await shown(t)).toHaveLength(count);
    expect(await pictures(t)).toHaveLength(ALL.length);
    later(60 * MINUTE);
    await poll(t);
    await forgotten(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "drive_off", rootRefused: true });
    await nextPoll(t);
    await forgotten(t);
    drive.calm();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready" });
    expect(await state(t)).toMatchObject({ rootRefused: false });
    expect(await state(t)).not.toHaveProperty("signInRefusedAt");
    expect(await state(t)).not.toHaveProperty("lastErrorCode");
  });

  it("never because of the connection alone, however long it fails", async () => {
    step = 500;
    withPreviews();
    const t = await indexed();
    const failing: Array<(request: FakeDriveRequest) => boolean> = [request => request.kind === "token", looksAt(TOP)];
    for (const when of failing) {
      drive.inject(when, offline, 10_000);
      for (let at = 0; at < 6; at++) { later(12 * 60 * MINUTE); await poll(t); }
      expect(await state(t)).toMatchObject({ lastErrorCode: "network" });
      expect(await state(t)).not.toHaveProperty("signInRefusedAt");
      drive.calm();
    }
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ rootRefused: false });
  });

  it("when refusals are a day apart with only a failing connection in between, which neither starts nor stops the clock", async () => {
    step = 500;
    withPreviews();
    const t = await indexed();
    const failFor = async (hours: number) => { drive.calm(); drive.inject(looksAt(TOP), offline, 10_000); later(hours * 60 * MINUTE); await poll(t); drive.calm(); };
    refuseSignIn();
    await nextPoll(t);
    const { signInRefusedAt } = await state(t);
    await failFor(12);
    await failFor(13); // over a day by now, but this is not a refusal
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ signInRefusedAt, lastErrorCode: "network" });
    refuseSignIn();
    await nextPoll(t);
    await forgotten(t);
  });

  it("not when the top folder was opened in between, also when that sync died right after", async () => {
    withPreviews();
    const death = dying("saveChanges", 2); // the first one belongs to the first sync
    const t = await indexed({ before: death.before });
    refuseSignIn();
    await nextPoll(t);
    drive.calm();
    later(12 * 60 * MINUTE);
    await poll(t);
    expect(await state(t)).toMatchObject({ leaseId: expect.any(String) }); // it died
    expect(await state(t)).not.toHaveProperty("signInRefusedAt");
    death.revive();
    refuseSignIn();
    later(SIGN_IN_GRACE_MS - 60 * MINUTE);
    await poll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ rootRefused: false, signInRefusedAt: expect.any(Number) });
  });

  it.each<[string, () => Response]>([
    ["the Drive service is switched off", () => driveError(403, "accessNotConfigured")], ["it calls the request wrong", () => driveError(400, "badRequest")], ["it gives a reason nobody has met", () => driveError(403, "someNewReason")],
  ])("when Google will not open the top folder for a day because %s, not sooner, and it comes back", async (_, answer) => {
    withPreviews();
    const t = await indexed();
    drive.inject(looksAt(TOP), answer, 10_000);
    await nextPoll(t);
    later(SIGN_IN_GRACE_MS - 10 * MINUTE);
    await poll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    await nextPoll(t);
    await forgotten(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "unknown", rootRefused: true });
    drive.calm();
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ rootRefused: false });
  });

  it.each<[string, () => Response]>([["calls come too fast", () => driveError(403, "rateLimitExceeded")], ["the answer makes no sense", nonsense]])("never because %s when the top folder is opened", async (_, answer) => {
    step = 500;
    withPreviews();
    const t = await indexed();
    drive.inject(looksAt(TOP), answer, 10_000);
    for (let at = 0; at < 6; at++) { later(12 * 60 * MINUTE); await poll(t); }
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).not.toHaveProperty("signInRefusedAt");
  });

  it("never because of a sign-in that is refused only after the library was opened", async () => {
    withPreviews();
    const t = await indexed();
    drive.inject(request => request.kind === "changes", () => driveError(401, "authError"), 10_000);
    for (let at = 0; at < 4; at++) { later(12 * 60 * MINUTE); await poll(t); }
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await state(t)).toMatchObject({ lastErrorCode: "drive_off" });
    expect(await state(t)).not.toHaveProperty("signInRefusedAt");
  });
});

describe("one sync at a time", () => {
  it("a second timer while one runs starts nothing", async () => {
    const t = backend();
    await t.mutation(fns.poll, {});
    await t.mutation(fns.poll, {});
    expect((await everything(t)).jobs).toHaveLength(1);
    await finish(t);
    expect(drive.requests("startToken")).toHaveLength(1);
    expect((await state(t)).leaseId).toBeUndefined();
  });

  it("a nightly walk asked for during a sync is not forgotten", async () => {
    let armed = true;
    const t: T = backend({ after: async name => { if (name === "finishWalk" && armed) { armed = false; await t.mutation(fns.nightly, {}); } } });
    await poll(t);
    drive.log.length = 0;
    expect((await state(t)).walkDueAt).toBeDefined();
    await nextPoll(t);
    expect(drive.requests("startToken")).toHaveLength(1);
    expect((await state(t)).walkDueAt).toBeUndefined();
  });

  it("a run whose lease was taken over writes nothing more", async () => {
    let taken: unknown = null;
    const t: T = backend({
      before: async name => {
        if (name !== "saveListing" || taken) return;
        await t.run(async ctx => { await ctx.db.patch((await ctx.db.query("driveIndexState").first())!._id, { leaseId: "someone-else", leaseUntil: Date.now() + INDEX_LEASE_MS }); });
        const { jobs: _, ...data } = await everything(t);
        taken = data;
      },
    });
    await poll(t);
    const { jobs: _, ...after } = await everything(t);
    expect(after).toEqual(taken);
    expect(await rows(t)).toEqual([]);
  });

  const item = { kind: "file" as const, id: PHOTO, file: fileFacts(PHOTO), folderName: "", folderDepth: 0 };
  const batchWrites: Array<[string, (t: T, leaseId: string) => Promise<unknown>, unknown]> = [
    ["begin", (t, leaseId) => t.mutation(fns.begin, { leaseId, libraryKey: "another" }), "lost"],
    ["refuseRoot", (t, leaseId) => t.mutation(fns.refuseRoot, { leaseId }), "lost"],
    ["startWalk", (t, leaseId) => t.mutation(fns.startWalk, { leaseId, token: "change-9", rootId: TOP }), "lost"],
    ["saveListing", (t, leaseId) => t.mutation(fns.saveListing, { leaseId, folderId: TOP, name: "", path: "", depth: 0, pageToken: null, nextPageToken: null, nameless: false, items: [item] }), "lost"],
    ["dropFolder", (t, leaseId) => t.mutation(fns.dropFolder, { leaseId, folderId: EVENTS }), "lost"],
    ["folderTrouble", (t, leaseId) => t.mutation(fns.folderTrouble, { leaseId, folderId: TOP, pageToken: null, trouble: "unknown" }), "lost"],
    ["settleUnmet", (t, leaseId) => t.mutation(fns.settleUnmet, { leaseId, items: [{ kind: "out", id: PHOTO }], gaveUp: false }), "lost"],
    ["finishWalk", (t, leaseId) => t.mutation(fns.finishWalk, { leaseId }), "lost"],
    ["saveChanges", (t, leaseId) => t.mutation(fns.saveChanges, { leaseId, pageToken: "change-0", nextToken: "change-9", caughtUp: true, owesWalk: true, items: [item] }), "lost"],
    ["feedTrouble", (t, leaseId) => t.mutation(fns.feedTrouble, { leaseId, pageToken: "change-0", refused: true }), "lost"],
    ["openedRoot", (t, leaseId) => t.mutation(fns.openedRoot, { leaseId }), "lost"],
    ["refuseSignIn", (t, leaseId) => t.mutation(fns.refuseSignIn, { leaseId }), "lost"],
    ["continueRun", (t, leaseId) => t.mutation(fns.continueRun, { leaseId, run: 1, walked: false }), null],
    ["stop", (t, leaseId) => t.mutation(fns.stop, { leaseId, code: "network" }), null],
    ["savePreview", (t, leaseId) => t.mutation(fns.savePreview, { leaseId, driveFileId: PHOTO, md5: "0".repeat(32), outcome: { kind: "gone" } }), false],
  ];
  it.each(batchWrites)("%s writes nothing under another lease or one that ran out", async (_, write, answer) => {
    const t = await indexed();
    const id = (await state(t))._id;
    // A walk under way, so that every one of them would have something to do.
    await t.run(ctx => ctx.db.patch(id, { leaseId: "mine", leaseUntil: Date.now() + 1000, walkNumber: 2, walk: { token: "change-0", folders: 1 } }));
    await t.run(async ctx => { await ctx.db.patch((await ctx.db.query("driveFolders").withIndex("by_folderId", q => q.eq("folderId", TOP)).unique())!._id, { seenWalk: 2, state: "queued" }); });
    await t.run(async ctx => { for (const file of await ctx.db.query("driveFiles").take(9)) await ctx.db.patch(file._id, { md5: "0".repeat(32) }); });
    const before = await everything(t);
    expect(await write(t, "not-mine")).toBe(answer);
    expect(await everything(t)).toEqual(before);
    later(1000);
    expect(await write(t, "mine")).toBe(answer);
    expect(await everything(t)).toEqual(before);
  });

  it("every batch renews the lease", async () => {
    const until: number[] = [];
    const t: T = backend({ after: async name => { if (["begin", "startWalk", "saveListing", "finishWalk", "saveChanges"].includes(name)) { until.push((await state(t)).leaseUntil! - Date.now()); later(MINUTE / 2); } } });
    await poll(t);
    expect(until.length).toBeGreaterThan(5);
    // Read a moment after the write, so a little less than the whole lease is left.
    for (const left of until) { expect(left).toBeGreaterThan(INDEX_LEASE_MS - 5_000); expect(left).toBeLessThanOrEqual(INDEX_LEASE_MS); }
  });

  it("a crashed sync is taken over when its lease runs out, with the walk it owed", async () => {
    const death = dying("saveListing", 2);
    const t = backend({ before: death.before });
    await poll(t);
    death.revive();
    expect(await state(t)).toMatchObject({ walk: { token: "change-0" }, leaseId: expect.any(String) });
    const dead = (await state(t)).leaseId;
    await nextPoll(t);
    expect((await state(t)).leaseId).toBe(dead); // still held
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect((await state(t)).walk).toBeUndefined();
    expect(drive.requests("startToken")).toHaveLength(1); // the same walk, not a new one
  });

  it.each<[string, () => void, string[]]>([
    ["begin", () => { vi.stubEnv("MEDIA_DRIVE_TEST_FOLDER_ID", EVENTS); }, [ROBOT, VIDEO, PNG]],
    ["settleUnmet", () => { drive.update(ROBOT, { parents: [OUT] }); }, [PHOTO, VIDEO, PNG]],
    ["finishWalk", () => { drive.update(ROBOT, { parents: [OUT] }); }, [PHOTO, VIDEO, PNG]],
    ["refuseRoot", () => { drive.update(TOP, { readable: false }); }, []],
  ])("a sync that dies in %s, before or after it was saved, is finished by the next one", async (name, change, expected) => {
    for (const moment of ["before", "after"] as const) {
      let armed = false, dead = false;
      const die = () => { dead = true; throw new Error("the process died"); };
      const t = await indexed({ before: call => { if (dead || (armed && moment === "before" && call === name)) die(); }, after: call => { if (armed && moment === "after" && call === name) die(); } });
      await insertRows(t, 120, { seenWalk: 1 });
      const undo = new Map([...drive.items].map(([id, item]) => [id, structuredClone(item)] as [string, FakeDriveItem]));
      change();
      armed = true;
      await nightly(t);
      expect(dead).toBe(true);
      expect((await state(t)).leaseId).toBeDefined();
      armed = dead = false;
      later(INDEX_LEASE_MS);
      await poll(t);
      expect(await shown(t)).toEqual(sorted(...expected));
      expect((await state(t)).leaseId).toBeUndefined();
      expect((await state(t)).walk).toBeUndefined();
      drive.items.clear();
      for (const [id, item] of undo) drive.items.set(id, item);
      vi.stubEnv("MEDIA_DRIVE_TEST_FOLDER_ID", TOP);
    }
  });

  it("a fault in our own code is recorded, seen by a developer and gives the lease back", async () => {
    let once = true;
    const t = backend({ before: name => { if (name === "startWalk" && once) { once = false; throw new Error("a bug"); } } });
    await poll(t);
    expect(await state(t)).toMatchObject({ lastErrorCode: "unknown" });
    expect((await state(t)).leaseId).toBeUndefined();
    expect(await faults(t)).toBe(1);
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(...ALL));
    expect(await faults(t)).toBe(1);
  });
});

describe("previews", () => {
  const thumbnails = () => drive.requests("thumbnail").length;

  it("are kept without the data inside them, with their own size", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    const t = await indexed();
    const file = (await row(t, PHOTO))!;
    expect(file).toMatchObject({ thumbState: "ready", thumbWidth: 400, thumbHeight: 300, width: 4000, height: 3000 });
    const { type, stored } = await t.run(async ctx => { const blob = (await ctx.storage.get(file.thumbStorageId!))!; return { type: blob.type, stored: await blob.arrayBuffer() }; });
    expect(type).toBe("image/jpeg");
    expect(stored.byteLength).toBeLessThan(PREVIEW.length);
    expect(Buffer.from(stored).toString("latin1")).not.toContain("SECRET");
  });

  it("send the access token to Google's picture host only, and only for files in the library", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    drive.update(ROBOT, { thumb: PREVIEW, raw: { thumbnailLink: "https://pictures.example.invalid/x=s220" } });
    drive.update(OUTSIDE, { thumb: PREVIEW });
    const t = backend();
    await poll(t);
    expect(drive.requests("thumbnail").map(request => request.id)).toEqual([`${PHOTO}=s400`]);
    expect([...new Set(drive.log.map(request => request.host))].sort()).toEqual(["lh3.googleusercontent.com", "oauth2.googleapis.com", "www.googleapis.com"]);
    expect(await row(t, ROBOT)).toMatchObject({ removed: false, thumbState: "none", thumbTries: 1 });
  });

  it("are made again for a new version only, and the old picture is deleted", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    const t = await indexed();
    const old = (await row(t, PHOTO))!.thumbStorageId;
    drive.edit(PHOTO, { name: "renamed.jpg", parents: [EVENTS] });
    await nextPoll(t);
    await nightly(t);
    expect(thumbnails()).toBe(0);
    expect((await row(t, PHOTO))!.thumbStorageId).toBe(old);
    drive.edit(PHOTO, { content: bytes("photo, edited") }); // Google still hands out the picture of the old version
    await nextPoll(t);
    expect(thumbnails()).toBe(0);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "none", thumbTries: 0 });
    drive.update(PHOTO, { thumb: canvasJpeg(300, 400) });
    await nextPoll(t);
    expect(thumbnails()).toBe(1);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready", thumbWidth: 300, thumbHeight: 400 });
    expect((await pictures(t)).map(file => file._id)).toEqual([(await row(t, PHOTO))!.thumbStorageId]);
    expect((await row(t, PHOTO))!.thumbStorageId).not.toBe(old);
  });

  it.each<[string, () => void]>([
    ["Google has none yet", () => undefined],
    ["it is not a picture", () => drive.update(PHOTO, { thumb: bytes("<html>") })],
    ["it is too big", () => drive.update(PHOTO, { thumb: canvasJpeg(400, 300, ...Array.from({ length: 4 }, () => jpegSegment(0xe1, new Uint8Array(60_000)))) })],
    ["the picture host fails", () => { drive.update(PHOTO, { thumb: PREVIEW }); drive.inject(request => request.kind === "thumbnail", offline, 1); }],
    ["the picture host sends us elsewhere", () => { drive.update(PHOTO, { thumb: PREVIEW }); drive.inject(request => request.kind === "thumbnail", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.invalid/" } }), 1); }],
  ])("that fail because %s leave the file in the library, and a later try works", async (_, trouble) => {
    trouble();
    const t = await indexed();
    expect(await row(t, PHOTO)).toMatchObject({ removed: false, thumbState: "none", thumbTries: 1 });
    expect(await pictures(t)).toEqual([]);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    drive.update(PHOTO, { thumb: PREVIEW });
    await nextPoll(t);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready", thumbTries: 2 });
  });

  it("are given up after a few tries for one version, and tried again for the next", async () => {
    const t = await indexed();
    let tries = 1;
    for (let at = 0; at < MAX_PREVIEW_TRIES + 3; at++) {
      await nextPoll(t);
      expect((await row(t, PHOTO))!.thumbTries - tries).toBeLessThanOrEqual(1); // never twice in one update
      tries = (await row(t, PHOTO))!.thumbTries;
      later(DAY_MS);
    }
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "failed", thumbTries: MAX_PREVIEW_TRIES, removed: false });
    drive.log.length = 0;
    await nextPoll(t);
    expect(drive.log.some(looksAt(PHOTO))).toBe(false);
    drive.edit(PHOTO, { content: bytes("another version"), thumb: PREVIEW });
    await nextPoll(t);
    await nextPoll(t); // a new version waits for its preview
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready", thumbTries: 1 });
  });

  it("that are retried are a small number in one update", async () => {
    for (let at = 0; at < 30; at++) drive.addFile(`fileMore${String(at).padStart(8, "0")}`, TOP, bytes(`more ${at}`));
    const t = await indexed();
    expect((await rows(t)).every(file => file.thumbTries === 1)).toBe(true);
    await nextPoll(t);
    expect((await rows(t)).filter(file => file.thumbTries === 2)).toHaveLength(PREVIEW_RETRIES_PER_RUN);
  });

  it("that the picture host refuses with 401 cost that file one try, and stop neither the update nor the others", async () => {
    withPreviews();
    drive.inject(request => request.kind === "thumbnail" && request.id.startsWith(PHOTO), () => driveError(401, "authError"), 1);
    const t = await indexed();
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "none", thumbTries: 1 });
    expect((await rows(t)).filter(file => file.thumbState === "ready")).toHaveLength(3);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    await nextPoll(t);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready" });
  });

  it.each<[string, () => Response]>([["the connection to the picture host fails", offline], ["the picture host says we ask too often", () => driveError(429, "rateLimitExceeded")]])("stop for this update when %s, and no file loses a try", async (_, answer) => {
    for (let at = 0; at < 30; at++) drive.addFile(`fileMore${String(at).padStart(8, "0")}`, TOP, bytes(`more ${at}`));
    for (const id of drive.tree(TOP)) drive.update(id, { thumb: PREVIEW });
    drive.inject(request => request.kind === "thumbnail", answer, 10_000);
    const t = await indexed();
    for (let at = 0; at < 12; at++) { drive.log.length = 0; await nextPoll(t); expect(thumbnails()).toBeLessThanOrEqual(LOOKS_AT_ONCE); }
    expect((await rows(t)).every(file => file.thumbState === "none" && file.thumbTries === 0)).toBe(true);
    expect((await state(t)).lastErrorCode).toBeUndefined();
    drive.calm();
    await nextPoll(t);
    await nextPoll(t);
    expect((await rows(t)).every(file => file.thumbState === "ready")).toBe(true);
  });

  it("belong to one version: a file that changes while its preview is fetched or saved does not get the old one", async () => {
    // Fetched: Drive already has a newer version than the index.
    drive.update(PHOTO, { thumb: PREVIEW });
    let armed = true;
    const swap = () => { armed = false; drive.update(PHOTO, { content: bytes("newer") }); };
    const t = backend({ after: name => { if (armed && name === "finishWalk") swap(); } });
    await poll(t);
    expect(thumbnails()).toBe(0);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "none", thumbTries: 1 });
    // Saved: the index has a newer version than the picture that comes in.
    const leaseId = "mine";
    await t.run(async ctx => { await ctx.db.patch((await ctx.db.query("driveIndexState").first())!._id, { leaseId, leaseUntil: Date.now() + MINUTE }); });
    const storageId = await t.run(ctx => ctx.storage.store(new Blob([PREVIEW], { type: "image/jpeg" })));
    const save = (md5: string) => t.mutation(fns.savePreview, { leaseId, driveFileId: PHOTO, md5, outcome: { kind: "picture", storageId, width: 400, height: 300 } });
    expect(await save("f".repeat(32))).toBe(false);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "none" });
    expect(await save((await row(t, PHOTO))!.md5)).toBe(true);
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "ready", thumbStorageId: storageId });
  });

  it("wider or higher than 1,024 pixels are not kept", async () => {
    drive.update(PHOTO, { thumb: canvasJpeg(1025, 300) });
    drive.update(ROBOT, { thumb: canvasJpeg(1024, 1024) });
    const t = await indexed();
    expect(await row(t, PHOTO)).toMatchObject({ thumbState: "none", thumbTries: 1 });
    expect(await row(t, ROBOT)).toMatchObject({ thumbState: "ready", thumbWidth: 1024 });
    expect(await pictures(t)).toHaveLength(1);
  });

  it.each(["the file", "the lease"])("are deleted again when %s is gone by the time the picture is stored", async gone => {
    drive.update(PHOTO, { thumb: PREVIEW });
    const t: T = backend({
      before: async name => {
        if (name !== "savePreview" || (await pictures(t)).length === 0) return;
        await t.run(async ctx => {
          if (gone === "the lease") await ctx.db.patch((await ctx.db.query("driveIndexState").first())!._id, { leaseId: "someone-else" });
          else for (const file of await ctx.db.query("driveFiles").take(9)) await ctx.db.patch(file._id, { removed: true });
        });
      },
    });
    await poll(t);
    expect(drive.requests("thumbnail")).toHaveLength(1);
    expect(await pictures(t)).toEqual([]);
  });

  it("stay when only the answer to saving them was lost", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    let once = true;
    const t: T = backend({ after: async name => { if (name === "savePreview" && once && (await pictures(t)).length > 0) { once = false; throw new Error("lost"); } } });
    await poll(t);
    expect((await pictures(t)).map(file => file._id)).toEqual([(await row(t, PHOTO))!.thumbStorageId]);
  });

  it("find out that a file has left the library", async () => {
    const t = await indexed();
    drive.update(PHOTO, { parents: [OUT] });
    await nextPoll(t);
    expect(await shown(t)).toEqual(sorted(ROBOT, VIDEO, PNG));
    expect(drive.requests("startToken")).toHaveLength(1); // what else moved with it is found by a full walk
  });
});

describe("removed files", () => {
  const copyOf = (t: T, driveFileId: string) => t.run(async ctx => {
    const authUserId = await ctx.db.insert("users", { email: "a@example.invalid" });
    const createdBy: Id<"appUsers"> = await ctx.db.insert("appUsers", { authUserId, email: "a@example.invalid", name: "A", role: "coach", travelLead: false, financialEdit: false, active: true });
    return ctx.db.insert("mediaAssets", { source: "drive", driveFileId, driveMd5: "0".repeat(32), name: "x.jpg", mimeType: "image/jpeg", kind: "image", bytes: 1, backend: "convex", state: "ready", createdBy, createdAt: 0 });
  });

  it("are hidden at once with their picture gone, and deleted 7 days later unless a copy was made of them", async () => {
    for (const id of [PHOTO, ROBOT]) drive.update(id, { thumb: PREVIEW });
    const t = await indexed();
    await copyOf(t, ROBOT);
    for (const id of [PHOTO, ROBOT]) drive.edit(id, { trashed: true });
    await nextPoll(t);
    for (const id of [PHOTO, ROBOT]) {
      expect(await row(t, id)).toMatchObject({ removed: true, thumbState: "none", purgeAfter: expect.any(Number) });
      expect((await row(t, id))!.thumbStorageId).toBeUndefined();
    }
    expect(await pictures(t)).toEqual([]);
    later(PURGE_AFTER_MS - 60 * MINUTE);
    await nightly(t);
    expect(await rows(t)).toHaveLength(4);
    later(60 * MINUTE);
    await nightly(t);
    expect((await rows(t)).map(file => file.driveFileId).sort()).toEqual(sorted(ROBOT, VIDEO, PNG));
    expect(await row(t, ROBOT)).toMatchObject({ removed: true });
  });

  it("are deleted batch by batch", async () => {
    const t = await indexed();
    await insertRows(t, 230, { removed: true, purgeAfter: Date.now() });
    await nightly(t);
    expect((await rows(t)).map(file => file.driveFileId).sort()).toEqual(sorted(...ALL));
  });

  it("that come back get a new preview", async () => {
    drive.update(PHOTO, { thumb: PREVIEW });
    const t = await indexed();
    drive.edit(PHOTO, { trashed: true });
    await nextPoll(t);
    drive.edit(PHOTO, { trashed: false });
    await nextPoll(t);
    expect(await row(t, PHOTO)).toMatchObject({ removed: false, thumbState: "ready" });
    expect((await row(t, PHOTO))!.purgeAfter).toBeUndefined();
  });
});
