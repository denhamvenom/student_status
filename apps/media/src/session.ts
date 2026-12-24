import { useCallback } from "react";
import { useNavigate } from "react-router";
import { useAuthActions } from "@convex-dev/auth/react";

/** Tab-only storage for the development sign-in key. Defined here, not in the development panel, so signing out clears it from production code too. */
export const DEV_KEY_STORAGE = "venom-media:dev-key";
/** Every key @convex-dev/auth keeps in localStorage starts with this (sign-in token, refresh token, OAuth verifier). */
const AUTH_STORAGE_PREFIX = "__convexAuth";
/** The server sign-out goes over the live connection. If that connection is stuck, the library's signOut never settles, so waiting has a limit. */
export const SIGN_OUT_TIMEOUT_MS = 8000;

type KeyStorage = Pick<Storage, "length" | "key" | "removeItem">;

function removeDevKey(session: Pick<Storage, "removeItem"> = window.sessionStorage) {
  try {
    session.removeItem(DEV_KEY_STORAGE);
  } catch {
    // Storage is blocked, so nothing was saved and there is nothing to clear.
  }
}

/** Removes every sign-in key this origin holds. The list is read again on each call, so a key written meanwhile is caught too. */
export function clearAuthKeys(storage: KeyStorage = window.localStorage) {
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
  /** Forgets the tab's development key. Runs on every exit. */
  clearKey: () => void;
  /** Removes this browser's sign-in keys. Runs only when the server sign-out failed or stalled. */
  clearTokens: () => void;
  /** Replaces the address with the start page, so the sign-in screen does not show the address of the screen the person left. Runs only after a clean sign-out. */
  goHome: () => void;
  /** Loads the app again, signed out. Runs only when the server sign-out failed or stalled. */
  restart: () => void;
  timeoutMs?: number;
};

/**
 * Signs out, but gives up waiting after `timeoutMs`. If the server sign-out fails or stalls, the sign-in keys are removed from this
 * browser anyway and the app restarts signed out, so Sign out never leaves the person signed in on a shared device. Never rejects.
 */
export async function signOutWithin({ signOut, clearKey, clearTokens, goHome, restart, timeoutMs = SIGN_OUT_TIMEOUT_MS }: SignOutSteps): Promise<"signedOut" | "forced"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const finished = Promise.resolve().then(signOut).then(() => true as const, () => false as const);
  const signedOut = await Promise.race([finished, stalled]).finally(() => clearTimeout(timer));
  clearKey();
  if (signedOut) {
    goHome();
    return "signedOut";
  }
  clearTokens();
  restart();
  return "forced";
}

/** Enough for the browser to have left. While a question of the browser's is open, the page's clock stands still. */
const STILL_HERE_MS = 2000;
let signingOut = false;
let stillHere: ReturnType<typeof setTimeout> | undefined;
/** True from the tap on Sign out until the start page is shown. The questions about unsaved changes stay silent meanwhile: on a shared device they must never hold up signing out. */
export const isSigningOut = () => signingOut;

/** `signOutWithin` with those questions off. A forced sign-out loads the page again; if the page is still there after that, the questions are back on. */
export async function signOutUnasked({ goHome, restart, ...steps }: Omit<SignOutSteps, "goHome"> & { goHome: () => void | Promise<void> }): Promise<void> {
  clearTimeout(stillHere);
  signingOut = true;
  const goHomeUnasked = async () => {
    try { await goHome(); } finally { signingOut = false; }
  };
  const restartUnasked = () => {
    signingOut = true;
    clearTimeout(stillHere);
    stillHere = setTimeout(() => { signingOut = false; }, STILL_HERE_MS);
    restart();
  };
  await signOutWithin({ ...steps, goHome: () => { void goHomeUnasked(); }, restart: restartUnasked });
}

/** Signs out, and forgets the tab's development key so the next person at this tab has to type it again. */
export function useSignOut(): () => void {
  const { signOut } = useAuthActions();
  const navigate = useNavigate();
  return useCallback(() => {
    void signOutUnasked({ signOut, clearKey: removeDevKey, clearTokens: clearAuthKeys, goHome: () => navigate("/", { replace: true }), restart: () => window.location.replace("/") });
  }, [signOut, navigate]);
}
