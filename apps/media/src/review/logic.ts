import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { canonicalSubteam } from "../../../../src/lib/subteams";
import { review as copy } from "../copy";
import { centralWords } from "../myPosts";

// The rules of the two review screens that do not need the screen: flags, selection, the next post, bulk answers and Undo.

export type QueueRow = FunctionReturnType<typeof api.media.review.queue>["page"][number];
export type ReviewDetail = NonNullable<FunctionReturnType<typeof api.media.review.get>>;
export type Flag = QueueRow["flags"][number];
type ApproveResult = FunctionReturnType<typeof api.media.review.approve>[number];
type UndoResult = FunctionReturnType<typeof api.media.review.undo>[number];

/** One post as the screen showed it, which is what a decision is made on. */
export type Target = { id: Id<"posts">; revision: number; title: string; authorName: string; mine: boolean };

/** How many posts one bulk approve takes, and how long the server takes a decision back (convex/media/review.ts). */
export const MAX_SELECTED = 20;
export const UNDO_MS = 10_000;

/**
 * The server's flags, with the planned time checked again against this screen's clock. Only a post that may still go out is checked, one waiting or
 * approved; a row of the queue is a waiting one.
 */
export function flagsNow(flags: readonly Flag[], plannedAt: number | null, now: number, status: ReviewDetail["status"] = "pending"): Flag[] {
  const mayGoOut = status === "pending" || status === "approved";
  return mayGoOut && plannedAt !== null && plannedAt < now && !flags.includes("planned_passed") ? ["planned_passed", ...flags] : [...flags];
}

/** "Thu, Oct 29, 9:00 am", Central. */
export function whenWords(at: number, now: number): string {
  const { date, time } = centralWords(at, now);
  return `${date}, ${time}`;
}

export const platformWords = (platforms: QueueRow["platforms"]) => platforms.map(platform => copy.platforms[platform]).join(" · ");

/** Who, subteam, platforms and planned time, under a post's title. */
export function metaWords(row: Pick<QueueRow, "mine" | "authorName" | "authorTeamLabel" | "platforms" | "plannedAt">, now: number): string {
  return [row.mine ? copy.you : row.authorName, row.authorTeamLabel ? canonicalSubteam(row.authorTeamLabel) : "", platformWords(row.platforms), row.plannedAt === null ? copy.noDate : whenWords(row.plannedAt, now)].filter(Boolean).join(" · ");
}

// ---------- Selection ----------

/** Each picked post with the revision it had when it was picked. */
export type Selection = ReadonlyMap<Id<"posts">, number>;
type Pickable = Pick<QueueRow, "id" | "revision" | "mine" | "maySelfApprove" | "flags" | "plannedAt">;

/** Anyone else’s post, and one’s own when the server says so. Nobody asks for changes on or rejects their own. */
export const canApprove = (row: Pick<QueueRow, "mine" | "maySelfApprove">) => !row.mine || row.maySelfApprove;

/** The picked posts that are still in the list and still as they were when picked. A post sent again has to be picked again. */
export function chosen<Row extends Pickable>(selection: Selection, rows: readonly Row[]): Row[] {
  return rows.filter(row => canApprove(row) && selection.get(row.id) === row.revision);
}

/** Picks or drops one post. A post the reader may not approve is never picked, and no more than 20 are. */
export function toggled(selection: Selection, rows: readonly Pickable[], row: Pickable): Selection {
  const next = new Map(chosen(selection, rows).map(item => [item.id, item.revision]));
  if (next.has(row.id)) next.delete(row.id);
  else if (canApprove(row) && next.size < MAX_SELECTED) next.set(row.id, row.revision);
  return next;
}

export type LeftOut = { flagged: number; own: number; over: number };

/**
 * What "Select all" picks: what is already picked, a flagged post ticked by hand included, then every post that may be picked without a second look,
 * longest waiting first: not flagged, one the reader may approve, 20 at most in all.
 */
export function allPicked(rows: readonly Pickable[], now: number, ticked: Selection = new Map()): { selection: Selection; leftOut: LeftOut } {
  const leftOut = { flagged: 0, own: 0, over: 0 };
  const selection = new Map<Id<"posts">, number>(chosen(ticked, rows).map(row => [row.id, row.revision]));
  for (const row of rows) {
    if (selection.has(row.id)) continue;
    if (!canApprove(row)) leftOut.own += 1;
    else if (flagsNow(row.flags, row.plannedAt, now).length > 0) leftOut.flagged += 1;
    else if (selection.size >= MAX_SELECTED) leftOut.over += 1;
    else selection.set(row.id, row.revision);
  }
  return { selection, leftOut };
}

export const anyLeftOut = ({ flagged, own, over }: LeftOut) => flagged + own + over > 0;

// ---------- Which post comes next ----------

/** J and K: one step along the list, stopping at the ends. With nothing open yet, or an open post that left the list, the first one. */
export function stepped<Id extends string>(ids: readonly Id[], current: Id | null, by: 1 | -1): Id | null {
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids.at(0) ?? null;
  return ids[Math.min(Math.max(at + by, 0), ids.length - 1)];
}

/** The post to open once these are decided: the next one below the open post, else the nearest above, else none. */
export function afterDecision<Id extends string>(ids: readonly Id[], current: Id | null, decided: readonly Id[]): Id | null {
  if (current !== null && !decided.includes(current)) return current;
  const at = current === null ? -1 : ids.indexOf(current);
  const left = (id: Id) => !decided.includes(id) && id !== current;
  return ids.slice(at + 1).find(left) ?? ids.slice(0, Math.max(at, 0)).reverse().find(left) ?? null;
}

/** From Review post: the next post this person can decide on, looking further down the queue first. */
export function nextToReview(rows: ReadonlyArray<Pick<QueueRow, "id" | "mine" | "maySelfApprove">>, current: Id<"posts">): Id<"posts"> | null {
  const at = rows.findIndex(row => row.id === current);
  const open = (row: Pick<QueueRow, "id" | "mine" | "maySelfApprove">) => canApprove(row) && row.id !== current;
  return (rows.slice(at + 1).find(open) ?? rows.find(open))?.id ?? null;
}

// ---------- Answers ----------

export type Refused = { postId: Id<"posts">; title: string; why: string };

/** What a bulk approve did: the decisions that can be taken back, and in plain words which posts were not approved. */
export function approvalOutcome(results: readonly ApproveResult[], targets: readonly Target[]) {
  const reviewIds: Id<"postReviews">[] = [];
  const approved: Target[] = [];
  const refused: Refused[] = [];
  for (const result of results) {
    const target = targets.find(item => item.id === result.postId);
    if (!target) continue;
    if (result.ok) { reviewIds.push(result.reviewId); approved.push(target); }
    else refused.push({ postId: result.postId, title: target.title, why: target.mine && result.reason === "media_unusable" ? copy.ownUnusable : copy.refusals[result.reason] });
  }
  return { reviewIds, approved, refused };
}

/** Which posts wait for review again, and what to say about any that could not be taken back. */
export function undoOutcome(results: readonly UndoResult[]) {
  const undone: Id<"posts">[] = [];
  const why: string[] = [];
  for (const result of results) {
    if (result.ok) undone.push(result.postId);
    else why.push(copy.undoRefusals[result.reason]);
  }
  const first = why.at(0);
  const problem = first === undefined ? null : results.length === 1 ? copy.cantUndo(first) : copy.cantUndoSome(why.length, first);
  return { undone, problem };
}

/** What is left of the 10 seconds, counted from the moment the decision was sent, which is never after the server wrote it. */
export const undoMsLeft = (sentAt: number, now: number) => Math.max(0, sentAt + UNDO_MS - now);

/** Runs one request at a time: a second press while the first is out does nothing. */
export function singleFlight() {
  let out = false;
  return async (request: () => Promise<void>): Promise<void> => {
    if (out) return;
    out = true;
    try { await request(); } finally { out = false; }
  };
}

type ItemFile = NonNullable<ReviewDetail["items"][number]["file"]>;

/** What a file is called on screen. A file from a phone says whose kind of phone it came from, never its file name. */
export function fileLabel(file: Pick<ItemFile, "source" | "kind" | "name" | "uploaderRole">): string {
  if (file.source === "upload") return copy.phoneUpload(file.uploaderRole ? copy.uploaders[file.uploaderRole] : "");
  return file.name || (file.kind === "video" ? copy.video : copy.photo);
}
