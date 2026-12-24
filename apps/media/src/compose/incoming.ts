import { useEffect, useState } from "react";
import { useLocation, useNavigate, type Location, type NavigateFunction } from "react-router";
import type { Id } from "../../../../convex/_generated/dataModel";

// What another screen hands to New post. It travels on the history entry, never in the address, and this module is the only place
// that writes or reads it. The address says which post: `/compose`, `/compose?post=<id>` or `/compose?tpl=<id>`.

export type ComposeIncoming = {
  /** Files chosen in the team library. Nothing has been copied from Drive yet: New post does that when it adds them. */
  driveFiles?: { driveFileId: string; name: string; kind: "image" | "video" }[];
  graphic?: { assetId: Id<"mediaAssets">; variantId: Id<"mediaVariants"> };
};

type Entry = Pick<Location, "pathname" | "search" | "hash" | "state">;

export function openCompose(navigate: NavigateFunction, incoming: ComposeIncoming, postId?: Id<"posts">): void {
  void navigate(postId ? `/compose?post=${postId}` : "/compose", { state: { compose: incoming } });
}

const read = <T>(state: unknown, key: string): T | null => (state as Record<string, T> | null)?.[key] ?? null;

/** Reads what was handed over and takes it off the history entry, so a reload or Back does not act on it again. */
export function takeState<T>({ pathname, search, hash, state }: Entry, navigate: NavigateFunction, key: string): T | null {
  const value = read<T>(state, key);
  if (value !== null) void navigate({ pathname, search, hash }, { replace: true, state: null });
  return value;
}

export const takeIncoming = (entry: Entry, navigate: NavigateFunction) => takeState<ComposeIncoming>(entry, navigate, "compose");

/** For New post: what was handed over when it opened, or null. It stays the same for as long as the screen is open. */
export function useComposeIncoming(): ComposeIncoming | null {
  const location = useLocation();
  const navigate = useNavigate();
  const [incoming] = useState(() => read<ComposeIncoming>(location.state, "compose"));
  useEffect(() => { takeIncoming(location, navigate); }, [location, navigate]);
  return incoming;
}
