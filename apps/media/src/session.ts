import { useCallback, useSyncExternalStore } from "react";
import { useAuthActions } from "@convex-dev/auth/react";

/** Tab-only storage for the development sign-in key. Defined here, not in the development panel, so signing out clears it from production code too. */
export const DEV_KEY_STORAGE = "venom-media:dev-key";
/** Every key @convex-dev/auth keeps in localStorage starts with this (sign-in token, refresh token, OAuth verifier). */
const AUTH_STORAGE_PREFIX = "__convexAuth";
/** @convex-dev/auth renews the sign-in while it holds a browser lock of this name (react/client.tsx, browserMutex), so asking for the lock runs our step after that renewal has written its keys. */
const RENEWAL_LOCK = "__convexAuthRefreshToken";
/** Changes at every sign-out, so a page the browser kept from before one knows not to show itself again. It says nothing about who. */
const SIGNED_OUT_MARK = "venom-media:signed-out";
/** The server sign-out goes over the live connection. If that connection is stuck, the library's signOut never settles, so waiting has a limit. */
export const SIGN_OUT_TIMEOUT_MS = 8000;

type KeyStorage = Pick<Storage, "length" | "key" | "removeItem">;

/** The parts of the window that signing out uses. */
export type Page = Pick<Window, "addEventListener" | "localStorage" | "sessionStorage"> & {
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

/** Removes every sign-in key this origin holds. The list is read again on each call, so a key written meanwhile is caught too. */
export function clearAuthKeys(storage: KeyStorage) {
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(AUTH_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage is blocked; restarting the app still drops the in-memory sign-in.
  }
}

export type SignOutSteps = {
  signOut: () => Promise<unknown>;
  /** Forgets the tab's development key. */
  clearKey: () => void;
  /** Removes this browser's sign-in keys. */
  clearTokens: () => void;
  /** Loads the app again at the start page, so nothing left in memory stays and the address of the screen the person left is not shown. */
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

/** Enough for the browser to have started the page load. While a question of the browser's is open, the page's clock stands still. */
const STILL_HERE_MS = 2000;
let signingOut = false;
let stillHere: ReturnType<typeof setTimeout> | undefined;
/** True from the tap on Sign out until shortly after the page load is asked for. Questions about leaving stay silent meanwhile: on a shared device they must never hold up signing out. */
export const isSigningOut = () => signingOut;

/** `signOutWithin` with those questions off. If the page is still there a moment after the load was asked for, they are back on. */
export async function signOutUnasked({ restart, ...steps }: SignOutSteps): Promise<void> {
  clearTimeout(stillHere);
  signingOut = true;
  const restartUnasked = () => {
    signingOut = true;
    clearTimeout(stillHere);
    stillHere = setTimeout(() => { signingOut = false; }, STILL_HERE_MS);
    restart();
  };
  await signOutWithin({ ...steps, restart: restartUnasked });
}

/** What this page has to do with signing out. Once "left", it never shows the app again. */
let departure: "none" | "started" | "left" = "none";
const watchers = new Set<() => void>();
function watch(tell: () => void) {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
}
function leave() {
  departure = "left";
  for (const tell of watchers) tell();
}
export const hasLeft = () => departure === "left";
export const useHasLeft = () => useSyncExternalStore(watch, hasLeft);

function readMark(page: Page): string | null {
  try {
    return page.localStorage.getItem(SIGNED_OUT_MARK);
  } catch {
    return null; // Storage is blocked, so no sign-in is saved for a kept page to show.
  }
}

function writeMark(page: Page) {
  try {
    page.localStorage.setItem(SIGNED_OUT_MARK, String(Date.now()));
  } catch {
    // Storage is blocked; see readMark.
  }
}

function loadStartPage(page: Page) {
  page.history.replaceState(null, "", "/");
  page.location.replace("/");
}

/** The end of a sign-out: the app leaves the screen, so nothing that arrives late can show it again, and it loads again at the start page. */
function loadSignedOut(page: Page) {
  writeMark(page);
  leave();
  // A renewal still on its way writes its keys when it ends. Remove them right then, even if the new page never arrives.
  void page.navigator.locks?.request(RENEWAL_LOCK, () => { clearAuthKeys(page.localStorage); });
  loadStartPage(page);
}

/** Signs out, and forgets the tab's development key so the next person at this tab has to type it again. */
export function signOutOfPage(signOut: () => Promise<unknown>, page: Page = window): Promise<void> {
  departure = "started";
  return signOutUnasked({ signOut, clearKey: () => removeDevKey(page), clearTokens: () => clearAuthKeys(page.localStorage), restart: () => loadSignedOut(page) });
}

/** Call once, before the app renders: the "beforeunload" listener here has to be added before the sign-in library adds its own. */
export function guardSignOut(page: Page = window): void {
  const markAtLoad = readMark(page);
  // The library asks "leave this page?" while it renews the sign-in. Stopping the event here keeps that question away from signing out.
  page.addEventListener("beforeunload", event => { if (isSigningOut()) event.stopImmediatePropagation(); });
  // The last moment this page can act: keys written since they were cleared, or while the server had not answered, go now.
  page.addEventListener("pagehide", () => {
    if (departure === "none") return;
    writeMark(page);
    removeDevKey(page);
    clearAuthKeys(page.localStorage);
    leave();
  });
  // A page the browser kept (back/forward cache) comes back showing what it showed. The keys are left alone: someone else may have signed in since.
  page.addEventListener("pageshow", event => {
    if (!(event as PageTransitionEvent).persisted || (departure === "none" && readMark(page) === markAtLoad)) return;
    leave();
    loadStartPage(page);
  });
}

export function useSignOut(): () => void {
  const { signOut } = useAuthActions();
  return useCallback(() => { void signOutOfPage(signOut); }, [signOut]);
}
