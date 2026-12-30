import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { mediaRolesForList, requireMediaRole, shownName } from "../lib/mediaAccess";
import { mediaNoticeKindValidator, type MediaNoticeKind, type MediaRole } from "../lib/mediaValidators";
import { maySeePostEvents, titleFor } from "./events";

// The Venom Media bell (IMPLEMENTATION.md 3.5, 4, 5.3). In the app only: no push or email, and nothing of Venom Status's own notifications.
// A row says who, what kind and which post. Its title and names are read when it is shown, by the rules of that moment, and a notice about a post
// the reader may no longer get is left out. A "sent" notice shows only while the post waits for review, so a decision hides it and Undo brings it back.

type Preference = "review" | "decisions" | "failed";
/** Which choice turns a kind off. "published" has none. */
const PREFERENCE: Record<MediaNoticeKind, Preference | null> = { sent: "review", approved: "decisions", changes: "decisions", rejected: "decisions", published: null, partial: "failed", failed: "failed" };
const ALL_ON = { review: true, decisions: true, failed: true };
/** Far above a team's Reviewers, grants of past seasons included (those resolve to no role). */
const MAX_GRANTS = 200;
const MAX_COACHES = 50;
const MAX_PAGE = 50;
const MAX_COUNT = 100;
const MAX_MARK = 100;
const MAX_MARK_ALL = 500;
const loadMessage = "Notifications could not load. Reload the page and try again.";

// ---------- Writing, from the post and review mutations ----------

const prefsOf = (ctx: QueryCtx, userId: Id<"appUsers">) => ctx.db.query("mediaNotificationPrefs").withIndex("by_userId", q => q.eq("userId", userId)).unique();
const wants = async (ctx: QueryCtx, userId: Id<"appUsers">, kind: MediaNoticeKind) => {
  const choice = PREFERENCE[kind];
  return choice === null || (await prefsOf(ctx, userId))?.[choice] !== false;
};
const noticeOf = (ctx: QueryCtx, postId: Id<"posts">, userId: Id<"appUsers">, kind: MediaNoticeKind) =>
  ctx.db.query("mediaNotifications").withIndex("by_postId_and_userId_and_kind", q => q.eq("postId", postId).eq("userId", userId).eq("kind", kind)).order("desc").first();

/**
 * A post was sent for review: tells everyone whose Media role is now Reviewer or higher, except the author and people who may not see its event.
 * One notice per person and post: sending it again makes that one new and unread.
 */
export async function notifyReviewers(ctx: MutationCtx, postId: Id<"posts">): Promise<void> {
  const post = await ctx.db.get(postId);
  if (!post) return;
  const [reviewers, admins, coaches] = await Promise.all([
    ctx.db.query("mediaAccess").withIndex("by_role", q => q.eq("role", "reviewer")).take(MAX_GRANTS),
    ctx.db.query("mediaAccess").withIndex("by_role", q => q.eq("role", "admin")).take(MAX_GRANTS),
    ctx.db.query("appUsers").withIndex("by_role", q => q.eq("role", "coach")).take(MAX_COACHES),
  ]);
  const ids = [...new Set([...reviewers.map(row => row.userId), ...admins.map(row => row.userId), ...coaches.map(row => row._id)])].filter(id => id !== post.authorId);
  const roles = await mediaRolesForList(ctx, ids);
  const createdAt = Date.now();
  for (const [index, userId] of ids.entries()) {
    if (roles[index] !== "reviewer" && roles[index] !== "admin") continue;
    const user = await ctx.db.get(userId);
    if (!user || !(await maySeePostEvents(ctx, user, post)) || !(await wants(ctx, userId, "sent"))) continue;
    const old = await noticeOf(ctx, postId, userId, "sent");
    if (old) await ctx.db.patch(old._id, { revision: post.revision, createdAt, readAt: undefined });
    else await ctx.db.insert("mediaNotifications", { userId, kind: "sent", postId, revision: post.revision, createdAt });
  }
}

/** Tells the author about a Reviewer's decision. Nobody is told of their own. */
export async function notifyDecision(ctx: MutationCtx, post: Doc<"posts">, kind: "approved" | "changes" | "rejected", review: { id: Id<"postReviews">; by: Id<"appUsers">; at: number }): Promise<void> {
  if (post.authorId === review.by || !(await wants(ctx, post.authorId, kind))) return;
  await ctx.db.insert("mediaNotifications", { userId: post.authorId, kind, postId: post._id, revision: post.revision, reviewId: review.id, createdAt: review.at });
}

/** Takes back the author's notice of a decision that was undone. */
export async function retractDecision(ctx: MutationCtx, post: Doc<"posts">, kind: "approved" | "changes" | "rejected", reviewId: Id<"postReviews">): Promise<void> {
  const notice = await noticeOf(ctx, post._id, post.authorId, kind);
  if (notice && notice.reviewId === reviewId) await ctx.db.delete(notice._id);
}

/**
 * Publishing finished (M9 calls this from the mutation that sets the final status, after setting it). Tells the author, the approver and the
 * scheduler: once each, also when one person is two of them and when the call repeats for the same revision. Does nothing for any other status.
 */
export async function notifyFinished(ctx: MutationCtx, postId: Id<"posts">): Promise<void> {
  const post = await ctx.db.get(postId);
  const kind = post?.status;
  if (!post || (kind !== "published" && kind !== "partial" && kind !== "failed")) return;
  const ids = [...new Set([post.authorId, post.approvedBy, post.scheduledBy])].filter(id => id !== undefined);
  const roles = await mediaRolesForList(ctx, ids);
  for (const [index, userId] of ids.entries()) {
    const user = await ctx.db.get(userId);
    // Someone who is no longer a Reviewer, or may not see the event, is not told about another person's post.
    if (!user || roles[index] === "none" || (userId !== post.authorId && (roles[index] === "editor" || !(await maySeePostEvents(ctx, user, post))))) continue;
    if ((await noticeOf(ctx, postId, userId, kind))?.revision === post.revision || !(await wants(ctx, userId, kind))) continue;
    await ctx.db.insert("mediaNotifications", { userId, kind, postId, revision: post.revision, createdAt: Date.now() });
  }
}

// ---------- Reading ----------

/** The post a notice is about, if this reader still gets the notice. */
async function shownPost(ctx: QueryCtx, user: Doc<"appUsers">, role: MediaRole, notice: Doc<"mediaNotifications">): Promise<Doc<"posts"> | null> {
  const post = await ctx.db.get(notice.postId);
  if (!post) return null;
  const mine = post.authorId === user._id;
  if (!mine && (role === "editor" || !(await maySeePostEvents(ctx, user, post)))) return null;
  return notice.kind === "sent" && (mine || role === "editor" || post.status !== "pending") ? null : post;
}

const noticeView = v.object({
  id: v.id("mediaNotifications"), kind: mediaNoticeKindValidator, postId: v.id("posts"), createdAt: v.number(), read: v.boolean(),
  title: v.string(), mine: v.boolean(),
  /** Who sent it for review, or who decided. Null for publishing. */
  actorName: v.union(v.string(), v.null()),
});

async function viewNotice(ctx: QueryCtx, user: Doc<"appUsers">, role: MediaRole, notice: Doc<"mediaNotifications">): Promise<Infer<typeof noticeView> | null> {
  const post = await shownPost(ctx, user, role, notice);
  if (!post) return null;
  const actorId = notice.kind === "sent" ? post.authorId : notice.reviewId ? (await ctx.db.get(notice.reviewId))?.by : undefined;
  return {
    id: notice._id, kind: notice.kind, postId: post._id, createdAt: notice.createdAt, read: notice.readAt !== undefined, title: await titleFor(ctx, user, post),
    mine: post.authorId === user._id, actorName: actorId ? shownName(await ctx.db.get(actorId)) : null,
  };
}

/** The caller's own notices, newest first. A page can be short when some are left out. */
export const mine = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(noticeView),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const { numItems } = args.paginationOpts;
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_PAGE) throw new ConvexError(loadMessage);
    const result = await ctx.db.query("mediaNotifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", user._id)).order("desc").paginate(args.paginationOpts);
    const page = await Promise.all(result.page.map(notice => viewNotice(ctx, user, role, notice)));
    return { ...result, page: page.filter(notice => notice !== null) };
  },
});

const unreadOf = (ctx: QueryCtx, userId: Id<"appUsers">) =>
  ctx.db.query("mediaNotifications").withIndex("by_userId_and_readAt_and_createdAt", q => q.eq("userId", userId).eq("readAt", undefined)).order("desc");

/** How many unread notices the bell shows, up to 100. `more` is true when there may be more than `count` says. */
export const unreadCount = query({
  args: {},
  returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const rows = await unreadOf(ctx, user._id).take(MAX_COUNT + 1);
    const shown = (await Promise.all(rows.map(row => shownPost(ctx, user, role, row)))).filter(post => post !== null).length;
    return { count: Math.min(shown, MAX_COUNT), more: rows.length > MAX_COUNT };
  },
});

/** Marks the caller's own notices read: the ones named, or with `ids` null all of them. Ids that are not theirs are passed over. */
export const markRead = mutation({
  args: { ids: v.union(v.array(v.id("mediaNotifications")), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    if (args.ids && args.ids.length > MAX_MARK) throw new ConvexError("Too many notifications were chosen at once. Reload the page and try again.");
    const rows = args.ids ? await Promise.all(args.ids.map(id => ctx.db.get(id))) : await unreadOf(ctx, user._id).take(MAX_MARK_ALL);
    const readAt = Date.now();
    for (const row of rows) if (row && row.userId === user._id && row.readAt === undefined) await ctx.db.patch(row._id, { readAt });
    return null;
  },
});

const preferencesView = v.object({ review: v.boolean(), decisions: v.boolean(), failed: v.boolean() });

export const preferences = query({
  args: {},
  returns: preferencesView,
  handler: async ctx => {
    const { user } = await requireMediaRole(ctx, "editor");
    const row = await prefsOf(ctx, user._id);
    return row ? { review: row.review, decisions: row.decisions, failed: row.failed } : ALL_ON;
  },
});

export const setPreference = mutation({
  args: { preference: v.union(v.literal("review"), v.literal("decisions"), v.literal("failed")), on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const row = await prefsOf(ctx, user._id);
    if (row) await ctx.db.patch(row._id, { [args.preference]: args.on });
    else await ctx.db.insert("mediaNotificationPrefs", { userId: user._id, ...ALL_ON, [args.preference]: args.on });
    return null;
  },
});
