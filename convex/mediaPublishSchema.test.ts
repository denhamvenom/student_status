/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { mediaFixture, refusalOf, type MediaFixture } from "../testMediaFixture";

// The tables of publishing (M9 contract, section C): rows stored before it stay valid, and what a new send does to the new fields.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

type Ref = { postId: Id<"posts">; revision: number };
const reel = (assetId: Id<"mediaAssets">, caption = "Go Venom") => ({ type: "reel", caption, facebookCaption: null, items: [{ assetId, variantIds: [] }], tags: [], platforms: ["instagram", "facebook"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null });
async function sentPost(f: MediaFixture) {
  const assetId = await f.asset(f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/synthetic", durationMs: 9_000 });
  const draft = await f.mutation<Ref>("editor", "media/posts:create", { content: reel(assetId) });
  const { revision } = await f.mutation<{ revision: number }>("editor", "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
  const [review] = await f.rows("postReviews");
  return { assetId, post: { postId: draft.postId, revision }, reviewId: review._id };
}
const target = (postId: Id<"posts">, reviewId: Id<"postReviews">, extra: Partial<Doc<"postTargets">> = {}) => ({
  postId, platform: "instagram" as const, kind: "ig_reel" as const, revision: 2, reviewId, runKey: "r2.1", accountId: "1", status: "waiting" as const, prepared: [], attempt: 0, lease: 0, copyStorageIds: [], copyR2Keys: [], updatedAt: NOW, ...extra,
});
const edit = (f: MediaFixture, { assetId, post }: { assetId: Id<"mediaAssets">; post: Ref }, caption = "Better") =>
  f.mutation<{ revision: number }>("editor", "media/posts:resubmit", { postId: post.postId, expectedRevision: post.revision, content: reel(assetId, caption) });

describe("rows stored before publishing", () => {
  it.each(["draft", "changes", "pending", "approved", "scheduled", "publishing", "published", "partial", "failed", "cancelled"] as const)("a %s post without the new fields is valid", async status => {
    const f = await mediaFixture(modules);
    const postId = await f.insert("posts", { authorId: f.ids.editor, type: "post", title: "Old", status, caption: "", items: [], tags: [], platforms: [], revision: 1, createdAt: 1, updatedAt: 1 });
    expect(await f.row(postId)).not.toHaveProperty("publishRun");
    expect(await f.query("editor", "media/posts:get", { postId })).toMatchObject({ id: postId, status });
  });

  it("settings, photos and notices are valid as they were", async () => {
    const f = await mediaFixture(modules);
    await f.insert("mediaSettings", { key: "team", flags: { fbMultiPhoto: false, fbStories: false, fbMentionLinks: false }, publishingPaused: false, metaAppLive: false, phoneUpload: "reviewers", updatedBy: f.ids.coach, updatedAt: 1 });
    expect(await f.row(await f.asset(f.ids.editor))).not.toHaveProperty("usedAt");
    for (const kind of ["sent", "approved", "changes", "rejected", "published", "partial", "failed"] as const) await f.insert("mediaNotifications", { userId: f.ids.editor, kind, createdAt: 1 });
    expect(await f.rows("mediaNotifications")).toHaveLength(7);
  });
});

describe("a platform’s row", () => {
  it("takes the least and the most it can hold, and no word of Meta’s", async () => {
    const f = await mediaFixture(modules);
    const { post, reviewId } = await sentPost(f);
    await f.insert("postTargets", target(post.postId, reviewId));
    await f.insert("postTargets", target(post.postId, reviewId, {
      platform: "facebook", kind: "fb_reel", status: "failed", prepared: [{ item: 0, id: "10" }], publishId: "11", sentAt: NOW, externalId: "12", permalink: "https://www.facebook.com/reel/12", publishedAt: NOW, attempt: 4, nextAttemptAt: NOW, lease: 7, leaseUntil: NOW,
      copyR2Keys: ["p/copy"], copyCreatedAt: NOW, lastError: { code: "daily_limit", metaCode: 4, metaSubcode: 2207042, retryable: false },
    }));
    expect(await f.rows("postTargets")).toHaveLength(2);
    await expect(f.insert("postTargets", target(post.postId, reviewId, { lastError: { code: "made up" as never, retryable: false } }))).rejects.toThrow();
    await expect(f.insert("postTargets", target(post.postId, reviewId, { lastError: { code: "auth", retryable: false, message: "x" } as never }))).rejects.toThrow();
  });
});

describe("sending an edited post again", () => {
  it("takes the time, the reason it was held, the question to try again and the waiting job away", async () => {
    const f = await mediaFixture(modules);
    const seed = await sentPost(f);
    const jobId = await f.t.run(ctx => ctx.scheduler.runAt(NOW + 86_400_000, internal.media.metaAccounts.markUnconfigured, {}));
    await f.patch(seed.post.postId, { status: "scheduled", reviewedRevision: 2, approvedBy: f.ids.reviewer, scheduledBy: f.ids.reviewer, scheduledAt: NOW + 86_400_000, scheduledJobId: jobId, held: { reason: "paused", at: NOW }, retryAskedAt: NOW, publishRun: 3 });
    expect(await edit(f, seed)).toEqual({ revision: 3 });
    const row = (await f.row(seed.post.postId))!;
    for (const field of ["reviewedRevision", "approvedBy", "scheduledBy", "scheduledAt", "scheduledJobId", "held", "retryAskedAt"]) expect(row).not.toHaveProperty(field);
    // The number of runs only goes up: a new run must never get the name of an old one.
    expect(row).toMatchObject({ status: "pending", publishRun: 3 });
    expect(await f.t.run(async ctx => (await ctx.db.system.get("_scheduled_functions", jobId))?.state.kind)).toBe("canceled");
  });

  const CLOSED = "This post can’t be edited now. Close it and open it again to see where it is.";
  it.each<[string, Array<Doc<"postTargets">["status"]>, boolean]>([
    ["both failed", ["failed", "failed"], true],
    ["one failed and the other was stopped", ["failed", "stopped"], true],
    ["one is published", ["published", "failed"], false],
    ["one may be out", ["failed", "unconfirmed"], false],
    ["one is being published", ["failed", "publishing"], false],
    ["one still waits", ["failed", "waiting"], false],
    ["nothing is known of its platforms", [], false],
  ])("a failed post of which %s", async (_name, statuses, allowed) => {
    const f = await mediaFixture(modules);
    const seed = await sentPost(f);
    await f.patch(seed.post.postId, { status: "failed" });
    for (const [index, status] of statuses.entries()) await f.insert("postTargets", target(seed.post.postId, seed.reviewId, { platform: index === 0 ? "instagram" : "facebook", status }));
    const before = await f.row(seed.post.postId);
    if (allowed) {
      expect(await edit(f, seed)).toEqual({ revision: 3 });
      expect((await f.row(seed.post.postId))!.status).toBe("pending");
    } else {
      expect(await refusalOf(edit(f, seed))).toBe(CLOSED);
      expect(await f.row(seed.post.postId)).toEqual(before);
    }
  });
});

describe("the new notices", () => {
  it("name the author who asks for another try, and nobody else", async () => {
    const f = await mediaFixture(modules);
    const { post } = await sentPost(f);
    await f.patch(post.postId, { status: "failed" });
    for (const kind of ["retry_asked", "returned", "held"] as const) await f.insert("mediaNotifications", { userId: f.ids.admin, kind, postId: post.postId, revision: post.revision, createdAt: NOW });
    const { page } = await f.query<{ page: Array<{ kind: string; actorName: string | null }> }>("admin", "media/notifications:mine", { paginationOpts: { numItems: 10, cursor: null } });
    expect(page.map(({ kind, actorName }) => [kind, actorName]).sort()).toEqual([["held", null], ["retry_asked", "editor"], ["returned", null]]);
  });
});
