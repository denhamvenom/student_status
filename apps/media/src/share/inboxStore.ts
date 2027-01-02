// The share inbox on this device: files an Android phone shared to the app, until they are added to a post, removed, or an hour old. The service worker
// (public/sw.js) writes the files and the counts; the page reads them, and is the only one that writes whose they are. Opening it and clearing it are
// part of the first screen, because signing out needs them (session.ts), so this file imports nothing.

/** Starts with "venom-media-", which is how the kill switch finds it. The worker has the same names and the same version. */
export const INBOX_NAME = "venom-media-share";
export const FILES = "files";
export const FACTS = "facts";
export const OWNER = "owner";
export const LEFT_OUT = "leftOut";
/** localStorage: set while the inbox still has to be cleared. It says nothing about who. */
export const CLEAR_KEY = "venom-media:clear-shared-files";
const HOUR_MS = 60 * 60 * 1000;
const OPEN_WITHIN_MS = 10_000;

/** Whether this page was opened by a share that came through. It reads the address only, so it can be asked before anyone is known. */
export const openedByShare = ({ pathname, search } = window.location) => pathname === "/compose/shared" && !new URLSearchParams(search).has("share");

/** `owner` is a hash, or null for a file nobody has been given yet. `signedOut`: no one was signed in when it was shared. */
export type StoredFile = { id: number; arrivedAt: number; owner: string | null; signedOut: boolean; file: File };
export type Reason = "heic" | "kind" | "empty" | "large" | "many" | "full";
/** What the last share brought, and how many of its files were left out. */
export type LastShare = { arrivedAt: number; owner: string | null; arrived: number; leftOut: Record<Reason, number> };

/** An hour after it arrived, and for a time that has not come yet, which no honest clock wrote. */
export const expired = (arrivedAt: number, now: number) => !(arrivedAt <= now && now - arrivedAt < HOUR_MS);

/** The answer to one request. Inside a transaction nothing else may be awaited, or the browser ends it. */
export function ask<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The shared files could not be read."));
  });
}

/** A phone's storage can leave this without an answer, so it gives up after a while. What opens later than that is closed again. */
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Blocked storage throws here, and a browser without it has nothing to call. Both reject.
    const request = globalThis.indexedDB.open(INBOX_NAME, 1);
    let late = false;
    const timer = setTimeout(() => { late = true; reject(new Error("The shared files did not open.")); }, OPEN_WITHIN_MS);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES, { keyPath: "id", autoIncrement: true });
      request.result.createObjectStore(FACTS);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const database = request.result;
      if (late) { database.close(); return; }
      database.onversionchange = () => database.close(); // the kill switch is deleting it
      resolve(database);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error ?? new Error("The shared files could not be opened.")); };
  });
}

/**
 * Does `work` in one transaction and resolves once that has completed: all of it happened, or none of it. `may` is asked at the last moment before the
 * transaction starts, because the page can have signed out while the inbox was opening.
 */
export async function inInbox<T>(may: () => boolean, work: (files: IDBObjectStore, facts: IDBObjectStore) => Promise<T>): Promise<T> {
  const database = await open();
  try {
    if (!may()) throw new Error("This page has stopped using the shared files.");
    const transaction = database.transaction([FILES, FACTS], "readwrite");
    const completed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("The shared files did not change."));
    });
    completed.catch(() => undefined); // when `work` fails, its own error is the one that is thrown
    try {
      const result = await work(transaction.objectStore(FILES), transaction.objectStore(FACTS));
      await completed;
      return result;
    } catch (error) {
      try { transaction.abort(); } catch { /* It has ended already. */ }
      throw error;
    }
  } finally {
    database.close();
  }
}

type KeyPage = Pick<Window, "localStorage">;

function readKey(page: KeyPage): string | null {
  try { return page.localStorage.getItem(CLEAR_KEY); } catch { return null; } // blocked; `owed` still knows
}

/** The clearing under way. It never rejects. */
let clearing: Promise<void> | null = null;
/** Also known without the key, for when that could not be written. */
let owed = false;
let clears = 0;

/** Whether a clearing was begun, here or by an earlier page, that has not completed. */
export const clearOwed = (page: KeyPage = globalThis) => owed || readKey(page) !== null;

/**
 * Empties the inbox: files, counts and whose it is. The key is there at once and goes only when everything has gone, so a page that ends halfway leaves
 * the work to the next one. Nothing waits for this and it never throws. `may` is asked again when the deleting would start.
 */
export function clearInbox(may: () => boolean, page: KeyPage = globalThis): void {
  // A value of its own, so that one clearing can't take the key of a later one, here or in another window.
  const mine = `${Date.now()}-${Math.random()}-${++clears}`;
  const turn = clears;
  owed = true;
  try { page.localStorage.setItem(CLEAR_KEY, mine); } catch { /* Blocked. The deleting below is still tried. */ }
  const earlier = clearing;
  const emptied = inInbox(may, async (files, facts) => { await Promise.all([ask(files.clear()), ask(facts.clear())]); }).then(() => {
    if (turn === clears) owed = false;
    if (readKey(page) === mine) page.localStorage.removeItem(CLEAR_KEY);
  }).catch(() => undefined); // The key stays, and nothing is read until a clearing has completed.
  clearing = Promise.all([earlier, emptied]).then(() => undefined); // an earlier one still on its way deletes too, and must not do so later
}

/** Resolves when no clearing is owed anymore, trying once more if need be. Rejects when it can't be done: then nothing may be read or written. */
export async function whenCleared(may: () => boolean, page: KeyPage = globalThis): Promise<void> {
  await clearing;
  if (!clearOwed(page)) return;
  if (may()) clearInbox(may, page);
  await clearing;
  if (clearOwed(page)) throw new Error("The shared files could not be cleared.");
}
