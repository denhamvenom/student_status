import { describe, expect, it } from "vitest";
import { FLAGS_OFF, placementFor, sendCheck, type SendInput, type SendItem, type SendProblemCode } from "./mediaPost";
import type { MediaFlags, PostTargetKind, PostType } from "./mediaValidators";

// Which posts may go to which platform, and as what. The rules are the M9 contract: sections A2, A3 and B, and the M10 flags.
const photo: SendItem = { kind: "image", state: "ready", bytes: 10, durationMs: null, pictureTarget: "ig_feed" };
const video: SendItem = { kind: "video", state: "ready", bytes: 10, durationMs: 30_000, pictureTarget: null };
const storyPhoto: SendItem = { ...photo, pictureTarget: "ig_story" };
const ALL_ON: MediaFlags = { fbMultiPhoto: true, fbStories: true, fbMentionLinks: true };
const base: SendInput = { type: "post", platforms: ["facebook"], caption: "Go Venom", facebookCaption: null, items: [photo], plannedAt: null, now: 1, values: {}, flags: FLAGS_OFF };
const check = (extra: Partial<SendInput>) => sendCheck({ ...base, ...extra }).problems;
const codes = (extra: Partial<SendInput>) => check(extra).map(problem => problem.code);

describe("Facebook", () => {
  it.each<[string, PostType, SendItem[], MediaFlags, PostTargetKind | SendProblemCode]>([
    ["one photo", "post", [photo], FLAGS_OFF, "fb_photo"],
    ["one video in a Post", "post", [video], FLAGS_OFF, "fb_reel"],
    ["a Reel", "reel", [video], FLAGS_OFF, "fb_reel"],
    ["a photo and a video", "post", [photo, video], FLAGS_OFF, "facebook_mix"],
    ["photos and videos", "post", [photo, photo, video, video], FLAGS_OFF, "facebook_mix"],
    ["a photo and a video with every flag on", "post", [photo, video], ALL_ON, "facebook_mix"],
    ["two videos", "post", [video, video], FLAGS_OFF, "facebook_videos"],
    ["two videos with every flag on", "post", [video, video], ALL_ON, "facebook_videos"],
    ["two photos", "post", [photo, photo], FLAGS_OFF, "facebook_photos"],
    ["two photos with only the other flags on", "post", [photo, photo], { ...ALL_ON, fbMultiPhoto: false }, "facebook_photos"],
    ["two photos with its flag on", "post", [photo, photo], { ...FLAGS_OFF, fbMultiPhoto: true }, "fb_multi_photo"],
    ["a Story", "story", [storyPhoto], FLAGS_OFF, "story_facebook"],
    ["a Story with only the other flags on", "story", [storyPhoto], { ...ALL_ON, fbStories: false }, "story_facebook"],
    ["a Story with its flag on", "story", [storyPhoto], { ...FLAGS_OFF, fbStories: true }, "fb_story"],
  ])("%s", (_name, type, items, flags, expected) => {
    const placement = placementFor("facebook", { type, items, flags });
    expect(placement.ok ? placement.kind : placement.code).toBe(expected);
    expect(codes({ type, items, flags })).toEqual(placement.ok ? [] : [expected]);
  });

  it("says what to take out, or to turn Facebook off", () => {
    expect(check({ items: [photo, video] })).toEqual([{ code: "facebook_mix", message: "Facebook can’t take photos and a video in one post. Take out the video, take out the photos or turn off Facebook, then send it again." }]);
    expect(check({ items: [photo, photo] })[0].message).toBe("Facebook can take only one photo for now. Keep one photo or turn off Facebook, then send it again.");
    expect(check({ items: [video, video] })[0].message).toBe("Facebook can take only one video in a post. Keep one video or turn off Facebook, then send it again.");
  });

  it("does not stand in the way of a post for Instagram only, and does when it goes to both", () => {
    for (const items of [[photo, video], [photo, photo], [video, video]]) {
      expect(codes({ items, platforms: ["instagram"] })).toEqual([]);
      expect(codes({ items, platforms: ["instagram", "facebook"] })).toHaveLength(1);
    }
  });
});

describe("Instagram", () => {
  it.each<[string, PostType, SendItem[], PostTargetKind]>([
    ["one photo", "post", [photo], "ig_image"],
    ["one video in a Post", "post", [video], "ig_reel"],
    ["several files", "post", [photo, video], "ig_carousel"],
    ["a Reel", "reel", [video], "ig_reel"],
    ["a Story", "story", [storyPhoto], "ig_story"],
  ])("%s", (_name, type, items, kind) => {
    for (const flags of [FLAGS_OFF, ALL_ON]) expect(placementFor("instagram", { type, items, flags })).toEqual({ ok: true, kind });
  });
});

it("gives an empty post no place to go", () => {
  for (const platform of ["instagram", "facebook"] as const) expect(placementFor(platform, { type: "post", items: [], flags: ALL_ON })).toMatchObject({ ok: false, code: "item_count" });
  expect(codes({ items: [], platforms: ["instagram", "facebook"] })).toEqual(["item_count"]);
});

describe("how long the one video of a Post may be", () => {
  it.each<[SendInput["platforms"], number | null, number]>([
    [["instagram"], 2_999, 1], [["instagram"], 3_000, 0], [["instagram"], 900_000, 0], [["instagram"], 900_001, 1],
    [["facebook"], 2_999, 1], [["facebook"], 3_000, 0], [["facebook"], 90_000, 0], [["facebook"], 90_001, 1],
    [["instagram", "facebook"], 90_001, 1], [["instagram", "facebook"], 900_001, 2], [["instagram", "facebook"], null, 0],
  ])("to %j, %s ms: %i problems", (platforms, durationMs, count) => {
    expect(codes({ platforms, items: [{ ...video, durationMs }] })).toEqual(Array(count).fill("video_length"));
  });

  it("says that it goes out as a Reel", () => {
    expect(check({ items: [{ ...video, durationMs: 100_000 }] })[0].message).toBe("A Post with one video goes to Facebook as a Reel, which can be 3 to 90 seconds long. Choose another video.");
  });

  it("is checked once for a Story on both platforms", () => {
    expect(codes({ type: "story", platforms: ["instagram", "facebook"], flags: ALL_ON, items: [{ ...video, durationMs: 60_001 }] })).toEqual(["video_length"]);
  });
});
