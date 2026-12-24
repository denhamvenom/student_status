import { createStore } from "zustand/vanilla";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Asset, FileWork } from "../compose/files";
import type { PictureUse } from "../graphics";
import { graphics as copy } from "./copy";

// The library pictures of the graphic on screen. Each is loaded and opened once, however many layers use it, and closed when none does.

/** Says in words what is wrong with a picture. `gone` is one that trying again can't bring back. */
export class PictureError extends Error {
  constructor(message: string, readonly gone: boolean) { super(message); }
}

export type PictureWork = Pick<FileWork, "copy" | "watch"> & {
  load: (url: string, signal: AbortSignal) => Promise<Blob>;
  open: (picture: Blob, use: PictureUse, signal: AbortSignal) => Promise<ImageBitmap>;
  explain: (error: unknown, during: "copy" | "prepare") => string;
};

/** Waits until the team's copy of a picture is ready. */
export function readyAsset(watch: FileWork["watch"], assetId: Id<"mediaAssets">, signal: AbortSignal): Promise<Asset> {
  return new Promise((resolve, reject) => {
    const over = new AbortController();
    const end = (answer: () => void) => { if (!over.signal.aborted) { over.abort(); answer(); } };
    // The first answer can come before `watch` returns.
    const stop = watch(assetId, asset => {
      if (!asset) end(() => reject(new PictureError(copy.pictureGone, true)));
      else if (asset.state === "failed") end(() => reject(new PictureError(asset.message ?? copy.pictureGone, true)));
      else if (asset.state === "ready") end(() => resolve(asset));
    }, error => end(() => reject(error as Error)));
    if (over.signal.aborted) { stop(); return; }
    over.signal.addEventListener("abort", stop, { once: true });
    const cancel = () => end(() => reject(new Error("stopped")));
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function loadPicture({ watch, load }: Pick<PictureWork, "watch" | "load">, assetId: Id<"mediaAssets">, signal: AbortSignal): Promise<{ asset: Asset; picture: Blob }> {
  const asset = await readyAsset(watch, assetId, signal);
  if (!asset.previewUrl) throw new PictureError(copy.pictureGone, true);
  return { asset, picture: await load(asset.previewUrl, signal) };
}

/** Copies a chosen Drive file for the team and waits for it. A cut-out needs a PNG: only that can be see-through. */
export async function takePicture({ copy: copyFile, watch }: Pick<PictureWork, "copy" | "watch">, driveFileId: string, use: PictureUse, signal: AbortSignal): Promise<Id<"mediaAssets">> {
  const assetId = await copyFile(driveFileId);
  const asset = await readyAsset(watch, assetId, signal);
  if (use === "cutout" && asset.mimeType !== "image/png") throw new PictureError(copy.pngOnly, false);
  return assetId;
}

export const wordsFor = (work: Pick<PictureWork, "explain">, error: unknown, during: "copy" | "prepare") => (error instanceof PictureError ? error.message : work.explain(error, during));

export type PictureView = { status: "loading" | "ready"; name: string | null } | { status: "gone" | "failed"; name: null; message: string };

export function createPictures(work: PictureWork) {
  const store = createStore<{ views: ReadonlyMap<string, PictureView> }>(() => ({ views: new Map() }));
  /** Always what is open now, so a drawing that began earlier never uses a closed picture. */
  const open = new Map<string, ImageBitmap>();
  const running = new Map<string, { use: PictureUse; stop: AbortController }>();
  let wanted: ReadonlyMap<string, PictureUse> = new Map();
  let started = false;
  let last: Promise<unknown> = Promise.resolve();

  const show = (id: string, view: PictureView | null) => store.setState(({ views }) => {
    const next = new Map(views);
    if (view) next.set(id, view); else next.delete(id);
    return { views: next };
  });

  function drop(id: string) {
    running.get(id)?.stop.abort();
    running.delete(id);
    open.get(id)?.close();
    open.delete(id);
  }

  function advance() {
    for (const [id, { use }] of running) {
      const now = started ? wanted.get(id) : undefined;
      // One opened as a cut-out is whole, so it serves as a background too.
      if (!now || (now === "cutout" && use === "photo")) { drop(id); show(id, null); }
    }
    if (!started) return;
    for (const [id, use] of wanted) if (!running.has(id)) void begin(id, use);
  }

  async function begin(id: string, use: PictureUse) {
    const stop = new AbortController(), { signal } = stop;
    running.set(id, { use, stop });
    show(id, { status: "loading", name: null });
    try {
      // One large picture in memory at a time: several are too much for a phone.
      const mine = last.then(async () => {
        if (signal.aborted) return null;
        const { asset, picture } = await loadPicture(work, id as Id<"mediaAssets">, signal);
        return { name: asset.name, bitmap: await work.open(picture, use, signal) };
      });
      last = mine.catch(() => undefined);
      const done = await mine;
      if (!done) return;
      if (signal.aborted) { done.bitmap.close(); return; }
      open.set(id, done.bitmap);
      show(id, { status: "ready", name: done.name });
    } catch (error) {
      if (!signal.aborted) show(id, { status: error instanceof PictureError && error.gone ? "gone" : "failed", name: null, message: wordsFor(work, error, "prepare") });
    }
  }

  return {
    store,
    open: open as ReadonlyMap<string, ImageBitmap>,
    start() { started = true; advance(); },
    /** Closes every picture. `start` opens the wanted ones again. */
    stop() { started = false; advance(); },
    want(uses: ReadonlyMap<string, PictureUse>) { wanted = uses; advance(); },
    retry(id: string) { drop(id); advance(); },
  };
}
