import { useCallback, useSyncExternalStore } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { clearInbox, clearOwed } from "./share/inboxStore";
import { openRecord, recordSignOut } from "./signOutRecord";
import { stopAll as stopUploads } from "./upload/liveUploads";

/** Tab-only storage for the development sign-in key. Defined here, not in the development panel, so signing out clears it from production code too. */
export const DEV_KEY_STORAGE = "venom-media:dev-key";
/** Every key @convex-dev/auth keeps in localStorage starts with this (sign-in token, refresh token, OAuth verifier). */
const AUTH_STORAGE_PREFIX = "__convexAuth";
/** @convex-dev/auth renews the sign-in while it holds a browser lock of this name (react/client.tsx, browserMutex), so asking for the lock runs our step after that renewal has written its keys. */
const RENEWAL_LOCK = "__convexAuthRefreshToken";
/** Changes at every sign-out, which tells other windows, and pages the browser kept from before. It says nothing about who. */
const SIGNED_OUT_MARK = "venom-media:signed-out";
/** Set at the tap and removed once no renewal can write keys again, so an app that ended without warning cleans up when it next starts. It says nothing about who. */
const SIGNING_OUT_FLAG = "venom-media:signing-out";
/** The server sign-out goes over the live connection. If that connection is stuck, the library's signOut never settles, so waiting has a limit. */
export const SIGN_OUT_TIMEOUT_MS = 8000;
/** How long the start waits to hear which sign-in was last signed out. Storage that hangs must not keep the app closed. */
export const RECORD_WAIT_MS = 1000;

type KeyStorage = Pick<Storage, "length" | "key" | "removeItem">;

/** The parts of the window that signing out uses. */
export type Page = Pick<Window, "addEventListener" | "localStorage" | "sessionStorage"> & {
  document: Pick<Document, "addEventListener" | "visibilityState">;
  location: Pick<Location, "replace">;
  history: Pick<History, "replaceState">;
  navigator: { locks?: Pick<LockManager, "request"> };
};

function removeDevKey(page: Pick<Page, "sessionStorage">) {
  try {
    page.sessionStorage.removeItem(DEV_KEY_STORAGE);
  } catch {
    // Storage is blocked, so nothing was saved and there is nothing to clear.
  }
}

/** Removes every sign-in key this origin holds, and says whether there was any. The list is read again on each call, so a key written meanwhile is caught too. */
export function clearAuthKeys(storage: KeyStorage): boolean {
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(AUTH_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    return keys.length > 0;
  } catch {
    return false; // Storage is blocked; restarting the app still drops the in-memory sign-in.
  }
}

export type SignOutSteps = {
  signOut: () => Promise<unknown>;
  /** Forgets the tab's development key. */
  clearKey: () => void;
  /** Removes this browser's sign-in keys. */
  clearTokens: () => void;
  /** Loads the app again at the start page, so nothing left in memory stays. */
  restart: () => void;
  timeoutMs?: number;
};

/**
 * Signs out, but gives up waiting after `timeoutMs`. Whether the server sign-out finished, failed or stalled, the sign-in keys are removed
 * from this browser and the app loads again, so Sign out never leaves the person signed in on a shared device. Never rejects.
 */
export async function signOutWithin({ signOut, clearKey, clearTokens, restart, timeoutMs = SIGN_OUT_TIMEOUT_MS }: SignOutSteps): Promise<"signedOut" | "forced"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const finished = Promise.resolve().then(signOut).then(() => true as const, () => false as const);
  const signedOut = await Promise.race([finished, stalled]).finally(() => clearTimeout(timer));
  clearKey();
  clearTokens();
  restart();
  return signedOut ? "signedOut" : "forced";
}

/**
 * Where this page stands. It never goes back to "none": the app stays hidden until a new page loads.
 * signingOut: waiting for the server. signedOut: this page's sign-out has written the mark. following: a sign-out from elsewhere has reached this page.
 * kept: the browser brought back a page from before a sign-out, so someone else may be signed in by now.
 */
type State = "none" | "signingOut" | "signedOut" | "following" | "kept";
let state: State = "none";
const watchers = new Set<() => void>();
function watch(tell: () => void) {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
}
function become(next: State) {
  state = next;
  for (const tell of watchers) tell();
}
/** True once this page has anything to do with a sign-out. The app is hidden then, and nothing asks before leaving: on a shared device that must never hold up signing out. */
export const isSigningOut = () => state !== "none";
export const useIsSigningOut = () => useSyncExternalStore(watch, isSigningOut, isSigningOut);

/** What has been shared to this device is the signed-out person's. A page that follows, or was kept, leaves it alone: it may be the next person's by now. */
const clearShared = (page: Page) => clearInbox(() => state !== "following" && state !== "kept", page);

function readItem(page: Page, key: string): string | null {
  try {
    return page.localStorage.getItem(key);
  } catch {
    return null; // Storage is blocked, so no sign-in is saved either.
  }
}

function setSigningOutFlag(page: Page, on: boolean) {
  try {
    if (on) page.localStorage.setItem(SIGNING_OUT_FLAG, "1");
    else page.localStorage.removeItem(SIGNING_OUT_FLAG);
  } catch {
    // Storage is blocked; see readItem.
  }
}

/** The stored refresh tokens, only ever to be compared. The library names each after the lock, then the namespace main.tsx gives it. */
function storedRefresh(page: Page): string {
  try {
    const found: string[] = [];
    for (let index = 0; index < page.localStorage.length; index++) {
      const key = page.localStorage.key(index);
      if (key?.startsWith(`${RENEWAL_LOCK}_`)) found.push(`${key}=${page.localStorage.getItem(key)}`);
    }
    return found.sort().join();
  } catch {
    return ""; // Storage is blocked; see readItem.
  }
}

/**
 * The session this browser is signed in to, or null. A refresh token is "<its own ID>|<session ID>": a renewal changes the first part and keeps the second,
 * and every sign-in gets a new session. Keys of more than one server, which only development has, count together.
 */
function storedSession(page: Page): string | null {
  return [...storedRefresh(page).matchAll(/\|([^|,]+)/g)].map(match => match[1]).join() || null;
}

/** Writes the mark once for each sign-out, at the first moment the page may not get another: a second write would sign out whoever signed in since. */
function markSignedOut(page: Page) {
  if (state !== "signingOut") return;
  become("signedOut");
  clearShared(page); // once more, for what was shared since the tap
  writeMark(page);
}

/** Also notes in the flag, if it is still there, that the next load need not write the mark again. Without Web Locks that load is the first to remove the flag. */
function writeMark(page: Page) {
  try {
    page.localStorage.setItem(SIGNED_OUT_MARK, String(Date.now()));
    if (page.localStorage.getItem(SIGNING_OUT_FLAG) !== null) page.localStorage.setItem(SIGNING_OUT_FLAG, "marked");
  } catch {
    // Storage is blocked; see readItem.
  }
}

/** A renewal on its way writes its keys when it ends. This removes them right then, even if no new page ever arrives. */
function clearAfterRenewal(page: Page) {
  void page.navigator.locks?.request(RENEWAL_LOCK, () => {
    if (state === "kept") return;
    const removed = clearAuthKeys(page.localStorage);
    setSigningOutFlag(page, false);
    // In a window still in use, the sign-in library has heard the renewal's keys and gets no event for our removal: it would go on with them.
    if (removed && state === "none") {
      become("following");
      stopUploads(null); // the saved hashes may be the next person's by now
      loadStartPage(page);
    }
  });
}

function showStartAddress(page: Page) {
  try {
    page.history.replaceState(null, "", "/");
  } catch {
    // Safari throws when the address is changed too often. Signing out matters more than the address.
  }
}

function loadStartPage(page: Page) {
  showStartAddress(page);
  page.location.replace("/");
}

/**
 * Signs out. The app is hidden from the tap, and "/" replaces the address so a reload meanwhile does not come back to it.
 * The keys stay until the server has answered or the wait has ended: a renewal the server sign-out needs must still work.
 */
export async function signOutOfPage(signOut: () => Promise<unknown>, page: Page = window): Promise<void> {
  if (state !== "none") return;
  const session = storedSession(page);
  if (session !== null) recordSignOut(session); // first of all: the app may have less than a second left
  become("signingOut");
  setSigningOutFlag(page, true);
  clearShared(page);
  showStartAddress(page);
  stopUploads(page);
  await signOutWithin({
    signOut,
    clearKey: () => removeDevKey(page),
    // A kept page leaves the sign-in alone, even when its wait ends late.
    clearTokens: () => { if (state !== "kept") clearAuthKeys(page.localStorage); },
    restart: () => {
      if (state === "kept") return;
      markSignedOut(page);
      clearAfterRenewal(page);
      loadStartPage(page);
    },
  });
}

/**
 * Calls `start`, which guards signing out and renders the app. If the last sign-out here was of the sign-in that is still stored, the app ended before
 * localStorage was saved: then the flag is put back first, for guardSignOut to finish it. Waits at most RECORD_WAIT_MS, and only if someone is signed in.
 */
export function startAfterRecord(start: () => void, page: Page = window): void {
  // With the flag there, guardSignOut has all it needs.
  let waiting = storedSession(page) !== null && readItem(page, SIGNING_OUT_FLAG) === null;
  if (!waiting) {
    start();
    openRecord(); // for a sign-out later on
    return;
  }
  const begin = () => {
    waiting = false;
    clearTimeout(timer);
    start();
  };
  const timer = setTimeout(begin, RECORD_WAIT_MS);
  openRecord(recorded => {
    // Compared with what is stored now: someone may have signed in since, here or in another window.
    const signedOut = recorded === storedSession(page);
    if (waiting) {
      if (signedOut) setSigningOutFlag(page, true);
      begin();
    } else if (signedOut && state === "none") {
      // Too late to do it before the app opened, so a new page does it.
      setSigningOutFlag(page, true);
      become("following");
      stopUploads(page);
      loadStartPage(page);
    }
  });
}

/**
 * Call once, before the app renders: the "beforeunload" listener here has to be added before the sign-in library adds its own.
 * A page or window that wakes long after a sign-out may sign out whoever signed in since. That is accepted: it fails safe.
 */
export function guardSignOut(page: Page = window): void {
  const clearNow = () => {
    removeDevKey(page);
    clearAuthKeys(page.localStorage);
  };
  let clearIfReplaced = () => {};
  // A sign-out was never finished: the app ended without warning. This runs before the sign-in library reads its keys.
  const unfinished = readItem(page, SIGNING_OUT_FLAG);
  if (unfinished !== null) {
    clearNow();
    stopUploads(page); // nothing is under way this early; this forgets the saved upload hashes
    clearShared(page); // its key is there before the flag goes
    setSigningOutFlag(page, false);
    if (unfinished !== "marked") writeMark(page); // the other windows have not heard of it
    clearAfterRenewal(page); // another window may still be renewing
  } else if (clearOwed(page)) clearShared(page); // an earlier page ended before the shared files were gone
  // Read after the write above, so this page does not take its own mark for another window's.
  const markAtLoad = readItem(page, SIGNED_OUT_MARK);
  // The library asks "leave this page?" while it renews the sign-in. Stopping the event here keeps that question away from signing out.
  page.addEventListener("beforeunload", event => { if (isSigningOut()) event.stopImmediatePropagation(); });
  // Keys written since they were cleared, or while the server had not answered, go with the page.
  page.addEventListener("pagehide", () => {
    if (state === "kept") clearIfReplaced();
    if (state === "none" || state === "kept") return;
    markSignedOut(page);
    clearNow();
  });
  // A phone may end a hidden app without "pagehide", so a sign-out still waiting cleans up as soon as it is hidden.
  page.document.addEventListener("visibilitychange", () => {
    if (state !== "signingOut" || page.document.visibilityState !== "hidden") return;
    markSignedOut(page);
    clearNow();
    clearAfterRenewal(page);
  });
  // Another window signed out. A renewal here could write the keys back, so this window follows. It never writes the mark.
  page.addEventListener("storage", event => {
    if ((event as StorageEvent).key !== SIGNED_OUT_MARK || state !== "none") return;
    become("following");
    stopUploads(page);
    removeDevKey(page);
    clearAfterRenewal(page);
    loadStartPage(page);
  });
  // A page the browser kept (back/forward cache) comes back showing what it showed. The keys are left alone: someone else may have signed in since.
  page.addEventListener("pageshow", event => {
    if (!(event as PageTransitionEvent).persisted || (state === "none" && readItem(page, SIGNED_OUT_MARK) === markAtLoad)) return;
    become("kept");
    stopUploads(null); // the saved hashes may be the next person's by now
    // A renewal this page began before it was kept would write the earlier person's keys over those there now.
    const refresh = storedRefresh(page);
    clearIfReplaced = () => { if (storedRefresh(page) !== refresh) clearAuthKeys(page.localStorage); };
    void page.navigator.locks?.request(RENEWAL_LOCK, clearIfReplaced);
    loadStartPage(page);
  });
}

export function useSignOut(): () => void {
  const { signOut } = useAuthActions();
  return useCallback(() => { void signOutOfPage(signOut); }, [signOut]);
}
