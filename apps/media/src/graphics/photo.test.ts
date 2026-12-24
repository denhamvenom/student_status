import { describe, expect, it } from "vitest";
import { checkPictureShape } from "../../../../convex/lib/mediaLibrary";
import { photoFrame } from "./photo";

describe("the size and crop of a saved photo", () => {
  it.each([
    // A shape Instagram takes is kept; wide pictures come down to 1440.
    ["4:3 landscape", 4000, 3000, "ig_feed", { width: 1440, height: 1080, crop: { x: 0, y: 0, width: 4000, height: 3000 } }],
    ["exactly 4:5", 3200, 4000, "ig_feed", { width: 1440, height: 1800, crop: { x: 0, y: 0, width: 3200, height: 4000 } }],
    ["small, not enlarged", 800, 800, "ig_feed", { width: 800, height: 800, crop: { x: 0, y: 0, width: 800, height: 800 } }],
    ["enlarged to 320", 100, 100, "ig_feed", { width: 320, height: 320, crop: { x: 0, y: 0, width: 100, height: 100 } }],
    // Outside the limits it is cut at the center.
    ["tall 3:4 cut to 4:5", 3000, 4000, "ig_feed", { width: 1440, height: 1800, crop: { x: 0, y: 125, width: 3000, height: 3750 } }],
    ["story from landscape", 4000, 3200, "ig_story", { width: 1080, height: 1920, crop: { x: 1100, y: 0, width: 1800, height: 3200 } }],
    ["story already 9:16", 1080, 1920, "ig_story", { width: 1080, height: 1920, crop: { x: 0, y: 0, width: 1080, height: 1920 } }],
  ] as const)("%s", (_name, width, height, target, expected) => {
    expect(photoFrame({ width, height }, target)).toEqual(expected);
  });

  it("cuts a panorama to 1.91:1 at the center", () => {
    const { width, height, crop } = photoFrame({ width: 6000, height: 1000 }, "ig_feed");
    expect([width, height]).toEqual([1440, 754]);
    expect(crop.height).toBe(1000);
    expect(crop.x + crop.width / 2).toBeCloseTo(3000);
    expect(crop.width / crop.height).toBeCloseTo(1.91, 2);
  });

  it("always gives a size the server takes, inside the photo, never stretched and never needlessly enlarged", () => {
    const sides = [1, 2, 99, 319, 320, 321, 523, 524, 799, 800, 801, 999, 1000, 1001, 1439, 1440, 1441, 1799, 1801, 3024, 4032, 8064];
    for (const width of sides) for (const height of sides) for (const target of ["ig_feed", "ig_story"] as const) {
      const frame = photoFrame({ width, height }, target), { crop } = frame, name = `${width}x${height} ${target}`;
      expect(checkPictureShape(target, frame), name).toEqual({ ok: true, issues: [] });
      expect(crop.x >= 0 && crop.y >= 0 && crop.x + crop.width <= width + 1e-6 && crop.y + crop.height <= height + 1e-6, name).toBe(true);
      expect(crop.width / crop.height, name).toBeCloseTo(frame.width / frame.height, 6);
      expect(frame.width === 320 || frame.width <= crop.width + 1, name).toBe(true);
    }
  });
});
