import { useEffect } from "react";
import { create } from "zustand";

export type Theme = "light" | "dark";
// Keep the key in step with public/theme-init.js, which sets the theme before the first paint.
const KEY = "venom-media:theme";
const query = window.matchMedia("(prefers-color-scheme: dark)");

function stored(): Theme | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

// The browser bar follows the theme. Keep these colors in step with public/theme-init.js and --surface in index.css.
const BAR: Record<Theme, string> = { light: "#ffffff", dark: "#1a1720" };
const BRAND_BAR = "#222222";

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[theme]);
}

type ThemeStore = { theme: Theme; toggle: () => void };

// Ephemeral UI state only: the choice of light or dark. Nothing about posts, media or people goes in a store.
export const useTheme = create<ThemeStore>((set, get) => ({
  theme: stored() ?? (query.matches ? "dark" : "light"),
  toggle: () => {
    const next: Theme = get().theme === "dark" ? "light" : "dark";
    try { window.localStorage.setItem(KEY, next); } catch (error) { console.warn("Theme choice could not be saved on this device.", error); }
    apply(next);
    set({ theme: next });
  },
}));

// Until the person picks one, follow the device setting.
query.addEventListener("change", event => {
  if (stored() !== null) return;
  const next: Theme = event.matches ? "dark" : "light";
  apply(next);
  useTheme.setState({ theme: next });
});
apply(useTheme.getState().theme);

/**
 * The always-dark brand screens (sign-in, no access, load failure) set the browser bar to their own dark gray
 * and give the theme's color back when they go away.
 */
export function useBrandBar() {
  useEffect(() => {
    const bar = document.querySelector('meta[name="theme-color"]');
    bar?.setAttribute("content", BRAND_BAR);
    return () => { bar?.setAttribute("content", BAR[useTheme.getState().theme]); };
  }, []);
}
