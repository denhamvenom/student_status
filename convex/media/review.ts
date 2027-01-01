import { RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { chicagoDateString } from "../../shared/chicago-time";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { requireMediaRole, shownName } from "../lib/mediaAccess";
import { hasVisibleText } from "../lib/mediaFields";
import { HOUR_MS } from "../lib/mediaUpload";
import { postDecisionValidator, postPlatformValidator, postStatusValidator, postTypeValidator, type MediaRole } from "../lib/mediaValidators";
import { driveSourceRemoved } from "./driveIndex";
import { canSeeEvent, latestSend, maySeePostEvents, titleFor } from "./events";
import { viewPhoneUpload } from "./library";
import { dropSentNotices, notifyDecision, notifyReviewers, retractDecision } from "./notifications";
import { drivePreview, pictureView, savedPicture } from "./posts";

// The review queue (IMPLEMENTATION.md 3.5, 7). Reviewers and Admins only. What is approved is the copy kept when the post was sent (`postReviews`),
// never the post as it reads now. Nobody decides on their own post, except that a Coach may approve their own, with a reason that is audited. A post
// about an event the reader may not see does not exist for them here. `revision` is the author's: a decision does not move it.

/** The screens ask for 20. A page can grow to about twice that while posts arrive, which MAX_PAGE_SOURCES leaves room for. */
const MAX_PAGE = 20;
const MAX_BULK = 20;
const MAX_NOTE = 1000;
/** Of each kind of decision, so that approvals sent again and again never push a note out. */
const MAX_DECISIONS = 40;
const UNDO_MS = 10_000;
const DAY_MS = 86_400_000;
/** The latest moment a date can hold. */
const MAX_TIME = 8_640_000_000_000_000;
/** Library pictures inside graphics that one queue page looks up. Each costs two of the 4,096 reads Convex allows a request. */
const MAX_PAGE_SOURCES = 800;

/** Counted in posts, not calls. Undo is not counted, so the last decisions of an hour can still be taken back. */
const limiter = new RateLimiter(components.rateLimiter, { mediaDecisions: { kind: "fixed window", rate: 600, period: HOUR_MS } });

const notFoundMessage = "We can’t find that post. Go back to Review queue and choose another one.";
const loadMessage = "Review queue could not load. Reload the page and try again.";

type Kept = Doc<"postReviews">;
type Item = Doc<"posts">["items"][number];

// ---------- What needs a Reviewer's eye ----------

/** One request's lookups: each photo, video, saved picture, stored file and Drive file is read once, however many posts use it. */
function lookups(ctx: QueryCtx) {
  const once = <Key, Value>(load: (key: Key) => Promise<Value>) => {
    const kept = new Map<Key, Promise<Value>>();
    const get = (key: Key) => {
      if (!kept.has(key)) kept.set(key, load(key));
      return kept.get(key)!;
    };
    return Object.assign(get, { has: (key: Key) => kept.has(key) });
  };
  return {
    asset: once((id: Id<"mediaAssets">) => ctx.db.get(id)),
    variant: once((id: Id<"mediaVariants">) => ctx.db.get(id)),
    stored: once((id: Id<"_storage">) => ctx.db.system.get("_storage", id)),
    driveFile: once((driveFileId: string) => ctx.db.query("driveFiles").withIndex("by_driveFileId", q => q.eq("driveFileId", driveFileId)).first()),
  };
}
type Lookups = ReturnType<typeof lookups>;
/** How many more library pictures inside graphics may still be looked up. */
type Budget = { left: number };

/**
 * `drive_not_found`: can't be found in Drive now, which is also so while the whole library is down; the post's own copy is not affected.
 * `not_all_checked`: the queue page had more pictures inside graphics than it looks up; the post's own page checks all of them.
 */
const flagValidator = v.union(v.literal("drive_not_found"), v.literal("planned_passed"), v.literal("day_words_wrong"), v.literal("graphic_day_wrong"), v.literal("media_unusable"), v.literal("not_all_checked"));
type Flag = Infer<typeof flagValidator>;
/** The words a filled field leaves behind that are right on one day only. */
const DAY_WORDS = /\b(?:today|tomorrow|in \d+ days?)\b/i;
const daysBetween = (from: number, to: number) => Math.round((Date.parse(chicagoDateString(to)) - Date.parse(chicagoDateString(from))) / DAY_MS);

/** The photo or video is ready, and a photo still has its saved picture and that picture its file. */
async function usable(read: Lookups, item: Item): Promise<boolean> {
  const asset = await read.asset(item.assetId);
  if (!asset || asset.state !== "ready") return false;
  if (asset.kind === "video") return asset.r2Key !== undefined;
  const picture = item.variantIds.length === 1 ? await read.variant(item.variantIds[0]) : null;
  return picture?.assetId === asset._id && picture.storageId !== undefined && (await read.stored(picture.storageId)) !== null;
}

/** A Drive file, or a library picture inside a finished graphic, that can't be found in Drive now. "unchecked": the lookups ran out before all were seen. */
async function inDrive(ctx: QueryCtx, read: Lookups, asset: Doc<"mediaAssets">, role: MediaRole, budget: Budget): Promise<"found" | "missing" | "unchecked"> {
  if (await driveSourceRemoved(ctx, asset, role, read.driveFile)) return "missing";
  let unchecked = false;
  for (const id of asset.madeFrom ?? []) {
    if (!read.asset.has(id)) {
      if (budget.left < 1) { unchecked = true; continue; }
      budget.left -= 1;
    }
    const source = await read.asset(id);
    if (source && await driveSourceRemoved(ctx, source, role, read.driveFile)) return "missing";
  }
  return unchecked ? "unchecked" : "found";
}

/**
 * Only for a post that may still go out. The posting day is the planned day, or today when there is none or it has passed. The words were filled
 * for the planned day, or for the day of sending, and for the event as it was then. A finished graphic's day count is for one day and for the event's
 * day of then.
 */
async function flagsOf(ctx: QueryCtx, read: Lookups, post: Doc<"posts">, kept: Kept, role: MediaRole, now: number, budget: Budget): Promise<Flag[]> {
  if (post.status !== "pending" && post.status !== "approved") return [];
  const { plannedAt, event, instagramText, facebookText, items } = kept.snapshot;
  const postingAt = Math.max(plannedAt ?? now, now);
  const filledFor = Math.max(plannedAt ?? kept.at, kept.at);
  const found = new Set<Flag>();
  const live = event ? await ctx.db.get(event.eventId) : null;
  const eventGone = event !== null && (!live || live.cancelled === true);
  const eventMoved = eventGone || (event !== null && chicagoDateString(live!.startsAt) !== chicagoDateString(event.startsAt));
  if (plannedAt !== null && plannedAt < now) found.add("planned_passed");
  if ([instagramText, facebookText].some(text => text !== null && DAY_WORDS.test(text))) {
    // Words that count to an event that is canceled or deleted are wrong on any day.
    const stillRight = event ? !eventGone && daysBetween(postingAt, live!.startsAt) === daysBetween(filledFor, event.startsAt) : daysBetween(filledFor, postingAt) === 0;
    if (!stillRight) found.add("day_words_wrong");
  }
  for (const item of items) {
    const asset = await read.asset(item.assetId);
    if (!(await usable(read, item))) found.add("media_unusable");
    if (!asset) continue;
    const drive = await inDrive(ctx, read, asset, role, budget);
    if (drive !== "found") found.add(drive === "missing" ? "drive_not_found" : "not_all_checked");
    if (asset.countsFrom !== undefined && (asset.countsFrom !== chicagoDateString(postingAt) || eventMoved)) found.add("graphic_day_wrong");
  }
  return [...found];
}

function requireNow(now: number) {
  if (!(now >= 0 && now <= MAX_TIME)) throw new ConvexError(loadMessage);
}

/** Only a Coach may approve their own post. The stored role: a Parent's session may read as "mentor", and an Admin who is not a Coach does not count. */
const maySelfApprovePost = (user: Doc<"appUsers">, post: Doc<"posts">) => user.role === "coach" && post.authorId === user._id;

// ---------- Reading ----------

const queueRow = v.object({
  id: v.id("posts"), revision: v.number(), title: v.string(), type: postTypeValidator, platforms: v.array(postPlatformValidator), plannedAt: v.union(v.number(), v.null()),
  submittedAt: v.union(v.number(), v.null()), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()), mine: v.boolean(), maySelfApprove: v.boolean(), itemCount: v.number(),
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
    const read = lookups(ctx);
    const budget: Budget = { left: MAX_PAGE_SOURCES };
    const page: Array<Infer<typeof queueRow>> = [];
    // One after the other, so that the longest waiting are checked in full first.
    for (const post of result.page) {
      const kept = await latestSend(ctx, post._id);
      if (!kept || kept.revision !== post.revision || !(await maySeePostEvents(ctx, user, post))) continue;
      const first = kept.snapshot.items.at(0);
      page.push({
        id: post._id, revision: post.revision, title: await titleFor(ctx, user, post), type: kept.snapshot.type, platforms: kept.snapshot.platforms, plannedAt: kept.snapshot.plannedAt,
        submittedAt: post.submittedAt ?? null, authorName: shownName(await ctx.db.get(post.authorId)), authorTeamLabel: post.authorTeamLabel ?? null, mine: post.authorId === user._id,
        maySelfApprove: maySelfApprovePost(user, post), itemCount: kept.snapshot.items.length,
        picture: first ? await drivePreview(ctx, await read.asset(first.assetId), read.driveFile) ?? await savedPicture(ctx, first, read.variant) : null,
        flags: await flagsOf(ctx, read, post, kept, role, args.now, budget),
      });
    }
    return { ...result, page };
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
  id: v.id("posts"), status: postStatusValidator, revision: v.number(), mine: v.boolean(), maySelfApprove: v.boolean(), title: v.string(), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()),
  submittedAt: v.number(), type: postTypeValidator, platforms: v.array(postPlatformValidator), plannedAt: v.union(v.number(), v.null()),
  instagramText: v.union(v.string(), v.null()), facebookText: v.union(v.string(), v.null()),
  event: v.union(v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number() }), v.null()),
  tags: v.array(v.object({ orgId: v.id("directoryOrgs"), name: v.string(), inPhoto: v.boolean() })),
  items: v.array(itemView), flags: v.array(flagValidator),
  /** Newest first. Decisions that were taken back are not listed. */
  decisions: v.array(v.object({ decision: postDecisionValidator, note: v.union(v.string(), v.null()), selfApprovalReason: v.union(v.string(), v.null()), at: v.number(), byName: v.string() })),
});

async function viewItem(ctx: QueryCtx, read: Lookups, item: Item, role: MediaRole): Promise<Infer<typeof itemView>> {
  const asset = await read.asset(item.assetId);
  const phoneUpload = asset ? await viewPhoneUpload(ctx, asset) : null;
  return {
    assetId: item.assetId, variantIds: item.variantIds, coverMs: item.coverMs ?? null,
    file: asset ? { source: asset.source, kind: asset.kind, name: asset.name, width: asset.width ?? null, height: asset.height ?? null, durationMs: asset.durationMs ?? null, uploaderRole: phoneUpload?.uploaderKind ?? null } : null,
    picture: await savedPicture(ctx, item, read.variant), preview: await drivePreview(ctx, asset, read.driveFile), usable: await usable(read, item),
    // All of them are looked up here: one post has at most 10 graphics of 30 pictures.
    notInDrive: asset ? await inDrive(ctx, read, asset, role, { left: Infinity }) === "missing" : false,
  };
}

/**
 * What was decided about a post, newest first, without what was taken back. A decision goes with the send it was about: it is left out when the
 * reader may not see that send's event, and for a Student also when that event is gone, also after the post has lost or changed its event.
 */
async function historyFor(ctx: QueryCtx, user: Doc<"appUsers">, post: Doc<"posts">): Promise<Kept[]> {
  const standing = await Promise.all((["approved", "changes", "rejected"] as const).map(decision => ctx.db.query("postDecisions")
    .withIndex("by_postId_and_decision_and_at", q => q.eq("postId", post._id).eq("decision", decision)).order("desc").take(MAX_DECISIONS)));
  const found = await Promise.all(standing.flat().map(row => ctx.db.get(row.reviewId)));
  const rows = found.filter(row => row !== null).sort((a, b) => b.at - a.at || b._creationTime - a._creationTime);
  if (user.role !== "student") return rows;
  const eventIds = [...new Set(rows.flatMap(row => (row.snapshot.event ? [row.snapshot.event.eventId] : [])))];
  const events = await Promise.all(eventIds.map(id => ctx.db.get(id)));
  const seen = new Set(eventIds.filter((_id, index) => events[index] && canSeeEvent(user, events[index])));
  return rows.filter(row => !row.snapshot.event || seen.has(row.snapshot.event.eventId));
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
    const read = lookups(ctx);
    const mine = post.authorId === user._id;
    return {
      id: post._id, status: post.status, revision: post.revision, mine, maySelfApprove: maySelfApprovePost(user, post), title: await titleFor(ctx, user, post),
      authorName: shownName(await ctx.db.get(post.authorId)), authorTeamLabel: post.authorTeamLabel ?? null, submittedAt: kept.at,
      type: snapshot.type, platforms: snapshot.platforms, plannedAt: snapshot.plannedAt, instagramText: snapshot.instagramText, facebookText: snapshot.facebookText,
      event: snapshot.event, tags: snapshot.tags,
      items: await Promise.all(snapshot.items.map(item => viewItem(ctx, read, item, role))),
      flags: await flagsOf(ctx, read, post, kept, role, args.now, { left: Infinity }),
      decisions: await Promise.all((await historyFor(ctx, user, post)).map(async row => ({
        // Why a Coach approved their own post is for Admins and for them.
        decision: row.decision, note: row.note ?? null, selfApprovalReason: role === "admin" || mine ? row.selfApprovalReason ?? null : null, at: row.at, byName: shownName(await ctx.db.get(row.by)),
      }))),
    };
  },
});

// ---------- Deciding ----------

async function countDecisions(ctx: MutationCtx, user: Doc<"appUsers">, posts: number) {
  if (!(await limiter.limit(ctx, "mediaDecisions", { key: user._id, count: posts })).ok) throw new ConvexError("You’ve reached your hourly limit for review decisions. Try again in an hour.");
}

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
/** The audit's words. An audit row holds ids and the revision, never a note, a title or a name. */
const AUDITED: Record<Decision, string> = { approved: "approved", changes: "changesRequested", rejected: "rejected" };

/** Sets the status, adds the row that says who decided, audits it and tells the author. */
async function record(ctx: MutationCtx, user: Doc<"appUsers">, { post, kept }: { post: Doc<"posts">; kept: Kept }, decision: Decision, words: { note?: string; selfApprovalReason?: string }) {
  const at = Date.now();
  await ctx.db.patch(post._id, { status: RESULT[decision], updatedAt: at, ...(decision === "approved" ? { reviewedRevision: post.revision, approvedBy: user._id } : {}) });
  const reviewId = await ctx.db.insert("postReviews", { postId: post._id, revision: post.revision, decision, snapshot: kept.snapshot, by: user._id, at, ...words });
  await ctx.db.insert("postDecisions", { postId: post._id, decision, reviewId, at });
  // One row a decision. A Coach's approval of their own post keeps its reason there.
  const own = words.selfApprovalReason !== undefined;
  await audit(ctx, user, "posts", post._id, own ? "selfApproved" : AUDITED[decision], null, { revision: post.revision, reviewId }, words.selfApprovalReason);
  await dropSentNotices(ctx, post._id);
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
    await countDecisions(ctx, user, args.posts.length);
    const read = lookups(ctx);
    const results: Array<Infer<typeof approveResult>> = [];
    for (const { postId, expectedRevision } of args.posts) {
      const found = await waiting(ctx, user, postId, expectedRevision);
      if (!found.ok) { results.push({ postId, ok: false, reason: found.reason }); continue; }
      const own = found.post.authorId === user._id;
      if (own && !(maySelfApprovePost(user, found.post) && args.posts.length === 1)) { results.push({ postId, ok: false, reason: "own_post" }); continue; }
      if (own && reason === undefined) { results.push({ postId, ok: false, reason: "reason_required" }); continue; }
      let ready = true;
      for (const item of found.kept.snapshot.items) ready &&= await usable(read, item);
      if (!ready) { results.push({ postId, ok: false, reason: "media_unusable" }); continue; }
      results.push({ postId, ok: true, reviewId: await record(ctx, user, found, "approved", own ? { selfApprovalReason: reason } : {}) });
    }
    return results;
  },
});

/** Request changes and Reject: one post, never one's own. */
async function sendBack(ctx: MutationCtx, user: Doc<"appUsers">, args: { postId: Id<"posts">; expectedRevision: number }, decision: "changes" | "rejected", note: string | undefined) {
  const found = await waiting(ctx, user, args.postId, args.expectedRevision);
  if (!found.ok) throw new ConvexError(refusalMessages[found.reason]);
  if (found.post.authorId === user._id) throw new ConvexError("You can’t review your own post. Ask another Reviewer to do it.");
  await countDecisions(ctx, user, 1);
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
 * Takes back the caller's own decisions for 10 seconds, while nothing else has happened to the post. The post waits for review again and the other
 * Reviewers are told again. The decision row stays, with an `undone` row after it; it no longer stands (`postDecisions`).
 */
export const undo = mutation({
  args: { reviewIds: v.array(v.id("postReviews")) },
  returns: v.array(undoResult),
  handler: async (ctx, args): Promise<Array<Infer<typeof undoResult>>> => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    requireBatch(args.reviewIds, "undo");
    const now = Date.now();
    const results: Array<Infer<typeof undoResult>> = [];
    const restored: Id<"posts">[] = [];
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
      const stood = await ctx.db.query("postDecisions").withIndex("by_reviewId", q => q.eq("reviewId", row._id)).unique();
      if (stood) await ctx.db.delete(stood._id);
      await ctx.db.insert("postReviews", { postId: post._id, revision: row.revision, decision: "undone", snapshot: row.snapshot, by: user._id, at: now });
      await audit(ctx, user, "posts", post._id, "decisionUndone", null, { revision: row.revision, reviewId });
      await retractDecision(ctx, post, decision, row._id);
      restored.push(post._id);
      results.push({ reviewId, ok: true, postId: post._id });
    }
    await notifyReviewers(ctx, restored, user._id);
    return results;
  },
});
