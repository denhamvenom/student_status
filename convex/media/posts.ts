import { RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { canonicalSubteam } from "../../src/lib/subteams";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { authorTeamLabel, canUseAsset, requireMediaRole, shownName } from "../lib/mediaAccess";
import { hasVisibleText } from "../lib/mediaFields";
import { fieldValues, type FieldValues } from "../lib/mediaFill";
import { MAX_DRAFT_TEXT, MAX_POST_ITEMS, MAX_POST_TAGS, postTitle, sendCheck } from "../lib/mediaPost";
import { postItemValidator, postPlatformValidator, postSnapshotValidator, postStatusValidator, postTagValidator, postTypeValidator, type MediaFlags } from "../lib/mediaValidators";
import { libraryError } from "../lib/mediaLibrary";
import { HOUR_MS } from "../lib/mediaUpload";
import { libraryTopId } from "./drive";
import { r2FromEnv } from "../lib/r2Env";
import { canSeeEvent, eventForPost, isAllDay, latestSend, maySeePostEvents, titleWithoutEvent } from "./events";
import { assetView, ownOrDrive, viewAsset } from "./library";
import { notifyReviewers } from "./notifications";
import { publishingFlags } from "./settings";

// Posts (IMPLEMENTATION.md 3.5, 4, 7). A post is changed, sent and deleted only by its author, whatever anyone else's role: a Reviewer who wants
// something different asks for it. Someone else's post, photo or saved picture gets the same answer as one that does not exist.
// A draft may be unfinished. Sending checks everything (lib/mediaPost.ts, the same code the screen uses) and adds a `postReviews` row with the words,
// pictures and names as they were at that moment; nothing changes that row again. The approval and schedule fields are a Reviewer's (`review.ts`):
// here they are only ever cleared. Every write starts from the revision the screen showed, so of two saves at once one is refused.

const notFoundMessage = "We can’t find that post. Go back to My posts and open it again.";
const staleMessage = "This post changed since you opened it. Close it and open it again, then redo your change.";
const loadMessage = "My posts could not load. Reload the page and try again.";
const MAX_OPEN_DRAFTS = 100;
const MAX_IN_REVIEW = 30;
/** A person's hour. A canceled post and the frozen rows of every send stay for good, so these limit how fast they can grow. */
const limiter = new RateLimiter(components.rateLimiter, {
  mediaPosts: { kind: "fixed window", rate: 60, period: HOUR_MS },
  mediaPostSends: { kind: "fixed window", rate: 60, period: HOUR_MS },
});
const MAX_PAGE = 50;
/** The latest moment a date can hold. */
const MAX_TIME = 8_640_000_000_000_000;

export const contentValidator = v.object({
  type: postTypeValidator, caption: v.string(), facebookCaption: v.union(v.string(), v.null()),
  items: v.array(postItemValidator), tags: v.array(postTagValidator), platforms: v.array(postPlatformValidator),
  eventId: v.union(v.id("events"), v.null()), sponsorOrgId: v.union(v.id("directoryOrgs"), v.null()),
  plannedAt: v.union(v.number(), v.null()), captionTemplateId: v.union(v.id("captionTemplates"), v.null()),
});
type Content = Infer<typeof contentValidator>;
type Snapshot = Infer<typeof postSnapshotValidator>;

// ---------- Reading and checking content ----------

export const contentOf = (post: Doc<"posts">): Content => ({
  type: post.type, caption: post.caption, facebookCaption: post.facebookCaption ?? null, items: post.items, tags: post.tags, platforms: post.platforms,
  eventId: post.eventId ?? null, sponsorOrgId: post.sponsorOrgId ?? null, plannedAt: post.plannedAt ?? null, captionTemplateId: post.captionTemplateId ?? null,
});

/** The bounds every draft keeps, and one way to write the same content: what `get` returns, sent back as it was, compares equal to what is stored. */
export function tidyContent(content: Content): Content {
  if (content.caption.length > MAX_DRAFT_TEXT || (content.facebookCaption ?? "").length > MAX_DRAFT_TEXT) throw new ConvexError(`That text is too long to save. Shorten it to ${MAX_DRAFT_TEXT.toLocaleString("en-US")} characters.`);
  if (content.items.length > MAX_POST_ITEMS) throw new ConvexError(`A post can have up to ${MAX_POST_ITEMS} photos and videos. Remove some.`);
  if (content.tags.length > MAX_POST_TAGS) throw new ConvexError(`You can tag up to ${MAX_POST_TAGS} organizations. Remove some.`);
  if (new Set(content.items.map(item => item.assetId)).size !== content.items.length) throw new ConvexError("The same photo or video is in this post twice. Remove one.");
  if (new Set(content.tags.map(tag => tag.orgId)).size !== content.tags.length) throw new ConvexError("The same organization is tagged twice. Remove one.");
  if (content.plannedAt !== null && !(content.plannedAt >= 0 && content.plannedAt <= MAX_TIME)) throw new ConvexError("That date doesn’t work. Pick another date and time.");
  return {
    ...content,
    facebookCaption: content.facebookCaption !== null && hasVisibleText(content.facebookCaption) ? content.facebookCaption : null,
    items: content.items.map(({ assetId, variantIds, coverMs }) => ({ assetId, variantIds, ...(coverMs === undefined ? {} : { coverMs }) })),
    tags: content.tags.map(({ orgId, inPhoto }) => ({ orgId, ...(inPhoto ? { inPhoto } : {}) })),
    platforms: (["instagram", "facebook"] as const).filter(platform => content.platforms.includes(platform)),
  };
}

type Loaded = { items: Array<{ asset: Doc<"mediaAssets">; picture: Doc<"mediaVariants"> | null }>; tags: Doc<"directoryOrgs">[]; event: Doc<"events"> | null; sponsor: Doc<"directoryOrgs"> | null };

/** Everything the content points at, checked on every write: it exists, is current, and is the author's to use. */
export async function loadContent(ctx: QueryCtx, user: Doc<"appUsers">, content: Content): Promise<Loaded> {
  const items = await Promise.all(content.items.map(async ({ assetId, variantIds, coverMs }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset || !ownOrDrive(user, asset)) throw new ConvexError("We can’t find one of the photos or videos in this post. Remove it, then add it again from the Media library.");
    // One saved picture for a photo, none for a video.
    const pictureMessage = "We can’t find the saved picture for one of the photos. Remove the photo, then add it again.";
    if (variantIds.length > (asset.kind === "image" ? 1 : 0)) throw new ConvexError(pictureMessage);
    const picture = variantIds.length === 1 ? await ctx.db.get(variantIds[0]) : null;
    if (variantIds.length === 1 && (!picture || picture.assetId !== asset._id || picture.origin !== "canvas" || picture.createdBy !== user._id)) throw new ConvexError(pictureMessage);
    if (coverMs !== undefined && (asset.kind !== "video" || !(coverMs >= 0 && coverMs <= (asset.durationMs ?? Number.MAX_SAFE_INTEGER)))) throw new ConvexError("That cover isn’t in the video. Choose the cover again.");
    return { asset, picture };
  }));
  const tags = await Promise.all(content.tags.map(async ({ orgId }) => {
    const org = await ctx.db.get(orgId);
    if (!org || org.archived) throw new ConvexError("An organization you tagged is no longer in the directory. Remove the tag.");
    return org;
  }));
  const event = content.eventId ? await eventForPost(ctx, user, content.eventId) : null;
  if (content.eventId && !event) throw new ConvexError("That event isn’t available anymore. Choose another one.");
  const sponsor = content.sponsorOrgId ? await ctx.db.get(content.sponsorOrgId) : null;
  if (content.sponsorOrgId && (!sponsor || sponsor.archived || sponsor.category !== "sponsors")) throw new ConvexError("That sponsor is no longer in the directory. Choose another one.");
  // A Story keeps its caption and template for if it becomes a Post again, but uses neither.
  const captionTemplateId = content.type === "story" ? null : content.captionTemplateId;
  const template = captionTemplateId ? await ctx.db.get(captionTemplateId) : null;
  if (captionTemplateId && (!template || template.archived)) throw new ConvexError("That caption template isn’t available anymore. Set Template to None; your words stay.");
  return { items, tags, event, sponsor };
}

const eventDetails = (event: Doc<"events">) => ({ name: event.name, startsAt: event.startsAt, destination: event.destination, locationType: event.locationType ?? "inPerson" as const, allDay: isAllDay(event) });
const valuesFor = (content: Content, { event, sponsor }: Loaded, now: number): FieldValues =>
  fieldValues({ event: event ? eventDetails(event) : null, sponsorName: sponsor?.name ?? null, plannedAt: content.plannedAt, now });

/** The content as it will be posted, or a refusal that says the first thing to fix. */
function freeze(content: Content, loaded: Loaded, now: number, flags: MediaFlags): Snapshot {
  const { problems, instagramText, facebookText } = sendCheck({
    type: content.type, platforms: content.platforms, caption: content.caption, facebookCaption: content.facebookCaption, plannedAt: content.plannedAt, now, values: valuesFor(content, loaded, now), flags,
    items: loaded.items.map(({ asset, picture }) => ({ kind: asset.kind, state: asset.state, bytes: asset.bytes, durationMs: asset.durationMs ?? null, pictureTarget: picture?.target ?? null })),
  });
  if (problems.length > 0) throw new ConvexError(problems[0].message);
  return {
    type: content.type, event: loaded.event ? { eventId: loaded.event._id, name: loaded.event.name, startsAt: loaded.event.startsAt } : null, instagramText, facebookText,
    items: content.items, tags: content.tags.map((tag, index) => ({ orgId: tag.orgId, name: loaded.tags[index].name, inPhoto: tag.inPhoto ?? false })),
    platforms: content.platforms, plannedAt: content.plannedAt,
  };
}

/** The stored fields of the content. A cleared one is written as undefined, which takes it off the row. */
function contentFields(content: Content, loaded: Loaded, now: number) {
  return {
    type: content.type, title: postTitle({ ...content, values: valuesFor(content, loaded, now) }), caption: content.caption, facebookCaption: content.facebookCaption ?? undefined,
    items: content.items, tags: content.tags, platforms: content.platforms, eventId: content.eventId ?? undefined, sponsorOrgId: content.sponsorOrgId ?? undefined,
    plannedAt: content.plannedAt ?? undefined, captionTemplateId: content.captionTemplateId ?? undefined,
  };
}

/** The caller's own post in one of these states, at the revision the screen showed. */
export async function ownPost(ctx: MutationCtx, user: Doc<"appUsers">, args: { postId: Id<"posts">; expectedRevision: number }, allowed: ReadonlyArray<Doc<"posts">["status"]>, wrongState: string): Promise<Doc<"posts">> {
  const post = await ctx.db.get(args.postId);
  if (!post || post.authorId !== user._id) throw new ConvexError(notFoundMessage);
  if (post.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
  if (!allowed.includes(post.status)) throw new ConvexError(wrongState);
  return post;
}

/** Whole values compared field by field, in whatever order their keys were stored. */
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const canonical = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) => (inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner));

/** The subteam of a Student author under its current name, from the roster record their access was given for. Nothing else of the record is read into the post. */
async function teamLabel(ctx: QueryCtx, user: Doc<"appUsers">): Promise<string | undefined> {
  if (user.role !== "student") return undefined;
  const access = await ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", user._id)).unique();
  const label = authorTeamLabel(user, access?.studentId ? await ctx.db.get(access.studentId) : null);
  return label === undefined ? undefined : canonicalSubteam(label);
}

// ---------- Writing ----------

const revisionResult = v.object({ revision: v.number() });

export const create = mutation({
  args: { content: contentValidator },
  returns: v.object({ postId: v.id("posts"), revision: v.number() }),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const content = tidyContent(args.content);
    const loaded = await loadContent(ctx, user, content);
    const drafts = await ctx.db.query("posts").withIndex("by_authorId_and_status", q => q.eq("authorId", user._id).eq("status", "draft")).take(MAX_OPEN_DRAFTS);
    if (drafts.length >= MAX_OPEN_DRAFTS) throw new ConvexError(`You already have ${MAX_OPEN_DRAFTS} drafts. Delete one or send it for review before starting another.`);
    if (!(await limiter.limit(ctx, "mediaPosts", { key: user._id })).ok) throw new ConvexError("You’ve reached your hourly limit for new posts. Try again in an hour.");
    const now = Date.now();
    const postId = await ctx.db.insert("posts", { ...contentFields(content, loaded, now), authorId: user._id, status: "draft", authorTeamLabel: await teamLabel(ctx, user), revision: 1, createdAt: now, updatedAt: now });
    return { postId, revision: 1 };
  },
});

export const updateDraft = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), content: contentValidator },
  returns: revisionResult,
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const post = await ownPost(ctx, user, args, ["draft", "changes"], "This post was already sent, so it can’t be saved as a draft. Close it and open it again to edit it.");
    const content = tidyContent(args.content);
    const loaded = await loadContent(ctx, user, content);
    const now = Date.now();
    const revision = post.revision + 1;
    await ctx.db.patch(post._id, { ...contentFields(content, loaded, now), revision, updatedAt: now });
    return { revision };
  },
});

/** Send for review: a draft, or a post that came back with changes. */
export const submit = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number() },
  returns: revisionResult,
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const post = await ownPost(ctx, user, args, ["draft", "changes"], "This post was already sent. Close it and open it again to see where it is.");
    const inReview = await ctx.db.query("posts").withIndex("by_authorId_and_status", q => q.eq("authorId", user._id).eq("status", "pending")).take(MAX_IN_REVIEW);
    if (inReview.length >= MAX_IN_REVIEW) throw new ConvexError(`You already have ${MAX_IN_REVIEW} posts in review. Wait until some of them have been reviewed, then send this one.`);
    const content = contentOf(post);
    return await send(ctx, user, post, content, await loadContent(ctx, user, content), { tellReviewers: true });
  },
});

/**
 * Whether the last run of a failed post left nothing that is out or may be out: each platform it was for ended with nothing sent, or was refused. A
 * failed post without any such record is not one this can be said of.
 */
export async function nothingIsOut(ctx: MutationCtx, postId: Id<"posts">): Promise<boolean> {
  const targets = await Promise.all((["instagram", "facebook"] as const).map(platform => ctx.db.query("postTargets").withIndex("by_postId_and_platform", q => q.eq("postId", postId).eq("platform", platform)).unique()));
  const made = targets.filter(target => target !== null);
  return made.length > 0 && made.every(target => target.status === "failed" || target.status === "stopped");
}

/**
 * Saves an edit to a post that was already sent and sends it again: it needs approval again, whatever it had. Sending with nothing changed, neither the
 * content nor the words it fills in, leaves the post as it is, approval and all. A failed post can be edited while nothing of it is out.
 */
export const resubmit = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), content: contentValidator },
  returns: revisionResult,
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const closed = "This post can’t be edited now. Close it and open it again to see where it is.";
    const post = await ownPost(ctx, user, args, ["pending", "approved", "scheduled", "failed"], closed);
    if (post.status === "failed" && !(await nothingIsOut(ctx, post._id))) throw new ConvexError(closed);
    const content = tidyContent(args.content);
    return await send(ctx, user, post, content, await loadContent(ctx, user, content), { tellReviewers: true });
  },
});

/** What a post loses when its approval does: everything a Reviewer set, and what was waiting for the time it had. */
export const APPROVAL_CLEARED = { reviewedRevision: undefined, approvedBy: undefined, scheduledBy: undefined, scheduledAt: undefined, scheduledJobId: undefined, held: undefined, retryAskedAt: undefined };

/** Takes back the job that waits to publish a post. One that has started is past this: its own checks stop it. */
export async function cancelPublishJob(ctx: MutationCtx, post: Doc<"posts">): Promise<void> {
  if (!post.scheduledJobId) return;
  const job = await ctx.db.system.get("_scheduled_functions", post.scheduledJobId);
  if (job?.state.kind === "pending") await ctx.scheduler.cancel(post.scheduledJobId);
}

/** The one way a post is sent: checked, its copy kept, its revision raised. `tellReviewers` is false only for a post its author approves at the same time. */
export async function send(ctx: MutationCtx, user: Doc<"appUsers">, post: Doc<"posts">, content: Content, loaded: Loaded, { tellReviewers }: { tellReviewers: boolean }): Promise<{ revision: number }> {
  const now = Date.now();
  const snapshot = freeze(content, loaded, now, await publishingFlags(ctx));
  if (post.status !== "draft" && post.status !== "changes" && same(content, contentOf(post)) && same(snapshot, (await latestSend(ctx, post._id))?.snapshot)) return { revision: post.revision };
  if (!(await limiter.limit(ctx, "mediaPostSends", { key: user._id })).ok) throw new ConvexError("You’ve reached your hourly limit for sending posts. Try again in an hour.");
  const revision = post.revision + 1;
  await cancelPublishJob(ctx, post);
  await ctx.db.patch(post._id, {
    ...contentFields(content, loaded, now), status: "pending", revision, submittedAt: now, updatedAt: now, ...APPROVAL_CLEARED,
  });
  await ctx.db.insert("postReviews", { postId: post._id, revision, decision: "submitted", snapshot, by: user._id, at: now });
  if (tellReviewers) await notifyReviewers(ctx, [post._id]);
  return { revision };
}

/** A draft that was never sent is deleted. One that came back with changes is canceled instead, so what was sent and said about it stays. */
export const deleteDraft = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const post = await ownPost(ctx, user, args, ["draft", "changes"], "This post was already sent, so it can’t be deleted. Close it and open it again to see where it is.");
    const sent = await ctx.db.query("postReviews").withIndex("by_postId_and_at", q => q.eq("postId", post._id)).first();
    if (post.status === "draft" && !sent) await ctx.db.delete(post._id);
    else await ctx.db.patch(post._id, { status: "cancelled", revision: post.revision + 1, updatedAt: Date.now() });
    return null;
  },
});

// ---------- Reading ----------

export const pictureView = v.object({ url: v.string(), width: v.number(), height: v.number() });
type PictureView = Infer<typeof pictureView>;

/** `variantOf` and `fileOf` let a caller that reads many posts look each record up once. */
export async function savedPicture(ctx: QueryCtx, item: Doc<"posts">["items"][number], variantOf = (id: Id<"mediaVariants">) => ctx.db.get(id)): Promise<PictureView | null> {
  const picture = item.variantIds.length > 0 ? await variantOf(item.variantIds[0]) : null;
  const url = picture?.storageId ? await ctx.storage.getUrl(picture.storageId) : null;
  return picture && url ? { url, width: picture.width, height: picture.height } : null;
}
/** The library's small preview of a Drive file, while the file is still in the library. */
export async function drivePreview(ctx: QueryCtx, asset: Doc<"mediaAssets"> | null, fileOf = (driveFileId: string) => ctx.db.query("driveFiles").withIndex("by_driveFileId", q => q.eq("driveFileId", driveFileId)).first()): Promise<PictureView | null> {
  const driveFileId = asset?.source === "drive" ? asset.driveFileId : undefined;
  if (!driveFileId || libraryTopId(env) === null) return null;
  const file = await fileOf(driveFileId);
  if (!file || file.removed || !file.thumbStorageId || !file.thumbWidth || !file.thumbHeight) return null;
  const url = await ctx.storage.getUrl(file.thumbStorageId);
  return url ? { url, width: file.thumbWidth, height: file.thumbHeight } : null;
}

const postSummary = { id: v.id("posts"), type: postTypeValidator, title: v.string(), status: postStatusValidator, platforms: v.array(postPlatformValidator), plannedAt: v.union(v.number(), v.null()), submittedAt: v.union(v.number(), v.null()), updatedAt: v.number(), revision: v.number() };
/** For someone who may not see the event, the title leaves its words out. */
const summaryOf = (post: Doc<"posts">, eventHidden: boolean) => ({
  id: post._id, type: post.type, title: eventHidden ? titleWithoutEvent(post) : post.title, status: post.status, platforms: post.platforms, plannedAt: post.plannedAt ?? null, submittedAt: post.submittedAt ?? null, updatedAt: post.updatedAt, revision: post.revision,
});

/** What a Reviewer said, for the author of a post that came back or was rejected. The field is there only then. */
const feedbackView = v.object({ decision: v.union(v.literal("changes"), v.literal("rejected")), note: v.union(v.string(), v.null()), at: v.number(), byName: v.string() });

async function feedbackFor(ctx: QueryCtx, post: Doc<"posts">): Promise<{ feedback?: Infer<typeof feedbackView> }> {
  // A canceled post was rejected only if that is the last thing that happened to it: the author may also have canceled it.
  const row = post.status === "changes"
    ? await ctx.db.query("postReviews").withIndex("by_postId_and_decision_and_at", q => q.eq("postId", post._id).eq("decision", "changes")).order("desc").first()
    : post.status === "cancelled" ? await ctx.db.query("postReviews").withIndex("by_postId_and_at", q => q.eq("postId", post._id)).order("desc").first() : null;
  const decision = post.status === "changes" ? "changes" as const : "rejected" as const;
  if (row?.decision !== decision) return {};
  return { feedback: { decision, note: row.note ?? null, at: row.at, byName: shownName(await ctx.db.get(row.by)) } };
}

/** The caller's own posts, last changed first. The picture is the library's small preview of the first photo or video, else the photo as it will be posted. */
export const listMine = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({ ...postSummary, eventName: v.union(v.string(), v.null()), itemCount: v.number(), picture: v.union(pictureView, v.null()), feedback: v.optional(feedbackView) })),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const { numItems } = args.paginationOpts;
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_PAGE) throw new ConvexError(loadMessage);
    const result = await ctx.db.query("posts").withIndex("by_authorId_and_updatedAt", q => q.eq("authorId", user._id)).order("desc").paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(result.page.map(async post => {
        const first = post.items.at(0);
        const event = post.eventId ? await ctx.db.get(post.eventId) : null;
        const eventHidden = event !== null && !canSeeEvent(user, event);
        return {
          ...summaryOf(post, eventHidden), itemCount: post.items.length, eventName: event && !eventHidden ? event.name : null, ...await feedbackFor(ctx, post),
          picture: first ? await drivePreview(ctx, await ctx.db.get(first.assetId)) ?? await savedPicture(ctx, first) : null,
        };
      })),
    };
  },
});

const orgView = { orgId: v.id("directoryOrgs"), name: v.string(), available: v.boolean() };
const postDetail = v.object({
  ...postSummary, mine: v.boolean(), feedback: v.optional(feedbackView), authorTeamLabel: v.union(v.string(), v.null()), caption: v.string(), facebookCaption: v.union(v.string(), v.null()), captionTemplateId: v.union(v.id("captionTemplates"), v.null()),
  /** `available` is false when the author has to choose again before the post can be saved or sent. An event the reader may not see is null. */
  event: v.union(v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number(), destination: v.string(), locationType: v.union(v.literal("inPerson"), v.literal("virtual")), allDay: v.boolean(), available: v.boolean() }), v.null()),
  sponsor: v.union(v.object(orgView), v.null()),
  tags: v.array(v.object({ ...orgView, inPhoto: v.boolean() })),
  /** `asset` is null when the reader may not use that photo or video; `picture` is the photo as it will be posted. */
  items: v.array(v.object({ assetId: v.id("mediaAssets"), variantIds: v.array(v.id("mediaVariants")), coverMs: v.union(v.number(), v.null()), asset: v.union(assetView, v.null()), picture: v.union(pictureView, v.null()) })),
});

/**
 * One post as it stands, for its author only. Null for everyone else, as for a post that does not exist: a Reviewer reads the copy that was sent
 * (`review.get`), never what the author has changed since.
 */
export const get = query({
  args: { postId: v.id("posts") },
  returns: v.union(postDetail, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof postDetail> | null> => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const post = await ctx.db.get(args.postId);
    if (!post || post.authorId !== user._id) return null;
    const event = post.eventId ? await ctx.db.get(post.eventId) : null;
    const eventHidden = event !== null && !canSeeEvent(user, event);
    const sponsor = post.sponsorOrgId ? await ctx.db.get(post.sponsorOrgId) : null;
    const tags = await Promise.all(post.tags.map(async tag => ({ tag, org: await ctx.db.get(tag.orgId) })));
    return {
      ...summaryOf(post, eventHidden),
      mine: true, ...await feedbackFor(ctx, post), authorTeamLabel: post.authorTeamLabel ?? null, caption: post.caption, facebookCaption: post.facebookCaption ?? null, captionTemplateId: post.captionTemplateId ?? null,
      event: event && !eventHidden ? { eventId: event._id, ...eventDetails(event), available: await eventForPost(ctx, user, event._id) !== null } : null,
      sponsor: sponsor ? { orgId: sponsor._id, name: sponsor.name, available: !sponsor.archived && sponsor.category === "sponsors" } : null,
      tags: tags.flatMap(({ tag, org }) => (org ? [{ orgId: org._id, name: org.name, available: !org.archived, inPhoto: tag.inPhoto ?? false }] : [])),
      items: await Promise.all(post.items.map(async item => {
        const asset = await ctx.db.get(item.assetId);
        return {
          assetId: item.assetId, variantIds: item.variantIds, coverMs: item.coverMs ?? null,
          asset: asset && canUseAsset(user._id, role, asset) ? await viewAsset(ctx, asset) : null, picture: await savedPicture(ctx, item),
        };
      })),
    };
  },
});

// ---------- Playing a video ----------

/** As `library.videoPreview`: under 15 minutes, with room for a clock that is a little off. */
const PREVIEW_SECONDS = 14 * 60;
const noVideoMessage = "We can’t find that video in this post. Close the post and open it again.";

/**
 * An address that plays a ready video of a post for a short time, also for a Reviewer who did not upload it. It is made for this answer only: not
 * stored, logged or audited.
 */
export const videoPreview = action({
  args: { postId: v.id("posts"), assetId: v.id("mediaAssets") },
  returns: v.object({ url: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args): Promise<{ url: string; expiresAt: number }> => {
    const r2Key: string = await ctx.runQuery(internal.media.posts.previewKey, args);
    try {
      const { url, expiresAt } = await r2FromEnv().presignGet(r2Key, PREVIEW_SECONDS);
      return { url, expiresAt };
    } catch {
      throw libraryError("video_preview_off"); // video storage is not set up here; nothing of the failure is passed on
    }
  },
});

/**
 * The object behind a ready video of a post, for `videoPreview` only. For its author, and for a Reviewer and up who may see its events while the copy
 * last sent is of the post as it stands, whatever its status: so the video of a post just sent back still plays, and nothing changed since does.
 */
export const previewKey = internalQuery({
  args: { postId: v.id("posts"), assetId: v.id("mediaAssets") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const post = await ctx.db.get(args.postId);
    if (!post) throw new ConvexError(noVideoMessage);
    const kept = await latestSend(ctx, post._id);
    const current = kept?.revision === post.revision;
    if (post.authorId !== user._id && !(role !== "editor" && current && await maySeePostEvents(ctx, user, post))) throw new ConvexError(noVideoMessage);
    const items = [...post.items, ...(current ? kept.snapshot.items : [])];
    const asset = items.some(item => item.assetId === args.assetId) ? await ctx.db.get(args.assetId) : null;
    if (!asset || asset.kind !== "video" || !canUseAsset(user._id, role, asset)) throw new ConvexError(noVideoMessage);
    if (asset.state !== "ready" || !asset.r2Key) throw libraryError("video_not_ready");
    return asset.r2Key;
  },
});
