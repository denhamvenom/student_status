import { afterEach, expect, it, vi } from "vitest";
import { loadFonts } from "./fonts";
import { loadLogos } from "./logos";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ["font", () => loadFonts([{ font: "inter", text: "abc" }])],
  ["logo", () => loadLogos(["white"])],
])("gives up a %s that never arrives, and asks again the next time", async (_name, load) => {
  vi.useFakeTimers();
  const request = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }));
  vi.stubGlobal("fetch", request);
  for (const asked of [1, 2]) {
    const result = expect(load()).rejects.toMatchObject({ code: "assets_failed" });
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
    expect(request).toHaveBeenCalledTimes(asked);
  }
}, 2000);
