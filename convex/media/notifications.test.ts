/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";
import { notifyFinished } from "./notifications";

// IMPLEMENTATION.md 3.5 and 5.3 (completion notices), and the M7 card. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

type Ref = { postId: Id<"posts">; revision: number };
type Notice = { id: Id<"mediaNotifications">; kind: string; title: string; read: boolean; mine: boolean; actorName: string | null };
const content = (assetId: Id<"mediaAssets">, caption = "Go Venom") => ({
  type: "reel", caption, facebookCaption: null, items: [{ assetId, variantIds: [] }], tags: [], platforms: ["instagram"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null,
});
async function send(f: MediaFixture, who: Who = "editor") {
  const assetId = await f.asset(f.ids[who], { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/synthetic", durationMs: 9_000 });
  const draft = await f.mutation<Ref>(who, "media/posts:create", { content: content(assetId) });
  const { revision } = await f.mutation<{ revision: number }>(who, "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
  return { postId: draft.postId, revision, assetId };
}
const approve = async (f: MediaFixture, post: Ref, who: Who = "reviewer") =>
  (await f.mutation<Array<{ reviewId: Id<"postReviews"> }>>(who, "media/review:approve", { posts: [{ postId: post.postId, expectedRevision: post.revision }] }))[0].reviewId;
const bell = async (f: MediaFixture, who: Who) => (await f.query<{ page: Notice[] }>(who, "media/notifications:mine", { paginationOpts: { numItems: 50, cursor: null } })).page;
const count = async (f: MediaFixture, who: Who) => (await f.query<{ count: number }>(who, "media/notifications:unreadCount")).count;
const kinds = async (f: MediaFixture, who: Who) => (await bell(f, who)).map(notice => notice.kind);
const stored = (f: MediaFixture) => f.rows("mediaNotifications");
const finish = async (f: MediaFixture, postId: Id<"posts">, extra: Partial<Doc<"posts">>) => {
  await f.patch(postId, extra);
  await f.t.run(ctx => notifyFinished(ctx, postId));
};

describe("sent for review", () => {
  it("tells each Reviewer and up once, not the author and not an Editor", async () => {
    const f = await mediaFixture(modules);
    await send(f);
    for (const who of ["reviewer", "admin", "coach"] as const) expect(await bell(f, who)).toEqual([expect.objectContaining({ kind: "sent", title: "Go Venom", read: false, mine: false, actorName: "editor" })]);
    expect((await stored(f)).map(row => row.userId).sort()).toEqual([f.ids.reviewer, f.ids.admin, f.ids.coach].sort());
    await send(f, "reviewer");
    expect((await stored(f)).filter(row => row.userId === f.ids.reviewer)).toHaveLength(1);
  });

  it("does not tell a Reviewer whose access has ended, or a Student about a Mentors-only event", async () => {
    const f = await mediaFixture(modules);
    const grants = await f.rows("mediaAccess");
    await f.patch(grants.find(row => row.userId === f.ids.kid)!._id, { role: "reviewer" });
    await f.patch(f.ids.admin, { accessRevision: 1 });
    const eventId = await f.event({ audienceKind: "mentorsOnly" });
    const assetId = await f.asset(f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/synthetic", durationMs: 9_000 });
    const draft = await f.mutation<Ref>("editor", "media/posts:create", { content: { ...content(assetId), eventId } });
    await f.mutation("editor", "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
    expect((await stored(f)).map(row => row.userId).sort()).toEqual([f.ids.reviewer, f.ids.coach].sort());
  });

  it("keeps one notice a person and post when it is sent again, new and unread", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    await f.mutation("reviewer", "media/notifications:markRead", { ids: null });
    vi.setSystemTime(NOW + 1000);
    await f.mutation("editor", "media/posts:resubmit", { postId: post.postId, expectedRevision: post.revision, content: content(post.assetId, "Better") });
    expect(await bell(f, "reviewer")).toEqual([expect.objectContaining({ kind: "sent", title: "Better", read: false, createdAt: NOW + 1000 })]);
    expect(await stored(f)).toHaveLength(3);
  });

  it("is hidden once the post is decided, and comes back with Undo", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const reviewId = await approve(f, post);
    for (const who of ["reviewer", "admin", "coach"] as const) {
      expect(await bell(f, who)).toEqual([]);
      expect(await count(f, who)).toBe(0);
    }
    await f.mutation("reviewer", "media/review:undo", { reviewIds: [reviewId] });
    expect(await kinds(f, "admin")).toEqual(["sent"]);
  });
});

describe("decisions", () => {
  it.each([["approve", "approved"], ["requestChanges", "changes"], ["reject", "rejected"]] as const)("tells the author after %s, once, and Undo takes it back", async (name, kind) => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const reviewId = name === "approve" ? await approve(f, post)
      : (await f.mutation<{ reviewId: Id<"postReviews"> }>("reviewer", `media/review:${name}`, { postId: post.postId, expectedRevision: post.revision, note: "Please" })).reviewId;
    expect(await bell(f, "editor")).toEqual([expect.objectContaining({ kind, title: "Go Venom", mine: true, actorName: "reviewer" })]);
    await f.mutation("reviewer", "media/review:undo", { reviewIds: [reviewId] });
    expect(await bell(f, "editor")).toEqual([]);
    expect((await stored(f)).filter(row => row.userId === f.ids.editor)).toEqual([]);
  });

  it("does not tell a Coach about their own approval", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, "coach");
    await f.mutation("coach", "media/review:approve", { posts: [{ postId: post.postId, expectedRevision: post.revision }], selfApprovalReason: "Only me" });
    expect((await stored(f)).filter(row => row.userId === f.ids.coach)).toEqual([]);
  });
});

describe("publishing finished", () => {
  it.each(["published", "partial", "failed"] as const)("tells the author, approver and scheduler of a %s post once each, however often it is called", async status => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    await approve(f, post);
    await f.mutation("editor", "media/notifications:markRead", { ids: null });
    await finish(f, post.postId, { status, scheduledBy: f.ids.admin });
    await finish(f, post.postId, {});
    const finished = (await stored(f)).filter(row => row.kind === status);
    expect(finished.map(row => row.userId).sort()).toEqual([f.ids.editor, f.ids.reviewer, f.ids.admin].sort());
    expect(await bell(f, "admin")).toEqual([expect.objectContaining({ kind: status, actorName: null })]);
  });

  it("tells one person once when they approved and scheduled their own post", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, "coach");
    await finish(f, post.postId, { status: "published", approvedBy: f.ids.coach, scheduledBy: f.ids.coach });
    expect((await stored(f)).filter(row => row.kind === "published").map(row => row.userId)).toEqual([f.ids.coach]);
  });

  it("does nothing for a post that has not finished", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const before = await stored(f);
    for (const status of ["pending", "approved", "scheduled", "publishing", "cancelled"] as const) await finish(f, post.postId, { status });
    expect(await stored(f)).toEqual(before);
  });
});

describe("preferences", () => {
  it("are on until turned off, one person at a time, and stop new notices of that kind", async () => {
    const f = await mediaFixture(modules);
    expect(await f.query("editor", "media/notifications:preferences")).toEqual({ review: true, decisions: true, failed: true });
    await f.mutation("reviewer", "media/notifications:setPreference", { preference: "review", on: false });
    await f.mutation("editor", "media/notifications:setPreference", { preference: "decisions", on: false });
    await f.mutation("editor", "media/notifications:setPreference", { preference: "failed", on: false });
    expect(await f.query("editor", "media/notifications:preferences")).toEqual({ review: true, decisions: false, failed: false });
    expect(await f.query("admin", "media/notifications:preferences")).toEqual({ review: true, decisions: true, failed: true });
    const post = await send(f);
    await approve(f, post, "admin");
    await finish(f, post.postId, { status: "failed" });
    expect((await stored(f)).map(row => [row.userId, row.kind]).sort()).toEqual([[f.ids.admin, "sent"], [f.ids.coach, "sent"], [f.ids.admin, "failed"]].sort());
    await f.mutation("editor", "media/notifications:setPreference", { preference: "failed", on: true });
    expect(await f.query("editor", "media/notifications:preferences")).toEqual({ review: true, decisions: false, failed: true });
  });
});

describe("one’s own notices only", () => {
  it("counts, reads and marks nothing of anyone else’s", async () => {
    const f = await mediaFixture(modules);
    await send(f);
    await send(f);
    const [first, second] = await bell(f, "reviewer");
    await f.mutation("admin", "media/notifications:markRead", { ids: [first.id] });
    expect(await count(f, "reviewer")).toBe(2);
    await f.mutation("reviewer", "media/notifications:markRead", { ids: [first.id] });
    expect(await count(f, "reviewer")).toBe(1);
    expect((await bell(f, "reviewer")).map(notice => notice.read)).toEqual([true, false]);
    await f.mutation("reviewer", "media/notifications:markRead", { ids: null });
    expect(await count(f, "reviewer")).toBe(0);
    expect(await count(f, "admin")).toBe(2);
    expect(second.read).toBe(false);
    expect(await bell(f, "other")).toEqual([]);
    const ids = Array.from({ length: 101 }, () => first.id);
    expect(await refusalOf(f.mutation("reviewer", "media/notifications:markRead", { ids }))).toBe("Too many notifications were chosen at once. Reload the page and try again.");
  });

  it("counts up to 100", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    await f.t.run(async ctx => { for (let i = 0; i < 101; i++) await ctx.db.insert("mediaNotifications", { userId: f.ids.editor, kind: "approved", postId: post.postId, revision: 1, createdAt: NOW + i }); });
    expect(await f.query("editor", "media/notifications:unreadCount")).toEqual({ count: 100, more: true });
  });

  it("leaves out a notice about a post the reader may no longer see", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.reviewer)!;
    await f.patch(grant._id, { role: "editor" });
    expect(await bell(f, "reviewer")).toEqual([]);
    expect(await count(f, "reviewer")).toBe(0);
    await f.t.run(ctx => ctx.db.delete(post.postId));
    expect(await bell(f, "admin")).toEqual([]);
  });
});
