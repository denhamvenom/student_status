import { expect, it, vi } from "vitest";
import { runOnPage } from "./browserRunner";

vi.mock("./engine", () => { throw new TypeError("Failed to fetch dynamically imported module"); });

it("says that a file did not load when the engine can’t be downloaded", async () => {
  await expect(runOnPage({ kind: "photo", photo: new Blob([]), target: "ig_feed" }, new AbortController().signal)).rejects.toMatchObject({ name: "GraphicsError", code: "assets_failed" });
});
