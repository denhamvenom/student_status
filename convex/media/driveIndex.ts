import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { cleanThumbnail } from "../lib/driveThumbnail";
import {
  cleanFolderName, CURSOR_MEMORY_MS, driveSearchText, folderPathText, INDEX_BATCH, INDEX_LEASE_MS, INDEX_RUN_BUDGET_MS, INDEX_RUN_LIMIT_MS, isSourceType, LOOK_BATCH,
  LOOKS_AT_ONCE, MAX_FEED_TRIES, MAX_FOLDER_PAGES, MAX_FOLDER_TRIES, MAX_INDEX_FOLDERS, MAX_INDEX_RUNS, MAX_LOOK_FAILURES, MAX_PREVIEW_TRIES, MAX_UNMET_LOOKS, NEW_VERSION_WAIT_MS,
  PREVIEW_RETRIES_PER_RUN, previewWaitMs, PURGE_AFTER_MS, SIGN_IN_GRACE_MS, sourceKind, walkWaitMs,
} from "../lib/mediaLibrary";
import { cleanAssetName } from "../lib/mediaUpload";
import { driveIndexErrorCodeValidator, mediaMimeTypeValidator, type DriveIndexErrorCode, type MediaRole } from "../lib/mediaValidators";
import { driveConfigured, DriveFailure, driveFromEnv, MAX_ANCESTRY_LEVELS, type DriveClient, type DriveEntry } from "./drive";

// The Drive index sync (IMPLEMENTATION.md 6.5): it keeps a Convex copy of the team Drive's file list and small previews, so Editors browse and
// search without waiting for Drive. All Drive calls, and the rule about which files belong, are in ./drive.ts. The index is never a publish source.
//
// - `poll` (10 minutes) reads the changes feed from the saved cursor. The feed is a hint: each file in it is looked up live. Whatever the feed
//   cannot settle (a folder that changed, a removal, an entry that names nothing) means a full walk is owed.
// - The full walk lists every folder from the top, and is the source of truth. `nightly` always owes one. The feed is read to its end first, and the
//   cursor for afterwards is taken before the walk begins, so what happens during it is read when it is done.
// - The database says what is next (`nextStep`), and each step is one mutation. So a run can stop or die anywhere, and the next one goes on.
//
// Rules that keep the index right:
// - A change is never passed over: the cursor moves only in the mutation that applied the page or recorded the walk it owes.
// - A file is never hidden merely because a walk did not meet it: Drive's listings can lag behind, and files move while they are read. Each such file
//   is looked up, also when the walk could not take in everything, and only Drive's definite refusal of that file, or of the library's own folder,
//   hides anything. Trouble with the connection, a limit or an answer that makes no sense never does.
// - The library is taken down whole when Drive is switched off here, or when Google has refused the sign-in, or every request, for a day (`forgetBatch`).
// - Nothing may stop the sync for ever. What fails is tried a few times and then passed over with a walk owed, and that walk waits longer each time.
//   An error of our own (`isFault`) is passed over in the same way, and still ends the run as an error, so that a developer sees it.
// - Every write is made under the lease (`holdLease`): a run that lost it writes nothing.
//
// Nothing here logs, and no link, token or Google text is stored.

type Ctx = QueryCtx | MutationCtx;
type State = Doc<"driveIndexState">;
type Walk = NonNullable<State["walk"]>;
type WalkFolder = Pick<Doc<"driveFolders">, "folderId" | "name" | "path" | "depth">;

/** The deepest folder that is listed. The files in it are as deep as `openFile` allows. */
const DEEPEST_FOLDER = MAX_ANCESTRY_LEVELS - 1;

const fileFacts = v.object({
  driveFileId: v.string(), driveId: v.string(), name: v.string(), folderId: v.string(), folderPath: v.string(), mimeType: mediaMimeTypeValidator, bytes: v.number(),
  md5: v.string(), modifiedTime: v.number(), width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()),
});
/**
 * What Drive says about one item now. `file`: in the library, with the name and depth of its folder. `folder`: a folder in the library. `other`: in the library, but not a photo or
 * video we take. `out`: not in the library, for certain. `unclear`: Drive gave no usable answer, so nothing may be concluded.
 */
const itemValidator = v.union(
  v.object({ kind: v.literal("file"), id: v.string(), file: fileFacts, folderName: v.string(), folderDepth: v.number() }),
  v.object({ kind: v.literal("folder"), id: v.string(), name: v.string(), path: v.string(), depth: v.number() }),
  v.object({ kind: v.literal("other"), id: v.string() }),
  v.object({ kind: v.literal("out"), id: v.string() }),
  v.object({ kind: v.literal("unclear"), id: v.string(), code: driveIndexErrorCodeValidator }),
);
type Item = Infer<typeof itemValidator>;

/** Every step answers "lost" when the lease is no longer this run's: it wrote nothing and the run ends. */
const stepResult = v.union(v.literal("ok"), v.literal("lost"));

const readState = (ctx: Ctx) => ctx.db.query("driveIndexState").withIndex("by_key", q => q.eq("key", "media")).unique();
const isHeld = (state: State | null, leaseId: string, now: number): state is State => state?.leaseId === leaseId && state.leaseUntil !== undefined && state.leaseUntil > now;

/** The state, when this run still holds the lease (which is renewed), else null: the caller must then write nothing. */
async function holdLease(ctx: MutationCtx, leaseId: string): Promise<State | null> {
  const state = await readState(ctx);
  const now = Date.now();
  if (!isHeld(state, leaseId, now)) return null;
  await ctx.db.patch(state._id, { leaseUntil: now + INDEX_LEASE_MS });
  return state;
}

// ---------- Rows ----------

const fileRow = (ctx: Ctx, driveFileId: string) => ctx.db.query("driveFiles").withIndex("by_driveFileId", q => q.eq("driveFileId", driveFileId)).unique();
const folderRow = (ctx: Ctx, folderId: string) => ctx.db.query("driveFolders").withIndex("by_folderId", q => q.eq("folderId", folderId)).unique();

const NO_PICTURE = { thumbStorageId: undefined, thumbWidth: undefined, thumbHeight: undefined, thumbState: "none", thumbTries: 0, thumbAfter: 0 } as const;
async function deletePicture(ctx: MutationCtx, storageId: Id<"_storage"> | undefined): Promise<void> {
  if (storageId && await ctx.db.system.get("_storage", storageId)) await ctx.storage.delete(storageId);
}

/** Writes what Drive says about a file in the library, and shows it. A new version, or a file that comes back, starts without a preview; a new version waits for it. */
async function showFile(ctx: MutationCtx, file: Infer<typeof fileFacts>, seenWalk: number): Promise<void> {
  const facts = {
    ...file, kind: sourceKind(file.mimeType), width: file.width ?? undefined, height: file.height ?? undefined, durationMs: file.durationMs ?? undefined,
    searchText: driveSearchText(file.name, file.folderPath), removed: false, purgeAfter: undefined, seenWalk, indexedAt: Date.now(),
  };
  const row = await fileRow(ctx, file.driveFileId);
  if (!row) {
    await ctx.db.insert("driveFiles", { ...facts, ...NO_PICTURE });
    return;
  }
  const changed = row.md5 !== file.md5, fresh = row.removed || changed;
  if (fresh) await deletePicture(ctx, row.thumbStorageId);
  await ctx.db.patch(row._id, fresh ? { ...facts, ...NO_PICTURE, thumbAfter: changed ? Date.now() + NEW_VERSION_WAIT_MS : 0 } : facts);
}

/** Hides a file and deletes its preview, in one go. The row itself is deleted later (`purge`). */
async function hideRow(ctx: MutationCtx, row: Doc<"driveFiles">): Promise<void> {
  await deletePicture(ctx, row.thumbStorageId);
  await ctx.db.patch(row._id, { ...NO_PICTURE, removed: true, purgeAfter: Date.now() + PURGE_AFTER_MS });
}
/** Hides the file if it is shown. Says whether it was. */
async function hideFile(ctx: MutationCtx, driveFileId: string): Promise<boolean> {
  const row = await fileRow(ctx, driveFileId);
  if (!row || row.removed) return false;
  await hideRow(ctx, row);
  return true;
}
/** Hides one batch of everything that is shown. True when there may be more. */
async function hideBatch(ctx: MutationCtx): Promise<boolean> {
  const rows = await ctx.db.query("driveFiles").withIndex("by_removed_and_modifiedTime", q => q.eq("removed", false)).take(INDEX_BATCH);
  for (const row of rows) await hideRow(ctx, row);
  return rows.length === INDEX_BATCH;
}
/** Drive gave no usable answer about this file: the row stays as it is, and the walk counts it as met. */
async function keepFile(ctx: MutationCtx, driveFileId: string, seenWalk: number): Promise<void> {
  const row = await fileRow(ctx, driveFileId);
  if (row && !row.removed) await ctx.db.patch(row._id, { seenWalk });
}

/** What is known about one library and has to go with it. */
const NO_LIBRARY = {
  libraryKey: undefined, pageToken: undefined, walk: undefined, walkFailures: 0, walkProblem: undefined, lastFullSyncAt: undefined, lastChangesAt: undefined,
  feedFailures: undefined, cursorRefusals: undefined, cursorRefusedAt: undefined,
} as const;
/**
 * Takes down one batch: every file is hidden with its preview deleted, then the folders go, then the library itself is forgotten, so whatever comes next
 * starts with a full walk. A full walk is owed from the first batch on, because taking down can be broken off. True when there is more to do.
 */
async function forgetBatch(ctx: MutationCtx, state: State): Promise<boolean> {
  await ctx.db.patch(state._id, { pageToken: undefined, walk: undefined, walkDueAt: Date.now() });
  if (await hideBatch(ctx)) return true;
  const folders = await ctx.db.query("driveFolders").withIndex("by_path").take(INDEX_BATCH);
  for (const folder of folders) await ctx.db.delete(folder._id);
  if (folders.length === INDEX_BATCH) return true;
  await ctx.db.patch(state._id, NO_LIBRARY);
  return false;
}

// ---------- Starting a sync ----------

/**
 * Takes the lease and schedules a run, unless Drive is not set up here (nothing is written then) or a sync is under way. `full` also owes a full
 * walk, which a sync under way does before or after its own. An expired lease is taken over with everything it still owed.
 */
export async function startSync(ctx: MutationCtx, full: boolean): Promise<"off" | "busy" | "started"> {
  if (!driveConfigured(env)) return "off";
  const state = await readState(ctx);
  const now = Date.now();
  const owed = full ? { walkDueAt: now } : {};
  if (state?.leaseUntil !== undefined && state.leaseUntil > now) {
    if (full) await ctx.db.patch(state._id, owed);
    return "busy";
  }
  const leaseId = crypto.randomUUID();
  const lease = { leaseId, leaseUntil: now + INDEX_LEASE_MS };
  if (state) await ctx.db.patch(state._id, { ...lease, ...owed });
  else await ctx.db.insert("driveIndexState", { key: "media", walkNumber: 0, walkDueAt: now, walkFailures: 0, rootRefused: false, ...lease });
  await ctx.scheduler.runAfter(0, internal.media.driveIndex.run, { leaseId, run: 1, walked: false });
  return "started";
}

/**
 * Drive is not set up here (any more). What was indexed is taken down batch by batch, and a sync under way loses its lease. False when nothing was
 * ever indexed here: then nothing is written or scheduled. Once all is gone, this only reads.
 */
async function switchOff(ctx: MutationCtx): Promise<boolean> {
  const state = await readState(ctx);
  if (!state) return false;
  if (state.libraryKey === undefined && state.leaseId === undefined) return true;
  await ctx.db.patch(state._id, { leaseId: undefined, leaseUntil: undefined, rootRefused: false, signInRefusedAt: undefined, lastErrorCode: undefined });
  if (await forgetBatch(ctx, state)) await ctx.scheduler.runAfter(0, internal.media.driveIndex.takeDown, {});
  return true;
}

/** The next batch of `switchOff`. When Drive has been set up again meanwhile, the walk that is owed brings everything back. */
export const takeDown = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => { if (!driveConfigured(env)) await switchOff(ctx); return null; },
});

/** Cron target, every 10 minutes. */
export const poll = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => { if (await startSync(ctx, false) === "off") await switchOff(ctx); return null; },
});

/** Cron target, once a night: a full walk whatever the feed said, and the rows of files that left the library a week ago. */
export const nightly = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    if (await startSync(ctx, true) !== "off" || await switchOff(ctx)) await ctx.scheduler.runAfter(0, internal.media.driveIndex.purge, {});
    return null;
  },
});

// ---------- What is next ----------

const nextStepValidator = v.union(
  v.object({ kind: v.literal("lost") }),
  v.object({ kind: v.literal("startWalk") }),
  v.object({ kind: v.literal("folder"), folderId: v.string(), pageToken: v.union(v.string(), v.null()) }),
  v.object({ kind: v.literal("unmet"), ids: v.array(v.string()) }),
  v.object({ kind: v.literal("finishWalk") }),
  v.object({ kind: v.literal("changes"), pageToken: v.string() }),
  v.object({ kind: v.literal("previews") }),
);
type NextStep = Infer<typeof nextStepValidator>;

const unmetRows = (ctx: Ctx, walkNumber: number) => ctx.db.query("driveFiles").withIndex("by_removed_and_seenWalk", q => q.eq("removed", false).lt("seenWalk", walkNumber));
const queuedFolder = (ctx: Ctx, walkNumber: number) => ctx.db.query("driveFolders").withIndex("by_seenWalk_and_state", q => q.eq("seenWalk", walkNumber).eq("state", "queued")).first();

/** Whether files this walk did not meet are still looked up. In a complete walk all of them are; else only so many, and none once the connection failed. */
const looksOn = ({ problem, looks = 0, looksOff }: Walk) => !looksOff && (problem === undefined || looks < MAX_UNMET_LOOKS);

/**
 * Read off the database alone, so it is the same for the run that began the work and the one that takes it over. `walked`: this sync has already
 * begun a full walk, so another one that is owed waits for the next timer instead of running round and round. `caughtUp`: the feed was read to its end.
 */
export const nextStep = internalQuery({
  args: { leaseId: v.string(), now: v.number(), walked: v.boolean(), caughtUp: v.boolean() },
  returns: nextStepValidator,
  handler: async (ctx, args): Promise<NextStep> => {
    const state = await readState(ctx);
    if (!isHeld(state, args.leaseId, args.now)) return { kind: "lost" };
    if (state.walk) {
      const folder = await queuedFolder(ctx, state.walkNumber);
      if (folder) return { kind: "folder", folderId: folder.folderId, pageToken: folder.pageToken ?? null };
      const unmet = looksOn(state.walk) ? await unmetRows(ctx, state.walkNumber).take(LOOK_BATCH) : [];
      return unmet.length > 0 ? { kind: "unmet", ids: unmet.map(row => row.driveFileId) } : { kind: "finishWalk" };
    }
    // Before an owed walk too: it begins with a new cursor, and a new file can be in the feed while Drive's listings do not show it yet.
    if (state.pageToken !== undefined && !args.caughtUp) return { kind: "changes", pageToken: state.pageToken };
    return { kind: state.walkDueAt !== undefined && state.walkDueAt <= args.now && !args.walked ? "startWalk" : "previews" };
  },
});

// ---------- The steps' writes ----------

/**
 * First in every run. When the settings now name another drive or folder, nothing indexed before may be shown as this library: it is hidden batch by
 * batch, and only then does the index belong to the new library, which gets a full walk.
 */
export const begin = internalMutation({
  args: { leaseId: v.string(), libraryKey: v.string() },
  returns: v.union(v.literal("ready"), v.literal("clearing"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (state.libraryKey === args.libraryKey) return "ready";
    if (await forgetBatch(ctx, state)) return "clearing";
    await ctx.db.patch(state._id, { libraryKey: args.libraryKey });
    return "ready";
  },
});

/** Drive refuses the library's own top folder: nothing in it may be shown. A walk stays owed, so the first run that can open it brings all back. */
export const refuseRoot = internalMutation({
  args: { leaseId: v.string() },
  returns: v.union(v.literal("more"), v.literal("ok"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    await ctx.db.patch(state._id, { rootRefused: true, walk: undefined, walkDueAt: Date.now() });
    return await hideBatch(ctx) ? "more" : "ok";
  },
});

/** Puts a folder in the walk's queue. False when this walk already has it. */
async function queueFolder(ctx: MutationCtx, walkNumber: number, folder: WalkFolder): Promise<boolean> {
  const row = await folderRow(ctx, folder.folderId);
  if (row?.seenWalk === walkNumber) return false;
  const fields = { ...folder, seenWalk: walkNumber, state: "queued", pageToken: undefined, pages: 0, failures: 0 } as const;
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert("driveFolders", fields);
  return true;
}

/** `walk` after `folder` was put in its queue, inside the walk's bounds. */
async function withFolder(ctx: MutationCtx, walkNumber: number, walk: Walk, folder: WalkFolder): Promise<Walk> {
  if (folder.depth > DEEPEST_FOLDER) return { ...walk, problem: walk.problem ?? "too_deep" };
  if (walk.folders >= MAX_INDEX_FOLDERS) return (await folderRow(ctx, folder.folderId))?.seenWalk === walkNumber ? walk : { ...walk, problem: walk.problem ?? "too_many_folders" };
  return await queueFolder(ctx, walkNumber, folder) ? { ...walk, folders: walk.folders + 1 } : walk;
}

/** The top was opened and `token` is where the feed stands: from here on the walk is what is owed. */
export const startWalk = internalMutation({
  args: { leaseId: v.string(), token: v.string(), rootId: v.string() },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const walkNumber = state.walkNumber + 1;
    await ctx.db.patch(state._id, { walkNumber, walk: { token: args.token, folders: 1 }, walkDueAt: undefined, rootRefused: false });
    await queueFolder(ctx, walkNumber, { folderId: args.rootId, name: "", path: "", depth: 0 });
    return "ok";
  },
});

/** One page of one folder. */
export const saveListing = internalMutation({
  args: {
    leaseId: v.string(), folderId: v.string(), name: v.string(), path: v.string(), depth: v.number(), pageToken: v.union(v.string(), v.null()),
    nextPageToken: v.union(v.string(), v.null()), nameless: v.boolean(), items: v.array(itemValidator),
  },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const listed = await folderRow(ctx, args.folderId);
    if (!state.walk || !listed || listed.seenWalk !== state.walkNumber || listed.state !== "queued" || (listed.pageToken ?? null) !== args.pageToken) return "ok"; // saved before
    let { walk } = state;
    if (args.nameless) walk = { ...walk, problem: walk.problem ?? "unreadable_item" };
    for (const item of args.items) {
      switch (item.kind) {
        case "file": await showFile(ctx, item.file, state.walkNumber); break;
        case "folder": walk = await withFolder(ctx, state.walkNumber, walk, { folderId: item.id, name: item.name, path: item.path, depth: item.depth }); break;
        case "other": await hideFile(ctx, item.id); break;
        case "unclear": {
          await keepFile(ctx, item.id, state.walkNumber);
          // It may be a folder we know. What is in it still has to be met.
          const known = await folderRow(ctx, item.id);
          if (known) walk = await withFolder(ctx, state.walkNumber, walk, { folderId: known.folderId, name: known.name, path: known.path, depth: known.depth });
          break;
        }
        case "out": break; // a listing never says this
        default: { const unreachable: never = item; throw new Error(`Unknown item: ${String(unreachable)}`); }
      }
    }
    const pages = listed.pages + 1;
    const tooLong = args.nextPageToken !== null && pages >= MAX_FOLDER_PAGES;
    if (tooLong) walk = { ...walk, problem: walk.problem ?? "too_many_files" };
    await ctx.db.patch(listed._id, {
      name: args.name, path: args.path, depth: args.depth, pages, pageToken: args.nextPageToken ?? undefined, state: args.nextPageToken === null ? "listed" : tooLong ? "failed" : "queued",
    });
    await ctx.db.patch(state._id, { walk });
    return "ok";
  },
});

/** The folder left the library after it was queued. What was in it is not met by this walk. */
export const dropFolder = internalMutation({
  args: { leaseId: v.string(), folderId: v.string() },
  returns: stepResult,
  handler: async (ctx, args) => {
    if (!await holdLease(ctx, args.leaseId)) return "lost";
    const row = await folderRow(ctx, args.folderId);
    if (row) await ctx.db.delete(row._id);
    return "ok";
  },
});

/**
 * One page of a folder could not be read or saved. `network` ends this run and the next one tries again; `restart` (Drive refused its own page token)
 * lists the folder from the beginning; `fault` (an error of our own) tries again at once. After MAX_FOLDER_TRIES, or at once for an answer that makes
 * no sense, the walk goes on without the folder and is owed again.
 */
export const folderTrouble = internalMutation({
  args: { leaseId: v.string(), folderId: v.string(), pageToken: v.union(v.string(), v.null()), trouble: v.union(v.literal("network"), v.literal("unknown"), v.literal("restart"), v.literal("fault")) },
  returns: v.union(v.literal("ok"), v.literal("stop"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const row = await folderRow(ctx, args.folderId);
    if (!state.walk || !row || row.state !== "queued" || (row.pageToken ?? null) !== args.pageToken) return "ok"; // the page was saved after all
    const failures = row.failures + 1;
    if (args.trouble !== "unknown" && failures < MAX_FOLDER_TRIES) {
      await ctx.db.patch(row._id, args.trouble === "restart" ? { failures, pageToken: undefined, pages: 0 } : { failures });
      return args.trouble === "network" ? "stop" : "ok";
    }
    await ctx.db.patch(row._id, { failures, state: "failed" });
    await ctx.db.patch(state._id, { walk: { ...state.walk, problem: state.walk.problem ?? (args.trouble === "network" ? "network" : "unknown") } });
    return "ok";
  },
});

/**
 * Files the walk did not meet, each looked up live: gone is hidden, still there is kept, and no answer keeps the file and spoils the walk. A file in a
 * folder that no listing showed brings that folder into this walk, and the walk is owed again, because a listing left something out. `gaveUp`: the
 * connection failed, so `items` holds only the files that were asked, with or without an answer, and the rest is not asked.
 */
export const settleUnmet = internalMutation({
  args: { leaseId: v.string(), items: v.array(itemValidator), gaveUp: v.boolean() },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (!state.walk) return "ok";
    let walk: Walk = { ...state.walk, looks: (state.walk.looks ?? 0) + args.items.length };
    if (args.gaveUp) walk = { ...walk, looksOff: true, problem: walk.problem ?? "network" };
    for (const item of args.items) {
      if (item.kind === "file") {
        await showFile(ctx, item.file, state.walkNumber);
        if ((await folderRow(ctx, item.file.folderId))?.seenWalk === state.walkNumber) continue;
        walk = await withFolder(ctx, state.walkNumber, walk, { folderId: item.file.folderId, name: item.folderName, path: item.file.folderPath, depth: item.folderDepth });
        walk = { ...walk, problem: walk.problem ?? "unlisted_folder" };
      } else if (item.kind === "unclear") {
        await keepFile(ctx, item.id, state.walkNumber);
        walk = { ...walk, problem: walk.problem ?? item.code };
      } else {
        await hideFile(ctx, item.id);
      }
    }
    await ctx.db.patch(state._id, { walk });
    return "ok";
  },
});

/**
 * Ends the walk, once nothing of it is left to do: the feed goes on from the cursor taken before it. A walk with a problem is owed again after a wait, in the same
 * write, because the changes between the two cursors were only covered by it.
 */
export const finishWalk = internalMutation({
  args: { leaseId: v.string() },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const { walk, walkNumber } = state;
    if (!walk || await queuedFolder(ctx, walkNumber)) return "ok";
    const now = Date.now();
    if (walk.problem !== undefined) {
      const walkFailures = state.walkFailures + 1;
      await ctx.db.patch(state._id, {
        pageToken: walk.token, feedFailures: undefined, walk: undefined, walkFailures, walkProblem: walk.problem, walkDueAt: Math.min(state.walkDueAt ?? Infinity, now + walkWaitMs(walkFailures)),
      });
      return "ok";
    }
    if (await unmetRows(ctx, walkNumber).first()) return "ok";
    const gone = await ctx.db.query("driveFolders").withIndex("by_seenWalk_and_state", q => q.lt("seenWalk", walkNumber)).take(INDEX_BATCH);
    for (const folder of gone) await ctx.db.delete(folder._id);
    if (gone.length === INDEX_BATCH) return "ok"; // more to delete: this step comes round again
    await ctx.db.patch(state._id, { pageToken: walk.token, feedFailures: undefined, walk: undefined, walkFailures: 0, walkProblem: undefined, lastFullSyncAt: now });
    return "ok";
  },
});

/** One page of the changes feed: what it led to, the walk it owes and the cursor, in one write. */
export const saveChanges = internalMutation({
  args: { leaseId: v.string(), pageToken: v.string(), nextToken: v.string(), caughtUp: v.boolean(), owesWalk: v.boolean(), items: v.array(itemValidator) },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (state.pageToken !== args.pageToken) return "ok"; // saved before
    let owes = args.owesWalk, unlisted = false;
    for (const item of args.items) {
      switch (item.kind) {
        case "file":
          await showFile(ctx, item.file, state.walkNumber);
          unlisted ||= !await folderRow(ctx, item.file.folderId);
          break;
        // The feed names a folder that moved, was renamed or shared, but not what is in it.
        case "folder": owes = true; break;
        case "other": await hideFile(ctx, item.id); break;
        case "out": if (await hideFile(ctx, item.id) || await folderRow(ctx, item.id)) owes = true; break;
        case "unclear": owes = true; break;
        default: { const unreachable: never = item; throw new Error(`Unknown item: ${String(unreachable)}`); }
      }
    }
    const now = Date.now();
    // A folder no walk has met: one is owed, but not sooner than one that already waits. It may be the reason that one could not take in everything.
    const walkDueAt = owes ? now : unlisted ? state.walkDueAt ?? now : state.walkDueAt;
    await ctx.db.patch(state._id, { pageToken: args.nextToken, feedFailures: undefined, walkDueAt, ...(args.caughtUp && !owes && !unlisted ? { lastChangesAt: now } : {}) });
    return "ok";
  },
});

/**
 * The feed could not be read. Trouble ends the run, and the next one tries again. When Drive refuses the cursor itself, or the feed has failed
 * MAX_FEED_TRIES updates in a row, the cursor is given up: what happened since is unknown, so a full walk is owed, which brings a new cursor. The first
 * time at once; when it happens again within CURSOR_MEMORY_MS, after a wait that grows each time, or every update would be a full walk.
 */
export const feedTrouble = internalMutation({
  args: { leaseId: v.string(), pageToken: v.string(), refused: v.boolean() },
  returns: v.union(v.literal("ok"), v.literal("stop"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (state.pageToken !== args.pageToken) return "ok"; // saved before
    const feedFailures = (state.feedFailures ?? 0) + 1;
    if (!args.refused && feedFailures < MAX_FEED_TRIES) {
      await ctx.db.patch(state._id, { feedFailures });
      return "stop";
    }
    const now = Date.now();
    const again = state.cursorRefusedAt !== undefined && now - state.cursorRefusedAt < CURSOR_MEMORY_MS;
    const cursorRefusals = again ? (state.cursorRefusals ?? 0) + 1 : 1;
    await ctx.db.patch(state._id, {
      pageToken: undefined, feedFailures: undefined, cursorRefusals, cursorRefusedAt: now, walkProblem: "cursor_refused",
      walkDueAt: cursorRefusals === 1 ? now : now + walkWaitMs(cursorRefusals - 1),
    });
    return "ok";
  },
});

/** The library's top folder was opened, so whatever Google refused before is over. Written at once, because the rest of the sync may still fail. */
export const openedRoot = internalMutation({
  args: { leaseId: v.string() },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (state.signInRefusedAt !== undefined) await ctx.db.patch(state._id, { signInRefusedAt: undefined });
    return "ok";
  },
});

/**
 * Google refused the sign-in, or to open the top folder for a reason that is not about access (`DriveFailure.refused`). That hides nothing at first, but
 * when it is still so SIGN_IN_GRACE_MS after the first time, nobody can say any more what is in the library, and it is taken down. Only opening the top
 * folder stops this clock (`openedRoot`); a failed connection neither starts nor stops it. The next time the folder opens, all comes back.
 */
export const refuseSignIn = internalMutation({
  args: { leaseId: v.string() },
  returns: v.union(v.literal("more"), v.literal("ok"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const now = Date.now(), signInRefusedAt = state.signInRefusedAt ?? now;
    const over = now - signInRefusedAt >= SIGN_IN_GRACE_MS;
    await ctx.db.patch(state._id, { signInRefusedAt, ...(over ? { rootRefused: true } : {}) });
    return over && await forgetBatch(ctx, state) ? "more" : "ok";
  },
});

/** The run used its time: the next one goes on under the same lease. After MAX_INDEX_RUNS the sync ends instead, and the next timer goes on. */
export const continueRun = internalMutation({
  args: { leaseId: v.string(), run: v.number(), walked: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return null;
    if (args.run >= MAX_INDEX_RUNS) await ctx.db.patch(state._id, { leaseId: undefined, leaseUntil: undefined });
    else await ctx.scheduler.runAfter(0, internal.media.driveIndex.run, { leaseId: args.leaseId, run: args.run + 1, walked: args.walked });
    return null;
  },
});

/** Ends the sync and gives the lease back. `code` says why it stopped short; without one, only a walk that could not take in everything counts as trouble. */
export const stop = internalMutation({
  args: { leaseId: v.string(), code: v.union(driveIndexErrorCodeValidator, v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (state) await ctx.db.patch(state._id, { leaseId: undefined, leaseUntil: undefined, lastErrorCode: args.code ?? state.walkProblem });
    return null;
  },
});

// ---------- Previews ----------

const previewJob = v.object({ driveFileId: v.string(), md5: v.string() });
/** `retries`: how many of the jobs are a second or later try. */
type PreviewWork = { jobs: Array<Infer<typeof previewJob>>; retries: number };

/** Files without a preview: those that need not wait first, then those whose wait is over, of which at most `retries` for a second or later try. */
export const previewWork = internalQuery({
  args: { leaseId: v.string(), now: v.number(), retries: v.number() },
  returns: v.object({ jobs: v.array(previewJob), retries: v.number() }),
  handler: async (ctx, args): Promise<PreviewWork> => {
    if (!isHeld(await readState(ctx), args.leaseId, args.now)) return { jobs: [], retries: 0 };
    const jobsOf = (rows: Doc<"driveFiles">[]) => rows.map(({ driveFileId, md5 }) => ({ driveFileId, md5 }));
    const fresh = await ctx.db.query("driveFiles").withIndex("by_removed_and_thumbState_and_thumbAfter", q => q.eq("removed", false).eq("thumbState", "none").eq("thumbAfter", 0)).take(LOOKS_AT_ONCE);
    if (fresh.length > 0 || args.retries < 1) return { jobs: jobsOf(fresh), retries: 0 };
    const due = await ctx.db.query("driveFiles").withIndex("by_removed_and_thumbState_and_thumbAfter", q => q.eq("removed", false).eq("thumbState", "none").gt("thumbAfter", 0).lte("thumbAfter", args.now)).take(Math.min(LOOKS_AT_ONCE, args.retries));
    return { jobs: jobsOf(due), retries: due.filter(row => row.thumbTries > 0).length };
  },
});

/**
 * What became of one preview, for the version of the file it was asked for. `none` counts as a try, whatever the reason: the file stays in the library
 * without a picture. `later` is not a try: the picture host was out of reach. `gone`: the file is no longer in the library. True only when the picture is now on the row; if not, the caller deletes it.
 */
export const savePreview = internalMutation({
  args: {
    leaseId: v.string(), driveFileId: v.string(), md5: v.string(),
    outcome: v.union(v.object({ kind: v.literal("none") }), v.object({ kind: v.literal("later") }), v.object({ kind: v.literal("gone") }), v.object({ kind: v.literal("picture"), storageId: v.id("_storage"), width: v.number(), height: v.number() })),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return false;
    const row = await fileRow(ctx, args.driveFileId);
    if (!row || row.removed || row.md5 !== args.md5 || row.thumbState !== "none") return false;
    const { outcome } = args;
    switch (outcome.kind) {
      case "gone":
        await hideRow(ctx, row);
        await ctx.db.patch(state._id, { walkDueAt: Date.now() });
        return false;
      case "none": {
        const thumbTries = row.thumbTries + 1;
        await ctx.db.patch(row._id, thumbTries >= MAX_PREVIEW_TRIES ? { thumbTries, thumbState: "failed" } : { thumbTries, thumbAfter: Date.now() + previewWaitMs(thumbTries) });
        return false;
      }
      case "later": // behind the others, so the same few files do not keep the rest waiting
        await ctx.db.patch(row._id, { thumbAfter: Date.now() + previewWaitMs(1) });
        return false;
      case "picture":
        await ctx.db.patch(row._id, { thumbStorageId: outcome.storageId, thumbWidth: outcome.width, thumbHeight: outcome.height, thumbState: "ready", thumbTries: row.thumbTries + 1 });
        return true;
      default: { const unreachable: never = outcome; throw new Error(`Unknown outcome: ${String(unreachable)}`); }
    }
  },
});

/** Deletes a picture that `ctx.storage.store` has just returned and no row took. If the row took it after all and only the answer was lost, it stays. */
export const dropPicture = internalMutation({
  args: { driveFileId: v.string(), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if ((await fileRow(ctx, args.driveFileId))?.thumbStorageId !== args.storageId) await deletePicture(ctx, args.storageId);
    return null;
  },
});

// ---------- The run ----------

/** Another sync has the lease: this run ends and writes nothing more. */
class LeaseLost extends Error { constructor() { super("The lease was lost."); this.name = "LeaseLost"; } }
/** Drive refuses the library's own top folder. */
class RootRefused extends Error { constructor() { super("The top folder was refused."); this.name = "RootRefused"; } }

function kept<T extends string>(result: T): Exclude<T, "lost"> {
  if (result === "lost") throw new LeaseLost();
  return result as Exclude<T, "lost">;
}

/** One run. `fault` is the first error of our own that the run went on past, and in which it ends. */
type Sync = { ctx: ActionCtx; drive: DriveClient; leaseId: string; signal: AbortSignal; fault: { error: unknown } | null };
/** Not Drive's doing and not a lost lease: a mistake in this code, or something in the data that it did not expect. */
const isFault = (error: unknown) => !(error instanceof DriveFailure || error instanceof LeaseLost || error instanceof RootRefused);

/** Saves the first of `versions` that can be saved. Each holds less than the one before, so one bad value costs its batch some detail, not the sync. */
async function saveOneOf<T>(sync: Sync, versions: readonly [T, ...T[]], save: (version: T) => Promise<"ok" | "lost">): Promise<void> {
  for (const [at, version] of versions.entries()) {
    try {
      kept(await save(version));
      return;
    } catch (error) {
      if (!isFault(error) || at === versions.length - 1) throw error;
      sync.fault ??= { error };
    }
  }
}

function itemOf(entry: DriveEntry): Item {
  const { id, mimeType, size, md5, path } = entry;
  if (entry.isFolder) return { kind: "folder", id, name: cleanFolderName(entry.name), path: folderPathText([...path, entry.name]), depth: path.length + 1 };
  if (!isSourceType(mimeType)) return { kind: "other", id };
  // A photo or video always has both. Without them the answer is not whole.
  if (size === null || md5 === null) return { kind: "unclear", id, code: "unreadable_item" };
  const { driveId, folderId, modifiedTime, width, height, durationMs } = entry;
  return {
    kind: "file", id, folderName: nameOf(path), folderDepth: path.length,
    file: { driveFileId: id, driveId, name: cleanAssetName(entry.name), folderId, folderPath: folderPathText(path), mimeType, bytes: size, md5, modifiedTime, width, height, durationMs },
  };
}
/** The name of the folder at the end of `path`. The top has none. */
const nameOf = (path: readonly string[]) => (path.length === 0 ? "" : cleanFolderName(path[path.length - 1]));

/** Runs `work` on every value, a few at a time. */
async function fewAtATime<T, R>(values: readonly T[], work: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < values.length; at += LOOKS_AT_ONCE) results.push(...await Promise.all(values.slice(at, at + LOOKS_AT_ONCE).map(work)));
  return results;
}

/** Looks each id up live. Only a refused sign-in fails the whole batch; once several connections have failed (`gaveUp`) the rest is not asked (`unasked`). */
async function lookUp({ drive, signal }: Sync, ids: readonly string[]): Promise<{ items: Item[]; gaveUp: boolean; unasked: ReadonlySet<string> }> {
  const unasked = new Set<string>();
  let failures = 0;
  const items = await fewAtATime(ids, async (id): Promise<Item> => {
    if (failures >= MAX_LOOK_FAILURES) { unasked.add(id); return { kind: "unclear", id, code: "network" }; }
    try {
      return itemOf(await drive.openEntry(id, signal));
    } catch (error) {
      if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
      if (error.code === "not_in_library") return { kind: "out", id };
      if (error.code === "network") failures++;
      return { kind: "unclear", id, code: error.code === "network" ? "network" : "unknown" };
    }
  });
  return { items, gaveUp: failures >= MAX_LOOK_FAILURES, unasked };
}

async function openRoot({ drive, signal }: Sync): Promise<void> {
  try {
    await drive.openFolder(drive.rootId, signal);
  } catch (error) {
    throw error instanceof DriveFailure && error.code === "not_in_library" ? new RootRefused() : error;
  }
}

/** Lists the next page of one folder of the walk. */
async function listStep(sync: Sync, folderId: string, pageToken: string | null): Promise<void> {
  const { ctx, drive, leaseId, signal } = sync;
  const trouble = async (kind: "network" | "unknown" | "restart" | "fault") => kept(await ctx.runMutation(internal.media.driveIndex.folderTrouble, { leaseId, folderId, pageToken, trouble: kind }));
  let opened = false;
  try {
    const folder = await drive.openFolder(folderId, signal);
    opened = true;
    const page = await drive.listFolder(folder, pageToken, signal);
    if (page.kind === "bad_token") { await trouble("restart"); return; }
    const { path } = folder;
    const items = [...page.entries.map(itemOf), ...page.unreadable.map((id): Item => ({ kind: "unclear", id, code: "unreadable_item" }))];
    kept(await ctx.runMutation(internal.media.driveIndex.saveListing, {
      leaseId, folderId, name: nameOf(path), path: folderPathText(path), depth: path.length, pageToken, nextPageToken: page.nextPageToken, nameless: page.nameless, items,
    }));
  } catch (error) {
    if (isFault(error)) {
      sync.fault ??= { error };
      await trouble("fault");
      return;
    }
    if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
    if (error.code === "not_in_library" && !opened) {
      // One folder is gone, or the whole library is: only the top can tell.
      await openRoot(sync);
      kept(await ctx.runMutation(internal.media.driveIndex.dropFolder, { leaseId, folderId }));
    } else if (await trouble(error.code === "network" ? "network" : "unknown") === "stop") {
      throw error;
    }
  }
}

/** Looks up one batch of files the walk did not meet. */
async function unmetStep(sync: Sync, ids: readonly string[]): Promise<void> {
  const { items: all, gaveUp, unasked } = await lookUp(sync, ids);
  // A file that was never asked about stays unmet, so a later walk asks about it first. One that was asked goes behind the others, also when the
  // connection failed, or the same few files would be asked in every walk and keep the rest from their turn.
  const items = all.filter(item => !unasked.has(item.id));
  const unclear = ({ id }: Item): Item => ({ kind: "unclear", id, code: "unknown" });
  await saveOneOf(sync, [items, items.map(item => (item.kind === "out" || item.kind === "other" ? item : unclear(item))), items.map(unclear)],
    version => sync.ctx.runMutation(internal.media.driveIndex.settleUnmet, { leaseId: sync.leaseId, items: version, gaveUp }));
}

/** Reads one page of the feed. True when that was the end of it. */
async function changesStep(sync: Sync, pageToken: string): Promise<boolean> {
  const { ctx, drive, leaseId, signal } = sync;
  const trouble = async (refused: boolean) => kept(await ctx.runMutation(internal.media.driveIndex.feedTrouble, { leaseId, pageToken, refused }));
  let page: Awaited<ReturnType<DriveClient["readChanges"]>>;
  try {
    page = await drive.readChanges(pageToken, signal);
  } catch (error) {
    if (!(error instanceof DriveFailure) || error.code === "drive_off" || await trouble(false) === "stop") throw error;
    return false;
  }
  if (page.kind === "bad_token") { await trouble(true); return false; }
  const { nextToken, caughtUp, changes } = page;
  const ids = new Set(changes.flatMap(change => (change.fileId === null ? [] : [change.fileId])));
  const { items } = await lookUp(sync, [...ids]);
  // When the page cannot be saved, the walk it then owes stands in for everything in it.
  await saveOneOf(sync, [{ items, owesWalk: changes.some(change => change.removed || change.fileId === null) }, { items: [], owesWalk: true }],
    version => ctx.runMutation(internal.media.driveIndex.saveChanges, { leaseId, pageToken, nextToken, caughtUp, ...version }));
  return caughtUp;
}

type Preview = { kind: "none" } | { kind: "later" } | { kind: "gone" } | { kind: "picture"; bytes: Uint8Array<ArrayBuffer>; mimeType: string; width: number; height: number };

/** Fetches and cleans one preview. Whatever goes wrong with it, short of a refused sign-in, concerns only this file. `later`: the connection failed. */
async function fetchPreview({ drive, signal }: Sync, { driveFileId, md5 }: Infer<typeof previewJob>): Promise<Preview> {
  try {
    const entry = await drive.openEntry(driveFileId, signal); // the live file, still in the library
    if (entry.md5 !== md5) return { kind: "none" }; // a newer version is the feed's to report
    const bytes = await drive.thumbnail(entry, signal);
    const picture = bytes ? cleanThumbnail(bytes) : null;
    return picture?.ok ? { kind: "picture", bytes: Uint8Array.from(picture.bytes), mimeType: picture.mimeType, width: picture.width, height: picture.height } : { kind: "none" };
  } catch (error) {
    if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
    return { kind: error.code === "not_in_library" ? "gone" : error.code === "network" ? "later" : "none" };
  }
}

/** Puts one preview on its row. A picture that did not get there is deleted again. */
async function keepPreview({ ctx, leaseId }: Sync, { driveFileId, md5 }: Infer<typeof previewJob>, preview: Preview): Promise<void> {
  if (preview.kind !== "picture") {
    await ctx.runMutation(internal.media.driveIndex.savePreview, { leaseId, driveFileId, md5, outcome: preview });
    return;
  }
  const { bytes, mimeType, width, height } = preview;
  // A crash between this line and the next write leaves a picture that no row has. The M7 cleanup deletes those.
  const storageId = await ctx.storage.store(new Blob([bytes], { type: mimeType }));
  let saved = false;
  try {
    saved = await ctx.runMutation(internal.media.driveIndex.savePreview, { leaseId, driveFileId, md5, outcome: { kind: "picture", storageId, width, height } });
  } finally {
    if (!saved) await ctx.runMutation(internal.media.driveIndex.dropPicture, { driveFileId, storageId });
  }
}

/** Makes a few previews. False when none could be reached: the trouble is the connection, not these files, so it costs them no try and previews stop for this sync. */
async function previewsStep(sync: Sync, jobs: ReadonlyArray<Infer<typeof previewJob>>): Promise<boolean> {
  const previews = await Promise.all(jobs.map(job => fetchPreview(sync, job)));
  const outOfReach = previews.every(preview => preview.kind === "later");
  for (const [index, job] of jobs.entries()) {
    const preview = previews[index];
    try {
      await keepPreview(sync, job, preview.kind === "later" && !outOfReach ? { kind: "none" } : preview);
    } catch (error) {
      if (!isFault(error)) throw error;
      sync.fault ??= { error };
      await keepPreview(sync, job, { kind: "none" }); // a try, unless the picture was saved after all
    }
  }
  return !outOfReach;
}

/** What `nextStep` says, one step after the other: the feed, the walk if one is under way or due, the feed again, then previews. */
async function work(sync: Sync, walkedBefore: boolean, outOfTime: () => boolean, goOnLater: (walked: boolean) => Promise<void>): Promise<void> {
  const { ctx, drive, leaseId, signal } = sync;
  let walked = walkedBefore, caughtUp = false, retries = PREVIEW_RETRIES_PER_RUN, previewsOn = true;
  for (;;) {
    if (outOfTime()) return goOnLater(walked);
    const step: NextStep = await ctx.runQuery(internal.media.driveIndex.nextStep, { leaseId, now: Date.now(), walked, caughtUp });
    switch (step.kind) {
      case "lost": throw new LeaseLost();
      case "startWalk": {
        const token = await drive.startPageToken(signal);
        kept(await ctx.runMutation(internal.media.driveIndex.startWalk, { leaseId, token, rootId: drive.rootId }));
        walked = true;
        break;
      }
      case "folder": await listStep(sync, step.folderId, step.pageToken); break;
      case "unmet": await unmetStep(sync, step.ids); break;
      case "finishWalk":
        kept(await ctx.runMutation(internal.media.driveIndex.finishWalk, { leaseId }));
        caughtUp = false; // what happened during the walk is still to be read
        break;
      case "changes": caughtUp = await changesStep(sync, step.pageToken); break;
      case "previews": {
        const next: PreviewWork | null = previewsOn ? await ctx.runQuery(internal.media.driveIndex.previewWork, { leaseId, now: Date.now(), retries }) : null;
        if (!next || next.jobs.length === 0) {
          await ctx.runMutation(internal.media.driveIndex.stop, { leaseId, code: sync.fault ? "unknown" : null });
          return;
        }
        retries -= next.retries;
        previewsOn = await previewsStep(sync, next.jobs);
        break;
      }
      default: { const unreachable: never = step; throw new Error(`Unknown step: ${String(unreachable)}`); }
    }
  }
}

/** One run of a sync. */
export const run = internalAction({
  args: { leaseId: v.string(), run: v.number(), walked: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { leaseId } = args;
    const startedAt = Date.now();
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), INDEX_RUN_LIMIT_MS);
    const outOfTime = () => Date.now() - startedAt >= INDEX_RUN_BUDGET_MS;
    const goOnLater = async (walked: boolean) => { await ctx.runMutation(internal.media.driveIndex.continueRun, { leaseId, run: args.run, walked }); };
    /** Repeats a mutation that works in batches. False when the time was used up first: the next run goes on. */
    const allBatches = async (batch: () => Promise<string>) => {
      while (["more", "clearing"].includes(kept(await batch()))) if (outOfTime()) { await goOnLater(args.walked); return false; }
      return true;
    };
    const stop = (code: DriveIndexErrorCode) => ctx.runMutation(internal.media.driveIndex.stop, { leaseId, code });
    let fault: Sync["fault"] = null;
    let opened = false;
    try {
      const drive = driveFromEnv(); // one client, so one sign-in, per run
      if (!await allBatches(() => ctx.runMutation(internal.media.driveIndex.begin, { leaseId, libraryKey: drive.libraryKey }))) return null;
      const sync: Sync = { ctx, drive, leaseId, signal: limit.signal, fault: null };
      try {
        // First, in every run: lost access to the top may never show in the feed.
        await openRoot(sync);
        opened = true;
        kept(await ctx.runMutation(internal.media.driveIndex.openedRoot, { leaseId }));
        await work(sync, args.walked, outOfTime, goOnLater);
      } finally {
        fault = sync.fault;
      }
    } catch (error) {
      if (error instanceof RootRefused) {
        if (await allBatches(() => ctx.runMutation(internal.media.driveIndex.refuseRoot, { leaseId }))) await stop("not_in_library");
      } else if (error instanceof DriveFailure) {
        // Drive trouble is expected and recorded.
        const refused = !opened && error.refused;
        if (!refused || await allBatches(() => ctx.runMutation(internal.media.driveIndex.refuseSignIn, { leaseId }))) await stop(error.code === "type_not_allowed" ? "unknown" : error.code);
      } else if (!(error instanceof LeaseLost)) {
        fault ??= { error };
        await stop("unknown");
      }
    } finally {
      clearTimeout(timer);
    }
    // A fault in this code should be seen by a developer. What the run could do is saved by now.
    if (fault) throw fault.error;
    return null;
  },
});

// ---------- Removed files ----------

/** Deletes the rows of files that left the library a week ago, batch by batch. A row a copy still points to is kept and looked at again in a week. */
export const purge = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const now = Date.now();
    const rows = await ctx.db.query("driveFiles").withIndex("by_removed_and_purgeAfter", q => q.eq("removed", true).lte("purgeAfter", now)).take(INDEX_BATCH);
    for (const row of rows) {
      const inUse = await ctx.db.query("mediaAssets").withIndex("by_driveFileId_and_driveMd5", q => q.eq("driveFileId", row.driveFileId)).first();
      if (inUse) await ctx.db.patch(row._id, { purgeAfter: now + PURGE_AFTER_MS });
      else await ctx.db.delete(row._id);
    }
    if (rows.length === INDEX_BATCH) await ctx.scheduler.runAfter(0, internal.media.driveIndex.purge, {});
    return null;
  },
});

/**
 * Whether the Drive file this asset was copied from has left the library since (A-L7), for the "Removed from Drive" note on a post under review. Reviewers
 * and Admins get the truth; anyone else gets false. The copy itself is never affected.
 */
export async function driveSourceRemoved(ctx: Ctx, asset: Pick<Doc<"mediaAssets">, "source" | "driveFileId">, role: MediaRole, fileOf: (driveFileId: string) => Promise<Doc<"driveFiles"> | null> = id => fileRow(ctx, id)): Promise<boolean> {
  if ((role !== "reviewer" && role !== "admin") || asset.source !== "drive" || !asset.driveFileId) return false;
  return (await fileOf(asset.driveFileId))?.removed === true;
}
