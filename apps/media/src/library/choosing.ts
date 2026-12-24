import type { ComposeIncoming } from "../compose/incoming";
import type { LibraryFile } from "../mediaLibrary";

// Which library files may be chosen. The choice is the caller's to keep, so a search or another folder does not change it.

export type DriveChoice = NonNullable<ComposeIncoming["driveFiles"]>[number];
export type Accept = "photos" | "videos" | "both";
export type Blocked = "photosOnly" | "videosOnly" | "full";

type Candidate = Pick<LibraryFile, "driveFileId" | "name" | "kind">;

/** Why this file cannot be added to the choice, or null. A chosen file can always be taken out again. */
export function whyBlocked(file: Candidate, chosen: readonly DriveChoice[], accept: Accept, max: number): Blocked | null {
  if (chosen.some(item => item.driveFileId === file.driveFileId)) return null;
  if (accept === "photos" && file.kind !== "image") return "photosOnly";
  if (accept === "videos" && file.kind !== "video") return "videosOnly";
  // Where only one can be chosen, choosing another takes its place.
  return max !== 1 && chosen.length >= max ? "full" : null;
}

/** The choice after this file is tapped. */
export function toggleChoice(chosen: readonly DriveChoice[], file: Candidate, accept: Accept, max: number): DriveChoice[] {
  const without = chosen.filter(item => item.driveFileId !== file.driveFileId);
  if (without.length < chosen.length) return without;
  if (whyBlocked(file, chosen, accept, max)) return without;
  const picked = { driveFileId: file.driveFileId, name: file.name, kind: file.kind };
  return max === 1 ? [picked] : [...without, picked];
}
