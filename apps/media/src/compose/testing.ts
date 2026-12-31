import type { Id } from "../../../../convex/_generated/dataModel";
import type { Asset, PostFile } from "./files";
import { emptyWords, type PostContent, type PostEvent, type Words } from "./post";

// Made-up posts, files and answers for the tests of this folder.

export const id = <Table extends "posts" | "mediaAssets" | "mediaVariants" | "directoryOrgs" | "events" | "captionTemplates">(text: string) => text as Id<Table>;

export const asset = (name: string, extra: Partial<Asset> = {}): Asset => ({
  id: id("a-" + name), source: "drive", name, kind: "image", mimeType: "image/jpeg", state: "ready", message: null, bytes: 1000, width: 1000, height: 1000, durationMs: null, createdAt: 0, previewUrl: "u-" + name, countsFrom: null, phoneUpload: null, ...extra,
});
export const videoAsset = (name: string, extra: Partial<Asset> = {}) => asset(name, { kind: "video", mimeType: "video/mp4", durationMs: 30_000, previewUrl: null, ...extra });

export const file = (name: string, extra: Partial<PostFile> = {}): PostFile => ({ key: name, name, kind: "image", driveFileId: null, assetId: id("a-" + name), asset: asset(name), pictures: {}, coverMs: null, failure: null, upload: null, cutOff: null, replaces: null, ...extra });
export const readyPhoto = (name: string) => file(name, { pictures: { ig_feed: { variantId: id("v-" + name), url: "", width: 1000, height: 1000 } } });
export const readyVideo = (name: string, extra: Partial<Asset> = {}) => file(name, { kind: "video", asset: videoAsset(name, extra) });

export const words = (extra: Partial<Words> = {}): Words => ({ ...emptyWords(), ...extra });
/** Friday, January 8, 2027, 9:00 am Central. */
export const kickoff: PostEvent = { eventId: id("kickoff"), name: "Kickoff", startsAt: Date.UTC(2027, 0, 8, 15), destination: "Arena", locationType: "inPerson", allDay: false };

export const content = (caption: string): PostContent => ({ type: "post", caption, facebookCaption: null, items: [], tags: [], platforms: ["instagram", "facebook"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null });

/** Calls that wait until the test answers them, in the order they were made. */
export function calls<Args extends unknown[], Result>() {
  const made: Array<{ args: Args; resolve: (result: Result) => Promise<void>; reject: (error: unknown) => Promise<void> }> = [];
  const call = (...args: Args) => new Promise<Result>((resolve, reject) => {
    made.push({ args, resolve: async result => { resolve(result); await settled(); }, reject: async error => { reject(error as Error); await settled(); } });
  });
  return { call, made };
}

/** Lets every promise that can go on do so. */
export async function settled() { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }
