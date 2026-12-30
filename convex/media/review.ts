import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { chicagoDateString } from "../../shared/chicago-time";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { requireMediaRole, shownName } from "../lib/mediaAccess";
import { hasVisibleText } from "../lib/mediaFields";
import { postDecisionValidator, postPlatformValidator, postStatusValidator, postTypeValidator, type MediaRole } from "../lib/mediaValidators";
import { driveSourceRemoved } from "./driveIndex";
import { latestSend, maySeePostEvents, titleFor } from "./events";
import { notifyDecision, retractDecision } from "./notifications";
import { drivePreview, pictureView, savedPicture } from "./posts";

// The review queue (IMPLEMENTATION.md 3.5, 7). Reviewers and Admins only. What is approved is the copy kept when the post was sent (`postReviews`),
// never the post as it reads now. Nobody decides on their own post, except that a Coach may approve their own, with a reason that is audited. A post
// about an event the reader may not see does not exist for them here. `revision` is the author's: a decision does not move it.

const MAX_PAGE = 50;
const MAX_BULK = 20;
const MAX_NOTE = 1000;
const MAX_DECISIONS = 40;
const UNDO_MS = 10_000;
const DAY_MS = 86_400_000;
/** The latest moment a date can hold. */
const MAX_TIME = 8_640_000_000_000_000;

const notFoundMessage = "We can’t find that post. Go back to Review queue and choose another one.";
const loadMessage = "Review queue could not load. Reload the page and try again.";

type Kept = Doc<"postReviews">;
type Item = Doc<"posts">["items"][number];

// ---------- What needs a Reviewer's eye ----------

/** `drive_not_found`: can't be found in Drive now, which is also so while the whole library is down; the post's own copy is not affected. */
const flagValidator = v.union(v.literal("drive_not_found"), v.literal("planned_passed"), v.literal("day_words_wrong"), v.literal("graphic_day_wrong"), v.literal("media_unusable"));
type Flag = Infer<typeof flagValidator>;
/** The words a filled field leaves behind that are right on one day only. */
const DAY_WORDS = /\b(?:today|tomorrow|in \d+ days?)\b/i;
const daysBetween = (from: number, to: number) => Math.round((Date.parse(chicagoDateString(to)) - Date.parse(chicagoDateString(from))) / DAY_MS);

/** The photo or video is ready, and a photo still has its saved picture and that picture its file. */
async function usable(ctx: QueryCtx, item: Item): Promise<boolean> {
  const asset = await ctx.db.get(item.assetId);
  if (!asset || asset.state !== "ready") return false;
  if (asset.kind === "video") return asset.r2Key !== undefined;
  const picture = item.variantIds.length === 1 ? await ctx.db.get(item.variantIds[0]) : null;
  return picture?.assetId === asset._id && picture.storageId !== undefined && (await ctx.db.system.get("_storage", picture.storageId)) !== null;
}

/** A Drive file, or a library picture inside a finished graphic, that can't be found in Drive now. */
async function notInDrive(ctx: QueryCtx, asset: Doc<"mediaAssets">, role: MediaRole): Promise<boolean> {
  if (await driveSourceRemoved(ctx, asset, role)) return true;
  for (const id of asset.madeFrom ?? []) {
    const source = await ctx.db.get(id);
    if (source && await driveSourceRemoved(ctx, source, role)) return true;
  }
  return false;
}

/**
 * Only for a post that may still go out. The posting day is the planned day, or today when there is none or it has passed. The words were filled
 * for the planned day, or for the day of sending, and for the event as it was then.
 */
async function flagsOf(ctx: QueryCtx, post: Doc<"posts">, kept: Kept, role: MediaRole, now: number): Promise<Flag[]> {
  if (post.status !== "pending" && post.status !== "approved") return [];
  const { plannedAt, event, instagramText, facebookText, items } = kept.snapshot;
  const postingAt = Math.max(plannedAt ?? now, now);
  const filledFor = Math.max(plannedAt ?? kept.at, kept.at);
  const found = new Set<Flag>();
  if (plannedAt !== null && plannedAt < now) found.add("planned_passed");
  if ([instagramText, facebookText].some(text => text !== null && DAY_WORDS.test(text))) {
    const startsAt = event ? (await ctx.db.get(event.eventId))?.startsAt ?? event.startsAt : null;
    const stillRight = event && startsAt !== null ? daysBetween(postingAt, startsAt) === daysBetween(filledFor, event.startsAt) : daysBetween(filledFor, postingAt) === 0;
    if (!stillRight) found.add("day_words_wrong");
  }
  for (const item of items) {
    const asset = await ctx.db.get(item.assetId);
    if (!(await usable(ctx, item))) found.add("media_unusable");
    if (!asset) continue;
    if (await notInDrive(ctx, asset, role)) found.add("drive_not_found");
    if (asset.countsFrom !== undefined && asset.countsFrom !== chicagoDateString(postingAt)) found.add("graphic_day_wrong");
  }
  return [...found];
}

function requireNow(now: number) {
  if (!(now >= 0 && now <= MAX_TIME)) throw new ConvexError(loadMessage);
}

// ---------- Reading ----------

const queueRow = v.object({
  id: v.id("posts"), revision: v.number(), title: v.string(), type: postTypeValidator, platforms: v.array(postPlatformValidator), plannedAt: v.union(v.number(), v.null()),
  submittedAt: v.union(v.number(), v.null()), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()), mine: v.boolean(), itemCount: v.number(),
  picture: v.union(pictureView, v.null()), flags: v.array(flagValidator),
});

/** Posts waiting for review, longest waiting first, all of them or one subteam's. A page can be short when some are left out. */
export const queue = query({
  args: { paginationOpts: paginationOptsValidator, teamLabel: v.optional(v.string()), now: v.number() },
  returns: paginationResultValidator(queueRow),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "reviewer");
    requireNow(args.now);
    const { numItems } = args.paginationOpts;
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_PAGE) throw new ConvexError(loadMessage);
    const { teamLabel } = args;
    const posts = teamLabel === undefined
      ? ctx.db.query("posts").withIndex("by_status_and_submittedAt", q => q.eq("status", "pending"))
      : ctx.db.query("posts").withIndex("by_status_and_authorTeamLabel_and_submittedAt", q => q.eq("status", "pending").eq("authorTeamLabel", teamLabel));
    const result = await posts.paginate(args.paginationOpts);
    const page = await Promise.all(result.page.map(async post => {
      const kept = await latestSend(ctx, post._id);
      if (!kept || kept.revision !== post.revision || !(await maySeePostEvents(ctx, user, post))) return null;
      const first = kept.snapshot.items.at(0);
      return {
        id: post._id, revision: post.revision, title: await titleFor(ctx, user, post), type: kept.snapshot.type, platforms: kept.snapshot.platforms, plannedAt: kept.snapshot.plannedAt,
        submittedAt: post.submittedAt ?? null, authorName: shownName(await ctx.db.get(post.authorId)), authorTeamLabel: post.authorTeamLabel ?? null, mine: post.authorId === user._id,
        itemCount: kept.snapshot.items.length, picture: first ? await drivePreview(ctx, await ctx.db.get(first.assetId)) ?? await savedPicture(ctx, first) : null,
        flags: await flagsOf(ctx, post, kept, role, args.now),
      };
    }));
    return { ...result, page: page.filter(row => row !== null) };
  },
});

const itemView = v.object({
  assetId: v.id("mediaAssets"), variantIds: v.array(v.id("mediaVariants")), coverMs: v.union(v.number(), v.null()),
  /** Null when the file's record is gone. */
  file: v.union(v.object({
    source: v.union(v.literal("drive"), v.literal("canvas"), v.literal("upload")), kind: v.union(v.literal("image"), v.literal("video")), name: v.string(),
    width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()),
    /** Whose phone, for an upload: the role stored on their account. */
    uploaderRole: v.union(v.literal("coach"), v.literal("mentor"), v.literal("student"), v.literal("parent"), v.null()),
  }), v.null()),
  /** The photo as it will be posted. */
  picture: v.union(pictureView, v.null()),
  /** The library's small preview of a Drive file. */
  preview: v.union(pictureView, v.null()),
  usable: v.boolean(), notInDrive: v.boolean(),
});

const reviewDetail = v.object({
  id: v.id("posts"), status: postStatusValidator, revision: v.number(), mine: v.boolean(), title: v.string(), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()),
  submittedAt: v.number(), type: postTypeValidator, platforms: v.array(postPlatformValidator), plannedAt: v.union(v.number(), v.null()),
  instagramText: v.union(v.string(), v.null()), facebookText: v.union(v.string(), v.null()),
  event: v.union(v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number() }), v.null()),
  tags: v.array(v.object({ orgId: v.id("directoryOrgs"), name: v.string(), inPhoto: v.boolean() })),
  items: v.array(itemView), flags: v.array(flagValidator),
  /** Newest first. */
  decisions: v.array(v.object({ decision: postDecisionValidator, note: v.union(v.string(), v.null()), selfApprovalReason: v.union(v.string(), v.null()), at: v.number(), byName: v.string() })),
});

async function viewItem(ctx: QueryCtx, item: Item, role: MediaRole): Promise<Infer<typeof itemView>> {
  const asset = await ctx.db.get(item.assetId);
  const uploader = asset?.source === "upload" ? await ctx.db.get(asset.createdBy) : null;
  return {
    assetId: item.assetId, variantIds: item.variantIds, coverMs: item.coverMs ?? null,
    file: asset ? { source: asset.source, kind: asset.kind, name: asset.name, width: asset.width ?? null, height: asset.height ?? null, durationMs: asset.durationMs ?? null, uploaderRole: uploader?.role ?? null } : null,
    picture: await savedPicture(ctx, item), preview: await drivePreview(ctx, asset), usable: await usable(ctx, item), notInDrive: asset ? await notInDrive(ctx, asset, role) : false,
  };
}

/** The copy of the current send, for the review page. Null when there is none or the reader may not review it. */
export const get = query({
  args: { postId: v.id("posts"), now: v.number() },
  returns: v.union(reviewDetail, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof reviewDetail> | null> => {
    const { user, role } = await requireMediaRole(ctx, "reviewer");
    requireNow(args.now);
    const post = await ctx.db.get(args.postId);
    if (!post || !(await maySeePostEvents(ctx, user, post))) return null;
    const kept = await latestSend(ctx, post._id);
    if (!kept || kept.revision !== post.revision) return null;
    const { snapshot } = kept;
    const history = await ctx.db.query("postReviews").withIndex("by_postId_and_at", q => q.eq("postId", post._id)).order("desc").take(MAX_DECISIONS);
    return {
      id: post._id, status: post.status, revision: post.revision, mine: post.authorId === user._id, title: await titleFor(ctx, user, post),
      authorName: shownName(await ctx.db.get(post.authorId)), authorTeamLabel: post.authorTeamLabel ?? null, submittedAt: kept.at,
      type: snapshot.type, platforms: snapshot.platforms, plannedAt: snapshot.plannedAt, instagramText: snapshot.instagramText, facebookText: snapshot.facebookText,
      event: snapshot.event, tags: snapshot.tags,
      items: await Promise.all(snapshot.items.map(item => viewItem(ctx, item, role))), flags: await flagsOf(ctx, post, kept, role, args.now),
      decisions: await Promise.all(history.filter(row => row.decision !== "submitted").map(async row => ({
        decision: row.decision, note: row.note ?? null, selfApprovalReason: row.selfApprovalReason ?? null, at: row.at, byName: shownName(await ctx.db.get(row.by)),
      }))),
    };
  },
});

// ---------- Deciding ----------

type Refusal = "not_found" | "not_pending" | "changed";
const refusalMessages: Record<Refusal, string> = {
  not_found: notFoundMessage,
  not_pending: "This post isn’t waiting for review anymore. Go back to Review queue to see what’s there.",
  changed: "This post changed since you opened it. Open it again, then decide.",
};

/** The post and its kept copy, if this Reviewer may decide on it at the revision their screen showed. */
async function waiting(ctx: MutationCtx, user: Doc<"appUsers">, postId: Id<"posts">, expectedRevision: number): Promise<{ ok: true; post: Doc<"posts">; kept: Kept } | { ok: false; reason: Refusal }> {
  const post = await ctx.db.get(postId);
  if (!post || !(await maySeePostEvents(ctx, user, post))) return { ok: false, reason: "not_found" };
  if (post.status !== "pending") return { ok: false, reason: "not_pending" };
  const kept = await latestSend(ctx, postId);
  if (post.revision !== expectedRevision || !kept || kept.revision !== post.revision) return { ok: false, reason: "changed" };
  return { ok: true, post, kept };
}

const RESULT = { approved: "approved", changes: "changes", rejected: "cancelled" } as const;
type Decision = keyof typeof RESULT;

/** Sets the status, adds the row that says who decided and tells the author. */
async function record(ctx: MutationCtx, user: Doc<"appUsers">, { post, kept }: { post: Doc<"posts">; kept: Kept }, decision: Decision, words: { note?: string; selfApprovalReason?: string }) {
  const at = Date.now();
  await ctx.db.patch(post._id, { status: RESULT[decision], updatedAt: at, ...(decision === "approved" ? { reviewedRevision: post.revision, approvedBy: user._id } : {}) });
  const reviewId = await ctx.db.insert("postReviews", { postId: post._id, revision: post.revision, decision, snapshot: kept.snapshot, by: user._id, at, ...words });
  await notifyDecision(ctx, post, decision, { id: reviewId, by: user._id, at });
  return reviewId;
}

/** Trimmed, or undefined when there is nothing to read. */
function cleanWords(words: string | undefined, tooLong: string): string | undefined {
  if (words === undefined || !hasVisibleText(words)) return undefined;
  if (words.trim().length > MAX_NOTE) throw new ConvexError(tooLong);
  return words.trim();
}

function requireBatch(ids: readonly string[], action: string) {
  if (ids.length < 1 || ids.length > MAX_BULK) throw new ConvexError(`Choose 1 to ${MAX_BULK} posts, then ${action} again.`);
  if (new Set(ids).size !== ids.length) throw new ConvexError("The same post is chosen twice. Reload the page and try again.");
}

const approveResult = v.union(
  v.object({ postId: v.id("posts"), ok: v.literal(true), reviewId: v.id("postReviews") }),
  v.object({ postId: v.id("posts"), ok: v.literal(false), reason: v.union(v.literal("not_found"), v.literal("not_pending"), v.literal("changed"), v.literal("own_post"), v.literal("reason_required"), v.literal("media_unusable")) }),
);

/**
 * Approves up to 20 posts, each at the revision the screen showed. One that cannot be approved is skipped with its reason and the others go on.
 * `selfApprovalReason` is only for a Coach approving their own post, alone.
 */
export const approve = mutation({
  args: { posts: v.array(v.object({ postId: v.id("posts"), expectedRevision: v.number() })), selfApprovalReason: v.optional(v.string()) },
  returns: v.array(approveResult),
  handler: async (ctx, args): Promise<Array<Infer<typeof approveResult>>> => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    requireBatch(args.posts.map(post => post.postId), "approve");
    const reason = cleanWords(args.selfApprovalReason, `That reason is too long. Shorten it to ${MAX_NOTE.toLocaleString("en-US")} characters.`);
    // The stored role: a Parent's session may read as "mentor", and an Admin who is not a Coach does not count.
    const maySelfApprove = user.role === "coach" && args.posts.length === 1;
    const results: Array<Infer<typeof approveResult>> = [];
    for (const { postId, expectedRevision } of args.posts) {
      const found = await waiting(ctx, user, postId, expectedRevision);
      if (!found.ok) { results.push({ postId, ok: false, reason: found.reason }); continue; }
      const own = found.post.authorId === user._id;
      if (own && !maySelfApprove) { results.push({ postId, ok: false, reason: "own_post" }); continue; }
      if (own && reason === undefined) { results.push({ postId, ok: false, reason: "reason_required" }); continue; }
      let ready = true;
      for (const item of found.kept.snapshot.items) ready &&= await usable(ctx, item);
      if (!ready) { results.push({ postId, ok: false, reason: "media_unusable" }); continue; }
      const reviewId = await record(ctx, user, found, "approved", own ? { selfApprovalReason: reason } : {});
      if (own) await audit(ctx, user, "posts", postId, "selfApproved", null, { revision: expectedRevision }, reason);
      results.push({ postId, ok: true, reviewId });
    }
    return results;
  },
});

/** Request changes and Reject: one post, never one's own. */
async function sendBack(ctx: MutationCtx, user: Doc<"appUsers">, args: { postId: Id<"posts">; expectedRevision: number }, decision: "changes" | "rejected", note: string | undefined) {
  const found = await waiting(ctx, user, args.postId, args.expectedRevision);
  if (!found.ok) throw new ConvexError(refusalMessages[found.reason]);
  if (found.post.authorId === user._id) throw new ConvexError("You can’t review your own post. Ask another Reviewer to do it.");
  return { reviewId: await record(ctx, user, found, decision, note === undefined ? {} : { note }) };
}

const noteTooLong = `That note is too long. Shorten it to ${MAX_NOTE.toLocaleString("en-US")} characters.`;
const reviewResult = v.object({ reviewId: v.id("postReviews") });

export const requestChanges = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), note: v.string() },
  returns: reviewResult,
  handler: async (ctx, args): Promise<{ reviewId: Id<"postReviews"> }> => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const note = cleanWords(args.note, noteTooLong);
    if (note === undefined) throw new ConvexError("Write what should change, then send it.");
    return await sendBack(ctx, user, args, "changes", note);
  },
});

/** The post is canceled. Everything sent and said about it stays. The note is optional, as in the demo. */
export const reject = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), note: v.optional(v.string()) },
  returns: reviewResult,
  handler: async (ctx, args): Promise<{ reviewId: Id<"postReviews"> }> => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    return await sendBack(ctx, user, args, "rejected", cleanWords(args.note, noteTooLong));
  },
});

const undoResult = v.union(
  v.object({ reviewId: v.id("postReviews"), ok: v.literal(true), postId: v.id("posts") }),
  v.object({ reviewId: v.id("postReviews"), ok: v.literal(false), reason: v.union(v.literal("not_found"), v.literal("too_late"), v.literal("changed")) }),
);

/**
 * Takes back the caller's own decisions for 10 seconds, while nothing else has happened to the post. The post waits for review again; the decision
 * row stays, with an `undone` row after it.
 */
export const undo = mutation({
  args: { reviewIds: v.array(v.id("postReviews")) },
  returns: v.array(undoResult),
  handler: async (ctx, args): Promise<Array<Infer<typeof undoResult>>> => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    requireBatch(args.reviewIds, "undo");
    const now = Date.now();
    const results: Array<Infer<typeof undoResult>> = [];
    for (const reviewId of args.reviewIds) {
      const row = await ctx.db.get(reviewId);
      const decision = row && row.by === user._id && row.decision !== "submitted" && row.decision !== "undone" ? row.decision : null;
      const post = row && decision ? await ctx.db.get(row.postId) : null;
      if (!row || !decision || !post || !(await maySeePostEvents(ctx, user, post))) { results.push({ reviewId, ok: false, reason: "not_found" }); continue; }
      if (now - row.at > UNDO_MS) { results.push({ reviewId, ok: false, reason: "too_late" }); continue; }
      const last = await ctx.db.query("postReviews").withIndex("by_postId_and_at", q => q.eq("postId", post._id)).order("desc").first();
      if (last?._id !== row._id || post.revision !== row.revision || post.updatedAt !== row.at || post.status !== RESULT[decision]
        || post.scheduledJobId !== undefined || post.scheduledAt !== undefined || post.scheduledBy !== undefined) { results.push({ reviewId, ok: false, reason: "changed" }); continue; }
      await ctx.db.patch(post._id, { status: "pending", reviewedRevision: undefined, approvedBy: undefined, updatedAt: now });
      await ctx.db.insert("postReviews", { postId: post._id, revision: row.revision, decision: "undone", snapshot: row.snapshot, by: user._id, at: now });
      await retractDecision(ctx, post, decision, row._id);
      results.push({ reviewId, ok: true, postId: post._id });
    }
    return results;
  },
});
