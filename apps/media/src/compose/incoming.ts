import { useEffect, useState } from "react";
import { useLocation, useNavigate, type Location, type NavigateFunction } from "react-router";
import type { Id } from "../../../../convex/_generated/dataModel";
import { onStopAll } from "../upload/liveUploads";
import type { Chosen } from "../upload/phoneUploads";

// What another screen hands to New post. It travels on the history entry, never in the address, and this module is the only place
// that writes or reads it. The address says which post: `/compose`, `/compose?post=<id>` or `/compose?tpl=<id>`.

export type ComposeIncoming = {
  /** Files chosen in the team library. Nothing has been copied from Drive yet: New post does that when it adds them. */
  driveFiles?: { driveFileId: string; name: string; kind: "image" | "video" }[];
  graphic?: { assetId: Id<"mediaAssets">; variantId: Id<"mediaVariants"> };
  /** Where the photos and videos from this phone wait, in memory: chosen here or shared from another app. */
  phone?: string;
};

// A File can't be relied on to go on a history entry, so the entry carries only a name for them. After a reload nothing is under that name.
const handed = new Map<string, Chosen[]>();
let handovers = 0;
onStopAll(() => handed.clear()); // files chosen by someone who has left are not for the next person

/** `driveFiles`: what was already chosen in the library, which goes into the post ahead of the phone's. */
export function openComposeFromPhone(navigate: NavigateFunction, files: Chosen[], driveFiles: NonNullable<ComposeIncoming["driveFiles"]> = []): void {
  const key = `phone-${Date.now()}-${++handovers}`;
  handed.set(key, files);
  openCompose(navigate, driveFiles.length > 0 ? { driveFiles, phone: key } : { phone: key });
}

/** The files that wait under this name, given once. */
export function takeHanded(key: string): Chosen[] {
  const files = handed.get(key) ?? [];
  handed.delete(key);
  return files;
}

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
