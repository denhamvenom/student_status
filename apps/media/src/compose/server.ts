import type { ConvexReactClient } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { GraphicsErrorCode } from "../graphics/jobs";
import { userFacingMessage } from "../userFacingMessage";
import { compose as copy } from "./copy";
import type { FileWork } from "./files";
import { graphicsCode } from "./retrying";
import type { PostServer } from "./saving";

// What the New post screen asks of the server and of the picture engine, in the shape saving.ts and files.ts want it.

/** A photo of 25 MB on a slow phone connection still fits. */
const LOAD_LIMIT_MS = 180_000;
/** The live connection drops and returns by itself all the time. Only a longer gap is worth a word. */
const OFFLINE_AFTER_MS = 4000;

/** `returned`: a post that came back with changes is canceled, not deleted. */
export function postServer(convex: ConvexReactClient, returned: boolean): PostServer {
  const { posts } = api.media;
  return {
    create: content => convex.mutation(posts.create, { content }),
    update: (postId, expectedRevision, content) => convex.mutation(posts.updateDraft, { postId, expectedRevision, content }),
    submit: (postId, expectedRevision) => convex.mutation(posts.submit, { postId, expectedRevision }),
    resubmit: (postId, expectedRevision, content) => convex.mutation(posts.resubmit, { postId, expectedRevision, content }),
    remove: (postId, expectedRevision) => convex.mutation(posts.deleteDraft, { postId, expectedRevision }),
    read: postId => convex.query(posts.get, { postId }),
    explain: (error, during) => userFacingMessage(error, { save: copy.save.failed, send: copy.sendFailed, remove: returned ? copy.remove.cancelFailed : copy.remove.failed }[during]),
  };
}

/** The photo itself did not arrive: not a fault of the photo. */
class NotLoadedError extends Error {}

export async function loadPhoto(url: string, signal: AbortSignal): Promise<Blob> {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  const timer = setTimeout(cancel, LOAD_LIMIT_MS);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    // An original can hold the place where it was taken, so it must not stay in the cache of a shared phone.
    const response = await fetch(url, { signal: stop.signal, cache: "no-store" });
    if (!response.ok) throw new NotLoadedError(`HTTP ${response.status}`);
    return await response.blob();
  } catch (error) {
    throw error instanceof NotLoadedError ? error : new NotLoadedError("no answer", { cause: error });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export function pictureWords(code: GraphicsErrorCode): string {
  switch (code) {
    case "file_too_large": case "too_many_pixels": case "bad_dimensions": case "unreadable": case "unsupported": return copy.picture[code];
    case "assets_failed": return copy.pictureNotLoaded;
    case "cancelled": case "refused": case "failed": return copy.picture.other;
    default: { const unreachable: never = code; throw new Error(`Unknown code: ${String(unreachable)}`); }
  }
}

/** `release` lets go of the pictures made here, and of any that is still on its way; call it when the screen closes. `hold` keeps them again. */
export function fileWork(convex: ConvexReactClient): FileWork & { hold: () => void; release: () => void } {
  const { library } = api.media;
  const urls: string[] = [];
  let released = false;
  return {
    copy: async driveFileId => (await convex.action(library.snapshot, { driveFileId })).assetId,
    watch(assetId, onAsset, onError) {
      const live = convex.watchQuery(library.asset, { assetId });
      const look = () => {
        try {
          const asset = live.localQueryResult();
          if (asset !== undefined) onAsset(asset);
        } catch (error) { onError(error); }
      };
      const stop = live.onUpdate(look);
      look();
      return stop;
    },
    async prepare(asset, target, signal) {
      if (!asset.previewUrl) throw new NotLoadedError("no address");
      const photo = await loadPhoto(asset.previewUrl, signal);
      // Loaded only now, so a post without photos never downloads the engine.
      const { preparePhoto } = await import("../graphics").catch((error: unknown) => { throw new NotLoadedError("engine", { cause: error }); });
      const { bytes } = await preparePhoto(photo, target, signal);
      return new Blob([bytes], { type: "image/jpeg" });
    },
    async save(assetId, target, picture) {
      const { variantId, width, height } = await convex.action(library.uploadVariant, { assetId, target, image: await picture.arrayBuffer() });
      const url = URL.createObjectURL(picture);
      if (released) URL.revokeObjectURL(url);
      else urls.push(url);
      return { variantId, url, width, height };
    },
    explain(error, during) {
      const code = graphicsCode(error);
      if (code) return pictureWords(code);
      return userFacingMessage(error, { copy: copy.copyFailed, prepare: copy.pictureNotLoaded, save: copy.pictureNotSaved }[during]);
    },
    gone: copy.gone,
    hold() { released = false; },
    release() { released = true; urls.splice(0).forEach(url => URL.revokeObjectURL(url)); },
  };
}

/** Calls back when the connection is lost or returns. Returns how to stop. */
export function watchOnline(convex: ConvexReactClient, onChange: (online: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (online: boolean) => { clearTimeout(timer); timer = undefined; onChange(online); };
  const look = () => {
    if (!navigator.onLine) settle(false);
    else if (convex.connectionState().isWebSocketConnected) settle(true);
    // One countdown for the whole gap: every new attempt to connect calls this again.
    else timer ??= setTimeout(() => settle(false), OFFLINE_AFTER_MS);
  };
  const stop = convex.subscribeToConnectionState(look);
  window.addEventListener("online", look);
  window.addEventListener("offline", look);
  look();
  return () => {
    stop();
    clearTimeout(timer);
    window.removeEventListener("online", look);
    window.removeEventListener("offline", look);
  };
}
