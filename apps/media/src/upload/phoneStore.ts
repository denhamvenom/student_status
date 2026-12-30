import type { ConvexReactClient } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { currentUser } from "./liveUploads";
import { createPhoneUploads, type PhoneUploads } from "./phoneUploads";

// The one store of phone uploads, made for the Convex client the first time a screen asks for it. It lives as long as the page, so an upload goes on
// when the screen that started it closes. While one is on its way, closing or reloading the page is asked about in the browser's own words. This
// listener is added long after main.tsx's guardSignOut has added its own, which stops the event while signing out, so it never holds that up.

const stores = new WeakMap<ConvexReactClient, PhoneUploads>();

/** Who a new upload is for. Read as the call is made, so one that is sent late still names the person it was made for. */
const forWhom = () => (currentUser() as Id<"appUsers"> | null) ?? undefined;

const UNDER_WAY: ReadonlySet<string> = new Set(["waiting", "preparing", "sending", "finishing"]);

export function phoneStore(convex: ConvexReactClient, page: Pick<Window, "addEventListener"> = window): PhoneUploads {
  const made = stores.get(convex);
  if (made) return made;
  const { library, uploads } = api.media;
  const store = createPhoneUploads({
    uploadPhoto: args => convex.action(library.uploadPhoto, { ...args, as: forWhom() }),
    videos: {
      start: (args: FunctionArgs<typeof uploads.start>) => convex.action(uploads.start, { ...args, as: forWhom() }),
      partUrls: (args: FunctionArgs<typeof uploads.partUrls>) => convex.action(uploads.partUrls, args),
      recordPart: (args: FunctionArgs<typeof uploads.recordPart>) => convex.mutation(uploads.recordPart, args),
      complete: (args: FunctionArgs<typeof uploads.complete>) => convex.action(uploads.complete, args),
      abort: (args: FunctionArgs<typeof uploads.abort>) => convex.action(uploads.abort, args),
    },
    // Loaded only when there is a photo, so a video alone never downloads the engine.
    preparePhonePhoto: async (photo, signal) => (await import("../graphics")).preparePhonePhoto(photo, signal),
    openUploads: () => convex.query(uploads.mine, {}),
    myAssets: args => convex.query(library.myAssets, args),
    asset: assetId => convex.query(library.asset, { assetId }),
  });
  page.addEventListener("beforeunload", event => {
    if (store.getSnapshot().uploads.some(upload => UNDER_WAY.has(upload.state.status))) event.preventDefault();
  });
  stores.set(convex, store);
  return store;
}
