import type { Id } from "../../../../convex/_generated/dataModel";
import { isSigningOut } from "../session";
import type { SharedFile } from "../upload/phoneUploads";
import { currentUser } from "../upload/liveUploads";
import { inboxOf } from "./inboxOwner";
import { ask, expired, inInbox, LEFT_OUT, type LastShare, type StoredFile } from "./inboxStore";

// What the signed-in person has in the share inbox. Loaded only where it is shown. Every look deletes what is an hour old, and never makes it last longer.

/** `as`: who it was read for. That is kept beside the file here, in memory, and never in the inbox. */
export type InboxFile = Pick<StoredFile, "id" | "arrivedAt" | "signedOut" | "file"> & { as: Id<"appUsers"> };
export type Inbox = { files: InboxFile[]; last: LastShare | null };

type Stores = { files: IDBObjectStore; facts: IDBObjectStore; owner: string };

/** Runs `work` on this person's files that are still good. What it gives is dropped when they have left meanwhile. */
async function onMine<T>(work: (held: InboxFile[], stores: Stores) => Promise<T> | T): Promise<T> {
  const as = currentUser() as Id<"appUsers"> | null;
  const mayUse = () => as !== null && !isSigningOut() && currentUser() === as;
  if (as === null || !mayUse()) throw new Error("Nobody is signed in here.");
  const owner = await inboxOf(as);
  const result = await inInbox(mayUse, async (files, facts) => {
    const all = await ask<StoredFile[]>(files.getAll());
    const now = Date.now();
    for (const { id, arrivedAt } of all) if (expired(arrivedAt, now)) files.delete(id);
    const held = all.filter(kept => kept.owner === owner && !expired(kept.arrivedAt, now));
    return work(held.map(({ id, arrivedAt, signedOut, file }) => ({ id, arrivedAt, signedOut, file, as })), { files, facts, owner });
  });
  if (!mayUse()) throw new Error("This person has left.");
  return result;
}

export const readInbox = (): Promise<Inbox> => onMine(async (files, { facts, owner }) => {
  const last = await ask<LastShare | undefined>(facts.get(LEFT_OUT));
  const old = last !== undefined && expired(last.arrivedAt, Date.now());
  if (old) facts.delete(LEFT_OUT);
  return { files, last: last && !old && last.owner === owner ? last : null };
});

/** Takes the files the person was shown, in that order, and only those: one that came since stays. Each file is given once. With the last file goes what was said about the share. */
export const takeInbox = (shown: readonly number[]): Promise<SharedFile[]> => onMine((held, { files, facts }) => {
  const taken = shown.flatMap(id => held.find(file => file.id === id) ?? []);
  for (const { id } of taken) files.delete(id);
  if (taken.length === held.length) facts.delete(LEFT_OUT);
  return taken.map(({ file, as }) => ({ shared: file, as }));
});

/** Also what came since the person was last shown anything. */
export const emptyInbox = (): Promise<void> => onMine((held, { files, facts }) => {
  for (const { id } of held) files.delete(id);
  facts.delete(LEFT_OUT);
});

/** With the last file goes what was said about the share it came in. A later share, of which nothing could be kept, still has its say. */
export const removeFromInbox = (id: number): Promise<void> => onMine(async (held, { files, facts }) => {
  const removed = held.find(file => file.id === id);
  if (!removed) return;
  files.delete(id);
  if (held.length > 1) return;
  const last = await ask<LastShare | undefined>(facts.get(LEFT_OUT));
  if (last?.arrivedAt === removed.arrivedAt) facts.delete(LEFT_OUT);
});
