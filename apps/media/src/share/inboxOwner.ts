import { isSigningOut } from "../session";
import { currentUser } from "../upload/liveUploads";
import { ask, clearInbox, expired, inInbox, LEFT_OUT, OWNER, whenCleared, type LastShare, type StoredFile } from "./inboxStore";

// Whose the share inbox is. Nothing in it is shown before this has run for the person the server named (Gate.tsx).

const PREFIX = "venom-media:shared-files:";

/** The person is kept only as this, never as their id. */
export async function ownerHash(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(PREFIX + userId));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

const mayUse = () => !isSigningOut();

/** Goes up with each new person and each refusal, so a slower, older answer is known to be too late. */
let turn = 0;
let given: { userId: string; owner: Promise<string> } | null = null;

async function give(userId: string, mine: number): Promise<string> {
  const owner = await ownerHash(userId); // before the transaction, which would end while this is worked out
  await whenCleared(mayUse);
  await inInbox(mayUse, async (files, facts) => {
    const [all, last, before] = await Promise.all([ask<StoredFile[]>(files.getAll()), ask<LastShare | undefined>(facts.get(LEFT_OUT)), ask<string | undefined>(facts.get(OWNER))]);
    // Nothing is awaited from this question to the writes, so a tap on Sign out comes before it or after them.
    if (isSigningOut() || mine !== turn || currentUser() !== userId) throw new Error("Someone else may be signing in.");
    const now = Date.now();
    const notTheirs = (kept: { arrivedAt: number; owner: string | null }) => expired(kept.arrivedAt, now) || (kept.owner !== null && kept.owner !== owner);
    for (const kept of all) {
      if (notTheirs(kept)) files.delete(kept.id);
      else if (kept.owner === null) files.put({ ...kept, owner });
    }
    if (last && notTheirs(last)) facts.delete(LEFT_OUT);
    else if (last && last.owner === null) facts.put({ ...last, owner }, LEFT_OUT);
    if (before !== owner) facts.put(owner, OWNER);
  });
  return owner;
}

/**
 * Makes the inbox this person's: old files and anyone else's are deleted, and files shared while nobody was signed in become theirs. Resolves to the
 * owner's hash. Asked again for the same person it gives the same answer; after a failure it tries again.
 */
export function inboxOf(userId: string): Promise<string> {
  if (given?.userId === userId) return given.owner;
  const owner = give(userId, ++turn);
  const mine = given = { userId, owner };
  owner.catch(() => { if (given === mine) given = null; });
  return owner;
}

/** This account may not use the app, so nothing stays for it. */
export function refuseInbox(): void {
  turn++;
  given = null;
  if (mayUse()) clearInbox(mayUse);
}
