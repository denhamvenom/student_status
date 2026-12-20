import { describe, expect, it } from "vitest";
import { uploadMessage, type UploadErrorCode } from "./mediaUpload";

// The words a person sees (docs/LANGUAGE.md, docs/ACTIONABLE_ERRORS.md): plain, with contractions and curly apostrophes.
describe("upload messages", () => {
  const expected: Record<UploadErrorCode, string> = {
    type_not_allowed: "That file type can’t be uploaded. Choose an MP4 or MOV video.",
    too_large: "This video is over 300 MB. Choose a shorter one or save it at a lower quality.",
    size_mismatch: "The upload didn’t match the video you chose. Choose the video again to start over.",
    bad_header: "That file isn’t a video we can use. Choose an MP4 or MOV video.",
    metadata_found: "This video has your location saved in it. Turn off Location in your phone’s share options, then choose the video again.",
    location_found: "This video has your location saved in it. Turn off Location in your phone’s share options, then choose the video again.",
    upload_expired: "This upload ran out of time. Choose the video again to start over.",
    storage: "Videos can’t be saved right now. Try again in a few minutes. If it keeps happening, contact a Coach.",
    network: "The connection dropped. Check your signal and try again.",
    unknown: "The upload failed. Try again. If it keeps happening, contact a Coach.",
    phone_upload_off: "Phone uploads aren’t turned on for you. Ask a Coach.",
    too_many_open: "You already have two uploads going. Finish or cancel one, then try again.",
    daily_limit: "You’ve reached today’s upload limit. Try again tomorrow.",
    too_many_starts: "You’ve started a lot of uploads this hour. Wait a little while, then try again.",
    bad_part: "Some of the video didn’t upload. Reload the page and choose the video again.",
    session_not_found: "We can’t find this upload. Choose the video again to start over.",
    session_closed: "This upload already finished or was stopped. Check the Media library, or choose the video again.",
  };
  it.each(Object.entries(expected))("%s", (code, text) => { expect(uploadMessage(code as UploadErrorCode)).toBe(text); });
  it("never uses a straight apostrophe", () => {
    for (const code of Object.keys(expected)) expect(uploadMessage(code as UploadErrorCode)).not.toContain("'");
  });
});
