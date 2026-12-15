// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_OUT_TIMEOUT_MS, clearAuthKeys, signOutWithin } from "./session";

function steps(signOut: () => Promise<unknown>) {
  return { signOut, clearKey: vi.fn(), clearTokens: vi.fn(), goHome: vi.fn(), restart: vi.fn() };
}

describe("signOutWithin", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("clears the key and leaves the tokens and the page alone when the server sign-out finishes", async () => {
    const s = steps(async () => undefined);
    expect(await signOutWithin(s)).toBe("signedOut");
    expect(s.clearKey).toHaveBeenCalledOnce();
    expect(s.clearTokens).not.toHaveBeenCalled();
    expect(s.restart).not.toHaveBeenCalled();
  });

  it("replaces the address with the start page after a clean sign-out, and not after a forced one (which reloads at the start page itself)", async () => {
    const clean = steps(async () => undefined);
    await signOutWithin(clean);
    expect(clean.goHome).toHaveBeenCalledOnce();
    const forced = steps(async () => { throw new Error("connection lost"); });
    await signOutWithin(forced);
    expect(forced.goHome).not.toHaveBeenCalled();
    expect(forced.restart).toHaveBeenCalledOnce();
  });

  it("gives up after the time limit when the server never answers, then clears the key and the tokens and restarts", async () => {
    const s = steps(() => new Promise(() => undefined));
    const result = signOutWithin(s);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS - 1);
    expect(s.restart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("forced");
    expect(s.clearKey).toHaveBeenCalledOnce();
    expect(s.clearTokens).toHaveBeenCalledOnce();
    expect(s.restart).toHaveBeenCalledOnce();
  });

  it("treats a failed server sign-out the same way, without throwing", async () => {
    const s = steps(async () => { throw new Error("connection lost"); });
    expect(await signOutWithin(s)).toBe("forced");
    expect(s.clearKey).toHaveBeenCalledOnce();
    expect(s.clearTokens).toHaveBeenCalledOnce();
    expect(s.restart).toHaveBeenCalledOnce();
  });

  it("does not leave a timer behind after a quick sign-out", async () => {
    await signOutWithin(steps(async () => undefined));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("clearAuthKeys", () => {
  it("removes only this library's sign-in keys", () => {
    const data = new Map([["__convexAuthJWT_media:https://x", "a"], ["__convexAuthRefreshToken_media:https://x", "b"], ["__convexAuthOAuthVerifier_x", "c"], ["venom-media:theme", "dark"]]);
    const storage = { get length() { return data.size; }, key: (index: number) => [...data.keys()][index] ?? null, removeItem: (key: string) => { data.delete(key); } };
    clearAuthKeys(storage);
    expect([...data.keys()]).toEqual(["venom-media:theme"]);
  });
});
