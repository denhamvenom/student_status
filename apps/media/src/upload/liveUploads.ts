// What signing out needs of the uploads, and nothing more: it is part of the first screen (session.ts), so it imports nothing. The upload stores
// (phoneUploads.ts) add themselves here.

/** localStorage: `{ [sessionId]: firstPartHash }`. */
export const HASHES_KEY = "venom-media:upload-hashes";

const live = new Set<(forgetHashes: boolean) => void>();

export function onStopAll(stopStore: (forgetHashes: boolean) => void): void {
  live.add(stopStore);
}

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
