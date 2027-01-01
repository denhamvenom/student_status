import { uploadMessage } from "../../../../convex/lib/mediaUpload";
import { canStop, type PhoneUpload, type PhoneUploadCode, type PhoneUploads, type PhoneUploadsSnapshot } from "../upload/phoneUploads";
import { upload as uploadWords } from "../copy";
import { compose as copy } from "./copy";
import type { Asset, PostFile } from "./files";

// How a photo or video from this phone follows the upload store. Plain functions over one file of the post: files.ts calls them whenever the files or
// the store change. A tile is tied to its upload by the store's id while this page has it, and otherwise by the asset, as when a draft is opened again.
// A video of a draft that the store does not have and the server still calls "uploading" was cut off by a reload.

/** The same file when nothing changed, so a change can be told apart by identity. */
function changed(file: PostFile, next: PostFile): PostFile {
  const same = file.assetId === next.assetId && file.asset === next.asset
    && file.upload?.id === next.upload?.id && file.upload?.state === next.upload?.state
    && file.failure?.message === next.failure?.message && file.failure?.again === next.failure?.again
    && file.cutOff?.sessionId === next.cutOff?.sessionId && file.cutOff?.canResume === next.cutOff?.canResume && file.cutOff?.completing === next.cutOff?.completing;
  return same ? file : next;
}

function follow(file: PostFile, entry: PhoneUpload): PostFile {
  const { id, state, assetId } = entry;
  // What was known about another asset says nothing about this one.
  const asset = assetId === file.assetId ? file.asset : null;
  const tied = { ...file, assetId, asset, cutOff: null, upload: { id, state } };
  switch (state.status) {
    // It stays tied until its asset is here to be shown, so the tile goes on saying that it is being checked.
    // A failure of the upload itself is over now. One that came from watching the asset stays, or the watch would start again and again.
    case "added": return changed(file, { ...tied, upload: asset ? null : tied.upload, failure: file.upload?.state.status === "added" ? file.failure : null });
    case "failed": return changed(file, { ...tied, failure: { message: state.message, again: state.canRetry } });
    case "stopped": return changed(file, { ...tied, failure: { message: file.kind === "video" ? uploadWords.stopped : copy.phone.photoStopped, again: true } });
    case "waiting": case "preparing": case "sending": case "finishing": return changed(file, { ...tied, failure: null });
    default: { const unreachable: never = state; throw new Error(`Unknown state: ${String(unreachable)}`); }
  }
}

/** The file as the store has it now. */
export function linked(file: PostFile, { uploads, unfinished, list }: PhoneUploadsSnapshot): PostFile {
  if (file.upload) {
    const entry = uploads.find(other => other.id === file.upload?.id);
    // Gone only when the person signed out, and then this screen goes too.
    return entry ? follow(file, entry) : file;
  }
  if (!file.assetId || file.asset?.state !== "uploading") return file.cutOff ? { ...file, cutOff: null } : file;
  const entry = uploads.find(other => other.assetId === file.assetId);
  if (entry) return follow(file, entry);
  if (list !== "read") return file;
  const open = unfinished.find(other => other.assetId === file.assetId);
  return changed(file, { ...file, cutOff: { sessionId: open?.sessionId ?? null, canResume: open?.canResume ?? false, completing: open?.completing ?? false } });
}

/** Whether taking this tile out ends an upload on the server: a video that can't be carried on here, and that the server still holds. */
export const endsUpload = ({ cutOff }: Pick<PostFile, "cutOff">) => cutOff !== null && !cutOff.canResume && !cutOff.completing && cutOff.sessionId !== null;

/** The server's sentences that offer Try again. A file that is already failed offers only Remove. */
const OFFERS_TRY_AGAIN: ReadonlySet<string> = new Set((["size_mismatch", "upload_expired", "storage", "network", "unknown"] as const).map(uploadMessage));

/** Why a file that the server gave up on is not in the post. */
export function assetFailure({ source, message }: Pick<Asset, "source" | "message">, gone: string): string {
  if (source === "upload" && message !== null && OFFERS_TRY_AGAIN.has(message)) return copy.phone.lost;
  return message ?? gone;
}

/** The reasons that have words of their own. Any other says only that the file couldn’t be used. */
const NOT_REPLACED: Partial<Record<PhoneUploadCode, string>> = {
  type_not_allowed: copy.phone.notReplaced.type_not_allowed,
  too_large: copy.phone.notReplaced.too_large,
  file_too_large: copy.phone.notReplaced.file_too_large,
  unreadable: copy.phone.notReplaced.other,
  bad_header: copy.phone.notReplaced.other,
  bad_dimensions: copy.phone.notReplaced.bad_dimensions,
  too_many_pixels: copy.phone.notReplaced.too_many_pixels,
  unsupported: copy.phone.notReplaced.unsupported,
  phone_upload_off: copy.phone.notReplaced.phone_upload_off,
};

/** Why a replacement from this phone came to nothing. Said once, when the good file is back on the tile. */
export function notReplacedWords({ upload, failure }: PostFile): string {
  const words = copy.phone.notReplaced;
  if (upload?.state.status === "failed") return NOT_REPLACED[upload.state.code] ?? words.refused;
  // Turned down after it arrived: only the sentence is known.
  if (failure?.message === uploadMessage("bad_header")) return words.other;
  if (failure?.message === uploadMessage("too_large")) return words.too_large;
  if (failure?.message === copy.phone.lost) return words.lost;
  return words.refused;
}

/** A tile that was taken out stops its upload. A photo already on its way can't be stopped, and nothing else happens. */
export function release(store: PhoneUploads, id: string): void {
  const entry = store.getSnapshot().uploads.find(other => other.id === id);
  if (entry && (canStop(entry) || entry.state.status === "failed")) store.stop(id);
}

/** A tile that comes back (Undo) after its upload was stopped: it starts again, so what it had on the server is forgotten. */
export function restored(file: PostFile, { uploads }: PhoneUploadsSnapshot): PostFile | null {
  const entry = file.upload && uploads.find(other => other.id === file.upload?.id);
  if (!entry || entry.state.status !== "stopped") return null;
  return { ...file, upload: { id: entry.id, state: { status: "waiting" } }, failure: null, assetId: null, asset: null };
}

/** An upload that can't move without a connection. A photo is prepared on the phone itself. */
const waitsForConnection = ({ upload, failure }: PostFile) => !failure && (upload?.state.status === "waiting" || upload?.state.status === "sending" || upload?.state.status === "finishing");

/**
 * What is said without a connection about the files that wait for it, or null when none does. A photo on its way is one call, which fails and needs
 * Try again, so nothing is promised while one of them is such a photo. A video, and a photo still in line, go on by themselves.
 */
export function offlineWords(files: readonly PostFile[]): string | null {
  const waiting = files.filter(waitsForConnection);
  if (waiting.length === 0) return null;
  return waiting.some(file => file.kind === "image" && file.upload?.state.status === "sending") ? copy.phone.noSignal : copy.phone.offline;
}

/** In line, being prepared or being sent: the page still has to do something, so closing it loses the file. What is only being checked goes on by itself. */
export const needsThisPage = ({ upload, failure }: PostFile) => !failure && (upload?.state.status === "waiting" || upload?.state.status === "preparing" || upload?.state.status === "sending");

/** How far a video is, in whole percent. Null for everything that can't say. */
export function percentOf({ upload, failure }: PostFile): number | null {
  if (failure || upload?.state.status !== "sending" || !upload.state.parts) return null;
  return Math.floor((upload.state.parts.sent / upload.state.parts.total) * 100);
}

/** Where a file from this phone is, as its tile says it. */
export function progressWords(file: PostFile, online: boolean): string | null {
  if (file.failure) return null;
  const offline = online ? null : offlineWords([file]);
  if (offline) return offline;
  if (!file.upload) return file.cutOff?.completing || (file.asset?.source === "upload" && file.asset.state === "checking") ? copy.phone.checking : null;
  const { state } = file.upload;
  switch (state.status) {
    case "waiting": return copy.phone.inLine;
    case "preparing": return copy.file.preparing;
    case "sending": return state.parts ? copy.phone.uploadingPercent(percentOf(file)!) : copy.phone.uploading;
    case "finishing": case "added": return copy.phone.checking;
    case "failed": case "stopped": return null;
    default: { const unreachable: never = state; throw new Error(`Unknown state: ${String(unreachable)}`); }
  }
}
