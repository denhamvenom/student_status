/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { CHECK_STALE_MS, uploadMessage, DAILY_BYTES, START_LIMIT_PER_HOUR, HOUR_MS, SWEEP_BACKOFF_BASE_MS, SWEEP_BACKOFF_MAX_MS, sweepBackoffMs, MAX_OPEN_SESSIONS, MAX_SWEEP_FAILURES, MAX_VIDEO_BYTES, PART_SIZE, SESSION_MS, SWEEP_BATCH } from "./lib/mediaUpload";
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
// Advance a little at a time: runAllTimers would also fire the check's own 8-minute budget timer before the check could finish.
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const pendingSweeps = async (f: Fixture) => (await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").collect())).filter(row => row.name.includes("uploads:sweep") && row.state.kind === "pending");
/** Takes the editor's Media grant away, so a function that checks the stored role refuses from then on. */
const revokeGrant = (f: Fixture, userId: Id<"appUsers">) => f.t.run(async ctx => { const grant = await ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", userId)).unique(); await ctx.db.patch(grant!._id, { role: "none" }); });
const finishScheduled = (f: Fixture) => f.t.finishAllScheduledFunctions(() => { vi.advanceTimersByTime(1000); });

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

  it("lets a person end their own upload after phone uploads were turned off for them, and nothing more", async () => {
    const f = await fixture("editors");
    const opened = await f.clients.kid.action(api.media.uploads.start, video());
    await f.t.run(async ctx => {
      const settings = (await ctx.db.query("mediaSettings").first())!;
      await ctx.db.patch(settings._id, { phoneUpload: "adults" });
    });
    expect(await errorData(f.clients.kid.action(api.media.uploads.partUrls, { sessionId: opened.sessionId, partNumbers: [1] }))).toMatchObject({ code: "phone_upload_off" });
    expect(await errorData(f.clients.other.action(api.media.uploads.abort, { sessionId: opened.sessionId }))).toMatchObject({ code: "session_not_found" });
    await f.clients.kid.action(api.media.uploads.abort, { sessionId: opened.sessionId });
    expect(await sessionRow(f, opened.sessionId)).toMatchObject({ state: "aborted" });
    expect(fake.openUploadCount()).toBe(0);
  });

  it("cuts a huge name before anything else reads it", async () => {
    const f = await fixture();
    // Read whole, the folders would be stripped and the file would be called "real.mp4".
    const opened = await f.clients.editor.action(api.media.uploads.start, video(`${"a".repeat(1100)}/real.mp4`));
    expect((await assetRow(f, opened.assetId))!.name).toBe("a".repeat(120));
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

describe("uploads.start rate limit (L2)", () => {
  const starts = () => fake.log.filter(request => request.method === "POST" && "uploads" in request.query).length;

  it("allows 20 starts an hour per person, refuses the 21st before any R2 call, and lets the person start again an hour later", async () => {
    const f = await fixture();
    for (let i = 0; i < START_LIMIT_PER_HOUR; i++) {
      const opened = await f.clients.editor.action(api.media.uploads.start, video("a.mp4", 1000));
      await f.clients.editor.action(api.media.uploads.abort, { sessionId: opened.sessionId }); // keeps the open-session limit out of the way
    }
    expect(starts()).toBe(START_LIMIT_PER_HOUR);
    const refused = await errorData(f.clients.editor.action(api.media.uploads.start, video("a.mp4", 1000)));
    expect(refused).toEqual({ code: "too_many_starts", message: uploadMessage("too_many_starts") });
    expect(starts()).toBe(START_LIMIT_PER_HOUR); // the refused start never reached R2
    await f.clients.other.action(api.media.uploads.start, video()); // per person
    later(HOUR_MS + 1000);
    await f.clients.editor.action(api.media.uploads.start, video());
    expect(starts()).toBe(START_LIMIT_PER_HOUR + 2);
  });

  it("does not charge a start that is refused for its file, its role or the open-session limit", async () => {
    const f = await fixture();
    for (let i = 0; i < 30; i++) await errorData(f.clients.editor.action(api.media.uploads.start, video("a.jpg", 100, "image/jpeg")));
    await errorData(f.clients.none.action(api.media.uploads.start, video()));
    for (let i = 0; i < START_LIMIT_PER_HOUR; i++) {
      const opened = await f.clients.editor.action(api.media.uploads.start, video());
      await f.clients.editor.action(api.media.uploads.abort, { sessionId: opened.sessionId });
    }
    expect(starts()).toBe(START_LIMIT_PER_HOUR);
  });
});

describe("uploads.start with R2 unset", () => {
  it("refuses with `storage` and charges nothing to the hourly limit, so the person can start as soon as R2 is set", async () => {
    const f = await fixture();
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", "");
    for (let i = 0; i < START_LIMIT_PER_HOUR + 5; i++) expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "storage" });
    expect(fake.log).toHaveLength(0);
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", FAKE_R2_ENV.MEDIA_R2_ACCOUNT_ID);
    // None of the 25 refusals was charged: all 20 starts of the hour are still there, and the 21st is the one refused.
    for (let i = 0; i < START_LIMIT_PER_HOUR; i++) {
      const opened = await f.clients.editor.action(api.media.uploads.start, video());
      await f.clients.editor.action(api.media.uploads.abort, { sessionId: opened.sessionId });
    }
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "too_many_starts" });
  });
});

describe("uploads.start with R2 unset: access is decided first", () => {
  it("a signed-out person and a person with no grant get the access refusal; an Editor gets `storage` every time and is never charged", async () => {
    const f = await fixture();
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", "");
    expect(await errorData(f.t.action(api.media.uploads.start, video()))).toBe("You are not signed in. Sign in to continue.");
    expect(await errorData(f.clients.none.action(api.media.uploads.start, video()))).toBe("You do not have access to this. Ask a Coach.");
    for (let i = 0; i < START_LIMIT_PER_HOUR + 5; i++) expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "storage" });
    expect(fake.log).toHaveLength(0);
    vi.stubEnv("MEDIA_R2_ACCOUNT_ID", FAKE_R2_ENV.MEDIA_R2_ACCOUNT_ID);
    for (let i = 0; i < START_LIMIT_PER_HOUR; i++) {
      const opened = await f.clients.editor.action(api.media.uploads.start, video());
      await f.clients.editor.action(api.media.uploads.abort, { sessionId: opened.sessionId });
    }
    expect(await errorData(f.clients.editor.action(api.media.uploads.start, video()))).toMatchObject({ code: "too_many_starts" });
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
    for (const call of calls) expect(await errorData(call)).toMatchObject({ code: "storage", message: uploadMessage("storage") });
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
    const gone = await f.t.run(async ctx => { const id = await ctx.db.insert("uploadSessions", { userId: f.ids.editor, assetId: mine.assetId, r2Key: "v/x", r2UploadId: "x", mimeType: "video/mp4", bytes: 1, partSize: PART_SIZE, partCount: 1, parts: [], state: "uploading", expiresAt: 1, sweepAt: 1, createdAt: 1 }); await ctx.db.delete(id); return id; });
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
    ["a GoPro GPS track", good(box("trak", box("mdia", box("minf", box("stbl", box("stsd", u32(0), u32(1), box("gpmd", new Uint8Array(8))))))))],
    ["location text in its metadata", good(box("meta", u32(0), box("keys", u32(0), u32(1), box("mdta", ascii("com.apple.quicktime.location.ISO6709")))))],
  ])("marks a phone video with %s ready like any other", async (_name, bytes) => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", bytes.length));
    await session.upload([bytes]);
    await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId });
    await finishScheduled(f);
    const asset = (await assetRow(f, session.assetId))!;
    expect(asset).toMatchObject({ state: "ready", sha256: sha(bytes), durationMs: 5000, bytes: bytes.length });
    expect(asset.errorCode).toBeUndefined();
    expect(fake.objects.has(asset.r2Key!)).toBe(true);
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

describe("uploads.complete: a finished object is never orphaned (F1)", () => {
  const clip = good();
  const completeRequest = (request: { method: string; query: Record<string, string> }) => request.method === "POST" && Boolean(request.query.uploadId);
  const deleteRequest = (request: { method: string; query: Record<string, string> }) => request.method === "DELETE" && !request.query.uploadId;
  const lostAnswer = () => new Response("busy", { status: 503 });
  const uploaded = async (f: Fixture, who: Who = "editor") => { const session = await begin(f, who, video("clip.mp4", clip.length)); await session.upload([clip]); return session; };

  it("R2 completes, then answers 503: the retry ends the upload as failed and the finished object is deleted, never ready", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, lostAnswer);
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "network" });
    expect(fake.objects.size).toBe(1); // R2 did finish the object
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toMatchObject({ code: "upload_expired" });
    const asset = await neverReady(f, session.assetId);
    expect(asset).toMatchObject({ state: "failed", errorCode: "upload_expired" });
    objectGone(asset);
    expect(fake.objects.size).toBe(0);
    expect((await sessionRow(f, session.sessionId))!.state).toBe("aborted");
    await finishScheduled(f);
    expect((await assetRow(f, session.assetId))!.state).toBe("failed");
  });

  it("when that delete is refused too, the row keeps its key and is due now, and the sweeper deletes the object", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, lostAnswer);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    fake.inject(deleteRequest, lostAnswer, 1);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    const key = [...fake.objects.keys()][0];
    expect(await assetRow(f, session.assetId)).toMatchObject({ state: "failed", r2Key: key });
    expect((await assetRow(f, session.assetId))!.deleteAfter).toBeLessThanOrEqual(Date.now());
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.objects.size).toBe(0);
    objectGone(await assetRow(f, session.assetId));
  });

  it("finishComplete fails after R2 completed (the role was revoked): the asset ends failed, the object is deleted, and it is never ready", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, async original => { await revokeGrant(f, f.ids.editor); return original; });
    expect(await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }))).toBe("You do not have access to this. Ask a Coach.");
    const asset = await neverReady(f, session.assetId);
    expect(asset).toMatchObject({ state: "failed", errorCode: "unknown" });
    objectGone(asset);
    expect(fake.objects.size).toBe(0);
    expect((await sessionRow(f, session.sessionId))!.state).toBe("aborted");
    await finishScheduled(f);
    expect((await assetRow(f, session.assetId))!.state).toBe("failed");
  });

  it("finishComplete fails after R2 completed and the delete is refused: the key stays with a due `deleteAfter` for the sweeper", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, async original => { await revokeGrant(f, f.ids.editor); return original; });
    fake.inject(deleteRequest, lostAnswer, 1);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    const key = [...fake.objects.keys()][0];
    expect(await assetRow(f, session.assetId)).toMatchObject({ state: "failed", errorCode: "unknown", r2Key: key });
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.objects.size).toBe(0);
    objectGone(await assetRow(f, session.assetId));
  });

  it("the sweeper closing a session that was completing: its abort finds no upload, and the finished object is still deleted", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, lostAnswer);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId })); // the session is open again, the object exists
    expect(fake.objects.size).toBe(1);
    await f.t.run(ctx => ctx.db.patch(session.sessionId, { expiresAt: 1, sweepAt: 1 }));
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await sessionRow(f, session.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, session.assetId)).toMatchObject({ state: "failed", errorCode: "upload_expired" });
    objectGone(await assetRow(f, session.assetId));
    expect(fake.objects.size).toBe(0);
  });

  it("the owner stopping an upload whose completion answer was lost deletes the finished object too", async () => {
    const f = await fixture();
    const session = await uploaded(f);
    fake.injectAfter(completeRequest, lostAnswer);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    expect(fake.objects.size).toBe(1);
    await f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId });
    expect(fake.objects.size).toBe(0);
    expect(await assetRow(f, session.assetId)).toBeNull();
    // ...and when R2 will not confirm that delete, the row is kept as failed for the sweeper instead of being dropped with its key.
    const second = await uploaded(f, "other");
    fake.injectAfter(completeRequest, lostAnswer);
    await errorData(f.clients.other.action(api.media.uploads.complete, { sessionId: second.sessionId }));
    fake.inject(deleteRequest, lostAnswer, 1);
    await f.clients.other.action(api.media.uploads.abort, { sessionId: second.sessionId });
    expect(await assetRow(f, second.assetId)).toMatchObject({ state: "failed", r2Key: [...fake.objects.keys()][0] });
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.objects.size).toBe(0);
  });

  it("a size mismatch still leaves no key behind once R2 confirmed the abort, and keeps it for the sweeper when the delete is refused", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("a.mp4", PART_SIZE + 100));
    const { urls } = await f.clients.editor.action(api.media.uploads.partUrls, { sessionId: session.sessionId, partNumbers: [1] });
    await fake.putPart(urls[0].url, new Uint8Array(PART_SIZE));
    fake.inject(deleteRequest, lostAnswer, 1);
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    const kept = (await assetRow(f, session.assetId))!;
    expect(kept).toMatchObject({ state: "failed", errorCode: "size_mismatch" });
    expect(kept.r2Key).toBeDefined();
    later(1000);
    await f.t.action(internal.media.uploads.sweep, {});
    objectGone(await assetRow(f, session.assetId));
  });
});

describe("uploads.abort racing uploads.complete", () => {
  const clip = good();
  const completeRequest = (request: { method: string; query: Record<string, string> }) => request.method === "POST" && Boolean(request.query.uploadId);
  const abortRequest = (request: { method: string; query: Record<string, string> }) => request.method === "DELETE" && Boolean(request.query.uploadId);

  it("abort claims the session first: a complete that arrives during the abort is refused, and the finished object is deleted", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    // R2 finishes the object but the answer is lost, so the session is open again with an object behind it.
    fake.injectAfter(completeRequest, () => new Response("busy", { status: 503 }));
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
    expect(fake.objects.size).toBe(1);
    let duringAbort: ErrorData | null = null;
    let requestsDuringComplete = -1;
    fake.injectAfter(abortRequest, async original => {
      // The abort is at R2 now, so its claim is already made.
      const before = fake.log.length;
      duringAbort = await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId }));
      requestsDuringComplete = fake.log.length - before;
      return original;
    });
    await f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId });
    expect(duringAbort).toMatchObject({ code: "session_closed" });
    expect(requestsDuringComplete).toBe(0); // the refused complete made no R2 call
    expect(fake.objects.size).toBe(0);
    expect(await assetRow(f, session.assetId)).toBeNull();
    expect((await sessionRow(f, session.sessionId))!.state).toBe("aborted");
  });

  it("complete claims the session first: an abort that arrives during the completion is refused with no R2 call, and the object is kept and checked", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    let duringComplete: ErrorData | null = null;
    let requestsDuringAbort = -1;
    fake.injectAfter(completeRequest, async original => {
      const before = fake.log.length;
      duringComplete = await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }));
      requestsDuringAbort = fake.log.length - before;
      return original;
    });
    expect(await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId })).toEqual({ assetId: session.assetId, state: "checking" });
    expect(duringComplete).toMatchObject({ code: "session_closed" });
    expect(requestsDuringAbort).toBe(0);
    expect(fake.objects.size).toBe(1);
    await finishScheduled(f);
    expect(await assetRow(f, session.assetId)).toMatchObject({ state: "ready", sha256: sha(clip) });
    expect(fake.objects.size).toBe(1);
  });

  it("an abort that finds the session already done, checking or ready is refused and touches nothing", async () => {
    const f = await fixture();
    const session = await begin(f, "editor", video("clip.mp4", clip.length));
    await session.upload([clip]);
    await f.clients.editor.action(api.media.uploads.complete, { sessionId: session.sessionId });
    fake.log.length = 0;
    expect(await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }))).toMatchObject({ code: "session_closed" });
    await finishScheduled(f);
    fake.log.length = 0;
    expect(await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }))).toMatchObject({ code: "session_closed" });
    expect(fake.log).toHaveLength(0);
    expect(fake.objects.size).toBe(1);
  });

  it("when R2 will not abort, the claim is undone: the session is open again and the owner can stop it later", async () => {
    const f = await fixture();
    const session = await begin(f);
    fake.inject(abortRequest, () => new Response("busy", { status: 503 }));
    expect(await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId }))).toMatchObject({ code: "network" });
    expect((await sessionRow(f, session.sessionId))!.state).toBe("uploading");
    expect((await assetRow(f, session.assetId))!.state).toBe("uploading");
    expect(await f.clients.editor.action(api.media.uploads.abort, { sessionId: session.sessionId })).toBeNull();
    expect(await assetRow(f, session.assetId)).toBeNull();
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
    expect(await neverReady(f, assetId)).toMatchObject({ state: "failed", errorCode: "unknown" }); // out of time is `unknown`, not `network`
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
  const expire = (f: Fixture, id: Id<"uploadSessions">, expiresAt: number) => f.t.run(ctx => ctx.db.patch(id, { expiresAt, sweepAt: expiresAt }));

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
    expect((await sessionRow(f, a.sessionId))!.state === "uploading" || (await sessionRow(f, b.sessionId))!.state === "uploading" || (await sessionRow(f, c.sessionId))!.state === "uploading").toBe(true); // backed off, not retried at once
    later(31 * 60 * 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await Promise.all([a, b, c].map(async s => (await sessionRow(f, s.sessionId))!.state))).toEqual(["aborted", "aborted", "aborted"]);
    expect(fake.openUploadCount()).toBe(0);
  });

  it("gives up on a session R2 keeps refusing after a few tries, so it cannot block the rest", async () => {
    const f = await fixture();
    const stuck = await begin(f);
    await expire(f, stuck.sessionId, 1);
    fake.inject(request => request.method === "DELETE" && Boolean(request.query.uploadId), () => new Response("busy", { status: 503 }), 100);
    for (let i = 0; i < MAX_SWEEP_FAILURES; i++) {
      await f.t.action(internal.media.uploads.sweep, {});
      if (i < MAX_SWEEP_FAILURES - 1) {
        expect((await sessionRow(f, stuck.sessionId))!.state).toBe("uploading");
        later(sweepBackoffMs(i + 1) + 1000); // each wait is longer than the last, so the five tries are spread over hours, not seconds
      }
    }
    expect(await sessionRow(f, stuck.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, stuck.assetId)).toMatchObject({ state: "failed", errorCode: "upload_expired" });
  });

  it("takes a bounded batch and continues for the rest", async () => {
    const f = await fixture();
    const total = SWEEP_BATCH + 5;
    await f.t.run(async ctx => {
      for (let i = 0; i < total; i++) {
        const assetId = await ctx.db.insert("mediaAssets", { source: "upload", name: "a.mp4", mimeType: "video/mp4", kind: "video", bytes: 10, backend: "r2", r2Key: `v/${i}`, state: "uploading", createdBy: f.ids.editor, createdAt: 1 });
        await ctx.db.insert("uploadSessions", { userId: f.ids.editor, assetId, r2Key: `v/${i}`, r2UploadId: `gone-${i}`, mimeType: "video/mp4", bytes: 10, partSize: PART_SIZE, partCount: 1, parts: [], state: "uploading", expiresAt: 1 + i, sweepAt: 1 + i, createdAt: 1 });
      }
    });
    const work = await f.t.query(internal.media.uploads.sweepWork, { now: Date.now() });
    expect(work.sessions).toHaveLength(SWEEP_BATCH);
    expect(work.more).toBe(true);
    await f.t.action(internal.media.uploads.sweep, {});
    await finishScheduled(f);
    expect(await f.t.run(ctx => ctx.db.query("uploadSessions").withIndex("by_state_and_sweepAt", q => q.eq("state", "uploading")).take(1))).toHaveLength(0);
  });

  const dueAssets = (f: Fixture, count: number) => f.t.run(async ctx => {
    const ids: Id<"mediaAssets">[] = [];
    for (let i = 0; i < count; i++) {
      fake.putObject(`v/due-${i}`, { size: 1, stream: () => new ReadableStream() });
      ids.push(await ctx.db.insert("mediaAssets", { source: "upload", name: "a.mp4", mimeType: "video/mp4", kind: "video", bytes: 1, backend: "r2", r2Key: `v/due-${i}`, state: "failed", errorCode: "unknown", createdBy: f.ids.editor, createdAt: 1, deleteAfter: 1 + i }));
    }
    return ids;
  });
  const deleteRequests = () => fake.log.filter(request => request.method === "DELETE" && !request.query.uploadId).length;

  it("does not run again at once when 26 due rows keep failing to delete: they back off, 30 minutes and doubling (F2)", async () => {
    const f = await fixture();
    const ids = await dueAssets(f, SWEEP_BATCH + 1);
    fake.inject(request => request.method === "DELETE" && !request.query.uploadId, () => new Response("busy", { status: 503 }), 1000);
    const started = Date.now();
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await pendingSweeps(f)).toHaveLength(0); // no progress, so no immediate rerun
    expect(deleteRequests()).toBe(SWEEP_BATCH); // only the rows that were actually taken
    const rows = await Promise.all(ids.map(id => assetRow(f, id)));
    const backedOff = rows.filter(row => row!.sweepFailures === 1);
    expect(backedOff).toHaveLength(SWEEP_BATCH);
    for (const row of backedOff) expect(row!.deleteAfter).toBeGreaterThanOrEqual(started + SWEEP_BACKOFF_BASE_MS);
    expect(rows.filter(row => row!.sweepFailures === undefined)).toHaveLength(1); // the 26th was not taken
    // A run right away finds only that one row due, and a run after the first wait backs the others off for twice as long.
    fake.log.length = 0;
    await f.t.action(internal.media.uploads.sweep, {});
    expect(deleteRequests()).toBe(1);
    later(SWEEP_BACKOFF_BASE_MS + 1000);
    const secondStart = Date.now();
    fake.log.length = 0;
    await f.t.action(internal.media.uploads.sweep, {});
    expect(deleteRequests()).toBe(SWEEP_BATCH);
    const second = (await Promise.all(ids.map(id => assetRow(f, id)))).filter(row => row!.sweepFailures === 2);
    expect(second.length).toBeGreaterThan(0);
    for (const row of second) expect(row!.deleteAfter).toBeGreaterThanOrEqual(secondStart + 2 * SWEEP_BACKOFF_BASE_MS);
    expect(await pendingSweeps(f)).toHaveLength(0);
  });

  it("takes an `uploading` asset left behind by an abort that died after its claim, once the session has expired: the object is deleted and the key dropped", async () => {
    const f = await fixture();
    const clip = good();
    const completeRequest = (request: { method: string; query: Record<string, string> }) => request.method === "POST" && Boolean(request.query.uploadId);
    const stuck = await begin(f, "editor", video("clip.mp4", clip.length));
    await stuck.upload([clip]);
    fake.injectAfter(completeRequest, () => new Response("busy", { status: 503 })); // R2 finished the object, the answer was lost
    await errorData(f.clients.editor.action(api.media.uploads.complete, { sessionId: stuck.sessionId }));
    const key = [...fake.objects.keys()][0];
    // The owner stops it: the claim is made, then the role is revoked, so the action dies before the asset row is dealt with. The delete is refused too.
    fake.injectAfter(request => request.method === "DELETE" && Boolean(request.query.uploadId), async original => { await revokeGrant(f, f.ids.editor); return original; });
    fake.inject(request => request.method === "DELETE" && !request.query.uploadId, () => new Response("busy", { status: 503 }), 1);
    await errorData(f.clients.editor.action(api.media.uploads.abort, { sessionId: stuck.sessionId }));
    expect(await sessionRow(f, stuck.sessionId)).toMatchObject({ state: "aborted" });
    expect(await assetRow(f, stuck.assetId)).toMatchObject({ state: "uploading", r2Key: key });
    expect(fake.objects.has(key)).toBe(true);
    // A live upload that started later, by someone else.
    later(SESSION_MS / 2);
    const live = await begin(f, "other", video("live.mp4", clip.length));
    const liveAsset = (await assetRow(f, live.assetId))!;
    // Before the stuck session's expiry nothing is due: R2 is not even asked.
    fake.log.length = 0;
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.log).toHaveLength(0);
    expect(fake.objects.has(key)).toBe(true);
    // Past its expiry, but not the live one's.
    later(SESSION_MS / 2 + 1000);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(fake.objects.has(key)).toBe(false);
    const swept = (await assetRow(f, stuck.assetId))!;
    expect(swept).toMatchObject({ state: "failed", errorCode: "upload_expired" });
    objectGone(swept);
    expect(await assetRow(f, live.assetId)).toEqual(liveAsset); // untouched
    expect((await sessionRow(f, live.sessionId))!.state).toBe("uploading");
    expect(fake.openUploadCount()).toBe(1);
  });

  it("backs an `uploading` asset off like any other when R2 refuses the delete, and does not run again at once", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      fake.putObject("v/stuck", { size: 1, stream: () => new ReadableStream() });
      await ctx.db.insert("mediaAssets", { source: "upload", name: "a.mp4", mimeType: "video/mp4", kind: "video", bytes: 1, backend: "r2", r2Key: "v/stuck", state: "uploading", createdBy: f.ids.editor, createdAt: 1, deleteAfter: 5 });
    });
    fake.inject(request => request.method === "DELETE" && !request.query.uploadId, () => new Response("busy", { status: 503 }), 10);
    await f.t.action(internal.media.uploads.sweep, {});
    const [row] = await f.t.run(ctx => ctx.db.query("mediaAssets").take(5));
    expect(row).toMatchObject({ state: "failed", errorCode: "upload_expired", sweepFailures: 1, r2Key: "v/stuck" });
    expect(row.deleteAfter).toBeGreaterThanOrEqual(Date.now() + SWEEP_BACKOFF_BASE_MS);
    expect(await pendingSweeps(f)).toHaveLength(0);
  });

  it("does run again at once when a run made progress and a row is really left over, and not when exactly one batch was due", async () => {
    const f = await fixture();
    await dueAssets(f, SWEEP_BATCH);
    await f.t.action(internal.media.uploads.sweep, {});
    expect(await pendingSweeps(f)).toHaveLength(0); // exactly one batch: nothing left over
    expect(fake.objects.size).toBe(0);
    const g = await fixture();
    await dueAssets(g, SWEEP_BATCH + 1);
    await g.t.action(internal.media.uploads.sweep, {});
    expect(await pendingSweeps(g)).toHaveLength(1);
    await finishScheduled(g);
    expect(fake.objects.size).toBe(0);
  });

  it("grows the wait by doubling and stops at the cap", () => {
    expect([1, 2, 3, 4].map(sweepBackoffMs)).toEqual([30, 60, 120, 240].map(minutes => minutes * 60 * 1000));
    expect(sweepBackoffMs(0)).toBe(SWEEP_BACKOFF_BASE_MS);
    expect(sweepBackoffMs(40)).toBe(SWEEP_BACKOFF_MAX_MS);
    for (let failures = 1; failures < 60; failures++) expect(sweepBackoffMs(failures)).toBeLessThanOrEqual(SWEEP_BACKOFF_MAX_MS);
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

  it("also holds on the cleanup paths: a lost completion answer, a failed record, a refused delete, the sweeper backing off and the start limit", async () => {
    const f = await fixture();
    const logs: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
    const seen: string[] = [];
    const record = (value: unknown) => { seen.push(typeof value === "string" ? value : JSON.stringify(value)); };
    const attempt = async (call: Promise<unknown>) => { try { record(await call); } catch (error) { record({ message: (error as Error).message, data: (error as ConvexError<ErrorData>).data }); } };
    const poisonDelete = (times: number) => fake.inject(request => request.method === "DELETE" && !request.query.uploadId, () => { throw new Error(poison("v/leaky-key")); }, times);
    const afterComplete = (respond: (original: Response) => Response | Promise<Response>) => fake.injectAfter(request => request.method === "POST" && Boolean(request.query.uploadId), respond);
    const clip = good();

    const first = await begin(f, "editor", video("clip.mp4", clip.length));
    await first.upload([clip]);
    afterComplete(() => { throw new Error(poison("v/leaky-key")); });
    await attempt(f.clients.editor.action(api.media.uploads.complete, { sessionId: first.sessionId }));
    poisonDelete(1);
    await attempt(f.clients.editor.action(api.media.uploads.complete, { sessionId: first.sessionId })); // retry: expired, and the delete throws too
    const second = await begin(f, "other", video("clip.mp4", clip.length));
    await second.upload([clip]);
    afterComplete(async original => { await revokeGrant(f, f.ids.other); return original; });
    poisonDelete(1);
    await attempt(f.clients.other.action(api.media.uploads.complete, { sessionId: second.sessionId })); // the record fails after R2 completed
    poisonDelete(3);
    await attempt(f.t.action(internal.media.uploads.sweep, {}));
    for (let i = 0; i <= START_LIMIT_PER_HOUR; i++) await attempt(f.clients.kid.action(api.media.uploads.start, video("a.mp4", 10)).then(opened => f.clients.kid.action(api.media.uploads.abort, { sessionId: opened.sessionId })));

    const rows = await f.t.run(async ctx => ({ audit: await ctx.db.query("audit").take(80), assets: await ctx.db.query("mediaAssets").take(80), sessions: await ctx.db.query("uploadSessions").take(80) }));
    record(rows.audit);
    record(rows.assets.map(({ errorCode, state, sweepFailures }) => ({ errorCode, state, sweepFailures })));
    const keys = rows.sessions.flatMap(row => [row.r2Key, row.r2UploadId]);
    const allText = [...seen, ...logs].join("\n");
    for (const secret of [...SECRETS(), "leaky-key", "deadbeef", ...keys, ...rows.assets.flatMap(asset => (asset.r2Key ? [asset.r2Key] : []))]) expect(allText, `leaked: ${secret}`).not.toContain(secret);
    expect(seen.join("\n")).toContain("too_many_starts");
    expect(rows.assets.some(asset => asset.sweepFailures !== undefined)).toBe(true); // the backoff path really ran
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
