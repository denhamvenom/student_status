import { useCallback } from "react";
import { useAuthActions } from "@convex-dev/auth/react";

/** Tab-only storage for the development sign-in key. Defined here, not in the development panel, so signing out clears it from production code too. */
export const DEV_KEY_STORAGE = "venom-media:dev-key";

/** Signs out, and forgets the tab's development key so the next person at this tab has to type it again. */
export function useSignOut(): () => void {
  const { signOut } = useAuthActions();
  return useCallback(() => {
    try {
      window.sessionStorage.removeItem(DEV_KEY_STORAGE);
    } catch {
      // Storage is blocked, so nothing was saved and there is nothing to clear.
    }
    void signOut();
  }, [signOut]);
}
