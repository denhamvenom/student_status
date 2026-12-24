import { expect, it } from "vitest";
import { id } from "./testing";
import { createVideoAddresses } from "./video";

it("asks once for a video while its address works, again when its time is up, and again after a failure", async () => {
  let now = 0, fail = true;
  const asked: string[] = [];
  const videos = createVideoAddresses(async assetId => { asked.push(assetId); if (fail) throw new Error("no"); return { url: `u${asked.length}`, expiresAt: now + 14 * 60_000 }; }, () => now);
  const a = id<"mediaAssets">("a");
  await expect(videos.url(a)).rejects.toThrow();
  fail = false;
  expect(await Promise.all([videos.url(a), videos.url(a), videos.url(a)])).toEqual(["u2", "u2", "u2"]);
  now = 13 * 60_000;
  expect(await videos.url(a)).toBe("u2");
  now = 14 * 60_000;
  expect(videos.expired(a)).toBe(true);
  expect(await videos.url(a)).toBe("u3");
});
