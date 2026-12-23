import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { assertNever } from "./access";
import { mediaLibrary as copy } from "./copy";

// The Media library screen's rules that can be wrong: how a time, size and length read, what a folder is called,
// which state to show, and which column a tile sits in. The server (convex/media/library.ts) decides what is listed.

export type LibraryFile = FunctionReturnType<typeof api.media.library.browseIndex>["page"][number];
export type LibraryStatus = FunctionReturnType<typeof api.media.library.indexStatus>;
export type LibraryFolder = FunctionReturnType<typeof api.media.library.folders>[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago (DESIGN.md 9.5). A week or more reads as the date, with the year only when it is not this year. */
export function agoInWords(then: number, now: number): string {
  const since = Math.max(0, now - then);
  if (since < MINUTE) return copy.justNow;
  if (since < HOUR) return copy.minutesAgo(Math.floor(since / MINUTE));
  if (since < DAY) return copy.hoursAgo(Math.floor(since / HOUR));
  if (since < 7 * DAY) return copy.daysAgo(Math.floor(since / DAY));
  const date = new Date(then);
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year }).format(date);
}

/** 1 MB is 1,000,000 bytes, as on Settings. A size that would round up to the next unit is given in that unit. */
export function sizeInWords(bytes: number): string {
  if (bytes < 999_500) return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
  if (bytes < 999_950_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

/** A video's length as on a player: 0:07, 3:05, 1:02:09. */
export function lengthInWords(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1_000));
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3_600);
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/**
 * What each folder is called in the filter. A folder is known by its name; where two share one, by its whole path,
 * and where even the path is the same (Drive allows it) they are numbered. The library's own folder has no name.
 */
export function folderLabels(folders: readonly LibraryFolder[]): { folderId: string; label: string }[] {
  const count = (values: readonly string[]) => values.reduce((seen, value) => seen.set(value, (seen.get(value) ?? 0) + 1), new Map<string, number>());
  const names = count(folders.map(folder => folder.name));
  const labels = folders.map(({ folderId, name, path }) => ({ folderId, label: !name ? copy.topFolder : (names.get(name) ?? 0) > 1 ? path : name }));
  const totals = count(labels.map(item => item.label));
  const used = new Map<string, number>();
  return labels.map(({ folderId, label }) => {
    if ((totals.get(label) ?? 0) < 2) return { folderId, label };
    const number = (used.get(label) ?? 0) + 1;
    used.set(label, number);
    return { folderId, label: `${label} (${number})` };
  });
}

export type LibraryView = "loading" | "off" | "folderUnavailable" | "reading" | "readFailed" | "notRead" | "noMatches" | "empty" | "files";

/**
 * The one thing the results area shows. `count` is how many files are on screen (undefined while the first ones load),
 * `complete` that the server has no more, and `filtered` that a search or folder narrows them.
 */
export function libraryView({ status, count, complete, filtered }: { status: LibraryStatus | undefined; count: number | undefined; complete: boolean; filtered: boolean }): LibraryView {
  if (status === undefined) return "loading";
  if (status.state === "off") return "off";
  if (status.folderUnavailable) return "folderUnavailable";
  if (count === undefined) return "loading";
  if (count > 0 || !complete) return "files";
  // Until the folder has been read once, an empty answer says nothing about what matches.
  if (status.state === "notIndexed") return status.updating ? "reading" : status.failed ? "readFailed" : "notRead";
  return filtered ? "noMatches" : "empty";
}

export type LibraryNotice = "updateFailed" | "stillReading" | null;

/** The line above files that may not be the whole folder. */
export function libraryNotice(status: LibraryStatus | undefined): LibraryNotice {
  if (status === undefined) return null;
  switch (status.state) {
    case "off": return null;
    case "notIndexed": return status.failed && !status.updating ? "updateFailed" : "stillReading";
    case "ready": return status.failed ? "updateFailed" : null;
    default: return assertNever(status);
  }
}

/** A preview's shape as height over width. Without a preview, 3 by 4. Very long or wide pictures are boxed (the picture is never cropped). */
export function tileShape(thumbnail: LibraryFile["thumbnail"]): number {
  return thumbnail ? Math.min(2, Math.max(0.4, thumbnail.height / thumbnail.width)) : 0.75;
}

/** The words under a picture, as a share of the column's width: only used to keep the columns about level. */
const CAPTION_SHARE = 0.35;

/**
 * Which column each file sits in. A file keeps its column, so loading more never moves what is already on screen; a new one
 * goes to the shortest column. The same map comes back when there is nothing new.
 */
export function placeTiles(files: readonly LibraryFile[], columns: number, placed: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  if (files.every(file => placed.has(file.driveFileId))) return placed;
  const heights = Array.from({ length: columns }, () => 0);
  const next = new Map(placed);
  const add = (column: number, file: LibraryFile) => { heights[column] += tileShape(file.thumbnail) + CAPTION_SHARE; };
  for (const file of files) {
    const column = next.get(file.driveFileId);
    if (column !== undefined) add(column, file);
  }
  for (const file of files) {
    if (next.has(file.driveFileId)) continue;
    const column = heights.indexOf(Math.min(...heights));
    next.set(file.driveFileId, column);
    add(column, file);
  }
  return next;
}
