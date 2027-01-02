import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { requireMediaRole } from "../lib/mediaAccess";
import { mediaFlagsValidator, postHeldReasonValidator, postPlatformValidator, postStatusValidator, postTargetStatusValidator, postTypeValidator, publishErrorCodeValidator } from "../lib/mediaValidators";
import { maySeePostEvents } from "./events";
import { contentValidator, pictureView } from "./posts";
import { maySelfApprovePost } from "./review";

// When an approved post goes out, and what happened to it (M9). NOT BUILT YET: each function has its final arguments, result and access checks, and then
// refuses. None reads further, changes anything or schedules anything, and no screen may offer one before it is built.
// A post about an event the caller may not see is "not found" to them, also when they wrote it.

const notFoundMessage = "We can’t find that post. Go back and open it again.";
/** In place of every handler's work until that is written. */
function notBuiltYet(): never {
  throw new ConvexError("Venom Media can’t publish posts yet. For now, post it in Instagram or Facebook yourself, or ask a Coach.");
}

/** A post this Reviewer may act on. */
async function reviewersPost(ctx: QueryCtx, postId: Id<"posts">): Promise<{ user: Doc<"appUsers">; post: Doc<"posts"> }> {
  const { user } = await requireMediaRole(ctx, "reviewer");
  const post = await ctx.db.get(postId);
  if (!post || !(await maySeePostEvents(ctx, user, post))) throw new ConvexError(notFoundMessage);
  return { user, post };
}

// ---------- Choosing the time ----------

const scheduled = v.object({ scheduledAt: v.number() });

/** Gives an approved post a time, or another one. `expectedScheduledAt` is the time the screen showed, null for none. */
export const set = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), expectedScheduledAt: v.union(v.number(), v.null()), at: v.number() },
  returns: scheduled,
  handler: async (ctx, args): Promise<Infer<typeof scheduled>> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

/** Takes the time away. The post stays approved. */
export const clear = mutation({
  args: { postId: v.id("posts"), expectedScheduledAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

/** As `set`, for the later of now and 10 seconds after the approval. */
export const publishNow = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number() },
  returns: scheduled,
  handler: async (ctx, args): Promise<Infer<typeof scheduled>> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

const sentAndScheduled = v.object({ revision: v.number(), scheduledAt: v.number() });

/** A Coach or Mentor with Reviewer or Admin access sends, approves and schedules their own post at once. `content` null means as it is saved. */
export const sendOwn = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number(), content: v.union(contentValidator, v.null()), when: v.union(v.object({ at: v.number() }), v.literal("now")) },
  returns: sentAndScheduled,
  handler: async (ctx, args): Promise<Infer<typeof sentAndScheduled>> => {
    const { user, post } = await reviewersPost(ctx, args.postId);
    if (post.authorId !== user._id) throw new ConvexError(notFoundMessage);
    if (!maySelfApprovePost(user, post)) throw new ConvexError("Another Reviewer has to approve your post. Send it for review instead.");
    return notBuiltYet();
  },
});

/** An approved or scheduled post waits for review again. */
export const takeBack = mutation({
  args: { postId: v.id("posts"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

// ---------- After a run that did not finish ----------

const retried = v.object({ platforms: v.array(postPlatformValidator) });

/** Tries the platforms that have no post again, and says which. */
export const retry = mutation({
  args: { postId: v.id("posts") },
  returns: retried,
  handler: async (ctx, args): Promise<Infer<typeof retried>> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

/** The author of a post that failed, wholly or partly, asks the Reviewers to try again. */
export const requestRetry = mutation({
  args: { postId: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { user } = await requireMediaRole(ctx, "editor");
    const post = await ctx.db.get(args.postId);
    if (!post || post.authorId !== user._id || !(await maySeePostEvents(ctx, user, post))) throw new ConvexError(notFoundMessage);
    return notBuiltYet();
  },
});

/** A Reviewer looked whether an `unconfirmed` post is out, and says so. */
export const settle = mutation({
  args: { postId: v.id("posts"), platform: postPlatformValidator, posted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await reviewersPost(ctx, args.postId);
    return notBuiltYet();
  },
});

// ---------- Reading ----------

const heldView = v.union(v.object({ reason: postHeldReasonValidator, at: v.number() }), v.null());
const postBasics = { id: v.id("posts"), revision: v.number(), title: v.string(), type: postTypeValidator, platforms: v.array(postPlatformValidator), mine: v.boolean(), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()), picture: v.union(pictureView, v.null()) };
const readyPage = paginationResultValidator(v.object({ ...postBasics, plannedAt: v.union(v.number(), v.null()), held: heldView }));

/** Approved posts that have no time, with why one lost it. */
export const ready = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: readyPage,
  handler: async (ctx): Promise<Infer<typeof readyPage>> => {
    await requireMediaRole(ctx, "reviewer");
    return notBuiltYet();
  },
});

/** `more` is true when some are left out. */
const attentionView = v.object({ posts: v.array(v.object({ ...postBasics, status: v.union(v.literal("failed"), v.literal("partial")), updatedAt: v.number(), retryAskedAt: v.union(v.number(), v.null()) })), more: v.boolean() });

/** Posts that failed, wholly or partly. An Editor gets only their own. */
export const attention = query({
  args: {},
  returns: attentionView,
  handler: async (ctx): Promise<Infer<typeof attentionView>> => {
    await requireMediaRole(ctx, "editor");
    return notBuiltYet();
  },
});

const detailView = v.object({
  status: postStatusValidator, scheduledAt: v.union(v.number(), v.null()), held: heldView, retryAskedAt: v.union(v.number(), v.null()),
  /** Empty before the first run. `reason` is a mapped code, never Meta's words; `link` is the public link to the post. */
  platforms: v.array(v.object({ platform: postPlatformValidator, status: postTargetStatusValidator, reason: v.union(publishErrorCodeValidator, v.null()), link: v.union(v.string(), v.null()), publishedAt: v.union(v.number(), v.null()) })),
});

/** How a post is doing, for its author and for Reviewers. Null for everyone else, as for a post that does not exist. */
export const detail = query({
  args: { postId: v.id("posts") },
  returns: v.union(detailView, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof detailView> | null> => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const post = await ctx.db.get(args.postId);
    if (!post || (post.authorId !== user._id && role === "editor") || !(await maySeePostEvents(ctx, user, post))) return null;
    return notBuiltYet();
  },
});

const optionsView = v.object({ mayPostOwn: v.boolean(), publishing: v.union(v.literal("on"), v.literal("paused"), v.literal("not_set_up")), flags: mediaFlagsValidator });

/** What New post may offer this person. Only what to show: every function above checks for itself. */
export const options = query({
  args: {},
  returns: optionsView,
  handler: async (ctx): Promise<Infer<typeof optionsView>> => {
    await requireMediaRole(ctx, "editor");
    return notBuiltYet();
  },
});
