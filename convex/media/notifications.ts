import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { mediaRolesForList, requireMediaRole, shownName } from "../lib/mediaAccess";
import { mediaNoticeKindValidator, type MediaNoticeKind, type MediaRole, type PostPlatform } from "../lib/mediaValidators";
import { maySeePostEvents, titleFor } from "./events";

// The Venom Media bell (IMPLEMENTATION.md 3.5, 4, 5.3). In the app only: no push or email, and nothing of Venom Status's own notifications.
// A row says who, what kind and which post. Its title and names are read when it is shown, by the rules of that moment, and a notice about a post
// the reader may no longer get is left out. A "sent" notice lasts only while the post waits for review: a decision deletes it and Undo writes it again.
// An "account" notice (M8) is about no post: it tells Admins that a Meta account stopped working, and only someone who is an Admin now is shown it.

type Preference = "review" | "decisions" | "failed";
/** Which choice turns a kind off. "published", "account" and "returned" have none. */
const PREFERENCE: Record<MediaNoticeKind, Preference | null> = { sent: "review", approved: "decisions", changes: "decisions", rejected: "decisions", published: null, partial: "failed", failed: "failed", account: null, returned: null, held: "failed", retry_asked: "failed" };
const PLATFORM_NAMES: Record<PostPlatform, string> = { facebook: "Facebook", instagram: "Instagram" };
const ALL_ON = { review: true, decisions: true, failed: true };
/** Far above a team's Reviewers, grants of past seasons included (those resolve to no role). */
const MAX_GRANTS = 200;
const MAX_COACHES = 50;
const MAX_SENT = 2 * MAX_GRANTS + MAX_COACHES;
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

/** Everyone whose Media role is now Reviewer or higher, or with `adminsOnly` Admin. */
async function reviewersNow(ctx: QueryCtx, adminsOnly = false): Promise<Doc<"appUsers">[]> {
  const [reviewers, admins, coaches] = await Promise.all([
    ctx.db.query("mediaAccess").withIndex("by_role", q => q.eq("role", "reviewer")).take(MAX_GRANTS),
    ctx.db.query("mediaAccess").withIndex("by_role", q => q.eq("role", "admin")).take(MAX_GRANTS),
    ctx.db.query("appUsers").withIndex("by_role", q => q.eq("role", "coach")).take(MAX_COACHES),
  ]);
  const ids = [...new Set([...reviewers.map(row => row.userId), ...admins.map(row => row.userId), ...coaches.map(row => row._id)])];
  const roles = await mediaRolesForList(ctx, ids);
  const users = await Promise.all(ids.filter((_id, index) => (roles[index] === "reviewer" && !adminsOnly) || roles[index] === "admin").map(id => ctx.db.get(id)));
  return users.filter(user => user !== null);
}

/** A post's "sent" notices: at most one a person. */
const sentOf = (ctx: QueryCtx, postId: Id<"posts">) =>
  ctx.db.query("mediaNotifications").withIndex("by_postId_and_kind", q => q.eq("postId", postId).eq("kind", "sent")).take(MAX_SENT);

/**
 * Posts now wait for review, sent or taken back by Undo: tells everyone whose Media role is Reviewer or higher, except each post's author, `except`
 * and people who may not see its event. One notice per person and post: sending it again makes that one new and unread.
 * The Reviewers are read once for all the posts, so that undoing 20 at once stays inside Convex's limit of reads.
 */
export async function notifyReviewers(ctx: MutationCtx, postIds: Id<"posts">[], except?: Id<"appUsers">): Promise<void> {
  if (postIds.length === 0) return;
  const reviewers: Doc<"appUsers">[] = [];
  for (const user of await reviewersNow(ctx)) if (user._id !== except && (await wants(ctx, user._id, "sent"))) reviewers.push(user);
  const createdAt = Date.now();
  for (const postId of postIds) {
    const post = await ctx.db.get(postId);
    if (!post) continue;
    const old = new Map((await sentOf(ctx, postId)).map(row => [row.userId, row._id]));
    for (const user of reviewers) {
      if (user._id === post.authorId || !(await maySeePostEvents(ctx, user, post))) continue;
      const row = old.get(user._id);
      if (row) await ctx.db.patch(row, { revision: post.revision, createdAt, readAt: undefined });
      else await ctx.db.insert("mediaNotifications", { userId: user._id, kind: "sent", postId, revision: post.revision, createdAt });
    }
  }
}

/** The post was decided. Hidden rows would fill the bell, and one could come back after its owner turned the choice off; Undo writes them anew. */
export async function dropSentNotices(ctx: MutationCtx, postId: Id<"posts">): Promise<void> {
  for (const row of await sentOf(ctx, postId)) await ctx.db.delete(row._id);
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
 * Publishing finished. M9 calls this from the mutation that sets the final status, after setting it, with a `runKey` that names that publish run: the
 * same for a repeated call of one run, new for every later attempt, so that a second failure is told too. Once per person, post and key.
 * The author, the approver and the scheduler are told; for a post that failed, wholly or partly, also every Reviewer and Admin (IMPLEMENTATION.md
 * 5.3). Another person's post is told only to someone who is still a Reviewer and may see its event. Does nothing for any other status.
 */
export async function notifyFinished(ctx: MutationCtx, postId: Id<"posts">, runKey: string): Promise<void> {
  const post = await ctx.db.get(postId);
  const kind = post?.status;
  if (!post || (kind !== "published" && kind !== "partial" && kind !== "failed")) return;
  const reviewers = kind === "published" ? [] : (await reviewersNow(ctx)).map(user => user._id);
  const ids = [...new Set([post.authorId, post.approvedBy, post.scheduledBy, ...reviewers])].filter(id => id !== undefined);
  const roles = await mediaRolesForList(ctx, ids);
  for (const [index, userId] of ids.entries()) {
    const user = await ctx.db.get(userId);
    if (!user || roles[index] === "none" || (userId !== post.authorId && (roles[index] === "editor" || !(await maySeePostEvents(ctx, user, post))))) continue;
    const told = await ctx.db.query("mediaNotifications").withIndex("by_postId_and_userId_and_runKey", q => q.eq("postId", postId).eq("userId", userId).eq("runKey", runKey)).first();
    if (told || !(await wants(ctx, userId, kind))) continue;
    await ctx.db.insert("mediaNotifications", { userId, kind, postId, revision: post.revision, runKey, createdAt: Date.now() });
  }
}

/**
 * An account stopped working (M8, media/metaAccounts.ts, which calls this once, when it turns). Every Admin is told, in the bell only, with no off
 * switch.
 */
export async function notifyAccountInvalid(ctx: MutationCtx, platform: PostPlatform): Promise<void> {
  const createdAt = Date.now();
  for (const user of await reviewersNow(ctx, true)) await ctx.db.insert("mediaNotifications", { userId: user._id, kind: "account", platform, createdAt });
}

// ---------- Reading ----------

/** What a notice is about, if this reader still gets it: its post, or null for an account notice. `undefined` means the notice is left out. */
async function shownAbout(ctx: QueryCtx, user: Doc<"appUsers">, role: MediaRole, notice: Doc<"mediaNotifications">): Promise<Doc<"posts"> | null | undefined> {
  if (notice.kind === "account") return role === "admin" ? null : undefined;
  const post = notice.postId ? await ctx.db.get(notice.postId) : null;
  if (!post) return undefined;
  const mine = post.authorId === user._id;
  if (!mine && (role === "editor" || !(await maySeePostEvents(ctx, user, post)))) return undefined;
  return notice.kind === "sent" && (mine || role === "editor" || post.status !== "pending") ? undefined : post;
}

const noticeView = v.object({
  id: v.id("mediaNotifications"), kind: mediaNoticeKindValidator, createdAt: v.number(), read: v.boolean(),
  /** Null for an account notice, whose `title` is the platform's name. */
  postId: v.union(v.id("posts"), v.null()), title: v.string(), mine: v.boolean(),
  /** Who sent it for review or asked for another try, or who decided. Null for publishing. */
  actorName: v.union(v.string(), v.null()),
});

async function viewNotice(ctx: QueryCtx, user: Doc<"appUsers">, role: MediaRole, notice: Doc<"mediaNotifications">): Promise<Infer<typeof noticeView> | null> {
  const post = await shownAbout(ctx, user, role, notice);
  if (post === undefined) return null;
  const common = { id: notice._id, kind: notice.kind, createdAt: notice.createdAt, read: notice.readAt !== undefined };
  if (post === null) return { ...common, postId: null, title: notice.platform ? PLATFORM_NAMES[notice.platform] : "", mine: false, actorName: null };
  const actorId = notice.kind === "sent" || notice.kind === "retry_asked" ? post.authorId : notice.reviewId ? (await ctx.db.get(notice.reviewId))?.by : undefined;
  return {
    ...common, postId: post._id, title: await titleFor(ctx, user, post),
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
    const shown = (await Promise.all(rows.map(row => shownAbout(ctx, user, role, row)))).filter(about => about !== undefined).length;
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
