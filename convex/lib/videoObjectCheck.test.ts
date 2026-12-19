import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { R2Failure, type R2Client } from "./r2";
import { checkObject } from "./videoObjectCheck";
import type { Hasher } from "./videoCheck";
import { good } from "../../testVideoBytes";

// The time budget of the whole check (F3). The R2 client is stubbed at its edge; time is the fake clock, so nothing sleeps.
const nodeHasher = (): Hasher => { const hash = createHash("sha256"); return { update: chunk => { hash.update(chunk); }, digestHex: () => hash.digest("hex") }; };
const clip = good();
const target = { r2Key: "v/test", bytes: clip.length, mimeType: "video/mp4" as const };
const client = (overrides: Partial<R2Client>): R2Client => ({
  headObject: async () => ({ size: clip.length }),
  getObjectStream: async () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(clip); controller.close(); } }),
  ...overrides,
} as R2Client);
const never = () => new Promise<never>(() => undefined);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("checkObject time budget", () => {
  it("fails with `unknown` (not `network`) when a read never answers, and leaves no timer behind", async () => {
    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({ pull: never, cancel() { cancelled = true; } });
    const pending = checkObject(client({ getObjectStream: async () => stalled }), target, nodeHasher, { budgetMs: 1000 });
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await pending).toEqual({ fail: "unknown" });
    expect(cancelled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails with `unknown` when HEAD never answers", async () => {
    const pending = checkObject(client({ headObject: never }), target, nodeHasher, { budgetMs: 1000 });
    await vi.advanceTimersByTimeAsync(1001);
    expect(await pending).toEqual({ fail: "unknown" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails with `unknown` when opening the object never answers", async () => {
    const pending = checkObject(client({ getObjectStream: never }), target, nodeHasher, { budgetMs: 1000 });
    await vi.advanceTimersByTimeAsync(1001);
    expect(await pending).toEqual({ fail: "unknown" });
  });

  it("clears the timer on every exit: a pass, and an R2 failure that keeps its own code", async () => {
    expect(await checkObject(client({}), target, nodeHasher, { budgetMs: 1000 })).toMatchObject({ pass: { bytes: clip.length } });
    expect(vi.getTimerCount()).toBe(0);
    expect(await checkObject(client({ headObject: async () => { throw new R2Failure("network"); } }), target, nodeHasher, { budgetMs: 1000 })).toEqual({ fail: "network" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
