/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { exportPKCS8, generateKeyPair } from "jose";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { driveSearchTerms, driveSearchText, INDEX_REFRESHES_PER_HOUR, libraryError } from "../lib/mediaLibrary";
import { HOUR_MS } from "../lib/mediaUpload";
import { driveError, FAKE_DRIVE, FakeDrive, type FakeDriveRequest } from "../../testDriveFake";
import { cameraJpeg } from "../../testImageBytes";
import { driveSourceRemoved } from "./driveIndex";

// What people see of the Drive index (milestones/M5a.md, IMPLEMENTATION.md 3.5 and 6.5). Which role may call what is also checked, for every role,
// in convex/mediaMatrix.test.ts. How the index is filled is driveIndex.test.ts; here most rows are put straight in the table.

const modules = import.meta.glob("/convex/**/*.ts");
const { driveId, testFolderId: TOP } = FAKE_DRIVE;
const EVENTS = "folderEvents0000001", DAY = "folderDayOne0000001", EMPTY = "folderEmpty0000001", PHOTO = "filePhoto00000001";

let key = "";
beforeAll(async () => { key = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey); });
let drive: FakeDrive;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
  drive = new FakeDrive();
  drive.addFolder(TOP, driveId);
  drive.addFile(PHOTO, TOP, cameraJpeg(4000, 3000), { name: "kickoff.jpg" });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => drive.fetch(input, init));
  const env = {
    MEDIA_DRIVE_ID: driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: key, MEDIA_DRIVE_TEST_FOLDER_ID: TOP, MEDIA_DRIVE_SCOPE: "test",
    MEDIA_DRIVE_TEAM_CLOUD_URL: "", CONVEX_CLOUD_URL: FAKE_DRIVE.cloudUrl,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const person = async (name: string, role: "editor" | "reviewer" | "admin" | "coach") => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${name}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${name}@example.invalid`, name, role: role === "coach" ? "coach" : "mentor", travelLead: false, financialEdit: false, active: true }));
    if (role !== "coach") await t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: userId, updatedAt: 0 }));
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) };
  };
  return { t, editor: (await person("editor", "editor")).client, admin: (await person("admin", "admin")).client, second: (await person("second", "admin")).client, coach: await person("coach", "coach") };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let made = 0;
type FileFields = Partial<Doc<"driveFiles">>;
/** One indexed file. Its search words are worked out as the sync does. */
async function add({ t }: Fixture, name: string, fields: FileFields = {}): Promise<string> {
  const driveFileId = `fileAdded${String(++made).padStart(8, "0")}`;
  const folderPath = fields.folderPath ?? "";
  await t.run(ctx => ctx.db.insert("driveFiles", {
    driveFileId, driveId, name, folderId: TOP, folderPath, mimeType: "image/jpeg", kind: "image", bytes: 1234, md5: "0".repeat(32), modifiedTime: made, thumbState: "none", thumbTries: 0,
    thumbAfter: 0, removed: false, seenWalk: 1, searchText: driveSearchText(name, folderPath), indexedAt: 0, ...fields,
  }));
  return driveFileId;
}
const addFolder = ({ t }: Fixture, folderId: string, path: string) =>
  t.run(ctx => ctx.db.insert("driveFolders", { folderId, name: path.split(" / ").at(-1)!, path, depth: 1, seenWalk: 1, state: "listed", pages: 1, failures: 0 }));
const page = (numItems = 20, cursor: string | null = null) => ({ paginationOpts: { numItems, cursor } });
const names = (result: { page: Array<{ name: string }> }) => result.page.map(file => file.name);
const errorData = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<string>).data;
};
const finish = ({ t }: Fixture) => t.finishAllScheduledFunctions(() => { vi.advanceTimersByTime(50); });
const DAY_ONE = { folderId: DAY, folderPath: "Events / Day 1" };
const VIDEO = { kind: "video", mimeType: "video/mp4" } as const;

describe("browseIndex", () => {
  it("lists what is in the library, newest first, page by page, by kind and by folder", async () => {
    const f = await fixture();
    await add(f, "a.jpg", { modifiedTime: 10 });
    await add(f, "b.mp4", { modifiedTime: 30, ...VIDEO, ...DAY_ONE });
    await add(f, "c.jpg", { modifiedTime: 20, ...DAY_ONE });
    await add(f, "gone.jpg", { modifiedTime: 40, removed: true, ...DAY_ONE });
    const browse = (args: object) => f.editor.query(api.media.library.browseIndex, { ...page(), ...args });
    expect(names(await browse({}))).toEqual(["b.mp4", "c.jpg", "a.jpg"]);
    expect(names(await browse({ kind: "image" }))).toEqual(["c.jpg", "a.jpg"]);
    expect(names(await browse({ folderId: DAY }))).toEqual(["b.mp4", "c.jpg"]);
    expect(names(await browse({ folderId: DAY, kind: "video" }))).toEqual(["b.mp4"]);
    expect(names(await browse({ folderId: "folderUnknown0001" }))).toEqual([]);
    const first = await browse(page(2));
    expect(names(first)).toEqual(["b.mp4", "c.jpg"]);
    expect(names(await browse(page(2, first.continueCursor)))).toEqual(["a.jpg"]);
  });

  it("gives exactly the agreed facts, with an address for the preview but never a storage id, checksum or drive", async () => {
    const f = await fixture();
    const thumbStorageId = await f.t.run(ctx => ctx.storage.store(new Blob(["picture"])));
    const id = await add(f, "match.mp4", { ...VIDEO, ...DAY_ONE, width: 1920, height: 1080, durationMs: 9000, modifiedTime: 77, thumbState: "ready", thumbStorageId, thumbWidth: 400, thumbHeight: 225 });
    const [file] = (await f.editor.query(api.media.library.browseIndex, page())).page;
    expect(file).toEqual({
      driveFileId: id, name: "match.mp4", folder: "Events / Day 1", folderId: DAY, kind: "video", bytes: 1234, width: 1920, height: 1080, durationMs: 9000, modifiedTime: 77,
      thumbnail: { url: expect.stringMatching(/^https:/), width: 400, height: 225 },
    });
    const bare = await add(f, "bare.jpg", { modifiedTime: 99 });
    expect((await f.editor.query(api.media.library.browseIndex, page())).page[0]).toMatchObject({ driveFileId: bare, width: null, height: null, durationMs: null, thumbnail: null });
  });

  it.each([0, 51, 1.5])("refuses a page of %s", async numItems => {
    const f = await fixture();
    const message = "The Team Library could not load. Reload the page and try again.";
    expect(await errorData(f.editor.query(api.media.library.browseIndex, page(numItems)))).toBe(message);
    expect(await errorData(f.editor.query(api.media.library.searchIndex, { ...page(numItems), text: "x" }))).toBe(message);
  });
});

describe("searchIndex", () => {
  it("finds files by words of their name and folders, also by kind and folder, and never a removed one", async () => {
    const f = await fixture();
    await add(f, "IMG_2034.jpg", DAY_ONE);
    await add(f, "RobotReveal.jpg", { folderPath: "Kickoff 2026", folderId: EVENTS });
    await add(f, "robot-lift.mp4", { ...VIDEO, ...DAY_ONE });
    await add(f, "robot-old.jpg", { removed: true });
    const search = async (text: string, extra: object = {}) => names(await f.editor.query(api.media.library.searchIndex, { ...page(), text, ...extra })).sort();
    expect(await search("2034")).toEqual(["IMG_2034.jpg"]);
    for (const typed of ["IMG_2034.jpg", "IMG2034", "img2034", "IMG2034.jpg", "img 2034"]) expect(await search(typed)).toEqual(["IMG_2034.jpg"]);
    expect(await search("robot")).toEqual(["RobotReveal.jpg", "robot-lift.mp4"]);
    expect(await search("REVEAL")).toEqual(["RobotReveal.jpg"]);
    expect(await search("kickoff")).toEqual(["RobotReveal.jpg"]);
    expect(await search("robot", { kind: "video" })).toEqual(["robot-lift.mp4"]);
    expect(await search("robot", { folderId: EVENTS })).toEqual(["RobotReveal.jpg"]);
    expect(await search("robot", { folderId: EVENTS, kind: "video" })).toEqual([]);
  });

  it.each(["", "   ", "-- / __", "x".repeat(5000), "\ud83d", `${"y".repeat(499)}🤖`, `${"z ".repeat(49)}zz🤖🤖`])("copes with odd text (%#)", async text => {
    const f = await fixture();
    await add(f, "a.jpg");
    expect(await f.editor.query(api.media.library.searchIndex, { ...page(), text })).toMatchObject({ page: [], isDone: true });
  });

  it("never searches for half a character, whatever is typed and wherever it is cut", () => {
    for (const before of [0, 97, 98, 99, 100, 498, 499, 500]) for (const text of [`${"a".repeat(before)}\u{20000}\u{20000}\u{20000}`, `${"a ".repeat(before)}\ud840 \udc00b`, `${"a".repeat(before)}\ud840b`]) {
      expect(driveSearchTerms(text)).not.toMatch(/\p{Surrogate}/u);
      expect(driveSearchText(text, text)).not.toMatch(/\p{Surrogate}/u);
    }
  });

  it("cuts names into words the way people look for them", () => {
    expect(driveSearchText("IMG_2034.JPG", "").split(" ")).toEqual(expect.arrayContaining(["img", "2034"]));
    expect(driveSearchText("RobotReveal.jpg", "FRCTeam 2026kickoff").split(" ")).toEqual(expect.arrayContaining(["robotreveal", "robot", "reveal", "frc", "team", "2026", "kickoff"]));
    expect(driveSearchText("a.jpg", "")).toBe("a");
    expect(driveSearchTerms("  Robot_Reveal.jpg ")).toBe("robot reveal");
    expect(driveSearchTerms("IMG2034")).toBe("img2034 img 2034");
    expect(driveSearchTerms("word ".repeat(500)).length).toBeLessThanOrEqual(100);
    expect(driveSearchText(Array.from({ length: 900 }, (_, at) => `w${at}`).join(" "), "").split(" ").length).toBeLessThanOrEqual(200);
  });
});

describe("folders", () => {
  it("lists only folders that hold a photo or video themselves, by path", async () => {
    const f = await fixture();
    for (const [id, path] of [[DAY, "Events / Day 1"], [EVENTS, "Events"], [EMPTY, "Awards"], [TOP, ""]] as const) await addFolder(f, id, path);
    await add(f, "a.jpg");
    await add(f, "b.jpg", DAY_ONE);
    await add(f, "gone.jpg", { folderId: EMPTY, removed: true });
    expect(await f.editor.query(api.media.library.folders, {})).toEqual([{ folderId: "top", name: "", path: "" }, { folderId: DAY, name: "Day 1", path: "Events / Day 1" }]);
  });
});

describe("the library's own top folder", () => {
  it.each(["test", "team"])("is called top everywhere in scope %s, so the Shared Drive's id is never given out", async scope => {
    vi.stubEnv("MEDIA_DRIVE_SCOPE", scope);
    vi.stubEnv("MEDIA_DRIVE_TEAM_CLOUD_URL", FAKE_DRIVE.cloudUrl);
    const topId = scope === "team" ? driveId : TOP;
    const f = await fixture();
    await addFolder(f, topId, "");
    await addFolder(f, DAY, "Events / Day 1");
    await add(f, "robot.jpg", { folderId: topId });
    await add(f, "robot.mp4", { ...DAY_ONE, ...VIDEO });
    const { library } = api.media;
    const answers = [
      await f.editor.query(library.browseIndex, page()), await f.editor.query(library.searchIndex, { ...page(), text: "robot" }), await f.editor.query(library.folders, {}), await f.editor.query(library.indexStatus, {}),
      await f.editor.query(library.browseIndex, { ...page(), folderId: "top" }), await f.editor.query(library.searchIndex, { ...page(), text: "robot", folderId: "top" }),
    ] as const;
    expect(JSON.stringify(answers)).not.toContain(topId);
    expect(JSON.stringify(answers)).not.toContain(driveId);
    expect(answers[0].page.map(file => file.folderId).sort()).toEqual([DAY, "top"].sort());
    expect(answers[2].map(folder => folder.folderId)).toEqual(["top", DAY]);
    expect([names(answers[4]), names(answers[5])]).toEqual([["robot.jpg"], ["robot.jpg"]]);
    expect(names(await f.editor.query(library.browseIndex, { ...page(), folderId: "top", kind: "video" }))).toEqual([]);
  });
});

describe("while Drive is not set up", () => {
  it.each(["MEDIA_DRIVE_ID", "MEDIA_DRIVE_SA_KEY", "MEDIA_DRIVE_SCOPE"])("without %s nothing is listed, found or named, although the index still holds it", async name => {
    const f = await fixture();
    await addFolder(f, DAY, "Events / Day 1");
    await add(f, "robot.jpg", DAY_ONE);
    vi.stubEnv(name, "");
    const { library } = api.media;
    const empty = { page: [], isDone: true, continueCursor: "" };
    expect(await f.editor.query(library.browseIndex, page())).toEqual(empty);
    expect(await f.editor.query(library.browseIndex, { ...page(), folderId: DAY, kind: "image" })).toEqual(empty);
    expect(await f.editor.query(library.searchIndex, { ...page(), text: "robot" })).toEqual(empty);
    expect(await f.editor.query(library.folders, {})).toEqual([]);
    expect(await f.editor.query(library.indexStatus, {})).toEqual({ state: "off" });
  });
});

describe("indexStatus and refreshIndex", () => {
  type Status = FunctionReturnType<typeof api.media.library.indexStatus>;
  const status = (f: Fixture): Promise<Status> => f.editor.query(api.media.library.indexStatus, {});
  const refresh = (f: Fixture, client = f.admin) => client.mutation(api.media.library.refreshIndex, {});

  it("say how the library stands, from nothing to ready", async () => {
    const f = await fixture();
    expect(await status(f)).toEqual({ state: "notIndexed", updating: false, failed: false, folderUnavailable: false });
    expect(await refresh(f)).toBeNull();
    expect(await status(f)).toEqual({ state: "notIndexed", updating: true, failed: false, folderUnavailable: false });
    await finish(f);
    const ready = await status(f);
    expect(ready).toEqual({ state: "ready", updatedAt: expect.any(Number), updating: false, failed: false, folderUnavailable: false });
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual(["kickoff.jpg"]);
    expect(await f.editor.query(api.media.library.folders, {})).toEqual([{ folderId: "top", name: "", path: "" }]);
  });

  it("say when the last update failed, and when the folder itself cannot be opened", async () => {
    const f = await fixture();
    await refresh(f);
    await finish(f);
    drive.inject(request => request.kind === "metadata", () => new Response("<html>"), 1);
    await refresh(f);
    await finish(f);
    expect(await status(f)).toMatchObject({ state: "ready", failed: true, folderUnavailable: false });
    drive.update(TOP, { readable: false });
    await refresh(f);
    await finish(f);
    expect(await status(f)).toMatchObject({ state: "ready", failed: true, folderUnavailable: true });
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual([]);
  });

  it.each<[string, FakeDriveRequest["kind"], () => Response]>([
    ["the sign-in", "token", () => driveError(400, "invalid_grant")], ["every request", "metadata", () => driveError(403, "accessNotConfigured")],
  ])("say that the library cannot be opened when Google has refused %s for a day, until it is good again", async (_, kind, answer) => {
    const f = await fixture();
    await refresh(f);
    await finish(f);
    drive.inject(request => request.kind === kind, answer, 1_000);
    const poll = async (ms: number) => { vi.setSystemTime(Date.now() + ms); await f.t.mutation(internal.media.driveIndex.poll, {}); await finish(f); };
    await poll(0);
    expect(await status(f)).toMatchObject({ state: "ready", failed: true, folderUnavailable: false });
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual(["kickoff.jpg"]);
    await poll(24 * HOUR_MS);
    expect(await status(f)).toEqual({ state: "notIndexed", updating: false, failed: true, folderUnavailable: true });
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual([]);
    drive.calm();
    await poll(HOUR_MS);
    expect(await status(f)).toMatchObject({ state: "ready", failed: false, folderUnavailable: false });
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual(["kickoff.jpg"]);
  });

  it("read the whole folder again, also what the changes did not say", async () => {
    const f = await fixture();
    await refresh(f);
    await finish(f);
    drive.addFile("fileQuiet00000001", TOP, cameraJpeg(), { name: "quiet.jpg", modifiedTime: "2026-01-01T00:00:00.000Z" });
    await refresh(f);
    await finish(f);
    expect(names(await f.editor.query(api.media.library.browseIndex, page()))).toEqual(["kickoff.jpg", "quiet.jpg"]);
  });

  it("refuse, in words, while Drive is off here", async () => {
    vi.stubEnv("MEDIA_DRIVE_ID", "");
    const f = await fixture();
    expect(await status(f)).toEqual({ state: "off" });
    expect(await errorData(refresh(f))).toEqual(libraryError("index_off").data);
    expect(await f.t.run(ctx => ctx.db.query("driveIndexState").take(1))).toEqual([]);
  });

  it("refuse while an update is running, without using up the limit", async () => {
    const f = await fixture();
    await refresh(f);
    for (let at = 0; at < INDEX_REFRESHES_PER_HOUR + 1; at++) expect(await errorData(refresh(f, f.second))).toEqual(libraryError("index_busy").data);
    await finish(f);
    expect(await refresh(f, f.second)).toBeNull();
    await finish(f);
  });

  it("say in these words that the hourly limit is reached", () => {
    expect(libraryError("index_limit").data.message).toBe("Check now has been used too many times this hour. Try again in an hour; the Team Library also updates by itself.");
  });

  it("are limited for the whole team together, and a refusal starts nothing", async () => {
    const f = await fixture();
    for (let at = 0; at < INDEX_REFRESHES_PER_HOUR; at++) { await refresh(f, at % 2 ? f.admin : f.second); await finish(f); }
    const before = await f.t.run(ctx => ctx.db.query("driveIndexState").first());
    for (const client of [f.admin, f.second, f.coach.client]) expect(await errorData(refresh(f, client))).toEqual(libraryError("index_limit").data);
    expect(await f.t.run(ctx => ctx.db.query("driveIndexState").first())).toEqual(before);
    vi.setSystemTime(Date.now() + HOUR_MS);
    expect(await refresh(f)).toBeNull();
    await finish(f);
  });
});

describe("the index is only for looking", () => {
  it("snapshot asks Drive, whatever the index says", async () => {
    const f = await fixture();
    // The index still shows a photo that has left the library, and knows the other one under an old name, size and version.
    drive.addFile("fileMovedOut00001", driveId, cameraJpeg());
    for (const driveFileId of ["fileMovedOut00001", PHOTO]) await add(f, "stale.jpg", { driveFileId });
    expect(await errorData(f.editor.action(api.media.library.snapshot, { driveFileId: "fileMovedOut00001" }))).toEqual(libraryError("not_in_library").data);
    const { assetId } = await f.editor.action(api.media.library.snapshot, { driveFileId: PHOTO });
    expect(await f.t.run(ctx => ctx.db.get(assetId))).toMatchObject({ name: "kickoff.jpg", bytes: cameraJpeg(4000, 3000).length });
    // And one the index calls removed is still copied when Drive has it.
    await f.t.run(async ctx => { for (const file of await ctx.db.query("driveFiles").take(5)) await ctx.db.patch(file._id, { removed: true }); });
    expect(await f.editor.action(api.media.library.snapshot, { driveFileId: PHOTO })).toMatchObject({ assetId });
    await finish(f);
  });
});

describe("the note that a copy's source left Drive (A-L7)", () => {
  it.each([["editor", false], ["reviewer", true], ["admin", true]] as const)("%s is told: %s", async (role, told) => {
    const f = await fixture();
    const [gone, there] = [await add(f, "gone.jpg", { removed: true }), await add(f, "there.jpg")];
    const ask = (source: "drive" | "upload", driveFileId?: string) => f.t.run(async ctx => {
      const id: Id<"mediaAssets"> = await ctx.db.insert("mediaAssets", { source, driveFileId, name: "x.jpg", mimeType: "image/jpeg", kind: "image", bytes: 1, backend: "convex", state: "ready", createdBy: f.coach.userId, createdAt: 0 });
      return driveSourceRemoved(ctx, (await ctx.db.get(id))!, role);
    });
    expect(await ask("drive", gone)).toBe(told);
    expect(await ask("drive", there)).toBe(false);
    expect(await ask("drive", "fileNeverIndexed1")).toBe(false); // the index has no word on it
    expect(await ask("upload")).toBe(false);
  });
});
