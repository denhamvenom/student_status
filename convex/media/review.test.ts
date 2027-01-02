/// <reference types="vite/client" />
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { FAKE_DRIVE } from "../../testDriveFake";
import { FAKE_R2_ENV } from "../../testR2Fake";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";
import { viewer } from "../lib/access";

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
  items: Array<{ file: { source: string; uploaderRole: string | null } | null; usable: boolean; notInDrive: boolean; picture: unknown }>; decisions: Array<{ decision: string; note: string | null; selfApprovalReason: string | null }>;
  maySelfApprove: boolean;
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
const approve = (f: MediaFixture, posts: Ref[], who: Who = "reviewer") => f.mutation<Approval[]>(who, "media/review:approve", { posts: posts.map(item) });
const changes = (f: MediaFixture, post: Ref, who: Who = "reviewer", note = "Use the other clip") => f.mutation<{ reviewId: Id<"postReviews"> }>(who, "media/review:requestChanges", { ...item(post), note });
const reject = (f: MediaFixture, post: Ref, who: Who = "reviewer", note?: string) => f.mutation<{ reviewId: Id<"postReviews"> }>(who, "media/review:reject", { ...item(post), ...(note === undefined ? {} : { note }) });
const undo = (f: MediaFixture, reviewIds: Id<"postReviews">[], who: Who = "reviewer") => f.mutation<Undone[]>(who, "media/review:undo", { reviewIds });
const queue = async (f: MediaFixture, who: Who = "reviewer", extra: Record<string, unknown> = {}) =>
  (await f.query<{ page: Array<{ id: Id<"posts">; flags: string[]; authorName: string; mine: boolean }> }>(who, "media/review:queue", { paginationOpts: { numItems: 20, cursor: null }, now: Date.now(), ...extra })).page;
const detail = (f: MediaFixture, post: Ref, who: Who = "reviewer") => f.query<Detail | null>(who, "media/review:get", { postId: post.postId, now: Date.now() });
const rows = (f: MediaFixture) => f.rows("postReviews");
const status = async (f: MediaFixture, post: Ref) => (await f.row(post.postId))!.status;
/** The Student is made a Reviewer. */
async function studentReviewer(f: MediaFixture) {
  const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.kid)!;
  await f.patch(grant._id, { role: "reviewer" });
}
async function parentReviewer(f: MediaFixture) {
  const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.parent)!;
  await f.patch(grant._id, { role: "reviewer" });
}
/** The Parent, a Reviewer, after switching to Mentor: this session reads as "mentor", the account stays a Parent's. Its own post is already sent. */
async function switchedParent(f: MediaFixture) {
  await parentReviewer(f);
  const post = await send(f, {}, "parent");
  const { authUserId } = (await f.row(f.ids.parent))!;
  const sessionId = await f.t.run(ctx => ctx.db.insert("authSessions", { userId: authUserId, expirationTime: NOW + DAY }));
  await f.t.run(ctx => ctx.db.insert("operatingRoles", { sessionId, userId: f.ids.parent, role: "mentor", accessRevision: 0 }));
  const client = f.t.withIdentity({ subject: `${authUserId}|${sessionId}` });
  expect((await client.run(ctx => viewer(ctx))).role).toBe("mentor");
  const call = <Result>(name: string, args: Record<string, unknown>) => client.mutation(makeFunctionReference<"mutation">(name), args) as Promise<Result>;
  const ask = <Result>(name: string, args: Record<string, unknown>) => client.query(makeFunctionReference<"query">(name), args) as Promise<Result>;
  return { post, mutation: call, query: ask };
}
/** Everything a decision writes. */
const written = async (f: MediaFixture) => [await f.rows("posts"), await rows(f), await f.rows("postDecisions"), await f.rows("audit"), await f.rows("mediaNotifications")];
const own = "You can’t review your own post. Ask another Reviewer to do it.";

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
    expect(await refusalOf(f.query("reviewer", "media/review:queue", { paginationOpts: { numItems: 21, cursor: null }, now: NOW }))).toBe("Review queue could not load. Reload the page and try again.");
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
    const broken = await video(f);
    const unready = await send(f, {}, "editor", broken);
    await f.patch(broken, { state: "failed" });
    await approve(f, [posts[1]], "admin");
    const chosen = [posts[0], posts[1], { ...posts[2], revision: 1 }, unready, ...posts.slice(3, 19)];
    expect(chosen).toHaveLength(20);
    const results = await approve(f, chosen);
    expect(results.slice(0, 4)).toMatchObject([{ ok: true }, { ok: false, reason: "not_pending" }, { ok: false, reason: "changed" }, { ok: false, reason: "media_unusable" }]);
    expect(results.slice(4).every(result => result.ok)).toBe(true);
    expect(await status(f, unready)).toBe("pending");
    expect(await status(f, posts[2])).toBe("pending");
  });
});

describe("one’s own post", () => {
  // "reviewer" and "admin" are Mentors with that Media access.
  it.each<Who>(["coach", "reviewer", "admin"])("is approved by %s like any other, with no reason, and the audit says it was their own", async who => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, who);
    const [{ reviewId }] = await approve(f, [post], who);
    expect(await f.row(post.postId)).toMatchObject({ status: "approved", reviewedRevision: post.revision, approvedBy: f.ids[who] });
    const kept = (await f.row(reviewId))!;
    expect(kept).toMatchObject({ decision: "approved", revision: post.revision, by: f.ids[who], snapshot: { instagramText: "Go Venom" } });
    expect(kept).not.toHaveProperty("selfApprovalReason");
    const audit = await f.rows("audit");
    expect(audit.map(row => [row.actorId, row.entityId, row.action, row.reason, JSON.parse(row.afterJson!)])).toEqual([[f.ids[who], post.postId, "selfApproved", undefined, { revision: post.revision, reviewId }]]);
  });

  it.each<[string, Who, (f: MediaFixture) => Promise<unknown>]>([
    ["a Student Reviewer", "kid", studentReviewer],
    ["a Parent Reviewer", "parent", parentReviewer],
  ])("is not approved by %s, and nothing is written", async (_name, who, grant) => {
    const f = await mediaFixture(modules);
    await grant(f);
    const post = await send(f, {}, who);
    const before = await written(f);
    expect(await approve(f, [post], who)).toEqual([{ postId: post.postId, ok: false, reason: "own_post" }]);
    expect(await written(f)).toEqual(before);
  });

  it("is not approved by a Parent whose session reads as Mentor, and nothing is written", async () => {
    const f = await mediaFixture(modules);
    const parent = await switchedParent(f);
    const before = await written(f);
    expect(await parent.mutation("media/review:approve", { posts: [item(parent.post)] })).toEqual([{ postId: parent.post.postId, ok: false, reason: "own_post" }]);
    expect(await written(f)).toEqual(before);
  });

  it("is not approved by a Mentor who is only an Editor, and nothing is written", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const before = await written(f);
    expect(await refusalOf(approve(f, [post], "editor"))).toBe("You do not have access to this. Ask a Coach.");
    expect(await written(f)).toEqual(before);
  });

  it("is not approved once its Mentor is lowered from Reviewer to Editor, and nothing is written", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, "reviewer");
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.reviewer)!;
    await f.patch(grant._id, { role: "editor" });
    const before = await written(f);
    expect(await refusalOf(approve(f, [post]))).toBe("You do not have access to this. Ask a Coach.");
    expect(await written(f)).toEqual(before);
  });

  it.each<Who>(["coach", "reviewer", "admin"])("is never sent back or rejected by %s", async who => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, who);
    const before = await written(f);
    for (const call of [changes(f, post, who), reject(f, post, who)]) expect(await refusalOf(call)).toBe(own);
    expect(await written(f)).toEqual(before);
  });

  it("is approved in one group with other people’s posts, each with its own audit row", async () => {
    const f = await mediaFixture(modules);
    const mine = await send(f, {}, "reviewer"), theirs = await send(f), alsoMine = await send(f, {}, "reviewer");
    expect(await approve(f, [theirs, mine, alsoMine])).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    for (const post of [mine, theirs, alsoMine]) expect(await status(f, post)).toBe("approved");
    expect((await f.rows("audit")).map(row => [row.entityId, row.action])).toEqual([[theirs.postId, "approved"], [mine.postId, "selfApproved"], [alsoMine.postId, "selfApproved"]]);
  });

  it("is refused on its own in a group a Student chose, and the others go on", async () => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    const mine = await send(f, {}, "kid"), theirs = await send(f);
    expect(await approve(f, [mine, theirs], "kid")).toMatchObject([{ ok: false, reason: "own_post" }, { ok: true }]);
    expect([await status(f, mine), await status(f, theirs)]).toEqual(["pending", "approved"]);
  });

  it("is refused at a revision the screen no longer shows", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f, "coach");
    const old = await send(f, {}, "coach", assetId);
    await f.mutation("coach", "media/posts:resubmit", { postId: old.postId, expectedRevision: old.revision, content: reel(assetId, { caption: "New words" }) });
    const before = await written(f);
    expect(await approve(f, [old], "coach")).toEqual([{ postId: old.postId, ok: false, reason: "changed" }]);
    expect(await written(f)).toEqual(before);
    expect(await approve(f, [{ postId: old.postId, revision: old.revision + 1 }], "coach")).toMatchObject([{ ok: true }]);
  });

  it("can be taken back with Undo, and then waits for review again", async () => {
    const f = await mediaFixture(modules);
    const post = await send(f, {}, "reviewer");
    const [{ reviewId }] = await approve(f, [post]);
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: true, postId: post.postId }]);
    const restored = (await f.row(post.postId))!;
    expect([restored.status, restored.approvedBy, restored.reviewedRevision]).toEqual(["pending", undefined, undefined]);
    expect((await f.rows("audit")).map(row => row.action)).toEqual(["selfApproved", "decisionUndone"]);
    expect((await detail(f, post))!.maySelfApprove).toBe(true);
    expect((await detail(f, post))!.decisions).toEqual([]);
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
    // Back with changes, it is the author's only.
    expect(await f.query("reviewer", "media/posts:get", { postId: post.postId })).toBeNull();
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
    // The post as it stands, and the feedback on it, are for the author only.
    expect(await f.query("reviewer", "media/posts:get", { postId: post.postId })).toBeNull();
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
    const sent = await rows(f);
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: true, postId: post.postId }]);
    // Append-only: what was there is exactly as it was.
    expect((await rows(f)).slice(0, sent.length)).toEqual(sent);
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

/** The author changes a post that came back, and sends it again. */
async function sendAgain(f: MediaFixture, post: Ref, assetId: Id<"mediaAssets">, extra: Record<string, unknown> = {}): Promise<Ref> {
  const saved = await f.mutation<{ revision: number }>("editor", "media/posts:updateDraft", { postId: post.postId, expectedRevision: post.revision, content: reel(assetId, extra) });
  const { revision } = await f.mutation<{ revision: number }>("editor", "media/posts:submit", { postId: post.postId, expectedRevision: saved.revision });
  return { postId: post.postId, revision };
}

describe("what was said about an event a Student may not see", () => {
  it.each<[string, "mentorsOnly" | "gone", boolean]>([
    ["takes the Mentors-only event out", "mentorsOnly", false],
    ["changes to another event", "mentorsOnly", true],
    ["takes out an event that is then deleted", "gone", false],
  ])("is left out for a Student Reviewer after the author %s", async (_name, how, another) => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    const hidden = await f.event({ name: "Mentor dinner", ...(how === "mentorsOnly" ? { audienceKind: "mentorsOnly" } : {}) });
    const assetId = await video(f);
    const first = await send(f, { eventId: hidden }, "editor", assetId);
    await changes(f, first, "reviewer", "Say less about the dinner");
    const post = await sendAgain(f, first, assetId, another ? { eventId: await f.event() } : {});
    if (how === "gone") await f.t.run(ctx => ctx.db.delete(hidden));
    expect((await detail(f, post, "kid"))!.decisions).toEqual([]);
    expect((await detail(f, post))!.decisions).toMatchObject([{ decision: "changes", note: "Say less about the dinner" }]);
  });
});

describe("the history", () => {
  it("leaves out what was taken back, and keeps an older note however often that happens", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const first = await send(f, {}, "editor", assetId);
    await changes(f, first, "reviewer", "The first note");
    const post = await sendAgain(f, first, assetId);
    for (let i = 0; i < 45; i++) {
      const { reviewId } = await changes(f, post, "reviewer", "Taken back");
      expect(await undo(f, [reviewId])).toMatchObject([{ ok: true }]);
    }
    expect((await detail(f, post))!.decisions.map(row => [row.decision, row.note])).toEqual([["changes", "The first note"]]);
  });

  it("still shows the reason kept with an earlier self-approval to Admins and its author only", async () => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    const post = await send(f, {}, "coach");
    const [{ reviewId }] = await approve(f, [post], "coach");
    // As a Coach's approval was stored while it asked for a reason.
    await f.patch(reviewId, { selfApprovalReason: "Nobody else is here" });
    const reasons = async (who: Who) => (await detail(f, post, who))!.decisions.map(row => row.selfApprovalReason);
    expect([await reasons("coach"), await reasons("admin"), await reasons("reviewer"), await reasons("kid")]).toEqual([["Nobody else is here"], ["Nobody else is here"], [null], [null]]);
  });

  it("has one audit row for each decision and each undo, with ids and the revision only", async () => {
    const f = await mediaFixture(modules);
    const a = await send(f, { caption: "Secret title" }), b = await send(f), c = await send(f);
    const [{ reviewId: approved }] = await approve(f, [a]);
    const { reviewId: asked } = await changes(f, b, "reviewer", "Secret note");
    const { reviewId: rejected } = await reject(f, c, "reviewer", "Secret note");
    await undo(f, [approved]);
    const audit = await f.rows("audit");
    expect(audit.map(row => [row.actorId, row.entity, row.entityId, row.action, JSON.parse(row.afterJson!), row.beforeJson, row.reason])).toEqual([
      [f.ids.reviewer, "posts", a.postId, "approved", { revision: a.revision, reviewId: approved }, undefined, undefined],
      [f.ids.reviewer, "posts", b.postId, "changesRequested", { revision: b.revision, reviewId: asked }, undefined, undefined],
      [f.ids.reviewer, "posts", c.postId, "rejected", { revision: c.revision, reviewId: rejected }, undefined, undefined],
      [f.ids.reviewer, "posts", a.postId, "decisionUndone", { revision: a.revision, reviewId: approved }, undefined, undefined],
    ]);
    expect(JSON.stringify(audit)).not.toContain("Secret");
  });
});

describe("the hourly limit on decisions", () => {
  it("counts posts, 600 a person an hour, for approving, asking for changes and rejecting, and never for undoing", async () => {
    const f = await mediaFixture(modules);
    const assetId = await video(f);
    const posts: Ref[] = [];
    for (let i = 0; i < 20; i++) posts.push(await send(f, { caption: `Post ${i}` }, "editor", assetId));
    for (let round = 0; round < 29; round++) await undo(f, (await approve(f, posts)).map(result => result.reviewId));
    // 580 so far. The last 20 reach the limit, and can still be taken back.
    const last = (await approve(f, posts)).map(result => result.reviewId);
    const refused = "You’ve reached your hourly limit for review decisions. Try again in an hour.";
    expect((await undo(f, last)).every(result => result.ok)).toBe(true);
    for (const call of [approve(f, [posts[0]]), changes(f, posts[0]), reject(f, posts[0])]) expect(await refusalOf(call)).toBe(refused);
    expect(await status(f, posts[0])).toBe("pending");
    // Each person has their own hour.
    const [{ reviewId }] = await approve(f, [posts[0]], "admin");
    expect(await undo(f, [reviewId], "admin")).toMatchObject([{ ok: true }]);
    vi.setSystemTime(NOW + 3_600_000);
    expect(await approve(f, [posts[0]])).toMatchObject([{ ok: true }]);
  }, 120_000);
});

describe("a caption that counts the days to an event", () => {
  it.each<[string, (f: MediaFixture, eventId: Id<"events">) => Promise<unknown>]>([
    ["canceled", (f, eventId) => f.patch(eventId, { cancelled: true })],
    ["deleted", (f, eventId) => f.t.run(ctx => ctx.db.delete(eventId))],
  ])("is flagged when the event was %s", async (_how, end) => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const post = await send(f, { caption: "Pack up, we leave tomorrow", eventId, plannedAt: NOW + 8 * DAY });
    const flags = async () => [(await queue(f))[0].flags, (await detail(f, post))!.flags];
    expect(await flags()).toEqual([[], []]);
    await end(f, eventId);
    expect(await flags()).toEqual([["day_words_wrong"], ["day_words_wrong"]]);
  });
});

describe("a graphic that counts the days to an event", () => {
  it("is flagged when the event moves to another day or is canceled, not when only its time moves", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const assetId = await f.asset(f.ids.editor, { source: "canvas", countsFrom: "2027-01-01" });
    const variantId = await f.variant(assetId, f.ids.editor, { storageId: await f.t.run(ctx => ctx.storage.store(new Blob(["graphic"]))) });
    const post = await send(f, { type: "post", items: [{ assetId, variantIds: [variantId] }], eventId }, "editor", assetId);
    const flags = async () => [(await queue(f))[0].flags, (await detail(f, post))!.flags];
    const none = [[], []], wrong = [["graphic_day_wrong"], ["graphic_day_wrong"]];
    await f.patch(eventId, { startsAt: NOW + 9 * DAY + 3_600_000 });
    expect(await flags()).toEqual(none);
    await f.patch(eventId, { startsAt: NOW + 10 * DAY });
    expect(await flags()).toEqual(wrong);
    await f.patch(eventId, { startsAt: NOW + 9 * DAY, cancelled: true });
    expect(await flags()).toEqual(wrong);
    await f.t.run(ctx => ctx.db.delete(eventId));
    expect(await flags()).toEqual(wrong);
  });
});

describe("who may approve their own post", () => {
  type Said = { page: Array<{ id: Id<"posts">; maySelfApprove: boolean }> };
  const page = { paginationOpts: { numItems: 20, cursor: null }, now: NOW };
  const byId = (said: Said) => Object.fromEntries(said.page.map(row => [row.id, row.maySelfApprove]));

  it("is said on the queue and the review page: a Coach or Mentor, of their own post only", async () => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    await parentReviewer(f);
    const posts = { coach: await send(f, {}, "coach"), reviewer: await send(f, {}, "reviewer"), admin: await send(f, {}, "admin"), editor: await send(f), kid: await send(f, {}, "kid"), parent: await send(f, {}, "parent") };
    // What each reader may approve of their own, and never anyone else’s.
    for (const [who, mayOwn] of [["coach", true], ["reviewer", true], ["admin", true], ["kid", false], ["parent", false]] as const) {
      const expected = Object.fromEntries(Object.entries(posts).map(([author, post]) => [post.postId, author === who && mayOwn]));
      expect(byId(await f.query<Said>(who, "media/review:queue", page))).toEqual(expected);
      for (const [author, post] of Object.entries(posts)) expect((await detail(f, post, who))!.maySelfApprove).toBe(author === who && mayOwn);
    }
  });

  it("is not said to a Parent whose session reads as Mentor", async () => {
    const f = await mediaFixture(modules);
    const parent = await switchedParent(f);
    expect(byId(await parent.query<Said>("media/review:queue", page))).toEqual({ [parent.post.postId]: false });
    expect(await parent.query("media/review:get", { postId: parent.post.postId, now: NOW })).toMatchObject({ mine: true, maySelfApprove: false });
  });
});

describe("a Parent Reviewer", () => {
  it("reviews like any adult Reviewer, a Mentors-only event included, and not their own post", async () => {
    const f = await mediaFixture(modules);
    await parentReviewer(f);
    const eventId = await f.event({ audienceKind: "mentorsOnly" });
    const post = await send(f, { eventId }), mine = await send(f, {}, "parent");
    expect((await queue(f, "parent")).map(row => row.id)).toEqual([post.postId, mine.postId]);
    expect(await approve(f, [post, mine], "parent")).toMatchObject([{ ok: true }, { ok: false, reason: "own_post" }]);
    expect((await detail(f, post, "parent"))!.status).toBe("approved");
  });
});

describe("undo, when something else has happened to the post", () => {
  it.each<[string, (f: MediaFixture) => Promise<Partial<Doc<"posts">>>]>([
    ["only a scheduled job", async f => ({ scheduledJobId: await f.t.run(ctx => ctx.scheduler.runAfter(DAY, makeFunctionReference<"mutation">("media/driveIndex:purge"), {})) })],
    ["only who scheduled it", async f => ({ scheduledBy: f.ids.admin })],
    ["another status", async () => ({ status: "publishing" })],
  ])("is refused with %s", async (_name, fields) => {
    const f = await mediaFixture(modules);
    const post = await send(f);
    const [{ reviewId }] = await approve(f, [post]);
    await f.patch(post.postId, await fields(f));
    expect(await undo(f, [reviewId])).toEqual([{ reviewId, ok: false, reason: "changed" }]);
    expect(await status(f, post)).not.toBe("pending");
  });
});

describe("pages with hidden rows", () => {
  it("goes on to the next page of the queue and of the bell when a page is short", async () => {
    const f = await mediaFixture(modules);
    await studentReviewer(f);
    const eventId = await f.event({ name: "Mentor dinner" });
    const shown1 = await send(f, { caption: "One" });
    await send(f, { caption: "Hidden", eventId });
    const shown2 = await send(f, { caption: "Two" });
    await f.patch(eventId, { audienceKind: "mentorsOnly" });
    type Page = { page: Array<{ id: string; postId?: string }>; isDone: boolean; continueCursor: string };
    const walk = async (name: string, extra: Record<string, unknown>) => {
      const sizes: number[] = [], ids: string[] = [];
      let cursor: string | null = null, done = false;
      while (!done) {
        const result: Page = await f.query<Page>("kid", name, { paginationOpts: { numItems: 2, cursor }, ...extra });
        sizes.push(result.page.length);
        ids.push(...result.page.map(row => row.postId ?? row.id));
        cursor = result.continueCursor;
        done = result.isDone;
      }
      return { sizes, ids };
    };
    expect(await walk("media/review:queue", { now: NOW })).toMatchObject({ sizes: [1, 1], ids: [shown1.postId, shown2.postId] });
    // Newest first.
    expect(await walk("media/notifications:mine", {})).toMatchObject({ sizes: [1, 1], ids: [shown2.postId, shown1.postId] });
  });
});

describe("Convex’s limit of 4,096 reads in a request", () => {
  it("holds for a full queue page of posts made from very many Drive pictures, and says which it did not check", async () => {
    const f = await mediaFixture(modules, { transactionLimits: true });
    const posts: Ref[] = [];
    // 20 posts, each with 10 graphics that each list 30 Drive pictures of their own. The first and the last post have one that left Drive.
    for (let i = 0; i < 20; i++) {
      const items = await f.t.run(async ctx => {
        const made: Array<{ assetId: Id<"mediaAssets">; variantIds: Id<"mediaVariants">[] }> = [];
        const file = { name: "photo.jpg", mimeType: "image/jpeg" as const, kind: "image" as const, bytes: 10, backend: "convex" as const, state: "ready" as const, createdBy: f.ids.editor, createdAt: NOW };
        for (let g = 0; g < 10; g++) {
          const madeFrom: Id<"mediaAssets">[] = [];
          for (let s = 0; s < 30; s++) {
            const driveFileId = `file-${i}-${g}-${s}`;
            madeFrom.push(await ctx.db.insert("mediaAssets", { ...file, source: "drive", driveFileId }));
            const removed = g === 0 && ((i === 0 && s === 0) || (i === 19 && s === 29));
            await ctx.db.insert("driveFiles", { driveFileId, driveId: FAKE_DRIVE.driveId, name: "a.jpg", folderId: "folder", folderPath: "", mimeType: "image/jpeg", kind: "image", bytes: 10, md5: "m", modifiedTime: 1, thumbState: "none", thumbTries: 0, thumbAfter: 0, removed, seenWalk: 1, searchText: "a", indexedAt: 1 });
          }
          const assetId = await ctx.db.insert("mediaAssets", { ...file, source: "canvas", madeFrom });
          const variantId = await ctx.db.insert("mediaVariants", { assetId, target: "ig_feed", origin: "canvas", mimeType: "image/jpeg", width: 1080, height: 1350, bytes: 10, sha256: "s".repeat(64), issues: [], storageId: await ctx.storage.store(new Blob(["graphic"])), createdBy: f.ids.editor, createdAt: NOW });
          made.push({ assetId, variantIds: [variantId] });
        }
        return made;
      });
      posts.push(await send(f, { type: "post", items }, "editor", items[0].assetId));
    }
    const page = await queue(f);
    expect(page.map(row => row.id)).toEqual(posts.map(post => post.postId));
    expect(page.slice(0, 2).map(row => row.flags)).toEqual([["drive_not_found"], []]);
    for (const row of page.slice(2)) expect(row.flags).toEqual(["not_all_checked"]);
    // The post's own page checks every one.
    expect((await detail(f, posts[19]))!.flags).toEqual(["drive_not_found"]);
    expect(await approve(f, posts)).toHaveLength(20);
    expect((await undo(f, (await rows(f)).filter(row => row.decision === "approved").map(row => row._id))).every(result => result.ok)).toBe(true);
  }, 120_000);
});

describe("Convex’s limits for a queue page that grew to 40 posts", () => {
  it("holds for long posts of ten graphics each, about an event, read by a Student Reviewer", async () => {
    const f = await mediaFixture(modules, { transactionLimits: true });
    await studentReviewer(f);
    // Ten photos go to Facebook only with this on. Both texts are kept then, which makes the rows as long as they can be.
    await f.insert("mediaSettings", { key: "team", flags: { fbMultiPhoto: true, fbStories: false, fbMentionLinks: false }, publishingPaused: true, metaAppLive: false, phoneUpload: "editors", updatedBy: f.ids.coach, updatedAt: 1 });
    const eventId = await f.event({ startsAt: NOW + 9 * DAY });
    const posts: Ref[] = [];
    let used = 0;
    // Two authors, as one may have 30 in review.
    for (const [who, count] of [["editor", 30], ["other", 10]] as const) {
      const items = await f.t.run(async ctx => {
        const made: Array<{ assetId: Id<"mediaAssets">; variantIds: Id<"mediaVariants">[] }> = [];
        const file = { name: "photo.jpg", mimeType: "image/jpeg" as const, kind: "image" as const, bytes: 10, backend: "convex" as const, state: "ready" as const, createdBy: f.ids[who], createdAt: NOW };
        const storageId = await ctx.storage.store(new Blob([who]));
        for (let g = 0; g < 10; g++) {
          const madeFrom: Id<"mediaAssets">[] = [];
          // More library pictures than a page looks up: 900 between the first author's ten graphics and the second's.
          for (let s = 0; s < 45; s++, used++) {
            const driveFileId = `file-${used}`;
            madeFrom.push(await ctx.db.insert("mediaAssets", { ...file, source: "drive", driveFileId }));
            await ctx.db.insert("driveFiles", { driveFileId, driveId: FAKE_DRIVE.driveId, name: "a.jpg", folderId: "folder", folderPath: "", mimeType: "image/jpeg", kind: "image", bytes: 10, md5: "m", modifiedTime: 1, thumbState: "none", thumbTries: 0, thumbAfter: 0, removed: false, seenWalk: 1, searchText: "a", indexedAt: 1 });
          }
          const assetId = await ctx.db.insert("mediaAssets", { ...file, source: "canvas", madeFrom });
          const variantId = await ctx.db.insert("mediaVariants", { assetId, target: "ig_feed", origin: "canvas", mimeType: "image/jpeg", width: 1080, height: 1350, bytes: 10, sha256: "s".repeat(64), issues: [], storageId, createdBy: f.ids[who], createdAt: NOW });
          made.push({ assetId, variantIds: [variantId] });
        }
        return made;
      });
      for (let i = 0; i < count; i++) posts.push(await send(f, { type: "post", items, eventId, platforms: ["instagram", "facebook"], caption: "Go Venom. ".repeat(200), facebookCaption: "Go Venom! ".repeat(200) }, who, items[0].assetId));
    }
    type Page = { page: Array<{ flags: string[] }>; continueCursor: string };
    const page = (paginationOpts: Record<string, unknown>) => f.query<Page>("kid", "media/review:queue", { paginationOpts, now: NOW });
    const first = await page({ numItems: 20, cursor: null });
    const second = await page({ numItems: 20, cursor: first.continueCursor });
    // As the screen asks for it once posts have arrived: the same page, now ending where the second did.
    const grown = await page({ numItems: 20, cursor: null, endCursor: second.continueCursor });
    expect(grown.page).toHaveLength(40);
    expect(grown.page.at(-1)!.flags).toContain("not_all_checked");
  }, 120_000);
});
