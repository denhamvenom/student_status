import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { upload as words } from "../copy";
import { firstPartHash, readUploadError, uploadVideo, type PartUrl, type SavedUpload, type UploadApi, type UploadState } from "./multipart";

// The server is replaced by a small in-memory API (the system edge); the helper's own logic is what is under test. Part size is tiny here
// because the server, not the browser, chooses it and the helper must use what it is told.
const PART = 1000;
const fileOf = (size: number, name = "clip.mp4", fill = 5) => new File([new Uint8Array(size).fill(fill)], name, { type: "video/mp4" });
const instant = async () => undefined;

function fakeApi(options: { savedParts?: number[]; startError?: unknown; completeError?: unknown } = {}) {
  const calls: Array<{ fn: string; args: unknown }> = [];
  const api: UploadApi = {
    async start(args) {
      calls.push({ fn: "start", args });
      if (options.startError) throw options.startError;
      return { sessionId: "session-1", assetId: "asset-1", partSize: PART, partCount: Math.ceil(args.bytes / PART), expiresAt: 1 };
    },
    async partUrls(args) {
      calls.push({ fn: "partUrls", args });
      const urls: PartUrl[] = args.partNumbers.map(partNumber => ({ partNumber, url: `https://r2.example.invalid/part/${partNumber}?token=${calls.length}`, contentLength: PART, expiresAt: 1 }));
      return { urls, savedParts: options.savedParts ?? [] };
    },
    async recordPart(args) { calls.push({ fn: "recordPart", args }); return null; },
    async complete(args) { calls.push({ fn: "complete", args }); if (options.completeError) throw options.completeError; return { assetId: "asset-1", state: "checking" }; },
    async abort(args) { calls.push({ fn: "abort", args }); return null; },
  };
  return { api, calls, names: () => calls.map(call => call.fn) };
}

type Put = { url: string; size: number };
const okPut = (log: Put[], etag: string | null = '"etag"') => async (url: string, init: { body: Blob }) => { log.push({ url, size: init.body.size }); return { ok: true, headers: new Headers(etag ? { etag } : {}) }; };

describe("uploadVideo", () => {
  it("starts, sends each part at the size the server chose, records the ETag hints and completes", async () => {
    const { api, names, calls } = fakeApi();
    const puts: Put[] = [];
    const states: UploadState[] = [];
    const result = await uploadVideo(fileOf(2500), api, { fetchFn: okPut(puts), sleep: instant, onState: state => states.push(state) });
    expect(result).toEqual({ ok: true, assetId: "asset-1" });
    expect(puts.map(put => put.size)).toEqual([1000, 1000, 500]);
    expect(names()).toEqual(["start", "partUrls", "recordPart", "recordPart", "recordPart", "complete"]);
    expect(calls.filter(call => call.fn === "recordPart").map(call => (call.args as { partNumber: number }).partNumber)).toEqual([1, 2, 3]);
    expect(states.map(state => state.status)).toEqual(["starting", "sending", "sending", "sending", "finishing", "checking"]);
    expect(states[3]).toEqual({ status: "sending", sentParts: 3, totalParts: 3 });
  });

  it("asks for addresses at most five parts at a time", async () => {
    const { api, calls } = fakeApi();
    await uploadVideo(fileOf(7 * PART), api, { fetchFn: okPut([]), sleep: instant });
    expect(calls.filter(call => call.fn === "partUrls").map(call => (call.args as { partNumbers: number[] }).partNumbers)).toEqual([[1, 2, 3, 4, 5], [6, 7]]);
  });

  it("tries a failed part again with a fresh address and a growing wait, then carries on", async () => {
    const { api, calls } = fakeApi();
    const waits: number[] = [];
    let n = 0;
    const urlsUsed: string[] = [];
    const flaky = async (url: string) => { urlsUsed.push(url); if (++n <= 2) throw new TypeError("Failed to fetch"); return { ok: true, headers: new Headers() }; };
    const result = await uploadVideo(fileOf(PART), api, { fetchFn: flaky, sleep: async ms => { waits.push(ms); } });
    expect(result.ok).toBe(true);
    expect(waits).toEqual([500, 1500]);
    expect(new Set(urlsUsed).size).toBe(3); // a new address each time
    expect(calls.filter(call => call.fn === "partUrls")).toHaveLength(3);
    expect(calls.some(call => call.fn === "recordPart")).toBe(false); // no ETag was readable, so no hint is saved
  });

  it("gives up after the allowed tries, keeps what is needed to resume, and never completes", async () => {
    const { api, names } = fakeApi();
    const result = await uploadVideo(fileOf(2 * PART), api, { fetchFn: async () => { throw new TypeError("Failed to fetch https://secret.example.invalid/?X-Amz-Signature=abc"); }, sleep: instant, attempts: 3 });
    expect(result).toMatchObject({ ok: false, code: "connection_lost", message: "The connection was lost. Choose the same video to pick up where it stopped." });
    expect(JSON.stringify(result)).not.toMatch(/X-Amz|secret\.example/);
    if (!result.ok) expect(result.saved).toMatchObject({ sessionId: "session-1", partSize: PART, partCount: 2, name: "clip.mp4", size: 2 * PART });
    expect(names()).not.toContain("complete");
  });

  it("treats a response that is not ok like a failed try", async () => {
    const { api } = fakeApi();
    let n = 0;
    const result = await uploadVideo(fileOf(PART), api, { fetchFn: async () => ({ ok: ++n > 1, headers: new Headers() }), sleep: instant });
    expect(result.ok).toBe(true);
    expect(n).toBe(2);
  });

  it("resumes the same file: parts the server reports as saved are skipped, and the session is not started again", async () => {
    const first = fakeApi();
    let saved: SavedUpload | undefined;
    await uploadVideo(fileOf(3 * PART), first.api, { fetchFn: async () => { throw new TypeError("offline"); }, sleep: instant, attempts: 1, onSaved: value => { saved = value; } });
    expect(saved).toBeDefined();
    const second = fakeApi({ savedParts: [1, 2] });
    const puts: Put[] = [];
    const result = await uploadVideo(fileOf(3 * PART), second.api, { resume: saved, fetchFn: okPut(puts), sleep: instant });
    expect(result).toEqual({ ok: true, assetId: "asset-1" });
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain("/part/3");
    expect(second.names()).not.toContain("start");
    expect(second.names().at(-1)).toBe("complete");
  });

  it("refuses to resume with a different file, without calling the server", async () => {
    const saved: SavedUpload = { sessionId: "session-1", assetId: "asset-1", partSize: PART, partCount: 3, name: "clip.mp4", size: 3 * PART, firstPartHash: await firstPartHash(fileOf(3 * PART), PART) };
    for (const other of [fileOf(3 * PART, "other.mp4"), fileOf(3 * PART + 1), fileOf(3 * PART, "clip.mp4", 9)]) {
      const { api, calls } = fakeApi();
      const result = await uploadVideo(other, api, { resume: saved, fetchFn: okPut([]), sleep: instant });
      expect(result).toMatchObject({ ok: false, code: "wrong_file" });
      expect(calls).toHaveLength(0);
    }
  });

  it("shows only the server's mapped message for a refusal, and a plain one for anything else", async () => {
    const refused = fakeApi({ startError: new ConvexError({ code: "too_large", message: "This video is over 300 MB. Choose a shorter one or save it at a lower quality." }) });
    expect(await uploadVideo(fileOf(10), refused.api, { fetchFn: okPut([]), sleep: instant })).toEqual({ ok: false, code: "too_large", message: "This video is over 300 MB. Choose a shorter one or save it at a lower quality.", saved: null });
    const odd = fakeApi({ startError: new Error("Uncaught: token=abc123 at https://deployment.example.invalid") });
    const result = await uploadVideo(fileOf(10), odd.api, { fetchFn: okPut([]), sleep: instant });
    expect(result).toEqual({ ok: false, code: "unknown", message: "The upload failed. Try again. If it keeps happening, contact a Coach.", saved: null });
    expect(readUploadError(new Error("x"))).toEqual({ code: "unknown", message: "The upload failed. Try again. If it keeps happening, contact a Coach." });
  });

  it("forgets a session the server has ended, but keeps one it can still resume", async () => {
    const ended = fakeApi({ completeError: new ConvexError({ code: "upload_expired", message: "This upload ran out of time. Choose the video again to start over." }) });
    expect(await uploadVideo(fileOf(PART), ended.api, { fetchFn: okPut([]), sleep: instant })).toMatchObject({ ok: false, code: "upload_expired", saved: null });
    const busy = fakeApi({ completeError: new ConvexError({ code: "network", message: "The connection dropped. Check your signal and try again." }) });
    const result = await uploadVideo(fileOf(PART), busy.api, { fetchFn: okPut([]), sleep: instant });
    expect(result).toMatchObject({ ok: false, code: "network" });
    if (!result.ok) expect(result.saved?.sessionId).toBe("session-1");
  });

  it("stops when asked: the transfer is cancelled, the server is told to abort, and nothing completes", async () => {
    const { api, names } = fakeApi();
    const controller = new AbortController();
    const states: UploadState[] = [];
    const fetchFn = vi.fn(async () => { controller.abort(); throw new DOMException("aborted", "AbortError"); });
    const result = await uploadVideo(fileOf(2 * PART), api, { fetchFn, sleep: instant, signal: controller.signal, onState: state => states.push(state) });
    expect(result).toMatchObject({ ok: false, saved: null });
    expect(names()).toContain("abort");
    expect(names()).not.toContain("complete");
    expect(states.at(-1)).toEqual({ status: "stopped", message: "The upload was stopped. Choose the video to start again." });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("uploadVideo, stopped late", () => {
  it("does not complete when the stop comes while the last part is being sent", async () => {
    const { api, names } = fakeApi();
    const controller = new AbortController();
    const fetchFn = async () => { controller.abort(); return { ok: true, headers: new Headers({ etag: '"e"' }) }; };
    expect(await uploadVideo(fileOf(PART), api, { fetchFn, sleep: instant, signal: controller.signal })).toMatchObject({ ok: false, saved: null });
    expect(names()).toEqual(["start", "partUrls", "abort"]);
  });

  it("stops the session when a call fails after the stop", async () => {
    const { api, names } = fakeApi();
    const controller = new AbortController();
    api.recordPart = async () => { controller.abort(); throw new Error("signed out"); };
    expect(await uploadVideo(fileOf(PART), api, { fetchFn: okPut([]), sleep: instant, signal: controller.signal })).toMatchObject({ ok: false, saved: null });
    expect(names().at(-1)).toBe("abort");
  });
});

describe("copy shared with the server", () => {
  it("shows the server's own `unknown` text when the browser has to say the upload failed", () => {
    const server = readFileSync(fileURLToPath(new URL("../../../../convex/lib/mediaUpload.ts", import.meta.url)), "utf8");
    expect(server).toContain(`unknown: "${words.failed}"`);
  });
});
