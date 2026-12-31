import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { mentorEventValidator } from "../lib/eventProjection";
import { requireMediaRole, shownName } from "../lib/mediaAccess";
import { postPlatformValidator, postStatusValidator, postTypeValidator } from "../lib/mediaValidators";
import { eventsBetween, maySeePostEvents, titleFor } from "./events";
import { drivePreview, pictureView, savedPicture } from "./posts";

// The calendar (IMPLEMENTATION.md 3.5, A-L8). A post sits at its scheduled time, else at the planned one; a post with neither is not on it. Everyone
// sees their own posts, except canceled ones. Of other people's they see only posts that are in review or further, and an Editor sees of those only
// the few things in `limitedEntry`: nothing that opens the post, and nothing about why one failed.

const DAY_MS = 86_400_000;
const MAX_RANGE_MS = 62 * DAY_MS;
/**
 * The earliest posts one call returns. A post row can hold 60,000 bytes of text, and a Student's checks read its kept copy and event as well: at 200
 * posts that passes the 16 MiB Convex lets a request read. No more rows are read than this and one for each of the 18 streams below.
 */
const MAX_POSTS = 100;
/** Posts in these states are their author's only; in the others, everyone's. A canceled post is not on the calendar. */
const OWN_ONLY = ["draft", "changes"] as const;
const SHARED = ["pending", "approved", "scheduled", "publishing", "published", "partial", "failed"] as const;

const basics = { title: v.string(), type: postTypeValidator, platforms: v.array(postPlatformValidator), status: postStatusValidator, time: v.number() };
const fullEntry = v.object({ view: v.literal("full"), ...basics, id: v.id("posts"), mine: v.boolean(), authorName: v.string(), authorTeamLabel: v.union(v.string(), v.null()), picture: v.union(pictureView, v.null()) });
const limitedEntry = v.object({ view: v.literal("limited"), ...basics });
const entry = v.union(fullEntry, limitedEntry);

const timeOf = (post: Doc<"posts">) => post.scheduledAt ?? post.plannedAt ?? 0;

/**
 * The caller's own posts and everyone's shared ones in [from, to), the earliest first. Each status is two index ranges in time order, scheduled posts
 * and posts with only a planned time; no post is in two of them. They are merged a row at a time. `full` is true when some are left out.
 */
async function postsBetween(ctx: QueryCtx, user: Doc<"appUsers">, from: number, to: number) {
  const streams = [
    ...OWN_ONLY.flatMap(status => [
      ctx.db.query("posts").withIndex("by_authorId_and_status_and_scheduledAt_and_plannedAt", q => q.eq("authorId", user._id).eq("status", status).gte("scheduledAt", from).lt("scheduledAt", to)),
      ctx.db.query("posts").withIndex("by_authorId_and_status_and_scheduledAt_and_plannedAt", q => q.eq("authorId", user._id).eq("status", status).eq("scheduledAt", undefined).gte("plannedAt", from).lt("plannedAt", to)),
    ]),
    ...SHARED.flatMap(status => [
      ctx.db.query("posts").withIndex("by_status_and_scheduledAt_and_plannedAt", q => q.eq("status", status).gte("scheduledAt", from).lt("scheduledAt", to)),
      ctx.db.query("posts").withIndex("by_status_and_scheduledAt_and_plannedAt", q => q.eq("status", status).eq("scheduledAt", undefined).gte("plannedAt", from).lt("plannedAt", to)),
    ]),
  ];
  // The next row of every stream that has one.
  const heads: Array<{ post: Doc<"posts">; rest: AsyncIterator<Doc<"posts">> }> = [];
  const pull = async (rest: AsyncIterator<Doc<"posts">>) => {
    const next = await rest.next();
    if (!next.done) heads.push({ post: next.value, rest });
  };
  await Promise.all(streams.map(stream => pull(stream[Symbol.asyncIterator]())));
  const posts: Doc<"posts">[] = [];
  while (posts.length < MAX_POSTS && heads.length > 0) {
    heads.sort((a, b) => timeOf(a.post) - timeOf(b.post) || a.post._creationTime - b.post._creationTime);
    const { post, rest } = heads.shift()!;
    posts.push(post);
    await pull(rest);
  }
  return { posts, full: heads.length > 0 };
}

export const range = query({
  args: { from: v.number(), to: v.number() },
  returns: v.object({ posts: v.array(entry), events: v.array(mentorEventValidator.extend({ allDay: v.boolean() })), truncated: v.boolean() }),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const { from, to } = args;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > MAX_RANGE_MS) throw new ConvexError("The calendar could not load. Reload the page and try again.");
    const { posts, full } = await postsBetween(ctx, user, from, to);
    const entries = await Promise.all(posts.map(async (post): Promise<Infer<typeof entry> | null> => {
      const mine = post.authorId === user._id;
      if (!mine && !(await maySeePostEvents(ctx, user, post))) return null;
      const shown = { title: await titleFor(ctx, user, post), type: post.type, platforms: post.platforms, status: post.status, time: timeOf(post) };
      if (!mine && role === "editor") return { view: "limited", ...shown };
      const first = post.items.at(0);
      return {
        view: "full", ...shown, id: post._id, mine, authorName: shownName(await ctx.db.get(post.authorId)), authorTeamLabel: post.authorTeamLabel ?? null,
        picture: first ? await drivePreview(ctx, await ctx.db.get(first.assetId)) ?? await savedPicture(ctx, first) : null,
      };
    }));
    const events = await eventsBetween(ctx, user, from, to);
    return { posts: entries.filter(item => item !== null), events: events.events, truncated: full || events.full };
  },
});
