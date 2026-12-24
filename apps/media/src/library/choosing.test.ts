import { describe, expect, it } from "vitest";
import { toggleChoice, whyBlocked, type Accept, type DriveChoice } from "./choosing";

const photo = (id: string): DriveChoice => ({ driveFileId: id, name: `${id}.jpg`, kind: "image" });
const video = (id: string): DriveChoice => ({ driveFileId: id, name: `${id}.mp4`, kind: "video" });
const ids = (chosen: readonly DriveChoice[]) => chosen.map(item => item.driveFileId);

describe("which files may be chosen", () => {
  it.each([
    ["a video where only photos fit", video("v"), [], "photos", 10, "photosOnly"],
    ["a photo where only videos fit", photo("p"), [], "videos", 1, "videosOnly"],
    ["a JPG where a cut-out is needed", photo("p"), [], "cutouts", 1, "pngOnly"],
    ["a PNG where a cut-out is needed", { ...photo("p"), name: "p.png" }, [], "cutouts", 1, null],
    ["a photo with no ending where a cut-out is needed, which is checked later", { ...photo("p"), name: "robot" }, [], "cutouts", 1, null],
    ["a photo where both fit", photo("p"), [], "both", 10, null],
    ["one more than the limit", photo("c"), [photo("a"), photo("b")], "both", 2, "full"],
    ["any file when no room is left", photo("c"), [], "both", 0, "full"],
    ["a chosen file at the limit, so it can be taken out", photo("a"), [photo("a"), photo("b")], "both", 2, null],
    ["another file where only one fits, which replaces it", video("w"), [video("v")], "videos", 1, null],
  ] as const)("%s", (_case, file, chosen, accept, max, expected) => {
    expect(whyBlocked(file, chosen, accept as Accept, max)).toBe(expected);
  });

  it.each([
    ["adds to the end, in the order chosen", photo("b"), [photo("a")], 10, ["a", "b"]],
    ["takes a chosen file out", photo("a"), [photo("a"), photo("b")], 10, ["b"]],
    ["changes nothing past the limit", photo("c"), [photo("a"), photo("b")], 2, ["a", "b"]],
    ["swaps the one file where only one fits", photo("b"), [photo("a")], 1, ["b"]],
  ] as const)("tapping %s", (_case, file, chosen, max, expected) => {
    expect(ids(toggleChoice(chosen, file, "both", max))).toEqual(expected);
  });
});
