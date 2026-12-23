import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { cleanThumbnail } from "../lib/driveThumbnail";
import {
  cleanFolderName, driveSearchText, folderPathText, INDEX_BATCH, INDEX_LEASE_MS, INDEX_RUN_BUDGET_MS, INDEX_RUN_LIMIT_MS, isSourceType, LOOK_BATCH, LOOKS_AT_ONCE,
  MAX_FOLDER_PAGES, MAX_FOLDER_TRIES, MAX_INDEX_FOLDERS, MAX_INDEX_RUNS, MAX_LOOK_FAILURES, MAX_PREVIEW_TRIES, PREVIEW_RETRIES_PER_RUN, previewWaitMs, PURGE_AFTER_MS,
  sourceKind, walkWaitMs,
} from "../lib/mediaLibrary";
import { cleanAssetName } from "../lib/mediaUpload";
import { driveIndexErrorCodeValidator, mediaMimeTypeValidator, type DriveIndexErrorCode, type MediaRole } from "../lib/mediaValidators";
import { driveConfigured, DriveFailure, driveFromEnv, MAX_ANCESTRY_LEVELS, type DriveClient, type DriveEntry } from "./drive";

// The Drive index sync (IMPLEMENTATION.md 6.5): it keeps a Convex copy of the team Drive's file list and small previews, so Editors browse and
// search without waiting for Drive. All Drive calls, and the rule about which files belong, are in ./drive.ts. The index is never a publish source.
//
// - `poll` (10 minutes) reads the changes feed from the saved cursor. The feed is a hint: each file in it is looked up live. Whatever the feed
//   cannot settle (a folder that changed, a removal, an entry that names nothing) means a full walk is owed.
// - The full walk lists every folder from the top, and is the source of truth. `nightly` always owes one. The cursor for afterwards is taken
//   before it begins, so what happens during it is read when it is done.
// - The database says what is next (`nextStep`), and each step is one mutation. So a run can stop or die anywhere, and the next one goes on.
//
// Rules that keep the index right. A change is never passed over: the cursor moves only in the mutation that applied the page or recorded the walk
// it owes. Only a walk that listed every folder may hide files it did not meet, and each of those is looked up once more first, because Drive's
// listings can lag behind and files move while they are read. Only a real refusal hides anything; trouble with the connection, a limit or the
// sign-in never does. Every write is made under the lease (`holdLease`): a run that lost it writes nothing.
//
// Nothing here logs, and no link, token or Google text is stored.

type Ctx = QueryCtx | MutationCtx;
type State = Doc<"driveIndexState">;

/** The deepest folder that is listed. The files in it are as deep as `openFile` allows. */
const DEEPEST_FOLDER = MAX_ANCESTRY_LEVELS - 1;

const fileFacts = v.object({
  driveFileId: v.string(), driveId: v.string(), name: v.string(), folderId: v.string(), folderPath: v.string(), mimeType: mediaMimeTypeValidator, bytes: v.number(),
  md5: v.string(), modifiedTime: v.number(), width: v.union(v.number(), v.null()), height: v.union(v.number(), v.null()), durationMs: v.union(v.number(), v.null()),
});
/**
 * What Drive says about one item now. `file`: in the library. `folder`: a folder in the library. `other`: in the library, but not a photo or
 * video we take. `out`: not in the library, for certain. `unclear`: Drive gave no usable answer, so nothing may be concluded.
 */
const itemValidator = v.union(
  v.object({ kind: v.literal("file"), id: v.string(), file: fileFacts }),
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

/** Writes what Drive says about a file in the library, and shows it. A new version, or a file that comes back, starts without a preview. */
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
  const fresh = row.removed || row.md5 !== file.md5;
  if (fresh) await deletePicture(ctx, row.thumbStorageId);
  await ctx.db.patch(row._id, fresh ? { ...facts, ...NO_PICTURE } : facts);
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

/** Cron target, every 10 minutes. */
export const poll = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => { await startSync(ctx, false); return null; },
});

/** Cron target, once a night: a full walk whatever the feed said, and the rows of files that left the library a week ago. */
export const nightly = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    if (await startSync(ctx, true) !== "off") await ctx.scheduler.runAfter(0, internal.media.driveIndex.purge, {});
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
      const unmet = state.walk.problem === undefined ? await unmetRows(ctx, state.walkNumber).take(LOOK_BATCH) : [];
      return unmet.length > 0 ? { kind: "unmet", ids: unmet.map(row => row.driveFileId) } : { kind: "finishWalk" };
    }
    // While a walk is due the feed is not read: the walk begins with a new cursor, and the old one may be the reason it is owed.
    if (state.walkDueAt !== undefined && state.walkDueAt <= args.now) return { kind: args.walked ? "previews" : "startWalk" };
    return state.pageToken !== undefined && !args.caughtUp ? { kind: "changes", pageToken: state.pageToken } : { kind: "previews" };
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
    if (await hideBatch(ctx)) return "clearing";
    const folders = await ctx.db.query("driveFolders").withIndex("by_path").take(INDEX_BATCH);
    for (const folder of folders) await ctx.db.delete(folder._id);
    if (folders.length === INDEX_BATCH) return "clearing";
    await ctx.db.patch(state._id, {
      libraryKey: args.libraryKey, pageToken: undefined, walk: undefined, walkDueAt: Date.now(), walkFailures: 0, walkProblem: undefined, rootRefused: false,
      lastFullSyncAt: undefined, lastChangesAt: undefined,
    });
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
async function queueFolder(ctx: MutationCtx, walkNumber: number, folder: { folderId: string; name: string; path: string; depth: number }): Promise<boolean> {
  const row = await folderRow(ctx, folder.folderId);
  if (row?.seenWalk === walkNumber) return false;
  const fields = { ...folder, seenWalk: walkNumber, state: "queued", pageToken: undefined, pages: 0, failures: 0 } as const;
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert("driveFolders", fields);
  return true;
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
    let { folders, problem } = state.walk;
    if (args.nameless) problem ??= "unreadable_item";
    const queue = async (folder: { folderId: string; name: string; path: string; depth: number }) => {
      if (folder.depth > DEEPEST_FOLDER) problem ??= "too_deep";
      else if (folders >= MAX_INDEX_FOLDERS) problem ??= "too_many_folders";
      else if (await queueFolder(ctx, state.walkNumber, folder)) folders++;
    };
    for (const item of args.items) {
      switch (item.kind) {
        case "file": await showFile(ctx, item.file, state.walkNumber); break;
        case "folder": await queue({ folderId: item.id, name: item.name, path: item.path, depth: item.depth }); break;
        case "other": await hideFile(ctx, item.id); break;
        case "unclear": {
          await keepFile(ctx, item.id, state.walkNumber);
          // It may be a folder we know. What is in it still has to be met.
          const known = await folderRow(ctx, item.id);
          if (known) await queue({ folderId: known.folderId, name: known.name, path: known.path, depth: known.depth });
          break;
        }
        case "out": break; // a listing never says this
        default: { const unreachable: never = item; throw new Error(`Unknown item: ${String(unreachable)}`); }
      }
    }
    const pages = listed.pages + 1;
    const tooLong = args.nextPageToken !== null && pages >= MAX_FOLDER_PAGES;
    if (tooLong) problem ??= "too_many_files";
    await ctx.db.patch(listed._id, {
      name: args.name, path: args.path, depth: args.depth, pages, pageToken: args.nextPageToken ?? undefined, state: args.nextPageToken === null ? "listed" : tooLong ? "failed" : "queued",
    });
    await ctx.db.patch(state._id, { walk: { token: state.walk.token, folders, problem } });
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
 * A folder could not be listed. `network` ends this run and the next one tries again; `restart` (Drive refused its own page token) lists it from the
 * beginning. After MAX_FOLDER_TRIES, or at once for an answer that makes no sense, the walk goes on without the folder and may hide nothing.
 */
export const folderTrouble = internalMutation({
  args: { leaseId: v.string(), folderId: v.string(), trouble: v.union(v.literal("network"), v.literal("unknown"), v.literal("restart")) },
  returns: v.union(v.literal("ok"), v.literal("stop"), v.literal("lost")),
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    const row = await folderRow(ctx, args.folderId);
    if (!state.walk || !row) return "ok";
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

/** The files a complete listing did not meet, each looked up live: gone is hidden, still there is kept, and no answer keeps the file and spoils the walk. */
export const settleUnmet = internalMutation({
  args: { leaseId: v.string(), items: v.array(itemValidator) },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    if (!state.walk) return "ok";
    let { problem } = state.walk;
    for (const item of args.items) {
      if (item.kind === "file") await showFile(ctx, item.file, state.walkNumber);
      else if (item.kind === "unclear") { await keepFile(ctx, item.id, state.walkNumber); problem ??= item.code; }
      else await hideFile(ctx, item.id);
    }
    await ctx.db.patch(state._id, { walk: { ...state.walk, problem } });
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
        pageToken: walk.token, walk: undefined, walkFailures, walkProblem: walk.problem, walkDueAt: Math.min(state.walkDueAt ?? Infinity, now + walkWaitMs(walkFailures)),
      });
      return "ok";
    }
    if (await unmetRows(ctx, walkNumber).first()) return "ok";
    const gone = await ctx.db.query("driveFolders").withIndex("by_seenWalk_and_state", q => q.lt("seenWalk", walkNumber)).take(INDEX_BATCH);
    for (const folder of gone) await ctx.db.delete(folder._id);
    if (gone.length === INDEX_BATCH) return "ok"; // more to delete: this step comes round again
    await ctx.db.patch(state._id, { pageToken: walk.token, walk: undefined, walkFailures: 0, walkProblem: undefined, lastFullSyncAt: now });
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
    let owes = args.owesWalk;
    for (const item of args.items) {
      switch (item.kind) {
        case "file": await showFile(ctx, item.file, state.walkNumber); break;
        // The feed names a folder that moved, was renamed or shared, but not what is in it.
        case "folder": owes = true; break;
        case "other": await hideFile(ctx, item.id); break;
        case "out": if (await hideFile(ctx, item.id) || await folderRow(ctx, item.id)) owes = true; break;
        case "unclear": owes = true; break;
        default: { const unreachable: never = item; throw new Error(`Unknown item: ${String(unreachable)}`); }
      }
    }
    const now = Date.now();
    await ctx.db.patch(state._id, { pageToken: args.nextToken, ...(owes ? { walkDueAt: now } : args.caughtUp ? { lastChangesAt: now } : {}) });
    return "ok";
  },
});

/** Drive will not go on from the cursor: what happened since is unknown, so a full walk is owed. It brings a new cursor. */
export const refuseCursor = internalMutation({
  args: { leaseId: v.string() },
  returns: stepResult,
  handler: async (ctx, args) => {
    const state = await holdLease(ctx, args.leaseId);
    if (!state) return "lost";
    await ctx.db.patch(state._id, { walkDueAt: Date.now() });
    return "ok";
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
type PreviewWork = { jobs: Array<Infer<typeof previewJob>>; retries: boolean };

/** Files without a preview: those never tried first, then up to `retries` whose wait is over. */
export const previewWork = internalQuery({
  args: { leaseId: v.string(), now: v.number(), retries: v.number() },
  returns: v.object({ jobs: v.array(previewJob), retries: v.boolean() }),
  handler: async (ctx, args): Promise<PreviewWork> => {
    if (!isHeld(await readState(ctx), args.leaseId, args.now)) return { jobs: [], retries: false };
    const jobsOf = (rows: Doc<"driveFiles">[]) => rows.map(({ driveFileId, md5 }) => ({ driveFileId, md5 }));
    const fresh = await ctx.db.query("driveFiles").withIndex("by_removed_and_thumbState_and_thumbAfter", q => q.eq("removed", false).eq("thumbState", "none").eq("thumbAfter", 0)).take(LOOKS_AT_ONCE);
    if (fresh.length > 0 || args.retries < 1) return { jobs: jobsOf(fresh), retries: false };
    const due = await ctx.db.query("driveFiles").withIndex("by_removed_and_thumbState_and_thumbAfter", q => q.eq("removed", false).eq("thumbState", "none").gt("thumbAfter", 0).lte("thumbAfter", args.now)).take(Math.min(LOOKS_AT_ONCE, args.retries));
    return { jobs: jobsOf(due), retries: true };
  },
});

/**
 * What became of one preview, for the version of the file it was asked for. `none` counts as a try, whatever the reason: the file stays in the library
 * without a picture. `gone`: the file is no longer in the library. True only when the picture is now on the row; if not, the caller deletes it.
 */
export const savePreview = internalMutation({
  args: {
    leaseId: v.string(), driveFileId: v.string(), md5: v.string(),
    outcome: v.union(v.object({ kind: v.literal("none") }), v.object({ kind: v.literal("gone") }), v.object({ kind: v.literal("picture"), storageId: v.id("_storage"), width: v.number(), height: v.number() })),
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

function itemOf(entry: DriveEntry): Item {
  const { id, mimeType, size, md5 } = entry;
  if (entry.isFolder) return { kind: "folder", id, name: cleanFolderName(entry.name), path: folderPathText([...entry.path, entry.name]), depth: entry.path.length + 1 };
  if (!isSourceType(mimeType)) return { kind: "other", id };
  // A photo or video always has both. Without them the answer is not whole.
  if (size === null || md5 === null) return { kind: "unclear", id, code: "unreadable_item" };
  const { driveId, folderId, modifiedTime, width, height, durationMs } = entry;
  return { kind: "file", id, file: { driveFileId: id, driveId, name: cleanAssetName(entry.name), folderId, folderPath: folderPathText(entry.path), mimeType, bytes: size, md5, modifiedTime, width, height, durationMs } };
}

/** Runs `work` on every value, a few at a time. */
async function fewAtATime<T, R>(values: readonly T[], work: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < values.length; at += LOOKS_AT_ONCE) results.push(...await Promise.all(values.slice(at, at + LOOKS_AT_ONCE).map(work)));
  return results;
}

/** Looks each id up live. Only a refused sign-in fails the whole batch; once several connections have failed the rest is not asked. */
async function lookUp(drive: DriveClient, ids: readonly string[], signal: AbortSignal): Promise<Item[]> {
  let failures = 0;
  return fewAtATime(ids, async (id): Promise<Item> => {
    if (failures >= MAX_LOOK_FAILURES) return { kind: "unclear", id, code: "network" };
    try {
      return itemOf(await drive.openEntry(id, signal));
    } catch (error) {
      if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
      if (error.code === "not_in_library") return { kind: "out", id };
      if (error.code === "network") failures++;
      return { kind: "unclear", id, code: error.code === "network" ? "network" : "unknown" };
    }
  });
}

async function openRoot(drive: DriveClient, signal: AbortSignal): Promise<void> {
  try {
    await drive.openFolder(drive.rootId, signal);
  } catch (error) {
    throw error instanceof DriveFailure && error.code === "not_in_library" ? new RootRefused() : error;
  }
}

/** Lists the next page of one folder of the walk. */
async function listStep(ctx: ActionCtx, drive: DriveClient, leaseId: string, folderId: string, pageToken: string | null, signal: AbortSignal): Promise<void> {
  const trouble = async (kind: "network" | "unknown" | "restart") => kept(await ctx.runMutation(internal.media.driveIndex.folderTrouble, { leaseId, folderId, trouble: kind }));
  let opened = false;
  try {
    const folder = await drive.openFolder(folderId, signal);
    opened = true;
    const page = await drive.listFolder(folder, pageToken, signal);
    if (page.kind === "bad_token") { await trouble("restart"); return; }
    const { path } = folder;
    const items = [...page.entries.map(itemOf), ...page.unreadable.map((id): Item => ({ kind: "unclear", id, code: "unreadable_item" }))];
    kept(await ctx.runMutation(internal.media.driveIndex.saveListing, {
      leaseId, folderId, name: path.length === 0 ? "" : cleanFolderName(path[path.length - 1]), path: folderPathText(path), depth: path.length,
      pageToken, nextPageToken: page.nextPageToken, nameless: page.nameless, items,
    }));
  } catch (error) {
    if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
    if (error.code === "not_in_library" && !opened) {
      // One folder is gone, or the whole library is: only the top can tell.
      await openRoot(drive, signal);
      kept(await ctx.runMutation(internal.media.driveIndex.dropFolder, { leaseId, folderId }));
    } else if (await trouble(error.code === "network" ? "network" : "unknown") === "stop") {
      throw error;
    }
  }
}

/** Reads one page of the feed. True when that was the end of it. */
async function changesStep(ctx: ActionCtx, drive: DriveClient, leaseId: string, pageToken: string, signal: AbortSignal): Promise<boolean> {
  const page = await drive.readChanges(pageToken, signal);
  if (page.kind === "bad_token") {
    kept(await ctx.runMutation(internal.media.driveIndex.refuseCursor, { leaseId }));
    return false;
  }
  const ids = new Set(page.changes.flatMap(change => (change.fileId === null ? [] : [change.fileId])));
  kept(await ctx.runMutation(internal.media.driveIndex.saveChanges, {
    leaseId, pageToken, nextToken: page.nextToken, caughtUp: page.caughtUp,
    owesWalk: page.changes.some(change => change.removed || change.fileId === null), items: await lookUp(drive, [...ids], signal),
  }));
  return page.caughtUp;
}

type Preview = { kind: "none" } | { kind: "gone" } | { kind: "picture"; bytes: Uint8Array<ArrayBuffer>; mimeType: string; width: number; height: number };

/** Fetches and cleans one preview. Whatever goes wrong with it, short of a refused sign-in, only costs this file a try. */
async function fetchPreview(drive: DriveClient, { driveFileId, md5 }: Infer<typeof previewJob>, signal: AbortSignal): Promise<Preview> {
  try {
    const entry = await drive.openEntry(driveFileId, signal); // the live file, still in the library
    if (entry.md5 !== md5) return { kind: "none" }; // a newer version is the feed's to report
    const bytes = await drive.thumbnail(entry, signal);
    const picture = bytes ? cleanThumbnail(bytes) : null;
    return picture?.ok ? { kind: "picture", bytes: Uint8Array.from(picture.bytes), mimeType: picture.mimeType, width: picture.width, height: picture.height } : { kind: "none" };
  } catch (error) {
    if (!(error instanceof DriveFailure) || error.code === "drive_off") throw error;
    return { kind: error.code === "not_in_library" ? "gone" : "none" };
  }
}

/** Puts one preview on its row. A picture that did not get there is deleted again. */
async function keepPreview(ctx: ActionCtx, leaseId: string, { driveFileId, md5 }: Infer<typeof previewJob>, preview: Preview): Promise<void> {
  if (preview.kind !== "picture") {
    await ctx.runMutation(internal.media.driveIndex.savePreview, { leaseId, driveFileId, md5, outcome: preview });
    return;
  }
  const { bytes, mimeType, width, height } = preview;
  const storageId = await ctx.storage.store(new Blob([bytes], { type: mimeType }));
  let saved = false;
  try {
    saved = await ctx.runMutation(internal.media.driveIndex.savePreview, { leaseId, driveFileId, md5, outcome: { kind: "picture", storageId, width, height } });
  } finally {
    if (!saved) await ctx.runMutation(internal.media.driveIndex.dropPicture, { driveFileId, storageId });
  }
}

/** One run of a sync: the walk if one is under way or due, then the changes feed, then previews. */
export const run = internalAction({
  args: { leaseId: v.string(), run: v.number(), walked: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { leaseId } = args;
    const startedAt = Date.now();
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), INDEX_RUN_LIMIT_MS);
    const { signal } = limit;
    let { walked } = args;
    const outOfTime = () => Date.now() - startedAt >= INDEX_RUN_BUDGET_MS;
    const goOnLater = async () => { await ctx.runMutation(internal.media.driveIndex.continueRun, { leaseId, run: args.run, walked }); return null; };
    try {
      const drive = driveFromEnv(); // one client, so one sign-in, per run
      while (kept(await ctx.runMutation(internal.media.driveIndex.begin, { leaseId, libraryKey: drive.libraryKey })) === "clearing") if (outOfTime()) return await goOnLater();
      try {
        // First, in every run: lost access to the top may never show in the feed.
        await openRoot(drive, signal);
        let caughtUp = false;
        let retries = PREVIEW_RETRIES_PER_RUN;
        for (;;) {
          if (outOfTime()) return await goOnLater();
          const step: NextStep = await ctx.runQuery(internal.media.driveIndex.nextStep, { leaseId, now: Date.now(), walked, caughtUp });
          switch (step.kind) {
            case "lost": return null;
            case "startWalk": {
              const token = await drive.startPageToken(signal);
              kept(await ctx.runMutation(internal.media.driveIndex.startWalk, { leaseId, token, rootId: drive.rootId }));
              walked = true;
              break;
            }
            case "folder": await listStep(ctx, drive, leaseId, step.folderId, step.pageToken, signal); break;
            case "unmet": kept(await ctx.runMutation(internal.media.driveIndex.settleUnmet, { leaseId, items: await lookUp(drive, step.ids, signal) })); break;
            case "finishWalk": kept(await ctx.runMutation(internal.media.driveIndex.finishWalk, { leaseId })); break;
            case "changes": caughtUp = await changesStep(ctx, drive, leaseId, step.pageToken, signal); break;
            case "previews": {
              const work: PreviewWork = await ctx.runQuery(internal.media.driveIndex.previewWork, { leaseId, now: Date.now(), retries });
              if (work.jobs.length === 0) {
                await ctx.runMutation(internal.media.driveIndex.stop, { leaseId, code: null });
                return null;
              }
              if (work.retries) retries -= work.jobs.length;
              const previews = await Promise.all(work.jobs.map(job => fetchPreview(drive, job, signal)));
              for (const [index, job] of work.jobs.entries()) await keepPreview(ctx, leaseId, job, previews[index]);
              break;
            }
            default: { const unreachable: never = step; throw new Error(`Unknown step: ${String(unreachable)}`); }
          }
        }
      } catch (error) {
        if (!(error instanceof RootRefused)) throw error;
        while (kept(await ctx.runMutation(internal.media.driveIndex.refuseRoot, { leaseId })) === "more") if (outOfTime()) return await goOnLater();
        await ctx.runMutation(internal.media.driveIndex.stop, { leaseId, code: "not_in_library" });
        return null;
      }
    } catch (error) {
      if (error instanceof LeaseLost) return null;
      const code: DriveIndexErrorCode = error instanceof DriveFailure && error.code !== "type_not_allowed" ? error.code : "unknown";
      await ctx.runMutation(internal.media.driveIndex.stop, { leaseId, code });
      // Drive trouble is expected and recorded. Anything else is a fault in this code, and should be seen.
      if (!(error instanceof DriveFailure)) throw error;
      return null;
    } finally {
      clearTimeout(timer);
    }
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
export async function driveSourceRemoved(ctx: Ctx, asset: Pick<Doc<"mediaAssets">, "source" | "driveFileId">, role: MediaRole): Promise<boolean> {
  if ((role !== "reviewer" && role !== "admin") || asset.source !== "drive" || !asset.driveFileId) return false;
  return (await fileRow(ctx, asset.driveFileId))?.removed === true;
}
