import { afterEach, expect, it, vi } from "vitest";
import { loadPhoto } from "./server";

afterEach(() => { vi.unstubAllGlobals(); });

it("does not leave an original photo in the browser’s cache", async () => {
  const fetching = vi.fn(async (_url: string, _options: RequestInit) => new Response("photo"));
  vi.stubGlobal("fetch", fetching);
  expect(await (await loadPhoto("https://files.invalid/original", new AbortController().signal)).text()).toBe("photo");
  expect(fetching.mock.calls[0][1].cache).toBe("no-store");
});
