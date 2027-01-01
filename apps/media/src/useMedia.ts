import { useCallback, useSyncExternalStore } from "react";

/** The phone layout (DESIGN.md section 4.2). */
export const PHONE = "(max-width:860px)";

/** Whether a media query matches, kept up to date while the window changes. */
export function useMedia(query: string): boolean {
  const watch = useCallback((changed: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(watch, () => window.matchMedia(query).matches);
}
