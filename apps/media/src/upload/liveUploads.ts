// What signing out needs of the uploads, and nothing more: it is part of the first screen (session.ts), so it imports nothing. The upload stores
// (phoneUploads.ts) add themselves here.

/** localStorage: `{ [sessionId]: firstPartHash }`. */
export const HASHES_KEY = "venom-media:upload-hashes";

const live = new Set<(forgetHashes: boolean) => void>();

export function onStopAll(stopStore: (forgetHashes: boolean) => void): void {
  live.add(stopStore);
}

let signedIn = false;
let user: string | null = null;

/** What the server connection says about being signed in. While it is still finding out, as in a token renewal or a break, nothing happens. */
export function sawSignIn(isLoading: boolean, isAuthenticated: boolean): void {
  if (isLoading) return;
  // The saved hashes stay: the same person can carry a video on after signing in again.
  if (signedIn && !isAuthenticated) stopAll(null);
  signedIn = isAuthenticated;
}

/** Who the server says this is. When that is not who it was before in this page, nothing of the earlier person's stays. */
export function sawUser(userId: string): void {
  if (user !== null && user !== userId) stopAll();
  user = userId;
}

/**
 * The person last seen, or null before anyone was. A new upload names them, so the server refuses it if it arrives as somebody else's. It is not
 * cleared at sign-out: a call still held must go on naming them, and the same person has the same id when they sign in again.
 */
export const currentUser = () => user;

/**
 * Stops every upload and lets go of every file, at once. With a page, the saved hashes are removed too; with null they are left, for when someone
 * else may be signed in by now. Safe at any time and more than once, needs no server connection, and never throws. Nothing that answers later
 * brings an upload back.
 */
export function stopAll(page: Pick<Window, "localStorage"> | null = globalThis): void {
  for (const stopStore of live) {
    try {
      stopStore(page !== null);
    } catch {
      // Signing out goes on, and so do the other stores.
    }
  }
  try {
    page?.localStorage?.removeItem(HASHES_KEY);
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}
