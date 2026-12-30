/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import type { Id } from "./_generated/dataModel";
import { HOUR_MS, PART_SIZE, SESSION_MS, START_LIMIT_PER_HOUR } from "./lib/mediaUpload";
import { FAKE_R2, FAKE_R2_ENV, FakeR2 } from "../testR2Fake";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../testMediaFixture";

// `uploads.mine` (M6a): the caller's own unfinished uploads, to carry on or stop after a reload. Who `uploads.allowed` allows is in
// convex/mediaUploadPhoto.test.ts. R2 is the in-memory fake.
const modules = import.meta.glob("/convex/**/*.ts");
let r2: FakeR2;
beforeEach(() => {
  vi.useFakeTimers();
  r2 = new FakeR2();
  vi.stubGlobal("fetch", r2.fetch);
  for (const [name, value] of Object.entries({ ...FAKE_R2_ENV, CONVEX_CLOUD_URL: FAKE_R2.cloudUrl })) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

type Started = { sessionId: Id<"uploadSessions">; assetId: Id<"mediaAssets">; expiresAt: number };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Each upload starts a second after the one before. */
const start = async (f: MediaFixture, who: Who, name = "clip.mp4", bytes = 1000) => { later(1000); return f.action<Started>(who, "media/uploads:start", { name, mimeType: "video/mp4", bytes, uploadedVia: "picker" }); };
const mine = (f: MediaFixture, who: Who) => f.query<Array<{ sessionId: string; state: string }>>(who, "media/uploads:mine");
const ids = async (f: MediaFixture, who: Who) => (await mine(f, who)).map(row => row.sessionId);

describe("uploads.mine", () => {
  it("gives what is needed to carry on, and nothing that is only the server's", async () => {
    const f = await mediaFixture(modules);
    const bytes = 2 * PART_SIZE + 5;
    const { sessionId, assetId, expiresAt } = await start(f, "editor", "Pit walk.mp4", bytes);
    await f.mutation("editor", "media/uploads:recordPart", { sessionId, partNumber: 2, etag: '"abc123"' });
    const answer = await mine(f, "editor");
    expect(answer).toEqual([{ sessionId, assetId, name: "Pit walk.mp4", bytes, partSize: PART_SIZE, partCount: 3, savedParts: [2], state: "uploading", expiresAt }]);
    const session = (await f.row(sessionId))!;
    for (const secret of [session.r2Key, session.r2UploadId, "abc123", "r2Key", "r2UploadId"]) expect(JSON.stringify(answer)).not.toContain(secret);
  });

  it("lists only the caller's own, newest first, whatever the role of the one who asks", async () => {
    const f = await mediaFixture(modules);
    const first = await start(f, "editor"), others = await start(f, "other"), second = await start(f, "editor");
    expect(await ids(f, "editor")).toEqual([second.sessionId, first.sessionId]);
    expect(await ids(f, "other")).toEqual([others.sessionId]);
    for (const who of ["reviewer", "admin", "coach", "kid", "parent"] as const) expect(await mine(f, who)).toEqual([]);
  });

  it("shows one that is being finished, and drops one that was stopped, finished or failed", async () => {
    const f = await mediaFixture(modules);
    const one = await start(f, "editor"), two = await start(f, "editor");
    await f.mutation("editor", "media/uploads:beginComplete", { sessionId: one.sessionId });
    expect(await mine(f, "editor")).toMatchObject([{ sessionId: two.sessionId, state: "uploading" }, { sessionId: one.sessionId, state: "completing" }]);
    await f.mutation("editor", "media/uploads:finishComplete", { sessionId: one.sessionId });
    await f.action("editor", "media/uploads:abort", { sessionId: two.sessionId });
    expect(await mine(f, "editor")).toEqual([]);
    // R2 did not confirm the abort: the session waits for the sweeper as `uploading`, but the upload is over.
    const three = await start(f, "editor");
    await f.mutation("editor", "media/uploads:failUpload", { sessionId: three.sessionId, code: "size_mismatch", aborted: false });
    expect(await f.row(three.sessionId)).toMatchObject({ state: "uploading" });
    expect(await mine(f, "editor")).toEqual([]);
  });

  it("gives the live ones before any that ran out and wait for the sweeper", async () => {
    const f = await mediaFixture(modules);
    const old = [await start(f, "editor"), await start(f, "editor")];
    later(SESSION_MS);
    // No clock in a query: these have run out, and the app sees that from `expiresAt`.
    expect(await ids(f, "editor")).toEqual([old[1].sessionId, old[0].sessionId]);
    expect(old.every(session => session.expiresAt <= Date.now())).toBe(true);
    const live = [await start(f, "editor"), await start(f, "editor")];
    await f.mutation("editor", "media/uploads:beginComplete", { sessionId: live[0].sessionId });
    expect(await ids(f, "editor")).toEqual([live[1].sessionId, live[0].sessionId, old[1].sessionId, old[0].sessionId]);
  });

  it("lists all three when a refused cancel reopens the oldest after a third was started", async () => {
    const f = await mediaFixture(modules);
    const first = await start(f, "editor"), second = await start(f, "editor");
    await f.mutation("editor", "media/uploads:claimAbort", { sessionId: first.sessionId });
    const third = await start(f, "editor");
    await f.mutation("editor", "media/uploads:releaseAbort", { sessionId: first.sessionId });
    expect(await ids(f, "editor")).toEqual([third.sessionId, second.sessionId, first.sessionId]);
  });

  it("finds an older live upload behind every newer one that failed and waits for the sweeper, over two start windows", async () => {
    const f = await mediaFixture(modules);
    const live = await start(f, "editor");
    const failed = async (count: number) => {
      for (let n = 0; n < count; n++) {
        const { sessionId } = await start(f, "editor");
        await f.mutation("editor", "media/uploads:failUpload", { sessionId, code: "size_mismatch", aborted: false });
      }
    };
    await failed(START_LIMIT_PER_HOUR - 1);
    later(HOUR_MS);
    await failed(START_LIMIT_PER_HOUR);
    expect(await ids(f, "editor")).toEqual([live.sessionId]);
  });

  it("refuses someone signed out and someone with no Media role, as `allowed` does", async () => {
    const f = await mediaFixture(modules);
    for (const name of ["media/uploads:mine", "media/uploads:allowed"]) {
      expect(await refusalOf(f.query("none", name))).toBe("You do not have access to this. Ask a Coach.");
      expect(await refusalOf(f.t.query(makeFunctionReference<"query">(name), {}))).toBe("You are not signed in. Sign in to continue.");
    }
  });
});
