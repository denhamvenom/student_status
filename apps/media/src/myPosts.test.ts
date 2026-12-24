import { describe, expect, it } from "vitest";
import { postStatusValidator } from "../../../convex/lib/mediaValidators";
import { postStatus } from "./copy";
import { metaLine } from "./myPosts";

// Noon on Tue, Oct 20, 2026 in Central time (UTC-5).
const now = Date.UTC(2026, 9, 20, 17, 0);
const MINUTE = 60_000;

describe("the line under a post’s title", () => {
  it.each([
    ["the planned time, in Central time", { eventName: null, plannedAt: Date.UTC(2026, 9, 29, 14, 0), updatedAt: now }, "Thu, Oct 29, 9:00 am"],
    ["the event first, and the year when it is not this one", { eventName: "Kickoff", plannedAt: Date.UTC(2027, 0, 9, 15, 0), updatedAt: now }, "Kickoff · Sat, Jan 9, 2027, 9:00 am"],
    ["when it was edited, with no planned time", { eventName: null, plannedAt: null, updatedAt: now - 10 * MINUTE }, "Edited 10 min ago"],
    ["an edit just made", { eventName: "Kickoff", plannedAt: null, updatedAt: now }, "Kickoff · Edited just now"],
    // 03:00 UTC on Oct 2 is still the evening of Oct 1 in Central time.
    ["an edit more than a week old, by its Central date", { eventName: null, plannedAt: null, updatedAt: Date.UTC(2026, 9, 2, 3, 0) }, "Edited Thu, Oct 1"],
  ])("says %s", (_case, post, words) => {
    expect(metaLine(post, now)).toBe(words);
  });
});

describe("status names", () => {
  it("has one for every status a post can have, and no others", () => {
    expect(Object.keys(postStatus).sort()).toEqual(postStatusValidator.members.map(member => member.value).sort());
    expect(Object.values(postStatus)).toEqual(["Draft", "Needs changes", "In review", "Approved", "Scheduled", "Publishing", "Published", "Partly published", "Failed", "Canceled"]);
  });
});
