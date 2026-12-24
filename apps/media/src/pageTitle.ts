import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

// A screen whose address does not say what it shows can set its own title. Shell uses it in the place of the route's, for as long as that screen is open.

type Shown = { title: string };
const store = createStore<{ shown: Shown | null }>(() => ({ shown: null }));

/** Shows the title until the function it returns is called. Only the newest one shows, so a screen that closes late never takes away another's. */
export function showTitle(title: string): () => void {
  const shown: Shown = { title };
  store.setState({ shown });
  return () => { if (store.getState().shown === shown) store.setState({ shown: null }); };
}

export const shownTitle = () => store.getState().shown?.title ?? null;

/** Null leaves the title of the route. */
export function usePageTitle(title: string | null): void {
  useLayoutEffect(() => (title === null ? undefined : showTitle(title)), [title]);
}

export const useShownTitle = () => useStore(store, state => state.shown?.title ?? null);
