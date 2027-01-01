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

/** Takes everything that is there now, which can be more or less than a screen shows, and leaves nothing. Each file is given once. */
export const takeInbox = (): Promise<SharedFile[]> => onMine((held, { files, facts }) => {
  for (const { id } of held) files.delete(id);
  facts.delete(LEFT_OUT);
  return held.map(({ file, as }) => ({ shared: file, as }));
});

/** With the last file goes what was said about the share. */
export const removeFromInbox = (id: number): Promise<void> => onMine((held, { files, facts }) => {
  if (!held.some(file => file.id === id)) return;
  files.delete(id);
  if (held.length === 1) facts.delete(LEFT_OUT);
});
