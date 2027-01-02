import { describe, expect, it } from "vitest";
import { cleanAssetName, cutText, uploadMessage, type UploadErrorCode } from "./mediaUpload";

// The words a person sees (docs/LANGUAGE.md, docs/ACTIONABLE_ERRORS.md): plain, with contractions and curly apostrophes.
describe("upload messages", () => {
  const expected: Record<UploadErrorCode, string> = {
    type_not_allowed: "That file type can’t be uploaded. Remove it, then add an MP4 or MOV video.",
    too_large: "This video is over 300 MB. Remove it, then add a shorter one or one saved at a lower quality.",
    size_mismatch: "The upload didn’t match the video you chose. Try again to start over.",
    bad_header: "That file isn’t a video we can use. Remove it, then add an MP4 or MOV video.",
    metadata_found: "This video wasn’t added. Remove it, then add it again.",
    location_found: "This video wasn’t added. Remove it, then add it again.",
    upload_expired: "This upload ran out of time. Try again to start over.",
    storage: "Videos can’t be saved right now. Try again in a few minutes. If it keeps happening, contact a Coach.",
    network: "The connection dropped. Check your signal and try again.",
    unknown: "The upload failed. Try again. If it keeps happening, contact a Coach.",
    phone_upload_off: "Phone uploads aren’t turned on for you. Ask a Coach.",
    too_many_open: "You already have two unfinished videos. Finish or remove one, then try again.",
    daily_limit: "You’ve reached your daily upload limit. Try again in 24 hours.",
    too_many_starts: "You’ve started a lot of uploads this hour. Wait a little while, then try again.",
    bad_part: "Some of the video didn’t upload. Try again. If it keeps happening, reload the page.",
    session_not_found: "We can’t find this upload. Try again to start over.",
    session_closed: "This upload already ended. Remove it, then add the video again.",
  };
  it.each(Object.entries(expected))("%s", (code, text) => { expect(uploadMessage(code as UploadErrorCode)).toBe(text); });
  it("never uses a straight apostrophe", () => {
    for (const code of Object.keys(expected)) expect(uploadMessage(code as UploadErrorCode)).not.toContain("'");
  });
});

describe("cleanAssetName", () => {
  it.each([
    ["IMG_1.jpg", "IMG_1.jpg"], ["C:\\photos\\a.jpg", "a.jpg"], ["a/b/c.mp4", "c.mp4"], ["", "Video"], ["\u200e\u0085", "Video"], ["  two   words ", "two words"],
    ["left\u061c\u202e\u009fright.jpg", "leftright.jpg"], ["half\ud83d.jpg", "half.jpg"], ["\ude00half", "half"], ["🤖 robot", "🤖 robot"], ["\ud83d\u200e\ude00", "Video"],
  ])("turns %j into %j", (raw, name) => { expect(cleanAssetName(raw)).toBe(name); });

  it("cuts by whole characters, at 120", () => {
    expect(cleanAssetName(`${"a".repeat(119)}🤖🤖`)).toBe(`${"a".repeat(119)}🤖`);
    expect(cutText("🤖🤖", 1)).toBe("🤖");
    expect(cutText("ab", 5)).toBe("ab");
  });
});
