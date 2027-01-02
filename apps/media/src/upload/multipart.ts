import { upload as words } from "../copy";

// Browser side of the R2 multipart upload (IMPLEMENTATION.md 6.7 steps 2 and 3). It talks only to the five `uploads.*` functions, passed in as `UploadApi`,
// and PUTs each part to the presigned URL the server gave for exactly that part. The server decides everything that matters: sizes, part numbers,
// which parts count and when the upload is complete. What this saves for resuming is a hint only. Screens use it through phoneUploads.ts.
//
// R2 sends no CORS headers on an error, so the browser cannot read why a PUT failed. A failed PUT is just "try that part again".

/** Codes the server sends in a ConvexError (convex/lib/mediaUpload.ts), plus the two only the browser knows. */
export type UploadCode =
  | "type_not_allowed" | "too_large" | "size_mismatch" | "bad_header" | "metadata_found" | "location_found" | "upload_expired" | "storage" | "network" | "unknown"
  | "phone_upload_off" | "too_many_open" | "daily_limit" | "too_many_starts" | "bad_part" | "session_not_found" | "session_closed"
  | "connection_lost" | "wrong_file";

export type StartResult = { sessionId: string; assetId: string; partSize: number; partCount: number; expiresAt: number };
export type PartUrl = { partNumber: number; url: string; contentLength: number; expiresAt: number };

// Method syntax (not property syntax), so the Convex-typed functions, whose ids are branded strings, fit.
export type UploadApi = {
  start(args: { name: string; mimeType: string; bytes: number; uploadedVia?: "share_target" | "picker"; as?: string }): Promise<StartResult>;
  partUrls(args: { sessionId: string; partNumbers: number[] }): Promise<{ urls: PartUrl[]; savedParts: number[] }>;
  recordPart(args: { sessionId: string; partNumber: number; etag: string }): Promise<null>;
  complete(args: { sessionId: string }): Promise<{ assetId: string; state: "checking" }>;
  abort(args: { sessionId: string }): Promise<null>;
};

/** What to keep (for example in localStorage) so a reload can resume: the same file is recognised by name, size and a hash of its first part. */
export type SavedUpload = { sessionId: string; assetId: string; partSize: number; partCount: number; name: string; size: number; firstPartHash: string };

/** One explicit state, with named transitions: idle → starting → sending → finishing → checking, or failed or stopped from any of them. */
export type UploadState =
  | { status: "idle" }
  | { status: "starting" }
  | { status: "sending"; sentParts: number; totalParts: number }
  | { status: "finishing" }
  | { status: "checking"; assetId: string }
  | { status: "failed"; code: UploadCode; message: string }
  | { status: "stopped"; message: string };

export type UploadResult = { ok: true; assetId: string } | { ok: false; code: UploadCode; message: string; saved: SavedUpload | null };

export type UploadOptions = {
  uploadedVia?: "share_target" | "picker";
  /** The person it is for. The server refuses it when it arrives as somebody else's. */
  as?: string;
  /** Continue an earlier upload of the same file. The file must match what was saved. */
  resume?: SavedUpload;
  /** Called as soon as the server has a session, so the caller can keep it for a resume. */
  onSaved?: (saved: SavedUpload) => void;
  onState?: (state: UploadState) => void;
  signal?: AbortSignal;
  fetchFn?: (url: string, init: { method: "PUT"; body: Blob; signal?: AbortSignal }) => Promise<Pick<Response, "ok" | "headers">>;
  /** Waits between tries of one part. Tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
  /** Tries per part (default 4) with growing waits. */
  attempts?: number;
};

const URLS_PER_CALL = 5;
const BACKOFF_MS = [500, 1500, 4000, 8000];

const sleepFor = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** A refusal the server sent (its mapped code and fixed message), or a generic failure. Nothing else from the error is shown. */
export function readUploadError(error: unknown): { code: UploadCode; message: string } {
  const data = typeof error === "object" && error !== null && "data" in error ? (error as { data: unknown }).data : null;
  if (typeof data === "object" && data !== null && "code" in data && "message" in data && typeof data.code === "string" && typeof data.message === "string") return { code: data.code as UploadCode, message: data.message };
  return { code: "unknown", message: words.failed };
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** A hash of the first part, so a resume can tell that the same file was chosen again. */
export async function firstPartHash(file: Blob, partSize: number): Promise<string> {
  return sha256Hex(await file.slice(0, partSize).arrayBuffer());
}

class Stop extends Error {}

export async function uploadVideo(file: File, api: UploadApi, options: UploadOptions = {}): Promise<UploadResult> {
  const put = options.fetchFn ?? ((url, init) => fetch(url, init));
  const sleep = options.sleep ?? sleepFor;
  const attempts = Math.max(1, options.attempts ?? 4);
  const emit = (next: UploadState) => options.onState?.(next);
  let saved: SavedUpload | null = options.resume ?? null;
  const set = emit;
  const fail = (code: UploadCode, message: string): UploadResult => { set({ status: "failed", code, message }); return { ok: false, code, message, saved }; };
  const checkStopped = () => { if (options.signal?.aborted) throw new Stop(); };

  try {
    set({ status: "starting" });
    let session: Pick<StartResult, "sessionId" | "assetId" | "partSize" | "partCount">;
    if (saved) {
      // A reload: the same file again, recognised by name, size and the hash of its first part.
      if (saved.name !== file.name || saved.size !== file.size || saved.firstPartHash !== await firstPartHash(file, saved.partSize)) return fail("wrong_file", words.wrongFile);
      session = { sessionId: saved.sessionId, assetId: saved.assetId, partSize: saved.partSize, partCount: saved.partCount };
    } else {
      session = await api.start({ name: file.name, mimeType: file.type, bytes: file.size, uploadedVia: options.uploadedVia, as: options.as });
      saved = { sessionId: session.sessionId, assetId: session.assetId, partSize: session.partSize, partCount: session.partCount, name: file.name, size: file.size, firstPartHash: await firstPartHash(file, session.partSize) };
      options.onSaved?.(saved);
    }
    checkStopped();

    const already = new Set<number>();
    let sent = 0;
    const slice = (partNumber: number) => file.slice((partNumber - 1) * session.partSize, Math.min(partNumber * session.partSize, file.size));
    for (let first = 1; first <= session.partCount; first += URLS_PER_CALL) {
      const numbers = Array.from({ length: Math.min(URLS_PER_CALL, session.partCount - first + 1) }, (_, index) => first + index);
      const minted = await api.partUrls({ sessionId: session.sessionId, partNumbers: numbers });
      let urls = minted.urls;
      if (first === 1) for (const number of minted.savedParts) already.add(number); // a hint to skip work; the server checks the real parts when it completes
      for (const partNumber of numbers) {
        checkStopped();
        if (already.has(partNumber)) { sent++; set({ status: "sending", sentParts: sent, totalParts: session.partCount }); continue; }
        let etag: string | null = null;
        for (let attempt = 0; ; attempt++) {
          const target = urls.find(entry => entry.partNumber === partNumber);
          if (!target) throw new Error("No upload address came back for one piece of the video.");
          try {
            const response = await put(target.url, { method: "PUT", body: slice(partNumber), signal: options.signal });
            if (response.ok) { etag = response.headers.get("etag"); break; }
          } catch {
            if (options.signal?.aborted) throw new Stop();
            // The browser cannot read why a PUT failed (R2 sends no CORS headers on errors): it is tried again below.
          }
          if (attempt + 1 >= attempts) return fail("connection_lost", words.connectionLost);
          await sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
          checkStopped();
          // The address may have expired during a long wait: ask for a fresh one before the next try.
          urls = (await api.partUrls({ sessionId: session.sessionId, partNumbers: [partNumber] })).urls;
        }
        checkStopped(); // a PUT that ended after the stop counts for nothing
        if (etag) await api.recordPart({ sessionId: session.sessionId, partNumber, etag });
        sent++;
        set({ status: "sending", sentParts: sent, totalParts: session.partCount });
      }
    }
    checkStopped(); // once completing has started the video is added, so this is the last moment to stop
    set({ status: "finishing" });
    const done = await api.complete({ sessionId: session.sessionId });
    set({ status: "checking", assetId: done.assetId });
    return { ok: true, assetId: done.assetId };
  } catch (error) {
    // A call that fails after a stop is part of the stop: the session must not be left open.
    if (error instanceof Stop || options.signal?.aborted) {
      if (saved) {
        // Best effort: the server's sweeper aborts anything left open, so a failure here changes nothing the user can act on.
        try { await api.abort({ sessionId: saved.sessionId }); } catch { saved = null; }
      }
      set({ status: "stopped", message: words.stopped });
      return { ok: false, code: "unknown", message: words.stopped, saved: null };
    }
    const mapped = readUploadError(error);
    // An upload the server has ended cannot be resumed; any other failure can.
    const ended = ["upload_expired", "session_closed", "session_not_found", "size_mismatch"].includes(mapped.code);
    if (ended) saved = null;
    return fail(mapped.code, mapped.message);
  }
}
