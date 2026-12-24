import type { Id } from "../../../../convex/_generated/dataModel";
import { editingFor, wordsOf, type ServerPost } from "../compose/post";
import type { Details, Into } from "./fill";

/** The post the graphic goes back to, and what it already says about the event, the sponsor and the day. */
export type ForPost = Into & Details & { postId: Id<"posts">; /** What a Story shows now, which the graphic takes the place of. */ holds: "image" | "video" | null };

/** The post is used only by its author, and only while it can be edited. Any other means a new post. What it names and can't be chosen anymore is left behind. */
export function forPost(post: ServerPost | null): ForPost | null {
  if (!post?.mine || editingFor(post.status) === "closed") return null;
  const { event, sponsor, date } = wordsOf(post);
  const first = post.items.at(0);
  return {
    postId: post.id, type: post.type, files: post.items.length, holds: first ? first.asset?.kind ?? "image" : null,
    event: post.event?.available ? event : null, sponsor: post.sponsor?.available ? sponsor : null, date, plannedAt: post.plannedAt,
  };
}
