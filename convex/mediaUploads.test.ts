/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { CHECK_STALE_MS, DAILY_BYTES, MAX_OPEN_SESSIONS, MAX_SWEEP_FAILURES, MAX_VIDEO_BYTES, PART_SIZE, SESSION_MS, SWEEP_BATCH } from "./lib/mediaUpload";
import { newR2Key } from "./lib/r2";
import { FAKE_R2, FAKE_R2_ENV, FakeR2 } from "../testR2Fake";
import { ascii, box, concat, ftyp, good, mdat, u32 } from "../testVideoBytes";

const modules = import.meta.glob("./**/*.ts");
let fake: FakeR2;

beforeEach(() => {
  vi.useFakeTimers();
  fake = new FakeR2();
  vi.stubGlobal("fetch", fake.fetch);
  for (const [name, value] of Object.entries(FAKE_R2_ENV)) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type Who = "editor" | "other" | "none" | "reviewer" | "kid";
async function fixture(phoneUpload?: "editors" | "reviewers" | "adults") {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const person = async (key: string, role: "coach" | "mentor" | "student") => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${key}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: key, role, travelLead: false, financialEdit: false, active: true }));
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
  if (phoneUpload) await t.run(ctx => ctx.db.insert("mediaSettings", { key: "team", flags: { fbMultiPhoto: false, fbStories: false, fbMentionLinks: false }, publishingPaused: false, metaAppLive: false, phoneUpload, updatedBy: coach.userId, updatedAt: Date.now() }));
  const clients: Record<Who, typeof editor.client> = { editor: editor.client, other: other.client, none: none.client, reviewer: reviewer.client, kid: kid.client };
  return { t, clients, ids: { editor: editor.userId, other: other.userId, kid: kid.userId } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const video = (name = "clip.mp4", bytes = 1000, mimeType = "video/mp4") => ({ name, mimeType, bytes });
type ErrorData = { code: string; message: string } | string;
const errorData = async (promise: Promise<unknown>): Promise<ErrorData> => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<ErrorData>).data;
};
const sessionRow = (f: Fixture, id: Id<"uploadSessions">) => f.t.run(ctx => ctx.db.get(id));
const assetRow = (f: Fixture, id: Id<"mediaAssets">) => f.t.run(ctx => ctx.db.get(id));
/** A row whose object is confirmed gone has no key and no sweep time. (toMatchObject cannot assert a missing field.) */
const objectGone = (row: Doc<"mediaAssets"> | null) => { expect(row).not.toBeNull(); expect(row!.r2Key).toBeUndefined(); expect(row!.deleteAfter).toBeUndefined(); };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Starts an upload as `who`, with a helper that does what the browser does with the part URLs. */
async function begin(f: Fixture, who: Who = "editor", file = video()) {
  const started = await f.clients[who].action(api.media.uploads.start, file);
  const upload = async (bytesByPart: Uint8Array[]) => {
    const numbers = bytesByPart.map((_, index) => index + 1);
    const { urls } = await f.clients[who].action(api.media.uploads.partUrls, { sessionId: started.sessionId, partNumbers: numbers });
    for (const { partNumber, url } of urls) expect((await fake.putPart(url, bytesByPart[partNumber - 1])).status).toBe(200);
  };
  return { ...started, upload };
}
const finishScheduled = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);

describe("uploads.start", () => {
  it("opens a session and an uploading asset, and returns nothing server-only", async () => {
    const f = await fixture();
    const started = await f.clients.editor.action(api.media.uploads.start, video("Spring Kickoff.mp4", 20 * 1024 * 1024));
    expect(Object.keys(started).sort()).toEqual(["assetId", "expiresAt", "partCount", "partSize", "sessionId"]);
    expect(started.partSize).toBe(PART_SIZE);
    expect(started.partCount).toBe(3);
    const session = (await sessionRow(f, started.sessionId))!;
    const asset = (await assetRow(f, started.assetId))!;
    expect(session).toMatchObject({ userId: f.ids.editor, state: "uploading", partCount: 3, bytes: 20 * 1024 * 1024 });
    expect(asset).toMatchObject({ source: "upload", kind: "video", backend: "r2", state: "uploading", createdBy: f.ids.editor, name: "Spring Kickoff.mp4", bytes: 20 * 1024 * 1024 });
    expect(asset.r2Key).toMatch(/^v\/[0-9a-f]{32}$/);
    expect(asset.r2Key).toBe(session.r2Key);
    expect(JSON.stringify(started)).not.toContain(asset.r2Key!);
    expect(JSON.stringify(started)).not.toContain(session.r2UploadId);
    expect(started.expiresAt - Date.now()).toBeLessThanOrEqual(SESSION_MS);
    expect(fake.openUploadCount()).toBe(1);
  });

  it("uses a different random key each time and keeps names plain", async () => {
    const f = await fixture();
    const a = await f.clients.editor.action(api.media.uploads.start, video("../../etc/passwd‮.mp4"));
    expect((await assetRow(f, a.assetId))!.name).toBe("passwd.mp4");
    await f.clients.editor.action(api.media.uploads.abort, { sessionId: a.sessionId });
    await f.clients.editor.action(api.media.uploads.start, video("x.mp4"));
    const keys = fake.log.filter(r => r.method === "POST" && "uploads" in r.query).map(r => r.key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it.each([
    ["an image", video("a.jpg", 100, "image/jpeg")], ["webm", video("a.webm", 100, "video/webm")], ["an odd type string", video("a.mp4", 100, "video/mp4; codecs=x")],
    ["a script type", video("a.mp4", 100, "text/html")], ["an empty type", video("a.mp4", 100, "")],
  ])("refuses %s with type_not_allowed and never reaches R2", async (_name, file) => {
    const f = await fixture();
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, file))).toMatchObject({ code: "type_not_allowed" });
    expect(fake.log).toHaveLength(0);
  });

  it.each([[0], [-5], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])("refuses the size %s", async bytes => {
    const f = await fixture();
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video("a.mp4", bytes)))).toMatchObject({ code: "size_mismatch" });
    expect(fake.log).toHaveLength(0);
  });

  it("refuses above the cap with too_large, and allows exactly the cap", async () => {
    const f = await fixture();
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video("a.mp4", MAX_VIDEO_BYTES + 1)))).toMatchObject({ code: "too_large" });
    expect(fake.log).toHaveLength(0);
    const ok = await f.clients.editor.action(api.media.uploads.start, video("a.mp4", MAX_VIDEO_BYTES));
    expect(ok.partCount).toBe(Math.ceil(MAX_VIDEO_BYTES / PART_SIZE));
  });

  it("is open to Editor and up, and refuses everyone else before touching R2", async () => {
    const f = await fixture();
    expect(await errorData(f.clients.none.action(api.media.uploads.start, video()))).toBe("You do not have access to this. Ask a Coach.");
    expect(fake.log).toHaveLength(0);
    await f.clients.reviewer.action(api.media.uploads.start, video());
    await f.clients.kid.action(api.media.uploads.start, video());
  });

  it("follows mediaSettings.phoneUpload on the server (Q24, A-L3)", async () => {
    const reviewersOnly = await fixture("reviewers");
    expect(await errorData(reviewersOnly.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "phone_upload_off" });
    await reviewersOnly.clients.reviewer.action(api.media.uploads.start, video());
    const adults = await fixture("adults");
    expect(await errorData(adults.clients.kid.action(api.media.uploads.start, video()))).toMatchObject({ code: "phone_upload_off" });
    await adults.clients.editor.action(api.media.uploads.start, video()); // a Mentor holding Editor
    const defaults = await fixture(); // no settings row: editors
    await defaults.clients.kid.action(api.media.uploads.start, video());
  });

  it("allows two open sessions and refuses the third, leaving no stray R2 upload", async () => {
    const f = await fixture();
    for (let i = 0; i < MAX_OPEN_SESSIONS; i++) await begin(f);
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "too_many_open" });
    expect(fake.openUploadCount()).toBe(MAX_OPEN_SESSIONS);
    await begin(f, "other"); // another person is unaffected
  });

  it("stops at the daily byte limit, per person", async () => {
    const f = await fixture();
    const fitting = Math.floor(DAILY_BYTES / MAX_VIDEO_BYTES);
    for (let i = 0; i < fitting; i++) {
      const opened = await f.clients.editor.action(api.media.uploads.start, video("a.mp4", MAX_VIDEO_BYTES));
      await f.clients.editor.action(api.media.uploads.abort, { sessionId: opened.sessionId });
    }
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video("a.mp4", MAX_VIDEO_BYTES)))).toMatchObject({ code: "daily_limit" });
    expect(fake.openUploadCount()).toBe(0);
    await f.clients.other.action(api.media.uploads.start, video("a.mp4", MAX_VIDEO_BYTES));
  });
});

describe("R2 settings unset or mismatched", () => {
  it("every entry point refuses with the mapped storage error, and R2 is never called", async () => {
    const f = await fixture();
    const live = await begin(f);
    fake.log.length = 0;
    vi.stubEnv("MEDIA_R2_SECRET_ACCESS_KEY", "");
    const calls = [
      f.clients.editor.action(api.media.uploads.start, video()),
      f.clients.editor.action(api.media.uploads.partUrls, { sessionId: live.sessionId, partNumbers: [1] }),
      f.clients.editor.action(api.media.uploads.complete, { sessionId: live.sessionId }),
      f.clients.editor.action(api.media.uploads.abort, { sessionId: live.sessionId }),
    ];
    for (const call of calls) expect(await errorData(call)).toMatchObject({ code: "storage", message: "Video storage is not available. Try again later." });
    expect(fake.log).toHaveLength(0);
    expect((await sessionRow(f, live.sessionId))!.state).toBe("uploading");
  });

  it("refuses when MEDIA_R2_CLOUD_URL is not this deployment's cloud URL (A-Me)", async () => {
    const f = await fixture();
    vi.stubEnv("MEDIA_R2_CLOUD_URL", "https://some-other-deployment.convex.cloud");
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "storage" });
    expect(fake.log).toHaveLength(0);
    expect(await f.t.run(ctx => ctx.db.query("uploadSessions").take(2))).toHaveLength(0);
  });
});

describe("uploads.partUrls", () => {
  it("mints URLs for the caller's own live session only", async () => {
    const f = await fixture();
    const mine = await begin(f);
    expect(await errorData(f.clients.other.action(api.media.uploads.partUrls, { sessionId: mine.sessionId, partNumbers: [1] }))).toMatchObject({ code: "session_not_found" });
    expect(await errorData(f.clients.none.action(api.media.uploads.partUrls, { sessionId: mine.sessionId, partNumbers: [1] }))).toBe("You do not have access to this. Ask a Coach.");
    const gone = await f.t.run(async ctx => { const id = await ctx.db.insert("uploadSessions", { userId: f.ids.editor, assetId: mine.assetId, r2Key: "v/x", r2UploadId: "x", mimeType: "video/mp4", bytes: 1, partSize: PART_SIZE, partCount: 1, parts: [], state: "uploading", expiresAt: 1, createdAt: 1 }); await ctx.db.delete(id); return id; });
    expect(await errorData(f.clients.editor.action(api.media.uploads.partUrls, { sessionId: gone, partNumbers: [1] }))).toMatchObject({ code: "session_not_found" });
  });

  it.each([[[0]], [[3]], [[-1]], [[1.5]], [[]], [[1, 1]], [[1, 2, 3, 4, 5, 6]], [[Number.NaN]]])("refuses the part numbers %j (A-H1)", async numbers => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE + 100)); // 2 parts
    expect(await errorData(f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: numbers }))).toMatchObject({ code: "bad_part" });
  });

  it("signs each part for its exact size and for 15 minutes at most; R2 refuses any other size", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE + 100));
    const { urls } = await f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: [1, 2] });
    expect(urls.map(u => [u.partNumber, u.contentLength])).toEqual([[1, PART_SIZE], [2, 100]]);
    for (const entry of urls) {
      const url = new URL(entry.url);
      expect(Number(url.searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(15 * 60);
      expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;host");
      expect(entry.expiresAt - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    }
    expect((await fake.putPart(urls[1].url, new Uint8Array(101))).status).toBe(403);
    expect((await fake.putPart(urls[0].url, new Uint8Array(PART_SIZE - 1))).status).toBe(403);
    expect((await fake.putPart(urls[1].url, new Uint8Array(100))).status).toBe(200);
  });

  it("refuses once the session has expired", async () => {
    const f = await fixture();
    const session = await begin(f);
    vi.setSystemTime(Date.now() + SESSION_MS + 1000);
    expect(await errorData(f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: [1] }))).toMatchObject({ code: "upload_expired" });
  });

  it("reports saved part numbers after recordPart, as a resume hint", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE * 2 + 5));
    await f.clients.editor.mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber: 2, etag: '"abc123"' });
    await f.clients.editor.mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber: 1, etag: '"def456"' });
    await f.clients.editor.mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber: 2, etag: '"changed"' });
    const { savedParts } = await f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: [3] });
    expect(savedParts).toEqual([1, 2]);
    expect((await sessionRow(f, session.sessionId))!.parts).toEqual([{ partNumber: 1, etag: '"def456"' }, { partNumber: 2, etag: '"changed"' }]);
  });
});

describe("uploads.recordPart", () => {
  it("is own-session only and bounded", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE + 100));
    const record = (who: Who, partNumber: number, etag: string) => f.clients[who].mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber, etag });
    expect(await errorData(record("other", 1, '"a"'))).toMatchObject({ code: "session_not_found" });
    for (const [partNumber, etag] of [[0, '"a"'], [3, '"a"'], [1.5, '"a"'], [1, ""], [1, "bad etag with spaces"], [1, "<script>"], [1, "a".repeat(200)]] as const) {
      expect(await errorData(record("editor", partNumber, etag)), `${partNumber} ${etag}`).toMatchObject({ code: "bad_part" });
    }
    await record("editor", 1, '"0123456789abcdef"');
    expect((await sessionRow(f, session.sessionId))!.parts).toHaveLength(1);
  });
});

describe("uploads.complete", () => {
  const clip = good();

  it("lists the parts on R2, completes with R2's own ETags (never the client's), and the check marks the asset ready", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    await f.clients.editor.mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber: 1, etag: '"client-supplied-bogus-etag"' });
    const result = await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId });
    expect(result).toEqual({ assetId: session.assetId, state: "checking" });
    expect(fake.lastCompleteEtags).toHaveLength(1);
    expect(fake.lastCompleteEtags[0]).not.toContain("client-supplied");
    expect((await assetRow(f, session.assetId))!.state).toBe("checking");
    await finishScheduled(f);
    const asset = (await assetRow(f, session.assetId))!;
    expect(asset).toMatchObject({ state: "ready", sha256: sha(clip), durationMs: 5000, bytes: clip.length });
    expect(asset.deleteAfter).toBeUndefined();
    expect(asset.errorCode).toBeUndefined();
    expect((await sessionRow(f, session.sessionId))!.state).toBe("done");
    const audits = await f.t.run(ctx => ctx.db.query("audit").take(20));
    expect(audits.map(row => row.action).sort()).toEqual(["uploadChecked", "uploadComplete"]);
  });

  it.each([
    ["a missing part", (_id: string) => undefined, [1]],
    ["a part of the wrong size", (id: string) => { fake.uploads.get(id)!.parts.get(2)!.size = 99; }, [1, 2]],
    ["an extra part", (id: string) => { fake.uploads.get(id)!.parts.set(3, { size: 5, etag: '"x"', bytes: new Uint8Array(5) }); }, [1, 2]],
  ])("aborts and fails with size_mismatch for %s (ListParts backstop, A-H1)", async (_name, tamper, sent) => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE + 100));
    const { urls } = await f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: sent });
    for (const { partNumber, url } of urls) await fake.putPart(url, new Uint8Array(partNumber === 1 ? PART_SIZE : 100));
    tamper([...fake.uploads.keys()][0]);
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "size_mismatch" });
    expect([...fake.uploads.values()].every(upload => upload.aborted)).toBe(true);
    expect(await sessionRow(f, session.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, session.assetId)).toMatchObject({ state: "failed", errorCode: "size_mismatch" });
    objectGone(await assetRow(f, session.assetId));
    expect(fake.objects.size).toBe(0);
  });

  it("refuses somebody else's session, a closed one, and one that has expired", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    expect(await errorData(f.clients.other.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "session_not_found" });
    await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId });
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "session_closed" });
    const late = await begin(f, "other", video("clip.mp4", clip.length));
    vi.setSystemTime(Date.now() + SESSION_MS + 1);
    expect(await errorData(f.clients.other.action(api.media.uploads.complete, { sessionId: late.sessionId }))).toMatchObject({ code: "upload_expired" });
  });

  it("lets the user try again after a passing R2 failure, and ends the upload when R2 has forgotten it", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    fake.inject(request => request.method === "POST" && Boolean(request.query.uploadId), () => new Response("busy", { status: 503 }));
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "network" });
    expect((await sessionRow(f, session.sessionId))!.state).toBe("uploading");
    await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId });
    expect((await assetRow(f, session.assetId))!.state).toBe("checking");

    const lost = await begin(f, "other", video("clip.mp4", clip.length));
    await lost.upload([clip]);
    fake.uploads.clear(); // R2 no longer knows the upload
    expect(await errorData(f.clients.other.action(api.media.uploads.complete, { sessionId: lost.sessionId }))).toMatchObject({ code: "upload_expired" });
    expect(await assetRow(f, lost.assetId)).toMatchObject({ state: "failed", errorCode: "upload_expired" });
  });
});

describe("uploads.abort", () => {
  it("aborts the upload on R2, ends the session and drops the never-visible asset; only the owner may", async () => {
    const f = await fixture();
    const session = await begin(f);
    expect(await errorData(f.clients.other.action(api.media.uploads.abort, { sessionId: session.sessionId }))).toMatchObject({ code: "session_not_found" });
    expect(fake.openUploadCount()).toBe(1);
    expect(await f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId })).toBeNull();
    expect(fake.openUploadCount()).toBe(0);
    expect((await sessionRow(f, session.sessionId))!.state).toBe("aborted");
    expect(await assetRow(f, session.assetId)).toBeNull();
    expect(await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }))).toMatchObject({ code: "session_closed" });
  });
});

/** An asset in `checking` with its object already in R2, as `complete` leaves it, for exercising the check on its own. */
async function checkingAsset(f: Fixture, object: { bytes?: Uint8Array; size?: number; stream?: () => ReadableStream<Uint8Array> }, declared: number) {
  const r2Key = newR2Key();
  if (object.bytes) fake.putBytes(r2Key, object.bytes);
  else fake.putObject(r2Key, { size: object.size ?? declared, stream: object.stream! });
  const assetId = await f.t.run(ctx => ctx.db.insert("mediaAssets", { source: "upload", name: "clip.mp4", mimeType: "video/mp4", kind: "video", bytes: declared, backend: "r2", r2Key, state: "checking", createdBy: f.ids.editor, createdAt: Date.now(), deleteAfter: Date.now() + CHECK_STALE_MS }));
  return { assetId, r2Key };
}
const runCheck = (f: Fixture, assetId: Id<"mediaAssets">) => f.t.action(internal.media.uploadCheck.run, { assetId });
const neverReady = async (f: Fixture, assetId: Id<"mediaAssets">) => { const row = (await assetRow(f, assetId))!; expect(row.state).not.toBe("ready"); expect(row.sha256).toBeUndefined(); return row; };

describe("the server check (uploadCheck.run)", () => {
  it.each([
    ["a location atom", good(box("udta", box("loci", new Uint8Array(24)))), "location_found"],
    ["a QuickTime location key", good(box("meta", u32(0), box("keys", u32(0), u32(1), box("mdta", ascii("com.apple.quicktime.location.ISO6709"))))), "location_found"],
    ["something that is not a video", ascii("<html><script>alert(1)</script></html> pretending to be a video file....."), "bad_header"],
    ["a file with no moov", concat(ftyp(), mdat()), "bad_header"],
  ] as const)("fails %s with %s, deletes the object, and never marks it ready", async (_name, bytes, code) => {
    const f = await fixture();
    const { assetId, r2Key } = await checkingAsset(f, { bytes }, bytes.length);
    await runCheck(f, assetId);
    const row = await neverReady(f, assetId);
    expect(row).toMatchObject({ state: "failed", errorCode: code });
    objectGone(row);
    expect(fake.objects.has(r2Key)).toBe(false);
    expect((await f.t.run(ctx => ctx.db.query("audit").take(5))).map(a => a.action)).toEqual(["uploadRejected"]);
  });

  it("fails size_mismatch when the stored size is not the declared size, and too_large when HEAD is over the cap", async () => {
    const f = await fixture();
    const clip = good();
    const small = await checkingAsset(f, { bytes: clip }, clip.length + 1);
    await runCheck(f, small.assetId);
    expect(await neverReady(f, small.assetId)).toMatchObject({ errorCode: "size_mismatch" });
    expect(fake.objects.has(small.r2Key)).toBe(false);
    const big = await checkingAsset(f, { size: MAX_VIDEO_BYTES + 1, stream: () => new ReadableStream({ pull() { throw new Error("must not be read"); } }) }, MAX_VIDEO_BYTES + 1);
    await runCheck(f, big.assetId);
    expect(await neverReady(f, big.assetId)).toMatchObject({ errorCode: "too_large" });
    expect(fake.objects.has(big.r2Key)).toBe(false);
  });

  it("counts bytes while streaming: an object that outgrows the cap fails too_large even when HEAD and the declared size say small", async () => {
    const f = await fixture();
    const head = concat(ftyp(), concat(u32(0), ascii("mdat")));
    const stream = () => { let sent = 0; return new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(sent === 0 ? head : new Uint8Array(4 * 1024 * 1024)); sent++; } }); };
    const { assetId, r2Key } = await checkingAsset(f, { size: 5000, stream }, 5000);
    await runCheck(f, assetId);
    expect(await neverReady(f, assetId)).toMatchObject({ state: "failed", errorCode: "too_large" });
    expect(fake.objects.has(r2Key)).toBe(false);
  }, 60_000);

  it("fails and deletes when the stream breaks, whatever it says (a crash mid-stream)", async () => {
    const f = await fixture();
    const clip = good();
    const stream = () => { let sent = false; return new ReadableStream<Uint8Array>({ pull(controller) { if (!sent) { controller.enqueue(clip.slice(0, 20)); sent = true; } else throw new Error(`socket closed https://x/${FAKE_R2.secretAccessKey}?X-Amz-Signature=abc`); } }); };
    const { assetId, r2Key } = await checkingAsset(f, { size: clip.length, stream }, clip.length);
    await runCheck(f, assetId);
    expect(await neverReady(f, assetId)).toMatchObject({ state: "failed", errorCode: "unknown" });
    objectGone(await assetRow(f, assetId));
    expect(fake.objects.has(r2Key)).toBe(false);
  });

  it("fails and deletes when the time budget runs out (a timeout)", async () => {
    const f = await fixture();
    const clip = good();
    const stream = () => { let sent = 0; return new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(sent === 0 ? clip.slice(0, 10) : clip.slice(10, 20)); sent++; vi.setSystemTime(Date.now() + 5 * 60 * 1000); } }); };
    const { assetId, r2Key } = await checkingAsset(f, { size: clip.length, stream }, clip.length);
    await runCheck(f, assetId);
    expect(await neverReady(f, assetId)).toMatchObject({ state: "failed", errorCode: "network" });
    objectGone(await assetRow(f, assetId));
    expect(fake.objects.has(r2Key)).toBe(false);
  });

  it("keeps the object for the sweeper when R2 would not confirm the delete, and the sweeper deletes it", async () => {
    const f = await fixture();
    const bytes = ascii("not a video, long enough to be read as a header....");
    const { assetId, r2Key } = await checkingAsset(f, { bytes }, bytes.length);
    fake.inject(request => request.method === "DELETE" && !request.query.uploadId, () => new Response("busy", { status: 503 }));
    await runCheck(f, assetId);
    expect(await assetRow(f, assetId)).toMatchObject({ state: "failed", errorCode: "bad_header", r2Key });
    expect(fake.objects.has(r2Key)).toBe(true);
    vi.setSystemTime(Date.now() + 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.objects.has(r2Key)).toBe(false);
    expect((await assetRow(f, assetId))!.r2Key).toBeUndefined();
  });

  it("does nothing for an asset that is no longer checking, and never rewrites a ready one", async () => {
    const f = await fixture();
    const clip = good();
    const { assetId } = await checkingAsset(f, { bytes: clip }, clip.length);
    await runCheck(f, assetId);
    const ready = (await assetRow(f, assetId))!;
    expect(ready.state).toBe("ready");
    fake.log.length = 0;
    await runCheck(f, assetId);
    expect(fake.log).toHaveLength(0);
    expect(await assetRow(f, assetId)).toEqual(ready);
  });

  it("fails the asset when R2 settings are gone, keeping the object for the sweeper", async () => {
    const f = await fixture();
    const clip = good();
    const { assetId, r2Key } = await checkingAsset(f, { bytes: clip }, clip.length);
    vi.stubEnv("MEDIA_R2_BUCKET", "");
    await runCheck(f, assetId);
    expect(await assetRow(f, assetId)).toMatchObject({ state: "failed", errorCode: "storage", r2Key });
    expect(fake.log).toHaveLength(0);
  });
});

describe("the sweeper (crons: abort expired media uploads)", () => {
  const expire = (f: Fixture, id: Id<"uploadSessions">, expiresAt: number) => f.t.run(ctx => ctx.db.patch(id, { expiresAt }));

  it("is a no-op that never calls R2 or writes while R2 is not set up", async () => {
    const f = await fixture();
    const session = await begin(f);
    await expire(f, session.sessionId, 1);
    fake.log.length = 0;
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", "");
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.log).toHaveLength(0);
    expect((await sessionRow(f, session.sessionId))!.state).toBe("uploading");
  });

  it("is a no-op that never calls R2 when nothing has expired", async () => {
    const f = await fixture();
    const open = await begin(f);
    const ready = await f.t.run(ctx => ctx.db.insert("mediaAssets", { source: "upload", name: "r.mp4", mimeType: "video/mp4", kind: "video", bytes: 1, backend: "r2", r2Key: "v/ready", state: "ready", createdBy: f.ids.editor, createdAt: 1 }));
    fake.log.length = 0;
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.log).toHaveLength(0);
    expect((await sessionRow(f, open.sessionId))!.state).toBe("uploading");
    expect((await assetRow(f, ready))!.state).toBe("ready");
  });

  it("aborts expired sessions on R2, closes them and fails their assets with upload_expired", async () => {
    const f = await fixture();
    const old = await begin(f);
    const fresh = await begin(f);
    await expire(f, old.sessionId, Date.now() - 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await sessionRow(f, old.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, old.assetId)).toMatchObject({ state: "failed", errorCode: "upload_expired" });
    objectGone(await assetRow(f, old.assetId));
    expect([...fake.uploads.values()].filter(upload => upload.aborted)).toHaveLength(1);
    expect((await sessionRow(f, fresh.sessionId))!.state).toBe("uploading");
    expect(fake.openUploadCount()).toBe(1);
  });

  it("works from the database, so one R2 failure leaves that session for the next sweep and never skips the others (S5)", async () => {
    const f = await fixture();
    const a = await begin(f), b = await begin(f);
    const c = await begin(f, "other");
    for (const s of [a, b, c]) await expire(f, s.sessionId, 1);
    let failed = false;
    fake.inject(request => request.method === "DELETE" && Boolean(request.query.uploadId) && !failed && (failed = true), () => new Response("busy", { status: 503 }));
    await f.t.action(internal.media.uploads.sweep, {});
    const states = await Promise.all([a, b, c].map(async s => (await sessionRow(f, s.sessionId))!.state));
    expect(states.filter(state => state === "aborted")).toHaveLength(2);
    expect(states.filter(state => state === "uploading")).toHaveLength(1);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await Promise.all([a, b, c].map(async s => (await sessionRow(f, s.sessionId))!.state))).toEqual(["aborted", "aborted", "aborted"]);
    expect(fake.openUploadCount()).toBe(0);
  });

  it("gives up on a session R2 keeps refusing after a few tries, so it cannot block the rest", async () => {
    const f = await fixture();
    const stuck = await begin(f);
    await expire(f, stuck.sessionId, 1);
    fake.inject(request => request.method === "DELETE" && Boolean(request.query.uploadId), () => new Response("busy", { status: 503 }), 100);
    for (let i = 0; i < MAX_SWEEP_FAILURES; i++) await f.t.action(internal.media.uploads.sweep, {});
    expect(await sessionRow(f, stuck.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, stuck.assetId)).toMatchObject({ state: "failed", errorCode: "upload_expired" });
  });

  it("takes a bounded batch and continues for the rest", async () => {
    const f = await fixture();
    const total = SWEEP_BATCH + 5;
    await f.t.run(async ctx => {
      for (let i = 0; i < total; i++) {
        const assetId = await ctx.db.insert("mediaAssets", { source: "upload", name: "a.mp4", mimeType: "video/mp4", kind: "video", bytes: 10, backend: "r2", r2Key: `v/${i}`, state: "uploading", createdBy: f.ids.editor, createdAt: 1 });
        await ctx.db.insert("uploadSessions", { userId: f.ids.editor, assetId, r2Key: `v/${i}`, r2UploadId: `gone-${i}`, mimeType: "video/mp4", bytes: 10, partSize: PART_SIZE, partCount: 1, parts: [], state: "uploading", expiresAt: 1 + i, createdAt: 1 });
      }
    });
    const work = await f.t.query(internal.media.uploads.sweepWork, { now: Date.now() });
    expect(work.sessions).toHaveLength(SWEEP_BATCH);
    expect(work.more).toBe(true);
    await f.t.action(internal.media.uploads.sweep, {});
    await finishScheduled(f);
    expect(await f.t.run(ctx => ctx.db.query("uploadSessions").withIndex("by_state_and_expiresAt", q => q.eq("state", "uploading")).take(1))).toHaveLength(0);
  });

  it("fails a check that never finished (the action was killed) and deletes its object, but never touches one that just passed", async () => {
    const f = await fixture();
    const clip = good();
    const killed = await checkingAsset(f, { bytes: clip }, clip.length);
    const fine = await checkingAsset(f, { bytes: clip }, clip.length);
    await runCheck(f, fine.assetId);
    vi.setSystemTime(Date.now() + CHECK_STALE_MS + 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await assetRow(f, killed.assetId)).toMatchObject({ state: "failed", errorCode: "unknown" });
    objectGone(await assetRow(f, killed.assetId));
    expect(fake.objects.has(killed.r2Key)).toBe(false);
    expect(await assetRow(f, fine.assetId)).toMatchObject({ state: "ready" });
    expect(fake.objects.has(fine.r2Key)).toBe(true);
  });
});

describe("leak test (IMPLEMENTATION.md 5.2, A-Mf)", () => {
  const SECRETS = () => [FAKE_R2.secretAccessKey, FAKE_R2.accessKeyId, "X-Amz-Signature", "X-Amz-Credential", "X-Amz-Algorithm"];
  const poison = (key: string) => `socket error for https://${FAKE_R2.accountId}.r2.cloudflarestorage.com/${FAKE_R2.bucket}/${key}?X-Amz-Signature=deadbeef&X-Amz-Credential=${FAKE_R2.accessKeyId} secret=${FAKE_R2.secretAccessKey}`;

  it("never shows the secret, a presigned URL or an object key in an error, return value, audit row, stored error or log line", async () => {
    const f = await fixture();
    const logs: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
    const seen: string[] = [];
    const record = (value: unknown) => { seen.push(typeof value === "string" ? value : JSON.stringify(value)); };
    const attempt = async (call: Promise<unknown>) => { try { record(await call); } catch (error) { record({ message: (error as Error).message, data: (error as ConvexError<ErrorData>).data }); } };
    const failR2 = (times: number) => fake.inject(() => true, () => { throw new Error(poison("v/leaky-key")); }, times);

    // R2 down at every step of the flow, with an error that carries a URL, a key and the secret.
    failR2(1); await attempt(f.clients.editor.action(api.media.uploads.start, video()));
    const clip = good();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    failR2(1); await attempt(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    failR2(1); await attempt(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }));
    record(await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    failR2(2); await runCheck(f, session.assetId); // the check's HEAD and then its delete fail
    const second = await begin(f, "other", video("clip.mp4", clip.length));
    await f.t.run(ctx => ctx.db.patch(second.sessionId, { expiresAt: 1 }));
    failR2(2); await f.t.action(internal.media.uploads.sweep, {});
    await attempt(f.clients.editor.mutation(api.media.uploads.recordPart, { sessionId: session.sessionId, partNumber: 9, etag: "x" }));

    // The things stored and logged.
    const rows = await f.t.run(async ctx => ({ audit: await ctx.db.query("audit").take(50), assets: await ctx.db.query("mediaAssets").take(50), sessions: await ctx.db.query("uploadSessions").take(50) }));
    record(rows.audit);
    record(rows.assets.map(({ errorCode, state }) => ({ errorCode, state })));
    const keys = rows.sessions.flatMap(s => [s.r2Key, s.r2UploadId]);
    const allText = [...seen, ...logs].join("\n");
    for (const secret of [...SECRETS(), "leaky-key", "deadbeef", ...keys, ...rows.assets.flatMap(a => (a.r2Key ? [a.r2Key] : []))]) expect(allText, `leaked: ${secret}`).not.toContain(secret);
    // Stored errors are only mapped codes.
    for (const asset of rows.assets) if (asset.errorCode) expect(["type_not_allowed", "too_large", "size_mismatch", "bad_header", "metadata_found", "location_found", "upload_expired", "storage", "network", "unknown"]).toContain(asset.errorCode);
    expect(rows.audit.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(3);
  });

  it("returns URLs only from partUrls, only to the owner, with no secret, and no key or upload id as a field", async () => {
    const f = await fixture();
    const session = await begin(f);
    const result = await f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: [1] });
    expect(Object.keys(result).sort()).toEqual(["savedParts", "urls"]);
    expect(Object.keys(result.urls[0]).sort()).toEqual(["contentLength", "expiresAt", "partNumber", "url"]);
    expect(result.urls[0].url).not.toContain(FAKE_R2.secretAccessKey);
    const start = await f.clients.editor.action(api.media.uploads.start, video());
    expect(JSON.stringify(start)).not.toMatch(/X-Amz|https?:/);
  });
});
