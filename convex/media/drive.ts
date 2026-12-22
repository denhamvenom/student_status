// The team media Shared Drive (IMPLEMENTATION.md 6.2). This is the ONLY code that calls Google Drive.
//
// - Read-only, with the deployment's own `MEDIA_DRIVE_*` service account and no other.
// - The scope rule (Sec-Q3/Q16 #11) lives here, at the lowest level: `openFile` checks it against live metadata, and `readRange` reads only a
//   file that `openFile` of the same client returned. Scope "test" sees only the test folder; scope "team" sees the drive except that folder.
// - Nothing is logged. Every failure is a `DriveFailure` with a mapped code and a fixed message: never a URL, id, name, token or key,
//   and nothing Google said.

import { env } from "../_generated/server";
import { GoogleKeyError, GoogleTokenError, googleServiceToken } from "../lib/googleAuth";

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const READ_ONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
/** Never owners, permissions, users or location. */
const METADATA_FIELDS = "id,name,mimeType,size,md5Checksum,driveId,parents,trashed";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
/** Parent links followed from a file before giving up. */
const MAX_ANCESTRY_LEVELS = 20;
const TRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 64 * 1024;

export type DriveCode = "drive_off" | "not_in_library" | "type_not_allowed" | "network" | "unknown";
const MESSAGES: Record<DriveCode, string> = {
  drive_off: "The team Drive is not set up.",
  not_in_library: "That file is not in the media library.",
  type_not_allowed: "That kind of file can’t be used.",
  network: "The connection to the team Drive failed. Try again.",
  unknown: "The team Drive could not be read. Try again.",
};

export class DriveFailure extends Error {
  constructor(readonly code: DriveCode) {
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

// ---------- The client ----------

/** A file that passed the scope check. Only the object `openFile` returned can be read; a copy of it cannot. */
export type DriveFile = Readonly<{ id: string; name: string; mimeType: string; size: number; md5: string }>;

export type DriveClient = {
  /**
   * The live metadata of one file, after the drive, trash and folder checks. `mimeType` is what Drive says: the caller applies the
   * allow-list and size caps and checks the bytes. A file with no size or checksum (a Google Doc, a shortcut, a folder) is `type_not_allowed`.
   */
  openFile(fileId: string, signal?: AbortSignal): Promise<DriveFile>;
  /** Exactly `length` bytes from `start`, both inside the file's size. */
  readRange(file: DriveFile, start: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
};

/** Injectable for tests. */
export type DriveDeps = {
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  getToken?: (email: string, privateKey: string, scope: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
};

type Metadata = { id: string; name: string; mimeType: string; size: number | null; md5: string | null; driveId: string | null; parents: string[]; trashed: boolean };

/** Parses what Drive sent. Anything unexpected is dropped, and a missing value never widens access. */
function parseMetadata(text: string, requestedId: string): Metadata {
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new DriveFailure("unknown"); }
  if (!body || typeof body !== "object") throw new DriveFailure("unknown");
  const record = body as Record<string, unknown>;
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

async function isRateLimit(response: Response): Promise<boolean> {
  const bytes = await readCapped(response, MAX_JSON_BYTES);
  if (!bytes) return false;
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes)) as { error?: { errors?: Array<{ reason?: unknown }> } } | null;
    return body?.error?.errors?.some(item => item.reason === "rateLimitExceeded" || item.reason === "userRateLimitExceeded") === true;
  } catch { return false; }
}

async function failureFor(response: Response, kind: "metadata" | "media"): Promise<DriveFailure> {
  const { status } = response;
  if (status === 429 || status >= 500) return new DriveFailure("network");
  if (status === 401) return new DriveFailure("drive_off");
  if (status === 403 && await isRateLimit(response)) return new DriveFailure("network");
  if (kind === "metadata" && (status === 403 || status === 404)) return new DriveFailure("not_in_library");
  return new DriveFailure("unknown");
}

/** A bad key or a refused sign-in turns Drive off; only a transport problem or a busy Google is worth another try later. */
function tokenFailure(error: unknown): DriveFailure {
  if (error instanceof GoogleKeyError || error instanceof SyntaxError) return new DriveFailure("drive_off");
  if (error instanceof GoogleTokenError) return new DriveFailure(error.status === 429 || error.status >= 500 ? "network" : "drive_off");
  return new DriveFailure("network");
}

export function createDriveClient(config: DriveConfig, deps: DriveDeps = {}): DriveClient {
  const doFetch = deps.fetchFn ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  const getToken = deps.getToken ?? googleServiceToken;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const opened = new WeakSet<DriveFile>();
  let token: Promise<string> | null = null;

  /** One try, including reading the answer, under its own time limit. */
  async function attempt<T>(url: string, init: RequestInit, signal: AbortSignal | undefined, read: (response: Response) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    const timer = setTimeout(stop, REQUEST_TIMEOUT_MS);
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
  async function get<T>(url: string, headers: Record<string, string>, signal: AbortSignal | undefined, kind: "metadata" | "media", read: (response: Response) => Promise<T>): Promise<T> {
    if (signal?.aborted) throw new DriveFailure("network");
    token ??= getToken(config.email, config.privateKey, READ_ONLY_SCOPE).catch((error: unknown) => { throw tokenFailure(error); });
    const bearer = await unlessAborted(token, signal);
    const expected = kind === "media" ? 206 : 200;
    for (let tries = 1; ; tries++) {
      try {
        if (signal?.aborted) throw new DriveFailure("network");
        return await attempt(url, { method: "GET", headers: { ...headers, authorization: `Bearer ${bearer}` } }, signal, async response => {
          if (response.status === expected) return read(response);
          const failure = await failureFor(response, kind);
          void response.body?.cancel().catch(() => undefined);
          throw failure;
        });
      } catch (error) {
        // Anything that is not already mapped came from the transport. Its text can carry the URL, so none of it is kept.
        const failure = error instanceof DriveFailure ? error : new DriveFailure("network");
        if (failure.code !== "network" || tries >= TRIES || signal?.aborted) throw failure;
        await unlessAborted(sleep(tries * 1000), signal);
      }
    }
  }

  async function metadata(fileId: string, signal: AbortSignal | undefined): Promise<Metadata> {
    if (!ID_PATTERN.test(fileId)) throw new DriveFailure("not_in_library");
    const query = new URLSearchParams({ supportsAllDrives: "true", fields: METADATA_FIELDS });
    return get(`${DRIVE_FILES}/${fileId}?${query}`, {}, signal, "metadata", async response => {
      const bytes = await readCapped(response, MAX_JSON_BYTES);
      if (!bytes) throw new DriveFailure("unknown");
      return parseMetadata(new TextDecoder().decode(bytes), fileId);
    });
  }

  const inDrive = (item: Metadata) => item.driveId === config.driveId && !item.trashed;

  /**
   * Walks the parents, live, up to the test folder or the drive root. Anything that cannot be followed with certainty (no parent or several, a
   * cycle, an unreadable, trashed or foreign folder, too deep) refuses in both scopes.
   */
  async function requireInScope(file: Metadata, signal: AbortSignal | undefined): Promise<void> {
    const refused = new DriveFailure("not_in_library");
    if (!inDrive(file) || file.id === config.testFolderId) throw refused;
    const seen = new Set([file.id]);
    let item = file;
    for (let level = 1; level <= MAX_ANCESTRY_LEVELS; level++) {
      if (item.parents.length !== 1) throw refused;
      const parentId = item.parents[0];
      if (seen.has(parentId)) throw refused;
      seen.add(parentId);
      // The root's id is the drive's id. Reaching it means the test folder was not on the way.
      if (parentId === config.driveId) {
        if (config.scope === "team") return;
        throw refused;
      }
      if (parentId === config.testFolderId && config.scope === "team") throw refused;
      const folder = await metadata(parentId, signal);
      if (!inDrive(folder) || folder.mimeType !== FOLDER_TYPE) throw refused;
      // Test scope stops here: the dev account cannot read above the test folder.
      if (parentId === config.testFolderId) return;
      item = folder;
    }
    throw refused;
  }

  return {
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
  };
}

/** The Drive client for this deployment. Throws `DriveFailure("drive_off")` when Drive is not set up here. */
export const driveFromEnv = (): DriveClient => createDriveClient(loadDriveConfig(env));
