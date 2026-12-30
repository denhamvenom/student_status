/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { FAKE_DRIVE } from "../../testDriveFake";
import { FAKE_R2_ENV } from "../../testR2Fake";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";

// The rules are IMPLEMENTATION.md 3.5 and the M7 card. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
const DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Ref = { postId: Id<"posts">; revision: number };
type Approval = { postId: Id<"posts">; ok: boolean; reviewId: Id<"postReviews">; reason?: string };
type Undone = { reviewId: Id<"postReviews">; ok: boolean; reason?: string };
type Detail = {
  status: string; mine: boolean; title: string; instagramText: string | null; event: { name: string; startsAt: number } | null; tags: Array<{ name: string }>; flags: string[];
  items: Array<{ file: { source: string; uploaderRole: string | null } | null; usable: boolean; notInDrive: boolean; picture: unknown }>; decisions: Array<{ decision: string; note: string | null }>;
};

/** A video that plays, so a Reel needs nothing else. */
const video = (f: MediaFixture, owner: Who = "editor", extra: Partial<Doc<"mediaAssets">> = {}) =>
  f.asset(f.ids[owner], { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/synthetic", durationMs: 9_000, ...extra });
const reel = (assetId: Id<"mediaAssets">, extra: Record<string, unknown> = {}) => ({
  type: "reel", caption: "Go Venom", facebookCaption: null, items: [{ assetId, variantIds: [] }], tags: [], platforms: ["instagram"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null, ...extra,
});
/** A post written and sent by `who`. */
async function send(f: MediaFixture, extra: Record<string, unknown> = {}, who: Who = "editor", assetId?: Id<"mediaAssets">): Promise<Ref> {
  const draft = await f.mutation<Ref>(who, "media/posts:create", { content: reel(assetId ?? await video(f, who), extra) });
  const { revision } = await f.mutation<{ revision: number }>(who, "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
  return { postId: draft.postId, revision };
}
const item = (post: Ref) => ({ postId: post.postId, expectedRevision: post.revision });
const approve = (f: MediaFixture, posts: Ref[], who: Who = "reviewer", selfApprovalReason?: string) =>
  f.mutation<Approval[]>(who, "media/review:approve", { posts: posts.map(item), ...(selfApprovalReason === undefined ? {} : { selfApprovalReason }) });
const changes = (f: MediaFixture, post: Ref, who: Who = "reviewer", note = "Use the other clip") => f.mutation<{ reviewId: Id<"postReviews"> }>(who, "media/review:requestChanges", { ...item(post), note });
const reject = (f: MediaFixture, post: Ref, who: Who = "reviewer", note?: string) => f.mutation<{ reviewId: Id<"postReviews"> }>(who, "media/review:reject", { ...item(post), ...(note === undefined ? {} : { note }) });
const undo = (f: MediaFixture, reviewIds: Id<"postReviews">[], who: Who = "reviewer") => f.mutation<Undone[]>(who, "media/review:undo", { reviewIds });
const queue = async (f: MediaFixture, who: Who = "reviewer", extra: Record<string, unknown> = {}) =>
  (await f.query<{ page: Array<{ id: Id<"posts">; flags: string[]; authorName: string; mine: boolean }> }>(who, "media/review:queue", { paginationOpts: { numItems: 50, cursor: null }, now: Date.now(), ...extra })).page;
const detail = (f: MediaFixture, post: Ref, who: Who = "reviewer") => f.query<Detail | null>(who, "media/review:get", { postId: post.postId, now: Date.now() });
const rows = (f: MediaFixture) => f.rows("postReviews");
const status = async (f: MediaFixture, post: Ref) => (await f.row(post.postId))!.status;
/** The Student is made a Reviewer. */
async function studentReviewer(f: MediaFixture) {
  const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.kid)!;
  await f.patch(grant._id, { role: "reviewer" });
}

describe("who may review", () => {
  it.each<Who>(["editor", "other", "kid", "parent", "none"])("refuses %s in every function", async who => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const [{ reviewId }] = await approve(f, [post]);
    const before = [await f.row(post.postId), await rows(f)];
    const refused = "You do not have access to this. Ask a Coach.";
    for (const call of [queue(f, who), detail(f, post, who), approve(f, [post], who), changes(f, post, who), reject(f, post, who), undo(f, [reviewId], who)]) expect(await refusalOf(call)).toBe(refused);
    expect([await f.row(post.postId), await rows(f)]).toEqual(before);
  });
});

describe("the queue", () => {
  it("lists pending posts, longest waiting first, and one subteam when asked", async () => {
    const f = await mediaFixture(modules);
    const first = await send(f, { caption: "First" }, "kid");
    vi.setSystemTime(NOW + 1000);
    const second = await send(f, { caption: "Second" });
    await f.mutation("editor", "media/posts:create", { content: reel(await video(f)) }); // a draft
    expect((await queue(f)).map(row => row.id)).toEqual([first.postId, second.postId]);
    expect(await queue(f, "reviewer", { teamLabel: "Programming" })).toMatchObject([{ id: first.postId, authorName: "kid", authorTeamLabel: "Programming", title: "First", itemCount: 1, submittedAt: NOW, mine: false, flags: [] }]);
    await approve(f, [first]);
    expect((await queue(f)).map(row => row.id)).toEqual([second.postId]);
    expect(await refusalOf(f.query("reviewer", "media/review:queue", { paginationOpts: { numItems: 51, cursor: null }, now: NOW }))).toBe("Review queue could not load. Reload the page and try again.");
  });
});

describe("the review page", () => {
  it("shows the copy that was sent, whatever the live names say now", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const orgId = await f.org();
    const post = await send(f, { caption: "{{event.name}} is {{event.when}}", eventId, tags: [{ orgId }] });
    await f.patch(eventId, { name: "Moved" });
    await f.patch(orgId, { name: "Renamed" });
    expect(await detail(f, post)).toMatchObject({ status: "pending", mine: false, instagramText: "Kickoff is in 9 days", event: { name: "Kickoff" }, tags: [{ name: "Synthetic Steel" }], flags: [], decisions: [] });
  });

  it("says where each file came from, with the stored role of a phone’s owner", async () => {
    const f = await mediaFixture(modules);
    // The Parent's session reads as "mentor"; the stored role is what counts.
    const post = await send(f, {}, "parent", await video(f, "parent", { source: "upload" }));
    const drive = await send(f);
    expect(await detail(f, post)).toMatchObject({ items: [{ file: { source: "upload", uploaderRole: "parent" }, usable: true, notInDrive: false }] });
    expect(await detail(f, drive)).toMatchObject({ items: [{ file: { source: "drive", uploaderRole: null } }] });
    expect(JSON.stringify(await detail(f, post))).not.toMatch(/r2Key|v\/synthetic|storageId|sha256/);
  });

  it("is null for a draft and once the author has started changing it", async () => {
    const f = await mediaFixture(modules);
    const draft = await f.mutation<Ref>("editor", "media/posts:create", { content: reel(await video(f)) });
    expect(await detail(f, draft)).toBeNull();
    const post = await send(f);
    await changes(f, post);
    expect(await detail(f, post)).toMatchObject({ status: "changes", decisions: [{ decision: "changes", note: "Use the other clip", byName: "reviewer" }] });
    await f.mutation("editor", "media/posts:updateDraft", { postId: post.postId, expectedRevision: post.revision, content: reel((await f.row(post.postId))!.items[0].assetId) });
    expect(await detail(f, post)).toBeNull();
  });
});

describe("flags", () => {
  const flagsNow = async (f: MediaFixture, post: Ref) => [(await queue(f))[0].flags.sort(), (await detail(f, post))!.flags.sort()];
  const both = (...flags: string[]) => [flags, flags];

  it("says the planned time has passed", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, { plannedAt: NOW + DAY });
    expect(await flagsNow(f, post)).toEqual(both());
    vi.setSystemTime(NOW + DAY + 1);
    expect(await flagsNow(f, post)).toEqual(both("planned_passed"));
  });

  it("says the day words are wrong when the post goes out on another day", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const post = await send(f, { caption: "{{event.name}} is {{event.when}}", eventId });
    expect(await flagsNow(f, post)).toEqual(both());
    // With no planned date the words count from the day it was sent.
    vi.setSystemTime(NOW + DAY);
    expect(await flagsNow(f, post)).toEqual(both("day_words_wrong"));
  });

  it("says the day words are wrong when the event moved, and keeps them for a planned day still to come", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const post = await send(f, { caption: "{{event.name}} is {{event.when}}", eventId, plannedAt: NOW + 8 * DAY });
    vi.setSystemTime(NOW + 3 * DAY);
    expect(await flagsNow(f, post)).toEqual(both());
    await f.patch(eventId, { startsAt: NOW + 12 * DAY });
    expect(await flagsNow(f, post)).toEqual(both("day_words_wrong"));
  });

  it("says a graphic counts from another day", async () => {
    const f = await mediaFixture(modules);
    const assetId = await f.asset(f.ids.editor, { source: "canvas", countsFrom: "2027-01-01" });
    const variantId = await f.variant(assetId, f.ids.editor, { storageId: await f.t.run(ctx => ctx.storage.store(new Blob(["graphic"]))) });
    const post = await send(f, { type: "post", items: [{ assetId, variantIds: [variantId] }] }, "editor", assetId);
    expect(await flagsNow(f, post)).toEqual(both());
    vi.setSystemTime(NOW + DAY);
    expect(await flagsNow(f, post)).toEqual(both("graphic_day_wrong"));
  });

  it("says a file is no longer usable", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const post = await send(f, {}, "editor", assetId);
    await f.patch(assetId, { state: "failed" });
    expect(await flagsNow(f, post)).toEqual(both("media_unusable"));
    expect(await approve(f, [post])).toEqual([{ postId: post.postId, ok: false, reason: "media_unusable" }]);
    expect(await status(f, post)).toBe("pending");
  });

  it("says a Drive source, also one inside a graphic, can’t be found", async () => {
    for (const [name, value] of Object.entries({ MEDIA_DRIVE_ID: FAKE_DRIVE.driveId, MEDIA_DRIVE_TEST_FOLDER_ID: FAKE_DRIVE.testFolderId, MEDIA_DRIVE_SCOPE: "test" })) vi.stubEnv(name, value);
    const f = await mediaFixture(modules);
    const source = await f.asset(f.ids.editor, { driveFileId: "file1" });
    await f.insert("driveFiles", { driveFileId: "file1", driveId: FAKE_DRIVE.driveId, name: "a.jpg", folderId: "folder", folderPath: "", mimeType: "image/jpeg", kind: "image", bytes: 10, md5: "m", modifiedTime: 1, thumbState: "none", thumbTries: 0, thumbAfter: 0, removed: true, seenWalk: 1, searchText: "a", indexedAt: 1 });
    const graphic = await f.asset(f.ids.editor, { source: "canvas", madeFrom: [source] });
    const variantId = await f.variant(graphic, f.ids.editor, { storageId: await f.t.run(ctx => ctx.storage.store(new Blob(["graphic"]))) });
    const post = await send(f, { type: "post", items: [{ assetId: graphic, variantIds: [variantId] }] }, "editor", graphic);
    expect(await flagsNow(f, post)).toEqual(both("drive_not_found"));
    expect(await detail(f, post)).toMatchObject({ items: [{ notInDrive: true, usable: true }] });
    // The post's own copy is still there, so it can be approved.
    expect(await approve(f, [post])).toMatchObject([{ ok: true }]);
  });
});

describe("approving", () => {
  it("approves the copy that was sent, and an edit after it needs approval again", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const post = await send(f, {}, "editor", assetId);
    const [{ reviewId }] = await approve(f, [post]);
    expect(await f.row(post.postId)).toMatchObject({ status: "approved", revision: post.revision, reviewedRevision: post.revision, approvedBy: f.ids.reviewer });
    expect(await f.row(reviewId)).toMatchObject({ decision: "approved", revision: post.revision, by: f.ids.reviewer, at: NOW, snapshot: { instagramText: "Go Venom" } });
    await f.mutation("editor", "media/posts:resubmit", { postId: post.postId, expectedRevision: post.revision, content: reel(assetId, { caption: "New words" }) });
    const after = (await f.row(post.postId))!;
    expect(after).toMatchObject({ status: "pending", revision: post.revision + 1 });
    expect([after.approvedBy, after.reviewedRevision]).toEqual([undefined, undefined]);
    expect(await approve(f, [post])).toEqual([{ postId: post.postId, ok: false, reason: "changed" }]);
  });

  it("takes 20 at once, refuses 21 and the same post twice, and skips only what it cannot approve", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const posts: Ref[] = [];
    for (let i = 0; i < 21; i++) posts.push(await send(f, { caption: `Post ${i}` }, "editor", assetId));
    expect(await refusalOf(approve(f, posts))).toBe("Choose 1 to 20 posts, then approve again.");
    expect(await refusalOf(approve(f, []))).toBe("Choose 1 to 20 posts, then approve again.");
    expect(await refusalOf(approve(f, [posts[0], posts[0]]))).toBe("The same post is chosen twice. Reload the page and try again.");
    const own = await send(f, {}, "reviewer");
    await approve(f, [posts[1]], "admin");
    const chosen = [posts[0], posts[1], { ...posts[2], revision: 1 }, own, ...posts.slice(3, 19)];
    expect(chosen).toHaveLength(20);
    const results = await approve(f, chosen);
    expect(results.slice(0, 4)).toMatchObject([{ ok: true }, { ok: false, reason: "not_pending" }, { ok: false, reason: "changed" }, { ok: false, reason: "own_post" }]);
    expect(results.slice(4).every(result => result.ok)).toBe(true);
    expect(await status(f, own)).toBe("pending");
    expect(await status(f, posts[2])).toBe("pending");
  });
});

describe("one’s own post", () => {
  it.each<Who>(["reviewer", "admin"])("cannot be decided by %s, reason or not", async who => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, who);
    expect(await approve(f, [post], who, "I am sure")).toEqual([{ postId: post.postId, ok: false, reason: "own_post" }]);
    for (const call of [changes(f, post, who), reject(f, post, who)]) expect(await refusalOf(call)).toBe("You can’t review your own post. Ask another Reviewer to do it.");
    expect(await status(f, post)).toBe("pending");
    expect(await f.rows("audit")).toEqual([]);
  });

  it("can be approved by a Coach alone, with a reason, which is kept and audited", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, "coach"), other = await send(f);
    expect(await approve(f, [post], "coach")).toEqual([{ postId: post.postId, ok: false, reason: "reason_required" }]);
    expect(await approve(f, [post], "coach", " \u200b ")).toEqual([{ postId: post.postId, ok: false, reason: "reason_required" }]);
    expect(await refusalOf(approve(f, [post], "coach", "a".repeat(1001)))).toBe("That reason is too long. Shorten it to 1,000 characters.");
    expect((await approve(f, [post, other], "coach", "Nobody else is here"))[0]).toEqual({ postId: post.postId, ok: false, reason: "own_post" });
    expect(await refusalOf(changes(f, post, "coach"))).toBe("You can’t review your own post. Ask another Reviewer to do it.");
    const [{ reviewId }] = await approve(f, [post], "coach", " Nobody else is here ");
    expect(await f.row(reviewId)).toMatchObject({ decision: "approved", selfApprovalReason: "Nobody else is here" });
    expect(await f.rows("audit")).toEqual([expect.objectContaining({ actorId: f.ids.coach, entity: "posts", entityId: post.postId, action: "selfApproved", reason: "Nobody else is here" })]);
  });
});

describe("requesting changes and rejecting", () => {
  it("needs a note to ask for changes, and gives it to the author", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    expect(await refusalOf(changes(f, post, "reviewer", "  "))).toBe("Write what should change, then send it.");
    expect(await refusalOf(changes(f, post, "reviewer", "a".repeat(1001)))).toBe("That note is too long. Shorten it to 1,000 characters.");
    await changes(f, post);
    expect(await status(f, post)).toBe("changes");
    const feedback = { decision: "changes", note: "Use the other clip", at: NOW, byName: "reviewer" };
    expect(await f.query("editor", "media/posts:get", { postId: post.postId })).toMatchObject({ feedback });
    expect(await f.query("editor", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } })).toMatchObject({ page: [{ feedback }] });
    expect(await f.query("reviewer", "media/posts:get", { postId: post.postId })).not.toHaveProperty("feedback");
    expect(await refusalOf(changes(f, post))).toBe("This post isn’t waiting for review anymore. Go back to Review queue to see what’s there.");
  });

  it("cancels a rejected post and keeps everything said about it, with or without a note", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f), quiet = await send(f);
    await reject(f, post, "reviewer", "Not this one");
    await reject(f, quiet);
    expect(await status(f, post)).toBe("cancelled");
    expect((await rows(f)).filter(row => row.postId === post.postId).map(row => row.decision)).toEqual(["submitted", "rejected"]);
    expect(await f.query("editor", "media/posts:get", { postId: post.postId })).toMatchObject({ feedback: { decision: "rejected", note: "Not this one" } });
    expect(await f.query("editor", "media/posts:get", { postId: quiet.postId })).toMatchObject({ feedback: { decision: "rejected", note: null } });
  });

  it("shows no rejection on a post the author canceled after it came back", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    await changes(f, post);
    await f.mutation("editor", "media/posts:deleteDraft", { postId: post.postId, expectedRevision: post.revision });
    const read = await f.query("editor", "media/posts:get", { postId: post.postId });
    expect(read).toMatchObject({ status: "cancelled" });
    expect(read).not.toHaveProperty("feedback");
  });
});

describe("undo", () => {
  it.each([["approve", "approved"], ["requestChanges", "changes"], ["reject", "cancelled"]] as const)("takes back %s after exactly 10 seconds and keeps the rows", async (name, after) => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const reviewId = name === "approve" ? (await approve(f, [post]))[0].reviewId : (await (name === "reject" ? reject(f, post) : changes(f, post))).reviewId;
    expect(await status(f, post)).toBe(after);
    vi.setSystemTime(NOW + 10_000);
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: true, postId: post.postId }]);
    const restored = (await f.row(post.postId))!;
    expect(restored).toMatchObject({ status: "pending", revision: post.revision });
    expect([restored.approvedBy, restored.reviewedRevision]).toEqual([undefined, undefined]);
    expect((await rows(f)).map(row => row.decision)).toEqual(["submitted", after === "cancelled" ? "rejected" : after, "undone"]);
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: false, reason: "changed" }]);
  });

  it("is refused a moment later, to someone else, and for a row that is not a decision", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const sentRow = (await rows(f))[0]._id;
    const [{ reviewId }] = await approve(f, [post]);
    for (const who of ["admin", "coach"] as const) expect(await undo(f, [reviewId], who)).toEqual([{ reviewId, ok: false, reason: "not_found" }]);
    expect(await undo(f, [sentRow])).toEqual([{ reviewId: sentRow, ok: false, reason: "not_found" }]);
    vi.setSystemTime(NOW + 10_001);
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: false, reason: "too_late" }]);
    expect(await status(f, post)).toBe("approved");
  });

  it("is refused after the author edited, and after a publish time was set", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const edited = await send(f, {}, "editor", assetId), returned = await send(f), planned = await send(f);
    const [{ reviewId: approved }] = await approve(f, [edited]);
    const { reviewId: asked } = await changes(f, returned);
    const [{ reviewId: scheduled }] = await approve(f, [planned]);
    await f.mutation("editor", "media/posts:resubmit", { postId: edited.postId, expectedRevision: edited.revision, content: reel(assetId, { caption: "New" }) });
    await f.mutation("editor", "media/posts:updateDraft", { postId: returned.postId, expectedRevision: returned.revision, content: reel((await f.row(returned.postId))!.items[0].assetId, { caption: "Better" }) });
    await f.patch(planned.postId, { scheduledAt: NOW + DAY });
    expect((await undo(f, [approved, asked, scheduled])).map(result => result.reason)).toEqual(["changed", "changed", "changed"]);
    expect(await status(f, returned)).toBe("changes");
  });

  it("is refused to someone who is no longer a Reviewer", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const [{ reviewId }] = await approve(f, [post]);
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.reviewer)!;
    await f.patch(grant._id, { role: "editor" });
    expect(await refusalOf(undo(f, [reviewId]))).toBe("You do not have access to this. Ask a Coach.");
    expect(await status(f, post)).toBe("approved");
  });

  it("takes up to 20 rows at once", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const posts: Ref[] = [];
    for (let i = 0; i < 20; i++) posts.push(await send(f, { caption: `Post ${i}` }, "editor", assetId));
    const ids = (await approve(f, posts)).map(result => result.reviewId);
    expect(await refusalOf(undo(f, [...ids, (await rows(f))[0]._id]))).toBe("Choose 1 to 20 posts, then undo again.");
    expect((await undo(f, ids)).every(result => result.ok)).toBe(true);
    for (const post of posts) expect(await status(f, post)).toBe("pending");
  });

  it("does not hide what was sent after many approve and undo rounds", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const post = await send(f, {}, "editor", assetId);
    for (let i = 0; i < 25; i++) {
      const [{ reviewId }] = await approve(f, [post]);
      expect(await undo(f, [reviewId])).toMatchObject([{ ok: true }]);
    }
    expect(await queue(f)).toHaveLength(1);
    expect(await detail(f, post)).toMatchObject({ status: "pending", instagramText: "Go Venom" });
    // Sending the same content again still finds the send, so it changes nothing.
    expect(await f.mutation("editor", "media/posts:resubmit", { postId: post.postId, expectedRevision: post.revision, content: reel(assetId) })).toEqual({ revision: post.revision });
    await approve(f, [post]);
    expect(await f.mutation("editor", "media/posts:resubmit", { postId: post.postId, expectedRevision: post.revision, content: reel(assetId) })).toEqual({ revision: post.revision });
    expect(await status(f, post)).toBe("approved");
  });
});

describe("a Student Reviewer and a Mentors-only event", () => {
  it.each<[string, (f: MediaFixture, eventId: Id<"events">) => Promise<unknown>]>([
    ["the event is for Mentors only", (f, id) => f.patch(id, { audienceKind: "mentorsOnly" })],
    ["the event is gone", (f, id) => f.t.run(ctx => ctx.db.delete(id))],
  ])("gets nothing of the post when %s", async (_name, hide) => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    for (const [name, value] of Object.entries(FAKE_R2_ENV)) vi.stubEnv(name, value);
    const eventId = await f.event({ name: "Mentor dinner" });
    const assetId = await video(f);
    const post = await send(f, { caption: "{{event.name}}", eventId }, "editor", assetId);
    // While they may see the event, they get it like any Reviewer.
    expect(await queue(f, "kid")).toHaveLength(1);
    await hide(f, eventId);
    const missing = { postId: post.postId, revision: post.revision };
    expect(await queue(f, "kid")).toEqual([]);
    expect(await detail(f, post, "kid")).toBeNull();
    expect(await approve(f, [missing], "kid")).toEqual([{ postId: post.postId, ok: false, reason: "not_found" }]);
    for (const call of [changes(f, missing, "kid"), reject(f, missing, "kid")]) expect(await refusalOf(call)).toBe("We can’t find that post. Go back to Review queue and choose another one.");
    expect(await f.query("kid", "media/posts:get", { postId: post.postId })).toBeNull();
    expect(await refusalOf(f.action("kid", "media/posts:videoPreview", { postId: post.postId, assetId }))).toBe("We can’t find that video in this post. Close the post and open it again.");
    expect(await f.query("kid", "media/calendar:range", { from: NOW - DAY, to: NOW + DAY })).toMatchObject({ posts: [] });
    expect(await f.query("kid", "media/notifications:mine", { paginationOpts: { numItems: 10, cursor: null } })).toMatchObject({ page: [] });
    expect(await f.query("kid", "media/notifications:unreadCount")).toEqual({ count: 0, more: false });
    // An adult Reviewer still gets it.
    expect(await queue(f)).toHaveLength(1);
    expect(await status(f, post)).toBe("pending");
  });

  it("counts the event of the copy that was sent too, and refuses undo", async () => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    const eventId = await f.event({ name: "Kickoff" });
    const post = await send(f, { eventId });
    const [{ reviewId }] = await approve(f, [post], "kid");
    await f.patch(eventId, { audienceKind: "mentorsOnly" });
    expect(await undo(f, [reviewId], "kid")).toEqual([{ reviewId, ok: false, reason: "not_found" }]);
    // The live post no longer names the event; the kept copy still does.
    await f.patch(post.postId, { eventId: undefined });
    expect(await detail(f, post, "kid")).toBeNull();
    expect(await f.query("kid", "media/posts:get", { postId: post.postId })).toBeNull();
    expect(await detail(f, post)).not.toBeNull();
  });
});
