/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anyApi } from "convex/server";
import type { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { FAKE_DRIVE } from "../../testDriveFake";
import { FAKE_R2_ENV } from "../../testR2Fake";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";

// The rules are IMPLEMENTATION.md 3.5 and the M6 contract. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
const DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Content = {
  type: "post" | "reel" | "story"; caption: string; facebookCaption: string | null; items: Array<{ assetId: Id<"mediaAssets">; variantIds: Id<"mediaVariants">[]; coverMs?: number }>; tags: Array<{ orgId: Id<"directoryOrgs">; inPhoto?: boolean }>;
  platforms: Array<"instagram" | "facebook">; eventId: Id<"events"> | null; sponsorOrgId: Id<"directoryOrgs"> | null; plannedAt: number | null; captionTemplateId: Id<"captionTemplates"> | null;
};
type Ref = { postId: Id<"posts">; revision: number };
const empty: Content = { type: "post", caption: "", facebookCaption: null, items: [], tags: [], platforms: [], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null };

const NOT_FOUND = "We can’t find that post. Go back to My posts and open it again.";
const STALE = "This post changed since you opened it. Close it and open it again, then redo your change.";
const ASSET = "We can’t find one of the photos or videos in this post. Remove it, then add it again from the Media library.";
const PICTURE = "We can’t find the saved picture for one of the photos. Remove the photo, then add it again.";
const EVENT = "That event isn’t available anymore. Choose another one.";
const TAG = "An organization you tagged is no longer in the directory. Remove the tag.";
const SPONSOR = "That sponsor is no longer in the directory. Choose another one.";
const TEMPLATE = "That caption template isn’t available anymore. Set Template to None; your words stay.";

const create = (f: MediaFixture, content: Partial<Content> = {}, who: Who = "editor") => f.mutation<Ref>(who, "media/posts:create", { content: { ...empty, ...content } });
const change = (f: MediaFixture, name: "updateDraft" | "resubmit", post: Ref, content: Partial<Content>, who: Who = "editor") =>
  f.mutation<{ revision: number }>(who, `media/posts:${name}`, { postId: post.postId, expectedRevision: post.revision, content: { ...empty, ...content } });
const act = (f: MediaFixture, name: "submit" | "deleteDraft", post: Ref, who: Who = "editor") => f.mutation<{ revision: number }>(who, `media/posts:${name}`, { postId: post.postId, expectedRevision: post.revision });
const reviews = (f: MediaFixture) => f.rows("postReviews");

/** A Drive photo someone else copied, saved for a Post by `who`, and content that may be sent. */
async function ready(f: MediaFixture, who: Who = "editor") {
  const assetId = await f.asset(f.ids.other);
  const variantId = await f.variant(assetId, f.ids[who]);
  const eventId = await f.event({ startsAt: NOW + 9 * DAY, endsAt: NOW + 9 * DAY + 1 });
  const orgId = await f.org();
  const captionTemplateId = await f.captionTemplate();
  const content: Content = { ...empty, caption: "{{event.name}} is {{event.when}}, thanks to {{sponsor.name}}", items: [{ assetId, variantIds: [variantId] }], tags: [{ orgId, inPhoto: true }], platforms: ["instagram", "facebook"], eventId, sponsorOrgId: orgId, captionTemplateId };
  return { content, assetId, variantId, eventId, orgId, captionTemplateId };
}
async function sent(f: MediaFixture) {
  const seed = await ready(f);
  const draft = await create(f, seed.content);
  const { revision } = await act(f, "submit", draft);
  return { ...seed, post: { postId: draft.postId, revision } };
}

describe("whose post it is", () => {
  const others = ["other", "kid", "reviewer", "admin", "coach"] as const;
  it.each(others)("answers %s as if the post did not exist, and changes nothing", async who => {
    const f = await mediaFixture(modules);
    const { content } = await ready(f);
    const draft = await create(f, content);
    const before = await f.row(draft.postId);
    expect(await refusalOf(change(f, "updateDraft", draft, content, who))).toBe(NOT_FOUND);
    expect(await refusalOf(change(f, "resubmit", draft, content, who))).toBe(NOT_FOUND);
    expect(await refusalOf(act(f, "submit", draft, who))).toBe(NOT_FOUND);
    expect(await refusalOf(act(f, "deleteDraft", draft, who))).toBe(NOT_FOUND);
    expect(await f.row(draft.postId)).toEqual(before);
    expect(await reviews(f)).toEqual([]);
  });

  it.each<[Who, boolean]>([["editor", true], ["other", false], ["kid", false], ["parent", false], ["reviewer", false], ["admin", false], ["coach", false]])("lets %s read a draft: %s", async (who, reads) => {
    const f = await mediaFixture(modules);
    const draft = await create(f, { caption: "Hello" });
    const read = await f.query(who, "media/posts:get", { postId: draft.postId });
    if (reads) expect(read).toMatchObject({ id: draft.postId, caption: "Hello", mine: true });
    else expect(read).toBeNull();
    const mine = await f.query<{ page: unknown[] }>(who, "media/posts:listMine", { paginationOpts: { numItems: 10, cursor: null } });
    expect(mine.page).toHaveLength(who === "editor" ? 1 : 0);
  });

  it("answers a deleted post the same way", async () => {
    const f = await mediaFixture(modules);
    const draft = await create(f);
    await act(f, "deleteDraft", draft);
    expect(await f.query("editor", "media/posts:get", { postId: draft.postId })).toBeNull();
    expect(await refusalOf(act(f, "submit", draft))).toBe(NOT_FOUND);
  });
});

describe("what a draft may point at", () => {
  type Seed = Awaited<ReturnType<typeof ready>>;
  const item = (assetId: Id<"mediaAssets">, ...variantIds: Id<"mediaVariants">[]) => ({ items: [{ assetId, variantIds }] });
  it.each<[string, (f: MediaFixture, seed: Seed) => Promise<Partial<Content>>, string]>([
    ["someone else’s phone upload", async f => item(await f.asset(f.ids.other, { source: "upload", kind: "video", mimeType: "video/mp4", backend: "r2" })), ASSET],
    ["someone else’s graphic", async f => item(await f.asset(f.ids.other, { source: "canvas" })), ASSET],
    ["someone else’s picture of a shared Drive photo", async (f, { assetId }) => item(assetId, await f.variant(assetId, f.ids.other)), PICTURE],
    ["a picture of another photo", async (f, { variantId }) => item(await f.asset(f.ids.editor), variantId), PICTURE],
    ["two pictures of one photo", async (f, { assetId, variantId }) => item(assetId, variantId, await f.variant(assetId, f.ids.editor)), PICTURE],
    ["a video’s own version", async (f, { assetId }) => item(assetId, await f.variant(assetId, f.ids.editor, { origin: "video" })), PICTURE],
    ["last season’s event", async f => ({ eventId: await f.event({ seasonId: f.lastSeasonId }) }), EVENT],
    ["a canceled event", async f => ({ eventId: await f.event({ cancelled: true }) }), EVENT],
    ["an archived event", async f => ({ eventId: await f.event({ archived: true }) }), EVENT],
    ["an archived organization", async f => ({ tags: [{ orgId: await f.org({ archived: true }) }] }), TAG],
    ["an archived sponsor", async f => ({ sponsorOrgId: await f.org({ archived: true }) }), SPONSOR],
    ["a sponsor from another group", async f => ({ sponsorOrgId: await f.org({ category: "teams" }) }), SPONSOR],
    ["an archived caption template", async f => ({ captionTemplateId: await f.captionTemplate({ archived: true }) }), TEMPLATE],
    ["the same photo twice", async (_f, { content }) => ({ items: [content.items[0], content.items[0]] }), "The same photo or video is in this post twice. Remove one."],
    ["the same tag twice", async (_f, { orgId }) => ({ tags: [{ orgId }, { orgId }] }), "The same organization is tagged twice. Remove one."],
    ["eleven photos", async f => ({ items: await Promise.all(Array.from({ length: 11 }, async () => ({ assetId: await f.asset(f.ids.editor), variantIds: [] }))) }), "A post can have up to 10 photos and videos. Remove some."],
    ["21 tags", async f => ({ tags: await Promise.all(Array.from({ length: 21 }, async () => ({ orgId: await f.org() }))) }), "You can tag up to 20 organizations. Remove some."],
    ["10,001 characters", async () => ({ caption: "a".repeat(10_001) }), "That text is too long to save. Shorten it to 10,000 characters."],
    ["a date that is not one", async () => ({ plannedAt: Number.NaN }), "That date doesn’t work. Pick another date and time."],
    ["a cover on a photo", async (_f, { assetId }) => ({ items: [{ assetId, variantIds: [], coverMs: 0 }] }), "That cover isn’t in the video. Choose the cover again."],
  ])("is not %s", async (_name, make, message) => {
    const f = await mediaFixture(modules);
    const seed = await ready(f);
    const draft = await create(f);
    const bad = await make(f, seed);
    expect(await refusalOf(create(f, bad))).toBe(message);
    expect(await refusalOf(change(f, "updateDraft", draft, bad))).toBe(message);
    expect(await f.rows("posts")).toEqual([expect.objectContaining({ _id: draft.postId, revision: 1, items: [] })]);
  });

  it.each<Who>(["reviewer", "admin"])("is not someone else’s graphic, for %s too, who does not get its post as it stands either", async who => {
    const f = await mediaFixture(modules);
    const assetId = await f.asset(f.ids.editor, { source: "canvas" });
    const content = item(assetId, await f.variant(assetId, f.ids.editor));
    expect(await refusalOf(create(f, content, who))).toBe(ASSET);
    expect(await f.rows("posts")).toEqual([]);
    const { postId } = await create(f, content);
    await f.patch(postId, { status: "pending" });
    expect(await f.query(who, "media/posts:get", { postId })).toBeNull();
  });

  it("may be unfinished: no media, a long caption, a file still being copied or one that failed", async () => {
    const f = await mediaFixture(modules);
    const copying = await f.asset(f.ids.editor, { state: "snapshotting" }), failed = await f.asset(f.ids.editor, { state: "failed" });
    const draft = await create(f, { caption: "a".repeat(10_000), items: [{ assetId: copying, variantIds: [] }, { assetId: failed, variantIds: [] }] });
    expect(await f.row(draft.postId)).toMatchObject({ status: "draft", revision: 1 });
  });

  it("may be a Mentors-only event for a Mentor, not for a Student", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ audienceKind: "mentorsOnly" });
    await create(f, { eventId });
    expect(await refusalOf(create(f, { eventId }, "kid"))).toBe(EVENT);
  });

  it("stops at 100 open drafts a person", async () => {
    const f = await mediaFixture(modules);
    const { postId } = await create(f);
    const { _id, _creationTime, ...row } = (await f.row(postId))!;
    await f.t.run(async ctx => { for (let i = 0; i < 98; i++) await ctx.db.insert("posts", row); });
    await create(f); // the 100th
    expect(await refusalOf(create(f))).toBe("You already have 100 drafts. Delete one or send it for review before starting another.");
    await create(f, {}, "other");
  });
});

describe("sending", () => {
  it("freezes the words, pictures and names as they are at that moment", async () => {
    const f = await mediaFixture(modules);
    const { content, post, assetId, variantId, eventId, orgId, captionTemplateId } = await sent(f);
    expect(await f.row(post.postId)).toMatchObject({ status: "pending", revision: 2, submittedAt: NOW, caption: content.caption });
    const [frozen] = await reviews(f);
    const text = "Kickoff is in 9 days, thanks to Synthetic Steel";
    expect(frozen).toMatchObject({ postId: post.postId, revision: 2, decision: "submitted", by: f.ids.editor, at: NOW });
    expect(frozen.snapshot).toEqual({
      type: "post", event: { eventId, name: "Kickoff", startsAt: NOW + 9 * DAY }, instagramText: text, facebookText: text, items: [{ assetId, variantIds: [variantId] }],
      tags: [{ orgId, name: "Synthetic Steel", inPhoto: true }], platforms: ["instagram", "facebook"], plannedAt: null,
    });
    await f.patch(eventId, { name: "Moved", startsAt: NOW + 20 * DAY });
    await f.patch(orgId, { name: "Renamed" });
    await f.patch(captionTemplateId, { body: "Other words", archived: true });
    expect(await reviews(f)).toEqual([frozen]);
  });

  it("counts the days from the planned date", async () => {
    const f = await mediaFixture(modules);
    const { content } = await ready(f);
    await act(f, "submit", await create(f, { ...content, plannedAt: NOW + 8 * DAY }));
    expect((await reviews(f))[0].snapshot).toMatchObject({ instagramText: "Kickoff is tomorrow, thanks to Synthetic Steel", plannedAt: NOW + 8 * DAY });
  });

  it.each<[string, (f: MediaFixture, seed: Awaited<ReturnType<typeof ready>>) => Promise<unknown>, string]>([
    ["the event was canceled", (f, s) => f.patch(s.eventId, { cancelled: true }), EVENT],
    ["the planned time has passed", async f => f.patch((await f.rows("posts"))[0]._id, { plannedAt: NOW - 1 }), "The planned time has passed. Pick a later time or clear it, then send it again."],
    ["the event was archived", (f, s) => f.patch(s.eventId, { archived: true }), EVENT],
    ["the season ended", f => f.patch(f.seasonId, { status: "archived" } as Partial<Doc<"seasons">>), EVENT],
    ["the tag was archived", (f, s) => f.patch(s.orgId, { archived: true }), TAG],
    ["the caption template was archived", (f, s) => f.patch(s.captionTemplateId, { archived: true }), TEMPLATE],
    ["the event has started", (f, s) => f.patch(s.eventId, { startsAt: NOW }), "Missing: time until. Add what’s missing or take it out of the caption, then send it again."],
    ["the photo is still being copied", (f, s) => f.patch(s.assetId, { state: "snapshotting" }), "A photo or video is still being added. Wait until it’s ready, then send the post again."],
    ["the photo failed", (f, s) => f.patch(s.assetId, { state: "failed" }), "A photo or video in this post couldn’t be added. Remove it or choose another one."],
    ["the picture is for a Story", (f, s) => f.patch(s.variantId, { target: "ig_story" }), "A photo isn’t ready for this post type. Open the post and wait for it, then send it."],
  ])("is refused when %s, and leaves the draft", async (_name, change, message) => {
    const f = await mediaFixture(modules);
    const seed = await ready(f);
    const draft = await create(f, seed.content);
    await change(f, seed);
    expect(await refusalOf(act(f, "submit", draft))).toBe(message);
    expect(await f.row(draft.postId)).toMatchObject({ status: "draft", revision: 1 });
    expect(await reviews(f)).toEqual([]);
  });

  it("keeps the caption of a Story in the draft and leaves it out of what is sent", async () => {
    const f = await mediaFixture(modules);
    const { content, assetId, captionTemplateId } = await ready(f);
    const variantId = await f.variant(assetId, f.ids.editor, { target: "ig_story", width: 1080, height: 1920 });
    const kept = { caption: "Hello {{student.name}}", facebookCaption: "Hello, Facebook", captionTemplateId };
    const draft = await create(f, { ...content, ...kept, type: "story", platforms: ["instagram"], items: [{ assetId, variantIds: [variantId] }], eventId: null });
    // The Template row is hidden for a Story, so a template that is gone must not stop one.
    await f.patch(captionTemplateId, { archived: true });
    expect(await f.query("editor", "media/posts:get", { postId: draft.postId })).toMatchObject({ ...kept, title: "Untitled Story" });
    await act(f, "submit", draft);
    expect((await reviews(f))[0].snapshot).toMatchObject({ type: "story", instagramText: null, facebookText: null });
    expect(await f.row(draft.postId)).toMatchObject({ status: "pending", title: "Untitled Story" });
  });

  it("is refused a second time", async () => {
    const f = await mediaFixture(modules);
    const { post } = await sent(f);
    expect(await refusalOf(act(f, "submit", post))).toBe("This post was already sent. Close it and open it again to see where it is.");
    expect(await reviews(f)).toHaveLength(1);
  });

  it("works from a post that came back with changes", async () => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f);
    await f.patch(post.postId, { status: "changes" });
    const edited = await change(f, "updateDraft", post, { ...content, caption: "Better" });
    expect(await f.row(post.postId)).toMatchObject({ status: "changes", caption: "Better" });
    await act(f, "submit", { ...post, ...edited });
    expect((await reviews(f)).map(row => row.snapshot.instagramText)).toEqual(["Kickoff is in 9 days, thanks to Synthetic Steel", "Better"]);
  });
});

describe("editing a post that was sent", () => {
  it.each(["pending", "approved", "scheduled"] as const)("sends a %s post back for approval and keeps what was sent before", async status => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f);
    const [first] = await reviews(f);
    const jobId = await f.t.run(ctx => ctx.scheduler.runAfter(DAY, anyApi.media.uploads.sweep, {}));
    await f.patch(post.postId, { status, ...(status === "pending" ? {} : { reviewedRevision: 2, approvedBy: f.ids.reviewer }), ...(status === "scheduled" ? { scheduledBy: f.ids.reviewer, scheduledAt: NOW + DAY, scheduledJobId: jobId } : {}) });
    vi.setSystemTime(NOW + 1000);
    expect(await change(f, "resubmit", post, { ...content, caption: "New words" })).toEqual({ revision: 3 });
    const after = (await f.row(post.postId))!;
    expect(after).toMatchObject({ status: "pending", revision: 3, caption: "New words", submittedAt: NOW + 1000 });
    for (const field of ["reviewedRevision", "approvedBy", "scheduledBy", "scheduledAt", "scheduledJobId"] as const) expect(after[field]).toBeUndefined();
    const [kept, second, ...rest] = await reviews(f);
    expect(kept).toEqual(first);
    expect(second).toMatchObject({ revision: 3, decision: "submitted", snapshot: { instagramText: "New words" } });
    expect(rest).toEqual([]);
    // A publish that was planned for the old words does not run.
    const job = await f.t.run(ctx => ctx.db.system.get("_scheduled_functions", jobId));
    expect(job!.state.kind).toBe(status === "scheduled" ? "canceled" : "pending");
  });

  it.each(["draft", "changes", "publishing", "published", "partial", "failed", "cancelled"] as const)("is refused for a %s post", async status => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f);
    await f.patch(post.postId, { status });
    const before = await f.row(post.postId);
    expect(await refusalOf(change(f, "resubmit", post, { ...content, caption: "New words" }))).toBe("This post can’t be edited now. Close it and open it again to see where it is.");
    if (status !== "draft" && status !== "changes") {
      for (const refused of [change(f, "updateDraft", post, content), act(f, "submit", post), act(f, "deleteDraft", post)]) expect(await refusalOf(refused)).toContain("already sent");
    }
    expect(await f.row(post.postId)).toEqual(before);
    expect(await reviews(f)).toHaveLength(1);
  });

  it("leaves an unchanged approved post alone, and sends it again when the event moved", async () => {
    const f = await mediaFixture(modules);
    const { post, content, eventId } = await sent(f);
    await f.patch(post.postId, { status: "approved", approvedBy: f.ids.reviewer });
    const before = await f.row(post.postId);
    expect(await change(f, "resubmit", post, content)).toEqual({ revision: post.revision });
    expect(await f.row(post.postId)).toEqual(before);
    expect(await reviews(f)).toHaveLength(1);
    await f.patch(eventId, { startsAt: NOW + 5 * DAY });
    expect(await change(f, "resubmit", post, content)).toEqual({ revision: post.revision + 1 });
    expect(await f.row(post.postId)).toMatchObject({ status: "pending" });
    expect((await reviews(f))[1].snapshot.instagramText).toContain("in 5 days");
  });

  it("keeps the approval when what was read is sent back as it was", async () => {
    const f = await mediaFixture(modules);
    const seed = await ready(f);
    const videoId = await f.asset(f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2", durationMs: 9_000 });
    const [tagged, untagged] = [await f.org(), await f.org()];
    // Every optional value once with something in it and once without, in the forms a screen may write.
    const contents: Partial<Content>[] = [
      { ...seed.content, facebookCaption: "For Facebook", plannedAt: NOW + DAY },
      // Photos and a video together go to Instagram only.
      { ...seed.content, platforms: ["instagram"], facebookCaption: "For Facebook", plannedAt: NOW + DAY, items: [...seed.content.items, { assetId: videoId, variantIds: [], coverMs: 0 }], tags: [{ orgId: tagged, inPhoto: true }, { orgId: untagged, inPhoto: false }, { orgId: seed.orgId }] },
      { caption: "Plain", facebookCaption: " ", platforms: ["facebook", "instagram"], items: [{ assetId: videoId, variantIds: [] }] },
    ];
    for (const content of contents) {
      const { postId } = await create(f, content);
      await act(f, "submit", { postId, revision: 1 });
      await f.patch(postId, { status: "approved", approvedBy: f.ids.reviewer, reviewedRevision: 2 });
      const before = await f.row(postId);
      type Read = Omit<Content, "eventId" | "sponsorOrgId" | "items"> & { revision: number; event: { eventId: Id<"events"> } | null; sponsor: { orgId: Id<"directoryOrgs"> } | null; items: Array<{ assetId: Id<"mediaAssets">; variantIds: Id<"mediaVariants">[]; coverMs: number | null }> };
      const read = await f.query<Read>("editor", "media/posts:get", { postId });
      const sentBack: Content = {
        type: read.type, caption: read.caption, facebookCaption: read.facebookCaption, platforms: read.platforms, plannedAt: read.plannedAt, captionTemplateId: read.captionTemplateId,
        eventId: read.event?.eventId ?? null, sponsorOrgId: read.sponsor?.orgId ?? null, tags: read.tags.map(({ orgId, inPhoto }) => ({ orgId, inPhoto })),
        items: read.items.map(({ assetId, variantIds, coverMs }) => ({ assetId, variantIds, ...(coverMs === null ? {} : { coverMs }) })),
      };
      expect(await change(f, "resubmit", { postId, revision: read.revision }, sentBack)).toEqual({ revision: 2 });
      expect(await f.row(postId)).toEqual(before);
    }
  });

  it("is checked as strictly as the first send", async () => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f);
    expect(await refusalOf(change(f, "resubmit", post, { ...content, caption: " " }))).toBe("Write a caption first.");
    expect(await f.row(post.postId)).toMatchObject({ status: "pending", revision: 2, caption: content.caption });
  });
});

describe("how many", () => {
  const HOUR = 3_600_000;
  it("starts at most 60 posts an hour, each person their own", async () => {
    const f = await mediaFixture(modules);
    for (let i = 0; i < 60; i++) await act(f, "deleteDraft", await create(f));
    expect(await refusalOf(create(f))).toBe("You’ve reached your hourly limit for new posts. Try again in an hour.");
    await create(f, {}, "other");
    vi.setSystemTime(NOW + HOUR);
    await create(f);
  });

  it("sends at most 60 times an hour, first sends and edits together, and does not count an edit that changed nothing", async () => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f); // the first
    let revision = post.revision;
    const edit = (caption: string) => change(f, "resubmit", { ...post, revision }, { ...content, caption });
    for (let i = 2; i < 60; i++) ({ revision } = await edit(`Edit ${i}`));
    for (let i = 0; i < 3; i++) expect(await edit("Edit 59")).toEqual({ revision });
    ({ revision } = await edit("Edit 60"));
    const limit = "You’ve reached your hourly limit for sending posts. Try again in an hour.";
    expect(await refusalOf(edit("Edit 61"))).toBe(limit);
    const draft = await create(f, content);
    expect(await refusalOf(act(f, "submit", draft))).toBe(limit);
    expect(await edit("Edit 60")).toEqual({ revision }); // still fine, because it changes nothing
    expect(await f.row(draft.postId)).toMatchObject({ status: "draft" });
    vi.setSystemTime(NOW + HOUR);
    await act(f, "submit", draft);
  });

  it("holds at most 30 posts in review a person", async () => {
    const f = await mediaFixture(modules);
    const { post, content } = await sent(f);
    const draft = await create(f, content);
    const { _id, _creationTime, ...row } = (await f.row(post.postId))!;
    const more = await f.t.run(async ctx => { const ids = []; for (let i = 0; i < 29; i++) ids.push(await ctx.db.insert("posts", row)); return ids; });
    expect(await refusalOf(act(f, "submit", draft))).toBe("You already have 30 posts in review. Wait until some of them have been reviewed, then send this one.");
    await change(f, "resubmit", post, { ...content, caption: "An edit is still fine" });
    await f.patch(more[0], { status: "approved" });
    await act(f, "submit", draft);
  });
});

describe("two changes at once", () => {
  it("refuses the save, send or delete that started from an older version", async () => {
    const f = await mediaFixture(modules);
    const { content } = await ready(f);
    const draft = await create(f, content);
    await change(f, "updateDraft", draft, { ...content, caption: "Newer" });
    for (const late of [change(f, "updateDraft", draft, content), act(f, "submit", draft), act(f, "deleteDraft", draft)]) expect(await refusalOf(late)).toBe(STALE);
    expect(await f.row(draft.postId)).toMatchObject({ caption: "Newer", revision: 2 });
  });

  it.each(["updateDraft", "resubmit"] as const)("gives two %s calls from the same version one winner", async name => {
    const f = await mediaFixture(modules);
    const { content, post } = await sent(f);
    if (name === "updateDraft") await f.patch(post.postId, { status: "changes" });
    const results = await Promise.allSettled(["One", "Two"].map(caption => change(f, name, post, { ...content, caption })));
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await f.row(post.postId))!.revision).toBe(post.revision + 1);
  });
});

describe("deleting", () => {
  it("removes a draft that was never sent, and cancels one that came back with changes", async () => {
    const f = await mediaFixture(modules);
    const draft = await create(f);
    await act(f, "deleteDraft", draft);
    expect(await f.rows("posts")).toEqual([]);
    const { post } = await sent(f);
    await f.patch(post.postId, { status: "changes" });
    await act(f, "deleteDraft", post);
    expect(await f.row(post.postId)).toMatchObject({ status: "cancelled", revision: post.revision + 1 });
    expect(await reviews(f)).toHaveLength(1);
  });
});

describe("student data", () => {
  it.each<[Who, string | undefined]>([["kid", "Programming"], ["parent", undefined], ["editor", undefined], ["coach", undefined]])("labels a post by %s with %s", async (who, label) => {
    const f = await mediaFixture(modules);
    const { postId } = await create(f, { caption: "Hi" }, who);
    const row = (await f.row(postId))!;
    expect(row.authorTeamLabel).toBe(label);
    const read = await f.query<{ authorTeamLabel: string | null }>(who, "media/posts:get", { postId });
    expect(read.authorTeamLabel).toBe(label ?? null);
    // Not the name, the email or the other child's subteam, in the row or in what is returned.
    const list = await f.query(who, "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } });
    expect(JSON.stringify([row, read, list])).not.toMatch(/Legal|example\.invalid|Electrical|"kid"/);
  });

  it.each([["Mechanical", "Build"], ["Business", "Business/Media"], ["Outreach", "Business/Media"], ["Electrical", "Electrical"]])("stores the subteam %s under its current name, %s", async (old, current) => {
    const f = await mediaFixture(modules);
    const record = (await f.rows("students")).find(row => row.userId === f.ids.kid)!;
    await f.patch(record._id, { subteam: old });
    const { postId } = await create(f, { caption: "Hi" }, "kid");
    expect((await f.row(postId))!.authorTeamLabel).toBe(current);
  });

  it("never looks up a student’s name or subteam for the caption", async () => {
    const f = await mediaFixture(modules);
    const { content } = await ready(f, "kid");
    const draft = await create(f, { ...content, caption: "{{student.name}} of {{student.subteam}}" }, "kid");
    expect(await refusalOf(act(f, "submit", draft, "kid"))).toBe("Missing: student name, subteam. Add what’s missing or take it out of the caption, then send it again.");
  });
});

describe("reading posts", () => {
  const driveEnv = { MEDIA_DRIVE_ID: FAKE_DRIVE.driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: ["BEGIN", "END"].map(word => `-----${word} PRIVATE KEY-----`).join("synthetic"), MEDIA_DRIVE_TEST_FOLDER_ID: FAKE_DRIVE.testFolderId, MEDIA_DRIVE_SCOPE: "test" };
  const driveFile = (thumbStorageId: Id<"_storage">) => ({
    driveFileId: "file1", driveId: FAKE_DRIVE.driveId, name: "clip.mp4", folderId: "folder", folderPath: "", mimeType: "video/mp4", kind: "video", bytes: 10, md5: "m", modifiedTime: 1, thumbStorageId, thumbWidth: 400, thumbHeight: 225,
    thumbState: "ready", thumbTries: 1, thumbAfter: 0, removed: false, seenWalk: 1, searchText: "clip", indexedAt: 1,
  }) satisfies Partial<Doc<"driveFiles">>;
  it("lists the caller’s own, last changed first, with a picture where there is one", async () => {
    vi.stubEnv("MEDIA_DRIVE_ID", "");
    const f = await mediaFixture(modules);
    const { content, variantId } = await ready(f);
    const storageId = await f.t.run(ctx => ctx.storage.store(new Blob(["picture"])));
    await f.patch(variantId, { storageId });
    await create(f, content);
    vi.setSystemTime(NOW + 1000);
    await create(f, { caption: "Second" });
    const list = await f.query<{ page: Array<Record<string, unknown>> }>("editor", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } });
    expect(list.page).toMatchObject([
      { title: "Second", status: "draft", itemCount: 0, picture: null, eventName: null },
      { title: "Kickoff is in 9 days, thanks to Synthetic Steel", itemCount: 1, eventName: "Kickoff", picture: { url: expect.any(String), width: 1080, height: 1350 } },
    ]);
    expect(JSON.stringify(list)).not.toContain(`"${storageId}"`);
    expect(await refusalOf(f.query("editor", "media/posts:listMine", { paginationOpts: { numItems: 51, cursor: null } }))).toBe("My posts could not load. Reload the page and try again.");
  });

  it("uses the library’s preview of a Drive file only while the file is there", async () => {
    for (const [name, value] of Object.entries(driveEnv)) vi.stubEnv(name, value);
    const f = await mediaFixture(modules);
    const thumbStorageId = await f.t.run(ctx => ctx.storage.store(new Blob(["thumb"])));
    const file = await f.insert("driveFiles", driveFile(thumbStorageId));
    const assetId = await f.asset(f.ids.editor, { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/secret", driveFileId: "file1" });
    await create(f, { type: "reel", items: [{ assetId, variantIds: [] }] });
    const picture = async () => (await f.query<{ page: Array<{ picture: unknown }> }>("editor", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } })).page[0].picture;
    expect(await picture()).toMatchObject({ width: 400, height: 225 });
    await f.patch(file, { removed: true });
    expect(await picture()).toBeNull();
  });

  it("shows the library's preview before the saved picture", async () => {
    for (const [name, value] of Object.entries(driveEnv)) vi.stubEnv(name, value);
    const f = await mediaFixture(modules);
    const { content, assetId, variantId } = await ready(f);
    const store = (words: string) => f.t.run(ctx => ctx.storage.store(new Blob([words])));
    await f.patch(variantId, { storageId: await store("saved") });
    await f.patch(assetId, { driveFileId: "file1" });
    const file = await f.insert("driveFiles", driveFile(await store("thumb")));
    await create(f, content);
    const picture = async () => (await f.query<{ page: Array<{ picture: unknown }> }>("editor", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } })).page[0].picture;
    expect(await picture()).toMatchObject({ width: 400, height: 225 });
    await f.patch(file, { removed: true });
    expect(await picture()).toMatchObject({ width: 1080, height: 1350 });
  });

  it("gives a Student Reviewer nothing of a post about an event they may not see, and keeps one that is only unavailable", async () => {
    const f = await mediaFixture(modules);
    const seasonId = f.seasonId;
    const studentRow = (await f.rows("students")).find(row => row.userId === f.ids.kid)!;
    const access = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.kid)!;
    await f.patch(access._id, { role: "reviewer" });
    expect([studentRow.seasonId, access.studentId]).toEqual([seasonId, studentRow._id]);
    const eventId = await f.event({ name: "Mentor dinner", destination: "Secret place", audienceKind: "mentorsOnly" });
    const { postId } = await create(f, { eventId });
    // The title is made of the event's words here, so it is worked out again without them.
    const story = await create(f, { type: "story", platforms: ["instagram"], eventId });
    const fields = await create(f, { platforms: ["instagram"], caption: "{{event.name}} {{event.date}} {{event.time}} {{event.location}}", eventId });
    // Others read a post only once it was sent.
    for (const id of [postId, story.postId, fields.postId]) await f.patch(id, { status: "pending" });
    for (const [post, theirs, hidden] of [[story, "Mentor dinner", "Untitled Story"], [fields, "Mentor dinner Sun, Jan 10 12:00 pm Secret place", "Untitled post"]] as const) {
      expect(await f.query("editor", "media/posts:get", { postId: post.postId })).toMatchObject({ title: theirs });
      expect(await f.query("kid", "media/posts:get", { postId: post.postId })).toBeNull();
      // The author still gets their own post, without the event's words in its title.
      const row = (await f.row(post.postId))!;
      await f.patch(post.postId, { authorId: f.ids.kid });
      const own = await f.query<{ event: unknown; title: string }>("kid", "media/posts:get", { postId: post.postId });
      expect(own).toMatchObject({ event: null, title: hidden });
      expect(JSON.stringify([own.event, own.title])).not.toMatch(/Mentor dinner|Jan 10|12:00|Secret place/);
      await f.patch(post.postId, { authorId: row.authorId });
    }
    expect(await f.query("kid", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } })).toMatchObject({ page: [] });
    expect(await f.query("kid", "media/posts:get", { postId })).toBeNull();
    expect(await f.query("editor", "media/posts:get", { postId })).toMatchObject({ event: { name: "Mentor dinner", available: true, allDay: false } });
    for (const gone of [{ cancelled: true }, { cancelled: false, archived: true }, { archived: false, seasonId: f.lastSeasonId }]) {
      await f.patch(eventId, gone);
      expect(await f.query("editor", "media/posts:get", { postId })).toMatchObject({ event: { eventId, available: false } });
      expect(await f.query("kid", "media/posts:get", { postId })).toBeNull();
    }
  });

  it("lists the author's own post without the words of an event they may no longer see", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ name: "Mentor dinner" });
    await create(f, { platforms: ["instagram"], caption: "{{event.name}}", eventId }, "kid");
    const list = () => f.query("kid", "media/posts:listMine", { paginationOpts: { numItems: 5, cursor: null } });
    expect(await list()).toMatchObject({ page: [{ title: "Mentor dinner", eventName: "Mentor dinner" }] });
    await f.patch(eventId, { audienceKind: "mentorsOnly" });
    const after = await list();
    expect(after).toMatchObject({ page: [{ title: "Untitled post", eventName: null }] });
    expect(JSON.stringify(after)).not.toContain("Mentor dinner");
  });

  it("fills an all-day event without a start time, and says it is all day", async () => {
    const f = await mediaFixture(modules);
    const { content, eventId } = await ready(f);
    // Friday, January 1, 2027, the whole day; it is noon now.
    await f.patch(eventId, { startsAt: Date.parse("2027-01-01T06:00:00Z"), endsAt: Date.parse("2027-01-02T06:00:00Z"), calendarAllDayStartDate: "2027-01-01", calendarAllDayEndDate: "2027-01-02" });
    const timed = await create(f, { ...content, caption: "At {{event.time}}" });
    expect(await refusalOf(act(f, "submit", timed))).toBe("Missing: start time. Add what’s missing or take it out of the caption, then send it again.");
    await act(f, "submit", await create(f, content));
    expect((await reviews(f))[0].snapshot.instagramText).toBe("Kickoff is today, thanks to Synthetic Steel");
    expect(await f.query("editor", "media/posts:get", { postId: timed.postId })).toMatchObject({ event: { allDay: true } });
  });

  it("says what has to be chosen again, and hides an original the reader may not use", async () => {
    const f = await mediaFixture(modules);
    const { content, eventId, orgId } = await ready(f);
    const { postId } = await create(f, content);
    await f.patch(postId, { status: "pending" });
    await f.patch(eventId, { archived: true });
    await f.patch(orgId, { archived: true });
    // The author was a Reviewer when they chose someone else's phone upload.
    await f.patch(content.items[0].assetId, { source: "upload", sha256: "secretsha", storageId: await f.t.run(ctx => ctx.storage.store(new Blob(["original"]))) });
    const read = await f.query("editor", "media/posts:get", { postId });
    expect(read).toMatchObject({ event: { eventId, available: false }, sponsor: { available: false }, tags: [{ orgId, available: false, inPhoto: true }], items: [{ asset: null }] });
    expect(await f.query("reviewer", "media/posts:get", { postId })).toBeNull();
    expect(JSON.stringify(read)).not.toMatch(/secretsha|storageId|r2Key/);
  });
});

describe("playing a video of a post", () => {
  const NONE = "We can’t find that video in this post. Close the post and open it again.";
  const NOT_READY = "That video isn’t ready to play. If it’s still being added, wait a few minutes, then try again.";
  type Preview = { url: string; expiresAt: number };
  const play = (f: MediaFixture, who: Who, postId: Id<"posts">, assetId: Id<"mediaAssets">) => f.action<Preview>(who, "media/posts:videoPreview", { postId, assetId });
  async function reelOf(f: MediaFixture, extra: Partial<Doc<"mediaAssets">> = {}) {
    // Someone else's phone upload, which the author (a Mentor Admin here) may use and a Reviewer watches in the post.
    const assetId = await f.asset(f.ids.admin, { source: "upload", kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/synthetic-secret", durationMs: 9_000, ...extra });
    const draft = await create(f, { type: "reel", caption: "Go", platforms: ["instagram"], items: [{ assetId, variantIds: [] }] }, "admin");
    return { assetId, postId: draft.postId, post: draft };
  }
  /** Sent for review, so that others may read it. */
  async function sentReel(f: MediaFixture) {
    const reel = await reelOf(f);
    await act(f, "submit", reel.post, "admin");
    return reel;
  }
  beforeEach(() => { for (const [name, value] of Object.entries(FAKE_R2_ENV)) vi.stubEnv(name, value); });

  it("gives the author and a Reviewer an address for under 15 minutes, and stores nothing", async () => {
    const f = await mediaFixture(modules);
    const { assetId, postId } = await sentReel(f);
    for (const who of ["admin", "reviewer", "coach"] as const) {
      const { url, expiresAt } = await play(f, who, postId, assetId);
      expect(url).toContain("synthetic-secret");
      expect(expiresAt).toBeGreaterThan(NOW);
      expect(expiresAt - NOW).toBeLessThan(15 * 60_000);
    }
    expect(JSON.stringify([await f.rows("posts"), await f.rows("audit")])).not.toContain("synthetic-secret");
  });

  it("refuses an Editor on someone else’s post, a video that is not in the post, and one that is not ready", async () => {
    const f = await mediaFixture(modules);
    const { assetId, postId } = await sentReel(f);
    for (const who of ["editor", "other", "kid"] as const) expect(await refusalOf(play(f, who, postId, assetId))).toBe(NONE);
    const elsewhere = await f.asset(f.ids.admin, { kind: "video", mimeType: "video/mp4", backend: "r2", r2Key: "v/other" });
    expect(await refusalOf(play(f, "reviewer", postId, elsewhere))).toBe(NONE);
    for (const state of ["uploading", "checking", "failed"] as const) {
      await f.patch(assetId, { state });
      expect(await refusalOf(play(f, "reviewer", postId, assetId))).toBe(NOT_READY);
    }
  });

  type Reel = Awaited<ReturnType<typeof reelOf>>;
  type Step = "send" | "approve" | "changes" | "edit" | "cancel";
  /** Takes the reel through these steps, in order. */
  async function take(f: MediaFixture, { postId, assetId }: Reel, steps: Step[]) {
    for (const step of steps) {
      const post = { postId, revision: (await f.row(postId))!.revision }, expected = { postId, expectedRevision: post.revision };
      if (step === "send") await act(f, "submit", post, "admin");
      if (step === "approve") await f.mutation("reviewer", "media/review:approve", { posts: [expected] });
      if (step === "changes") await f.mutation("reviewer", "media/review:requestChanges", { ...expected, note: "Again" });
      if (step === "edit") await change(f, "updateDraft", post, { type: "reel", caption: "Never sent", platforms: ["instagram"], items: [{ assetId, variantIds: [] }] }, "admin");
      if (step === "cancel") await act(f, "deleteDraft", post, "admin");
    }
  }

  it.each<[string, Step[], string, boolean]>([
    ["a draft", [], "draft", false],
    ["a pending post", ["send"], "pending", true],
    ["an approved post", ["send", "approve"], "approved", true],
    ["a post just sent back", ["send", "changes"], "changes", true],
    ["a post sent back and edited since", ["send", "changes", "edit"], "changes", false],
    ["a post edited after it came back, then canceled", ["send", "changes", "edit", "cancel"], "cancelled", false],
  ])("keeps %s from everyone but its author, and plays it for a Reviewer only as it was sent", async (_name, steps, status, plays) => {
    const f = await mediaFixture(modules);
    const reel = await reelOf(f);
    const { assetId, postId } = reel;
    await take(f, reel, steps);
    expect((await f.row(postId))!.status).toBe(status);
    for (const who of ["reviewer", "coach", "editor"] as const) expect(await f.query(who, "media/posts:get", { postId })).toBeNull();
    for (const who of ["reviewer", "coach"] as const) {
      if (plays) expect((await play(f, who, postId, assetId)).url).toContain("synthetic-secret");
      else expect(await refusalOf(play(f, who, postId, assetId))).toBe(NONE);
    }
    expect(await refusalOf(play(f, "editor", postId, assetId))).toBe(NONE);
    expect(await f.query("admin", "media/posts:get", { postId })).toMatchObject({ mine: true, status });
    expect((await play(f, "admin", postId, assetId)).url).toContain("synthetic-secret");
  });

  it("says nothing more than that it is off when video storage is not set up", async () => {
    const f = await mediaFixture(modules);
    const { assetId, postId } = await sentReel(f);
    vi.unstubAllEnvs();
    const refused = await play(f, "reviewer", postId, assetId).then(() => null, (error: ConvexError<{ code: string; message: string }>) => error.data);
    expect(refused).toEqual({ code: "video_preview_off", message: "The video can’t be played right now. Try again in a few minutes. If it keeps happening, contact a Coach." });
    expect(JSON.stringify(refused)).not.toMatch(/synthetic|MEDIA_R2|r2Key/);
    // Who may not see the post is told only that.
    expect(await refusalOf(play(f, "editor", postId, assetId))).toBe(NONE);
  });

  it("refuses the author a file they may no longer use", async () => {
    const f = await mediaFixture(modules);
    const { assetId, postId } = await reelOf(f);
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.admin)!;
    await f.patch(grant._id, { role: "editor" });
    await f.patch(assetId, { createdBy: f.ids.coach });
    expect(await refusalOf(play(f, "admin", postId, assetId))).toBe(NONE);
  });

  it("plays what was sent even after the draft of it changed, until it is changed again", async () => {
    const f = await mediaFixture(modules);
    const { assetId, postId } = await sentReel(f);
    // The live items no longer name it; the copy of this send still does.
    await f.patch(postId, { items: [] });
    await play(f, "reviewer", postId, assetId);
    await f.patch(postId, { revision: 9 });
    expect(await refusalOf(play(f, "reviewer", postId, assetId))).toBe(NONE);
  });
});
