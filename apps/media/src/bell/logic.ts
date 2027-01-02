import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import { bell as copy } from "../copy";

// The rules of the bell that need no screen. The server sends who, what kind and which post; the words are made here.

export type Notice = FunctionReturnType<typeof api.media.notifications.mine>["page"][number];

export function noticeWords({ kind, title, actorName }: Pick<Notice, "kind" | "title" | "actorName">): string {
  const who = actorName ?? copy.someone;
  switch (kind) {
    case "sent": return copy.sent(who, title);
    case "approved": return copy.approved(who, title);
    case "changes": return copy.changes(who, title);
    case "rejected": return copy.rejected(who, title);
    case "published": return copy.published(title);
    case "partial": return copy.partial(title);
    case "failed": return copy.failed(title);
    case "account": return copy.account(title);
    case "returned": return copy.returned(title);
    case "held": return copy.held(title);
    case "retry_asked": return copy.retryAsked(who, title);
    default: { const unreachable: never = kind; throw new Error(`Unknown notice: ${String(unreachable)}`); }
  }
}

/**
 * The screen a notice opens. A Reviewer's notice, and any about another person's post, opens Review post. The author's opens the post where they can
 * still act on it (approved, sent back, in review again or held), else My posts. A notice about an account opens Settings, where the accounts are.
 */
export function noticePath({ kind, mine, postId }: Pick<Notice, "kind" | "mine" | "postId">): string {
  if (kind === "account") return "/settings";
  if (kind === "sent" || kind === "retry_asked" || !mine) return `/review/${postId}`;
  switch (kind) {
    case "approved": case "changes": case "rejected": case "returned": case "held": return `/compose?post=${postId}`;
    case "published": case "partial": case "failed": return "/mine";
    default: { const unreachable: never = kind; throw new Error(`Unknown notice: ${String(unreachable)}`); }
  }
}

/** What the badge on the bell says, or null for none. `more` means the server may hold more unread than it counted. */
export function badgeText({ count, more }: { count: number; more: boolean }): string | null {
  if (count <= 0) return null;
  if (count > 99) return "99+";
  return more ? `${count}+` : String(count);
}

export type ListStatus = "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

/** What the open bell shows. A page can be short or empty while more remain: an empty one is followed by the next, never by "No notifications". */
export function listState(shown: number, status: ListStatus): "loading" | "fetch" | "empty" | "list" {
  if (status === "LoadingFirstPage") return "loading";
  if (shown > 0) return "list";
  switch (status) {
    case "CanLoadMore": return "fetch";
    case "LoadingMore": return "loading";
    case "Exhausted": return "empty";
    default: { const unreachable: never = status; throw new Error(`Unknown state: ${String(unreachable)}`); }
  }
}
