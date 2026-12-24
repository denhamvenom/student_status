// The team media Shared Drive (IMPLEMENTATION.md 6.2). This is the ONLY code that calls Google Drive.
//
// - Read-only, with the deployment's own `MEDIA_DRIVE_*` service account and no other.
// - The scope rule (Sec-Q3/Q16 #11) lives here, at the lowest level: `openFile` checks it against live metadata, and `readRange` reads only a
//   file that `openFile` of the same client returned. Scope "test" sees only the test folder; scope "team" sees the drive except that folder.
// - The library index (6.5) uses the same rule: `openFolder` and `openEntry` check the live ancestry, `listFolder` lists only a folder this client
//   opened and checks every item it gets, and `thumbnail` takes only an item this client returned. The changes feed is a hint and gives ids only.
// - Nothing is logged. Every failure is a `DriveFailure` with a mapped code and a fixed message: never a URL, id, name, token or key,
//   and nothing Google said.

import { env } from "../_generated/server";
import { GoogleKeyError, GoogleTokenError, googleServiceToken } from "../lib/googleAuth";
import { THUMBNAIL_MAX_BYTES } from "../lib/driveThumbnail";

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const READ_ONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
/** Never owners, permissions, users or location. */
const METADATA_FIELDS = "id,name,mimeType,size,md5Checksum,driveId,parents,trashed";
const DRIVE_CHANGES = "https://www.googleapis.com/drive/v3/changes";
/** What the index asks about a file (6.5, A-Md). Never owners, lastModifyingUser, permissions, sharingUser or imageMediaMetadata.location. */
const ITEM_FIELDS = "id,driveId,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents,hasThumbnail,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)";
const LIST_FIELDS = `nextPageToken,files(${ITEM_FIELDS})`;
const CHANGES_FIELDS = `nextPageToken,newStartPageToken,changes(fileId,removed,file(${ITEM_FIELDS}))`;
const START_TOKEN_FIELDS = "startPageToken";
const PAGE_SIZE = 100;
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
/** Parent links followed from a file before giving up. The index does not look for files any deeper. */
export const MAX_ANCESTRY_LEVELS = 20;
const TRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 64 * 1024;
/** A page of `PAGE_SIZE` items with their preview links. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2048}$/;
/** One try and a short wait: a file without a preview stays in the library, and a later walk asks again. */
const THUMBNAIL_LIMITS = { tries: 1, timeoutMs: 15_000 } as const;

export type DriveCode = "drive_off" | "not_in_library" | "type_not_allowed" | "network" | "unknown";
const MESSAGES: Record<DriveCode, string> = {
  drive_off: "The team Drive is not set up.",
  not_in_library: "That file is not in the media library.",
  type_not_allowed: "That kind of file can’t be used.",
  network: "The connection to the team Drive failed. Try again.",
  unknown: "The team Drive could not be read. Try again.",
};

export class DriveFailure extends Error {
  /**
   * `refused`: Google definitely said no, and not about one item: it refused this account's sign-in (or its key cannot be read), or the request itself,
   * as when the Drive service is switched off or a quota is used up. Never set for a connection, a rate limit or an answer that makes no sense.
   */
  constructor(readonly code: DriveCode, readonly refused = false) {
    super(MESSAGES[code]);
    this.name = "DriveFailure";
  }
}

// ---------- Config ----------

export type DriveConfig = Readonly<{ driveId: string; email: string; privateKey: string; testFolderId: string; scope: "test" | "team" }>;

/** The values `loadDriveConfig` reads. Callers pass `env` from `./_generated/server`. */
export type DriveEnvSource = {
  MEDIA_DRIVE_ID?: string;
  MEDIA_DRIVE_SA_EMAIL?: string;
  MEDIA_DRIVE_SA_KEY?: string;
  MEDIA_DRIVE_TEST_FOLDER_ID?: string;
  MEDIA_DRIVE_SCOPE?: string;
  MEDIA_DRIVE_TEAM_CLOUD_URL?: string;
  CONVEX_CLOUD_URL?: string;
};

/**
 * Reads the Drive settings. Anything unset or malformed refuses with `drive_off`, and so does scope "team" unless
 * `MEDIA_DRIVE_TEAM_CLOUD_URL` is this deployment's own `CONVEX_CLOUD_URL` (a copied env cannot read the team drive). The test folder is
 * required for both scopes, because "team" has to be able to leave it out.
 */
export function loadDriveConfig(source: DriveEnvSource): DriveConfig {
  const driveId = source.MEDIA_DRIVE_ID?.trim();
  const email = source.MEDIA_DRIVE_SA_EMAIL?.trim();
  const privateKey = source.MEDIA_DRIVE_SA_KEY?.trim();
  const testFolderId = source.MEDIA_DRIVE_TEST_FOLDER_ID?.trim();
  const scope = source.MEDIA_DRIVE_SCOPE;
  const off = new DriveFailure("drive_off");
  if (!driveId || !email || !privateKey || !testFolderId) throw off;
  if (!ID_PATTERN.test(driveId) || !ID_PATTERN.test(testFolderId) || driveId === testFolderId) throw off;
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw off;
  if (!privateKey.includes("-----BEGIN PRIVATE KEY-----") || !privateKey.includes("-----END PRIVATE KEY-----")) throw off;
  if (scope !== "test" && scope !== "team") throw off;
  if (scope === "team" && (!source.MEDIA_DRIVE_TEAM_CLOUD_URL || source.MEDIA_DRIVE_TEAM_CLOUD_URL !== source.CONVEX_CLOUD_URL)) throw off;
  return { driveId, email, privateKey, testFolderId, scope };
}

/** Cheap yes/no: true only when `loadDriveConfig` would succeed. */
export function driveConfigured(source: DriveEnvSource): boolean {
  try { loadDriveConfig(source); return true; } catch { return false; }
}

/** The id of the library's own top folder, or null when Drive is not set up here. In scope "team" it is the drive's id, which never goes to a client. */
export function libraryTopId(source: DriveEnvSource): string | null {
  try { return topIdOf(loadDriveConfig(source)); } catch { return null; }
}
const topIdOf = (config: DriveConfig) => (config.scope === "test" ? config.testFolderId : config.driveId);

// ---------- The client ----------

/** A file that passed the scope check. Only the object `openFile` returned can be read; a copy of it cannot. */
export type DriveFile = Readonly<{ id: string; name: string; mimeType: string; size: number; md5: string }>;

/** A folder that passed the scope check. `path` is the folder names from the top of the library down to this one, so it is empty for the top. */
export type DriveFolder = Readonly<{ id: string; path: readonly string[] }>;

/** One file or folder for the index. Only the object this client returned gives a preview. The preview link itself never leaves this file. */
export type DriveEntry = Readonly<{
  id: string; driveId: string; name: string; mimeType: string; isFolder: boolean; size: number | null; md5: string | null; modifiedTime: number;
  /** The folder it is directly in, and that folder's `path` as in `DriveFolder`. */
  folderId: string; path: readonly string[];
  width: number | null; height: number | null; durationMs: number | null; hasThumbnail: boolean;
}>;

/**
 * `unreadable`: ids of listed items whose details make no sense, so nothing is known about them except that they are there. `nameless`: something
 * was listed without a usable id, so an item missing from `entries` may still exist. `bad_token`: Drive refused the page token itself, so the
 * listing has to start again.
 */
export type DriveListPage = { kind: "page"; entries: DriveEntry[]; unreadable: string[]; nameless: boolean; nextPageToken: string | null } | { kind: "bad_token" };
/** `fileId` is null when the entry does not name a file. Nothing else Drive says in the feed is passed on: it is a hint to look at the file. */
export type DriveChange = Readonly<{ fileId: string | null; removed: boolean }>;
/** `nextToken` is where to go on from; `caughtUp` is true when there is nothing more for now. */
export type DriveChangesPage = { kind: "page"; changes: DriveChange[]; nextToken: string; caughtUp: boolean } | { kind: "bad_token" };

export type DriveClient = {
  /** The top of the library: the test folder (scope "test") or the drive itself (scope "team"). */
  readonly rootId: string;
  /** Names the drive and scope this client reads. A different value means a stored index belongs to another library. */
  readonly libraryKey: string;
  /**
   * The live metadata of one file, after the drive, trash and folder checks. `mimeType` is what Drive says: the caller applies the
   * allow-list and size caps and checks the bytes. A file with no size or checksum (a Google Doc, a shortcut, a folder) is `type_not_allowed`.
   */
  openFile(fileId: string, signal?: AbortSignal): Promise<DriveFile>;
  /** Exactly `length` bytes from `start`, both inside the file's size. */
  readRange(file: DriveFile, start: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
  /** A folder after the live drive, trash and ancestry checks. The top of the library is allowed. */
  openFolder(folderId: string, signal?: AbortSignal): Promise<DriveFolder>;
  /** One page of what is directly in an opened folder. An item that is not in this drive, is in the trash or has any other parent is left out. */
  listFolder(folder: DriveFolder, pageToken: string | null, signal?: AbortSignal): Promise<DriveListPage>;
  /** One file or folder, looked up live, after the same checks as `openFile`. */
  openEntry(id: string, signal?: AbortSignal): Promise<DriveEntry>;
  /** Where the changes feed stands now. */
  startPageToken(signal?: AbortSignal): Promise<string>;
  readChanges(pageToken: string, signal?: AbortSignal): Promise<DriveChangesPage>;
  /** Google's small preview of an item this client returned, as sent: the caller strips and checks it. Null when Drive has none. */
  thumbnail(entry: DriveEntry, signal?: AbortSignal): Promise<Uint8Array | null>;
};

/** Injectable for tests. */
export type DriveDeps = {
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  getToken?: (email: string, privateKey: string, scope: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
};

type Metadata = { id: string; name: string; mimeType: string; size: number | null; md5: string | null; driveId: string | null; parents: string[]; trashed: boolean };

/** Drive's answer as an object. Anything else is a `DriveFailure`. */
function parseObject(text: string): Record<string, unknown> {
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new DriveFailure("unknown"); }
  if (!body || typeof body !== "object") throw new DriveFailure("unknown");
  return body as Record<string, unknown>;
}

/** Parses what Drive sent. Anything unexpected is dropped, and a missing value never widens access. */
function parseMetadata(record: Record<string, unknown>, requestedId: string): Metadata {
  const { id, name, mimeType, size, md5Checksum, driveId, parents, trashed } = record;
  if (id !== requestedId || typeof name !== "string" || typeof mimeType !== "string") throw new DriveFailure("unknown");
  const bytes = typeof size === "string" && /^\d{1,15}$/.test(size) ? Number(size) : null;
  return {
    id: requestedId, name, mimeType,
    size: bytes,
    md5: typeof md5Checksum === "string" && /^[0-9a-f]{32}$/i.test(md5Checksum) ? md5Checksum.toLowerCase() : null,
    driveId: typeof driveId === "string" ? driveId : null,
    parents: Array.isArray(parents) && parents.every((parent): parent is string => typeof parent === "string") ? parents : [],
    trashed: trashed !== false,
  };
}

type Item = Metadata & Pick<DriveEntry, "width" | "height" | "durationMs" | "hasThumbnail" | "modifiedTime"> & { thumbnailLink: string | null };

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});
const wholeNumber = (value: unknown, max: number) => (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= max ? value : null);

/**
 * Whether the facts the scope check rests on have the right shape. `parseMetadata` reads a senseless one as a refusal, which is right for opening a
 * file. The index hides rows on a refusal, so there a senseless answer must stay apart from a real one. Drive leaves out `driveId` for My Drive
 * and `parents` when the account cannot see the parent, so those two may be missing.
 */
function scopeFactsMakeSense({ trashed, driveId, parents }: Record<string, unknown>): boolean {
  return typeof trashed === "boolean" && (driveId === undefined || typeof driveId === "string")
    && (parents === undefined || (Array.isArray(parents) && parents.every(parent => typeof parent === "string")));
}

/** The same facts plus what the index keeps, or null when they make no sense. Picture sizes and lengths are only shown, so a bad one is left out. */
function parseItem(record: Record<string, unknown>, id: string): Item | null {
  if (record.id !== id || typeof record.name !== "string" || typeof record.mimeType !== "string" || !scopeFactsMakeSense(record)) return null;
  const facts = parseMetadata(record, id);
  const media = asRecord(facts.mimeType.startsWith("video/") ? record.videoMediaMetadata : record.imageMediaMetadata);
  const { durationMillis } = media;
  const time = typeof record.modifiedTime === "string" && /^\d{4}-\d\d-\d\dT/.test(record.modifiedTime) ? Date.parse(record.modifiedTime) : Number.NaN;
  if (!Number.isFinite(time)) return null;
  const link = typeof record.thumbnailLink === "string" ? record.thumbnailLink : null;
  return {
    ...facts,
    modifiedTime: time,
    width: wholeNumber(media.width, 100_000), height: wholeNumber(media.height, 100_000),
    durationMs: typeof durationMillis === "string" && /^\d{1,10}$/.test(durationMillis) ? Number(durationMillis) : null,
    hasThumbnail: record.hasThumbnail === true && link !== null, thumbnailLink: link,
  };
}

/** A page token, null when there is none. One that is not plain text is a malformed answer. */
function parseToken(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !PAGE_TOKEN.test(value)) throw new DriveFailure("unknown");
  return value;
}

/** Google's preview address, asked for at 400 pixels. Null unless it is https on one of Google's picture hosts (lh3 and its like): the token goes with this request. */
function thumbnailUrl(link: string): string | null {
  let url: URL;
  try { url = new URL(link.replace(/=s\d+$/, "=s400")); } catch { return null; }
  const { protocol, hostname, port, username, password } = url;
  return protocol === "https:" && /^lh\d+\.googleusercontent\.com$/.test(hostname) && !port && !username && !password ? url.href : null;
}

/** Settles with `promise`, or fails as soon as `signal` aborts, so a call that never answers cannot hold the caller. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DriveFailure("network"));
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** The body, or null as soon as it is longer than `cap`. */
async function readCapped(response: Response, cap: number): Promise<Uint8Array | null> {
  const out = new Uint8Array(cap);
  let total = 0;
  if (!response.body) return out.subarray(0, 0);
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out.subarray(0, total);
      if (total + value.length > cap) return null;
      out.set(value, total);
      total += value.length;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/** Why Google answered 403, as far as it says. */
async function refusalReasons(response: Response): Promise<unknown[]> {
  const bytes = await readCapped(response, MAX_JSON_BYTES);
  if (!bytes) return [];
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes)) as { error?: { errors?: Array<{ reason?: unknown }> } } | null;
    return body?.error?.errors?.map(item => item.reason) ?? [];
  } catch { return []; }
}

/**
 * What a refusal means. `index` is a file, folder or list looked up for the library index, which hides rows on a refusal and so has to know a real
 * one. `other` is a call whose refusal says nothing about a file: the changes feed. `picture` is a preview, on another host: its refusal says
 * nothing about our sign-in either.
 */
type CallKind = "metadata" | "media" | "index" | "other" | "picture";
/** `alsoRead`: a status that `read` handles itself, besides the normal one. */
type CallOptions = { tries?: number; timeoutMs?: number; alsoRead?: (status: number) => boolean };
const RATE_LIMITS: unknown[] = ["rateLimitExceeded", "userRateLimitExceeded"];
/**
 * The reasons that say this account may not read this item. Any other 403 (a used-up quota, a switched-off API, a reason nobody has met yet) says
 * nothing about the item, so the index must not hide anything because of it.
 */
const ABOUT_ACCESS: unknown[] = ["insufficientFilePermissions", "teamDriveMembershipRequired", "appNotAuthorizedToFile"];

async function failureFor(response: Response, kind: CallKind): Promise<DriveFailure> {
  const { status } = response;
  if (status === 429 || status >= 500) return new DriveFailure("network");
  if (status === 401) return kind === "picture" ? new DriveFailure("unknown") : new DriveFailure("drive_off", true);
  const refused = new DriveFailure("unknown", status >= 400 && status !== 408);
  const reasons = status === 403 ? await refusalReasons(response) : [];
  if (reasons.some(reason => RATE_LIMITS.includes(reason))) return new DriveFailure("network");
  if (kind === "index" && status === 403 && !(reasons.length > 0 && reasons.every(reason => ABOUT_ACCESS.includes(reason)))) return refused;
  if ((kind === "metadata" || kind === "index") && (status === 403 || status === 404)) return new DriveFailure("not_in_library");
  return refused;
}

/** A bad key or a refused sign-in turns Drive off; only a transport problem or a busy Google is worth another try later. */
function tokenFailure(error: unknown): DriveFailure {
  if (error instanceof GoogleKeyError) return new DriveFailure("drive_off", true);
  if (error instanceof SyntaxError) return new DriveFailure("drive_off");
  if (error instanceof GoogleTokenError) return error.status === 429 || error.status >= 500 ? new DriveFailure("network") : new DriveFailure("drive_off", error.status >= 400 && error.status !== 408);
  return new DriveFailure("network");
}

export function createDriveClient(config: DriveConfig, deps: DriveDeps = {}): DriveClient {
  const doFetch = deps.fetchFn ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  const getToken = deps.getToken ?? googleServiceToken;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const opened = new WeakSet<DriveFile>();
  const openedFolders = new WeakSet<DriveFolder>();
  /** Every entry handed out, with its preview link. */
  const entryLinks = new WeakMap<DriveEntry, string | null>();
  const rootId = topIdOf(config);
  let token: Promise<string> | null = null;

  /** One try, including reading the answer, under its own time limit. */
  async function attempt<T>(url: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number, read: (response: Response) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      // The token must never follow a redirect to another host.
      return await unlessAborted(doFetch(url, { ...init, redirect: "manual", signal: controller.signal }).then(read), controller.signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  /** An authorized GET. A `network` failure is tried again (1 s, then 2 s) unless the caller has given up. */
  async function get<T>(
    url: string, headers: Record<string, string>, signal: AbortSignal | undefined, kind: CallKind, read: (response: Response) => Promise<T>,
    { tries: maxTries = TRIES, timeoutMs = REQUEST_TIMEOUT_MS, alsoRead }: CallOptions = {},
  ): Promise<T> {
    if (signal?.aborted) throw new DriveFailure("network");
    token ??= getToken(config.email, config.privateKey, READ_ONLY_SCOPE).catch((error: unknown) => { throw tokenFailure(error); });
    const bearer = await unlessAborted(token, signal);
    const expected = kind === "media" ? 206 : 200;
    for (let tries = 1; ; tries++) {
      try {
        if (signal?.aborted) throw new DriveFailure("network");
        return await attempt(url, { method: "GET", headers: { ...headers, authorization: `Bearer ${bearer}` } }, signal, timeoutMs, async response => {
          if (response.status === expected || alsoRead?.(response.status)) return read(response);
          const failure = await failureFor(response, kind);
          void response.body?.cancel().catch(() => undefined);
          throw failure;
        });
      } catch (error) {
        // Anything that is not already mapped came from the transport. Its text can carry the URL, so none of it is kept.
        const failure = error instanceof DriveFailure ? error : new DriveFailure("network");
        if (failure.code !== "network" || tries >= maxTries || signal?.aborted) throw failure;
        await unlessAborted(sleep(tries * 1000), signal);
      }
    }
  }

  const readObject = (cap: number) => async (response: Response) => {
    const bytes = await readCapped(response, cap);
    if (!bytes) throw new DriveFailure("unknown");
    return parseObject(new TextDecoder().decode(bytes));
  };

  /** files.get with one of the two pinned field lists. */
  async function lookUp(fileId: string, fields: string, signal: AbortSignal | undefined, kind: "metadata" | "index"): Promise<Record<string, unknown>> {
    if (!ID_PATTERN.test(fileId)) throw new DriveFailure("not_in_library");
    const query = new URLSearchParams({ supportsAllDrives: "true", fields });
    return get(`${DRIVE_FILES}/${fileId}?${query}`, {}, signal, kind, readObject(MAX_JSON_BYTES));
  }
  async function metadata(fileId: string, signal: AbortSignal | undefined, kind: "metadata" | "index" = "metadata"): Promise<Metadata> {
    const record = await lookUp(fileId, METADATA_FIELDS, signal, kind);
    if (kind === "index" && !scopeFactsMakeSense(record)) throw new DriveFailure("unknown");
    return parseMetadata(record, fileId);
  }

  /** A list or changes page, or null when Drive answered with one of the statuses that mean it refused the page token. */
  function getPage(url: string, signal: AbortSignal | undefined, kind: "index" | "other", tokenRefused: readonly number[]): Promise<Record<string, unknown> | null> {
    return get(url, {}, signal, kind, async response => {
      if (response.status === 200) return readObject(MAX_PAGE_BYTES)(response);
      void response.body?.cancel().catch(() => undefined);
      return null;
    }, { alsoRead: status => tokenRefused.includes(status) });
  }

  const inDrive = (item: Metadata) => item.driveId === config.driveId && !item.trashed;
  /** The drive's own top folder, which Google may describe without a `driveId`: its id is the drive's id. Only `openFolder` asks. */
  const isDriveTop = (item: Metadata) => config.scope === "team" && item.id === config.driveId && item.driveId === null && !item.trashed;

  /**
   * Walks the parents, live, up to the test folder or the drive root. Anything that cannot be followed with certainty (no parent or several, a
   * cycle, an unreadable, trashed or foreign folder, too deep) refuses in both scopes. Returns the names of the folders between the top and the file.
   */
  async function requireInScope(file: Metadata, signal: AbortSignal | undefined, kind: "metadata" | "index" = "metadata"): Promise<string[]> {
    const refused = new DriveFailure("not_in_library");
    if (!inDrive(file) || file.id === config.testFolderId) throw refused;
    const seen = new Set([file.id]);
    const path: string[] = [];
    let item = file;
    for (let level = 1; level <= MAX_ANCESTRY_LEVELS; level++) {
      if (item.parents.length !== 1) throw refused;
      const parentId = item.parents[0];
      if (seen.has(parentId)) throw refused;
      seen.add(parentId);
      // The root's id is the drive's id. Reaching it means the test folder was not on the way.
      if (parentId === config.driveId) {
        if (config.scope === "team") return path;
        throw refused;
      }
      if (parentId === config.testFolderId && config.scope === "team") throw refused;
      const folder = await metadata(parentId, signal, kind);
      if (!inDrive(folder) || folder.mimeType !== FOLDER_TYPE) throw refused;
      // Test scope stops here: the dev account cannot read above the test folder.
      if (parentId === config.testFolderId) return path;
      path.unshift(folder.name);
      item = folder;
    }
    throw refused;
  }

  /** Hands out an entry this client will know again. Only for an item that passed the scope check, so its drive is ours and it has one parent. */
  function issueEntry(item: Item, path: readonly string[]): DriveEntry {
    const { id, name, mimeType, size, md5, modifiedTime, width, height, durationMs, hasThumbnail } = item;
    const entry: DriveEntry = Object.freeze({
      id, driveId: config.driveId, name, mimeType, isFolder: mimeType === FOLDER_TYPE, size, md5, modifiedTime, folderId: item.parents[0], path, width, height, durationMs, hasThumbnail,
    });
    entryLinks.set(entry, item.thumbnailLink);
    return entry;
  }

  /** The feed of the whole drive for a member; the account's own feed for the dev account, which is refused every `driveId` form (S8). */
  const feedScope = () => ({ supportsAllDrives: "true", ...(config.scope === "team" ? { driveId: config.driveId } : {}) });

  return {
    rootId,
    libraryKey: `${config.scope}:${config.driveId}:${config.testFolderId}`,
    async openFile(fileId, signal) {
      const file = await metadata(fileId, signal);
      await requireInScope(file, signal);
      // After the scope check, so a file outside the library is never told apart from one that does not exist.
      if (file.size === null || file.md5 === null) throw new DriveFailure("type_not_allowed");
      const result: DriveFile = Object.freeze({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, md5: file.md5 });
      opened.add(result);
      return result;
    },
    async readRange(file, start, length, signal) {
      if (!opened.has(file)) throw new DriveFailure("not_in_library");
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 1 || start + length > file.size) throw new DriveFailure("unknown");
      const end = start + length - 1;
      const query = new URLSearchParams({ alt: "media", supportsAllDrives: "true" });
      return get(`${DRIVE_FILES}/${file.id}?${query}`, { range: `bytes=${start}-${end}` }, signal, "media", async response => {
        if (response.headers.get("content-range") !== `bytes ${start}-${end}/${file.size}`) throw new DriveFailure("unknown");
        const bytes = await readCapped(response, length);
        if (!bytes || bytes.length !== length) throw new DriveFailure("unknown");
        return bytes;
      });
    },
    async openFolder(folderId, signal) {
      const item = await metadata(folderId, signal, "index");
      if (!(inDrive(item) || isDriveTop(item)) || item.mimeType !== FOLDER_TYPE) throw new DriveFailure("not_in_library");
      const path = folderId === rootId ? [] : [...await requireInScope(item, signal, "index"), item.name];
      const folder: DriveFolder = Object.freeze({ id: item.id, path: Object.freeze(path) });
      openedFolders.add(folder);
      return folder;
    },
    async listFolder(folder, pageToken, signal) {
      if (!openedFolders.has(folder)) throw new DriveFailure("not_in_library");
      const query = new URLSearchParams({
        q: `'${folder.id}' in parents`, fields: LIST_FIELDS, pageSize: String(PAGE_SIZE), includeItemsFromAllDrives: "true",
        ...feedScope(), ...(config.scope === "team" ? { corpora: "drive" } : {}), ...(pageToken === null ? {} : { pageToken }),
      });
      const body = await getPage(`${DRIVE_FILES}?${query}`, signal, "index", pageToken === null ? [] : [400, 410]);
      if (!body) return { kind: "bad_token" };
      const nextPageToken = parseToken(body.nextPageToken);
      if (!Array.isArray(body.files) || (nextPageToken !== null && nextPageToken === pageToken)) throw new DriveFailure("unknown");
      const entries: DriveEntry[] = [], unreadable: string[] = [];
      let nameless = false;
      for (const file of body.files as unknown[]) {
        const record = asRecord(file);
        const { id } = record;
        if (typeof id !== "string" || !ID_PATTERN.test(id)) { nameless = true; continue; }
        const item = parseItem(record, id);
        // Drive listed it in this folder, so an answer with no parent at all is as senseless as a malformed one.
        if (!item || item.parents.length === 0) unreadable.push(id);
        else if (inDrive(item) && item.parents.length === 1 && item.parents[0] === folder.id && id !== config.testFolderId) entries.push(issueEntry(item, folder.path));
      }
      return { kind: "page", entries, unreadable, nameless, nextPageToken };
    },
    async openEntry(id, signal) {
      const item = parseItem(await lookUp(id, ITEM_FIELDS, signal, "index"), id);
      if (!item) throw new DriveFailure("unknown");
      return issueEntry(item, Object.freeze(await requireInScope(item, signal, "index")));
    },
    async startPageToken(signal) {
      const query = new URLSearchParams({ ...feedScope(), fields: START_TOKEN_FIELDS });
      const token = parseToken((await get(`${DRIVE_CHANGES}/startPageToken?${query}`, {}, signal, "other", readObject(MAX_JSON_BYTES))).startPageToken);
      if (token === null) throw new DriveFailure("unknown");
      return token;
    },
    async readChanges(pageToken, signal) {
      const query = new URLSearchParams({ ...feedScope(), pageToken, fields: CHANGES_FIELDS, pageSize: String(PAGE_SIZE), includeItemsFromAllDrives: "true" });
      const body = await getPage(`${DRIVE_CHANGES}?${query}`, signal, "other", [400, 404, 410]);
      if (!body) return { kind: "bad_token" };
      const more = parseToken(body.nextPageToken), end = parseToken(body.newStartPageToken);
      const nextToken = more ?? end;
      if (!Array.isArray(body.changes) || nextToken === null || more === pageToken) throw new DriveFailure("unknown");
      const changes = body.changes.map((change: unknown): DriveChange => {
        const { fileId, removed } = asRecord(change);
        return Object.freeze({ fileId: typeof fileId === "string" && ID_PATTERN.test(fileId) ? fileId : null, removed: removed !== false });
      });
      return { kind: "page", changes, nextToken, caughtUp: more === null };
    },
    async thumbnail(entry, signal) {
      const link = entryLinks.get(entry);
      if (link === undefined) throw new DriveFailure("not_in_library");
      if (link === null || !entry.hasThumbnail) return null;
      const url = thumbnailUrl(link);
      if (!url) throw new DriveFailure("unknown");
      return get(url, {}, signal, "picture", async response => {
        const bytes = await readCapped(response, THUMBNAIL_MAX_BYTES);
        if (!bytes) throw new DriveFailure("unknown");
        return bytes.slice();
      }, THUMBNAIL_LIMITS);
    },
  };
}

/** The Drive client for this deployment. Throws `DriveFailure("drive_off")` when Drive is not set up here. */
export const driveFromEnv = (): DriveClient => createDriveClient(loadDriveConfig(env));
