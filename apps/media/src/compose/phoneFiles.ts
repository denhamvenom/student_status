import { canStop, type PhoneUpload, type PhoneUploads, type PhoneUploadsSnapshot } from "../upload/phoneUploads";
import { upload as uploadWords } from "../copy";
import { compose as copy } from "./copy";
import type { PostFile } from "./files";

// How a photo or video from this phone follows the upload store. Plain functions over one file of the post: files.ts calls them whenever the files or
// the store change. A tile is tied to its upload by the store's id while this page has it, and otherwise by the asset, as when a draft is opened again.
// A video of a draft that the store does not have and the server still calls "uploading" was cut off by a reload.

/** The same file when nothing changed, so a change can be told apart by identity. */
function changed(file: PostFile, next: PostFile): PostFile {
  const same = file.assetId === next.assetId && file.asset === next.asset
    && file.upload?.id === next.upload?.id && file.upload?.state === next.upload?.state
    && file.failure?.message === next.failure?.message && file.failure?.again === next.failure?.again
    && file.cutOff?.sessionId === next.cutOff?.sessionId && file.cutOff?.canResume === next.cutOff?.canResume;
  return same ? file : next;
}

function follow(file: PostFile, entry: PhoneUpload): PostFile {
  const { id, state, assetId } = entry;
  // What was known about another asset says nothing about this one.
  const asset = assetId === file.assetId ? file.asset : null;
  const tied = { ...file, assetId, asset, cutOff: null, upload: { id, state } };
  switch (state.status) {
    case "added": return changed(file, { ...tied, upload: null, failure: null });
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
  return changed(file, { ...file, cutOff: { sessionId: open?.sessionId ?? null, canResume: open?.canResume ?? false } });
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

/** Where a file from this phone is, as its tile says it and as it is read out. The percent is only shown: it is not a change worth reading. */
export function progressWords(file: PostFile): { shown: string; said: string } | null {
  const both = (words: string) => ({ shown: words, said: words });
  if (file.failure) return null;
  if (!file.upload) return file.asset?.source === "upload" && file.asset.state === "checking" ? both(copy.phone.checking) : null;
  const { state } = file.upload;
  switch (state.status) {
    case "waiting": return both(copy.phone.inLine);
    case "preparing": return both(copy.file.preparing);
    case "sending": return state.parts ? { shown: copy.phone.sendingPercent(Math.floor((state.parts.sent / state.parts.total) * 100)), said: copy.phone.sending } : both(copy.phone.sending);
    case "finishing": return both(copy.phone.checking);
    case "added": case "failed": case "stopped": return null;
    default: { const unreachable: never = state; throw new Error(`Unknown state: ${String(unreachable)}`); }
  }
}
