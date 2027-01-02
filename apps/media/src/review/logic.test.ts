// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { leaveNotice, takeNotice } from "./handoff";
import {
  MAX_SELECTED, UNDO_MS, afterDecision, allPicked, approvalOutcome, chosen, fileLabel, flagsNow, metaWords, nextToReview, singleFlight, stepped, toggled, undoMsLeft, undoOutcome,
  type Flag, type QueueRow, type Selection, type Target,
} from "./logic";

const NOW = Date.UTC(2026, 9, 20, 15, 0);
const id = (name: string) => name as Id<"posts">;
const reviewId = (name: string) => name as Id<"postReviews">;
const row = (name: string, extra: Partial<QueueRow> = {}): QueueRow => ({
  id: id(name), revision: 1, title: name, type: "post", platforms: ["instagram"], plannedAt: NOW + 86_400_000, submittedAt: NOW - 1000, authorName: "Sam Lee",
  authorTeamLabel: null, mine: false, maySelfApprove: false, itemCount: 1, picture: null, flags: [], ...extra,
});
const picks = (...names: string[]): Selection => new Map(names.map(name => [id(name), 1]));

describe("flags", () => {
  it("adds that the planned time has passed once the screen's clock is past it", () => {
    expect(flagsNow([], NOW - 1, NOW)).toEqual(["planned_passed"]);
    expect(flagsNow([], NOW + 1, NOW)).toEqual([]);
    expect(flagsNow([], null, NOW)).toEqual([]);
  });

  it("keeps the server's flags and never lists one twice", () => {
    expect(flagsNow(["drive_not_found"], NOW - 1, NOW)).toEqual(["planned_passed", "drive_not_found"]);
    expect(flagsNow(["planned_passed"], NOW - 1, NOW)).toEqual(["planned_passed"]);
  });
});

describe("select all", () => {
  it("leaves out flagged posts and one's own, and says how many of each", () => {
    const rows = [row("a"), row("b", { flags: ["media_unusable"] }), row("c", { mine: true }), row("d", { plannedAt: NOW - 5 }), row("e")];
    const result = allPicked(rows, NOW);
    expect([...result.selection.keys()]).toEqual(["a", "e"]);
    expect(result.leftOut).toEqual({ flagged: 2, own: 1, over: 0 });
  });

  it("takes 20 at most, the longest waiting first, and counts the rest", () => {
    const rows = Array.from({ length: 23 }, (_, place) => row(`p${place}`));
    const result = allPicked(rows, NOW);
    expect(MAX_SELECTED).toBe(20);
    expect([...result.selection.keys()]).toEqual(rows.slice(0, 20).map(item => item.id));
    expect(result.leftOut).toEqual({ flagged: 0, own: 0, over: 3 });
  });
});

describe("select all after picking by hand", () => {
  it("keeps a flagged post that was ticked, and does not count it as left out", () => {
    const rows = [row("a"), row("b", { flags: ["media_unusable"] }), row("c", { flags: ["drive_not_found"] })];
    const result = allPicked(rows, NOW, picks("b"));
    expect([...result.selection.keys()].sort()).toEqual(["a", "b"]);
    expect(result.leftOut).toEqual({ flagged: 1, own: 0, over: 0 });
  });

  it("keeps the ticked ones within the 20, and drops a tick on a post that was sent again", () => {
    const rows = Array.from({ length: 23 }, (_, place) => row(`p${place}`));
    const result = allPicked(rows, NOW, picks("p22"));
    expect(result.selection.size).toBe(MAX_SELECTED);
    expect(result.selection.has(id("p22"))).toBe(true);
    expect(result.leftOut).toEqual({ flagged: 0, own: 0, over: 3 });
    expect(allPicked([row("a", { revision: 2, flags: ["media_unusable"] })], NOW, picks("a")).selection.size).toBe(0);
  });
});

describe("which posts the planned time is checked for", () => {
  it.each(["pending", "approved"] as const)("is checked for a %s post", status => {
    expect(flagsNow([], NOW - 1, NOW, status)).toEqual(["planned_passed"]);
  });

  it.each(["published", "failed", "cancelled", "changes"] as const)("is not checked for a %s post", status => {
    expect(flagsNow([], NOW - 1, NOW, status)).toEqual([]);
  });
});

describe("picking posts", () => {
  it("picks and drops one post", () => {
    const rows = [row("a"), row("b")];
    const once = toggled(new Map(), rows, rows[0]);
    expect([...once.keys()]).toEqual(["a"]);
    expect([...toggled(once, rows, rows[0]).keys()]).toEqual([]);
  });

  it("never picks a post of one's own that one may not approve", () => {
    const rows = [row("a", { mine: true })];
    expect(toggled(new Map(), rows, rows[0]).size).toBe(0);
    expect(chosen(picks("a"), rows)).toEqual([]);
  });

  it("picks one's own post when the server says it may be approved, also with Select all", () => {
    const rows = [row("a", { mine: true, maySelfApprove: true }), row("b"), row("c", { mine: true })];
    expect([...toggled(new Map(), rows, rows[0]).keys()]).toEqual(["a"]);
    const result = allPicked(rows, NOW);
    expect([...result.selection.keys()]).toEqual(["a", "b"]);
    expect(result.leftOut).toEqual({ flagged: 0, own: 1, over: 0 });
  });

  it("does not pick a 21st post", () => {
    const rows = Array.from({ length: 21 }, (_, place) => row(`p${place}`));
    const full = picks(...rows.slice(0, 20).map(item => item.id));
    expect(toggled(full, rows, rows[20]).size).toBe(20);
  });

  it("drops a post that left the list or was sent again since it was picked", () => {
    expect(chosen(picks("a", "b", "c"), [row("a"), row("b", { revision: 2 })]).map(item => item.id)).toEqual(["a"]);
  });
});

describe("the next post", () => {
  const ids = ["a", "b", "c"].map(id);

  it("steps with J and K and stops at the ends", () => {
    expect(stepped(ids, id("a"), 1)).toBe("b");
    expect(stepped(ids, id("c"), 1)).toBe("c");
    expect(stepped(ids, id("b"), -1)).toBe("a");
    expect(stepped(ids, id("a"), -1)).toBe("a");
    expect(stepped(ids, null, 1)).toBe("a");
    expect(stepped(ids, id("gone"), -1)).toBe("a");
    expect(stepped([], null, 1)).toBeNull();
  });

  it("moves down after a decision, else up, else nowhere", () => {
    expect(afterDecision(ids, id("b"), [id("b")])).toBe("c");
    expect(afterDecision(ids, id("c"), [id("c")])).toBe("b");
    expect(afterDecision(ids, id("a"), [id("a"), id("b")])).toBe("c");
    expect(afterDecision([id("a")], id("a"), [id("a")])).toBeNull();
    expect(afterDecision(ids, id("a"), [id("c")])).toBe("a");
  });

  it("on Review post, goes on to the next post this person can decide on, their own when they may approve it", () => {
    const rows = [row("a"), row("b"), row("c", { mine: true }), row("d")];
    expect(nextToReview([rows[0], row("b", { mine: true, maySelfApprove: true })], id("a"))).toBe("b");
    expect(nextToReview(rows, id("b"))).toBe("d");
    expect(nextToReview(rows, id("d"))).toBe("a");
    expect(nextToReview([row("a")], id("a"))).toBeNull();
    expect(nextToReview([], id("a"))).toBeNull();
  });
});

describe("bulk answers", () => {
  const targets: Target[] = ["a", "b", "c"].map(name => ({ id: id(name), revision: 1, title: `Post ${name}`, authorName: "Sam Lee", mine: false }));

  it("says what was approved and, in plain words, what was not and why", () => {
    const outcome = approvalOutcome([
      { postId: id("a"), ok: true, reviewId: reviewId("r1") },
      { postId: id("b"), ok: false, reason: "changed" },
      { postId: id("c"), ok: false, reason: "media_unusable" },
    ], targets);
    expect(outcome.reviewIds).toEqual(["r1"]);
    expect(outcome.approved.map(item => item.id)).toEqual(["a"]);
    expect(outcome.refused).toEqual([
      { postId: "b", title: "Post b", why: "It changed since you opened it. Open it again, then decide." },
      { postId: "c", title: "Post c", why: "Its photo or video isn’t ready to post. Request changes instead." },
    ]);
  });

  it("tells the author of an unusable post to edit it, and a Reviewer of another’s to request changes", () => {
    const why = (mine: boolean) => approvalOutcome([{ postId: id("a"), ok: false, reason: "media_unusable" }], [{ ...targets[0], mine }]).refused[0].why;
    expect(why(true)).toBe("Its photo or video isn’t ready to post. Edit the post and choose another one.");
    expect(why(false)).toBe("Its photo or video isn’t ready to post. Request changes instead.");
  });

  it.each(["not_found", "not_pending", "own_post"] as const)("has a sentence for %s", reason => {
    const [refused] = approvalOutcome([{ postId: id("a"), ok: false, reason }], targets).refused;
    expect(refused.why.length).toBeGreaterThan(20);
    expect(refused.why).not.toContain("_");
  });

  it("lists what can wait for review again after Undo", () => {
    expect(undoOutcome([{ reviewId: reviewId("r1"), ok: true, postId: id("a") }])).toEqual({ undone: ["a"], problem: null });
  });

  it("says why when Undo cannot take a decision back", () => {
    expect(undoOutcome([{ reviewId: reviewId("r1"), ok: false, reason: "too_late" }])).toEqual({ undone: [], problem: "Can’t undo. The 10 seconds to undo have passed. Open the post to check its status." });
    expect(undoOutcome([{ reviewId: reviewId("r1"), ok: true, postId: id("a") }, { reviewId: reviewId("r2"), ok: false, reason: "changed" }]))
      .toEqual({ undone: ["a"], problem: "Can’t undo 1 post. The post changed after that. Open it to check its status." });
  });
});

describe("Undo timing", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
  afterEach(() => { vi.useRealTimers(); });

  it("counts 10 seconds from when the decision was sent", () => {
    const sentAt = Date.now();
    expect(UNDO_MS).toBe(10_000);
    vi.advanceTimersByTime(3000);
    expect(undoMsLeft(sentAt, Date.now())).toBe(7000);
    vi.advanceTimersByTime(7000);
    expect(undoMsLeft(sentAt, Date.now())).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(undoMsLeft(sentAt, Date.now())).toBe(0);
  });
});

describe("one request at a time", () => {
  it("ignores a second press while the first is out, and takes the next one after", async () => {
    const once = singleFlight();
    let finish = () => {};
    const request = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const first = once(request);
    await once(request);
    expect(request).toHaveBeenCalledTimes(1);
    finish();
    await first;
    const third = once(request);
    expect(request).toHaveBeenCalledTimes(2);
    finish();
    await third;
  });

  it("takes the next press after a request failed", async () => {
    const once = singleFlight();
    await expect(once(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    const after = vi.fn(async () => {});
    await once(after);
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("the words under a title", () => {
  it("says who, subteam, platforms and planned time in Central time", () => {
    const words = metaWords(row("a", { authorTeamLabel: "Mechanical", platforms: ["instagram", "facebook"], plannedAt: Date.UTC(2026, 9, 29, 14, 0) }), NOW);
    expect(words).toBe("Sam Lee · Build · Instagram · Facebook · Thu, Oct 29, 9:00 am");
  });

  it("says You for one's own and No date without a planned time", () => {
    expect(metaWords(row("a", { mine: true, plannedAt: null }), NOW)).toBe("You · Instagram · No date");
  });
});

describe("what a file is called", () => {
  const file = { source: "upload", kind: "video", name: "IMG_0042.mov", uploaderRole: "parent" } as const;

  it("names a phone file by the uploader's kind, never by its file name", () => {
    expect(fileLabel(file)).toBe("Phone upload · Parent");
    expect(fileLabel({ ...file, uploaderRole: "student" })).toBe("Phone upload · Student");
    expect(fileLabel({ ...file, uploaderRole: "mentor" })).toBe("Phone upload · Mentor");
    expect(fileLabel({ ...file, uploaderRole: "coach" })).toBe("Phone upload · Coach");
    expect(fileLabel({ ...file, uploaderRole: null })).toBe("Phone upload");
  });

  it("uses the name of a file from the library", () => {
    expect(fileLabel({ ...file, source: "drive", name: "Arena lights" })).toBe("Arena lights");
    expect(fileLabel({ ...file, source: "drive", name: "" })).toBe("Video");
  });
});

describe("select all and the queue’s own flag", () => {
  it("leaves out a post whose pictures were not all checked", () => {
    const result = allPicked([row("a", { flags: ["not_all_checked"] }), row("b")], NOW);
    expect([...result.selection.keys()]).toEqual(["b"]);
    expect(result.leftOut).toEqual({ flagged: 1, own: 0, over: 0 });
  });
});

describe("flag words", () => {
  it("names what to check for every flag, and never says a file was deleted", async () => {
    const { review } = await import("../copy");
    const flags: Flag[] = ["drive_not_found", "planned_passed", "day_words_wrong", "graphic_day_wrong", "media_unusable", "not_all_checked"];
    // Those two say what is wrong and what can still be done.
    for (const flag of flags.filter(flag => flag !== "drive_not_found" && flag !== "not_all_checked")) expect(review.flags[flag]).toMatch(/^Check /);
    expect(review.flags.not_all_checked).toMatch(/^Open this post/);
    expect(review.flags.drive_not_found).not.toMatch(/delet|removed|gone/i);
    expect(review.notInDrive).not.toMatch(/delet|removed|gone/i);
  });
});

describe("the notice carried to the next screen", () => {
  it("is taken once", () => {
    leaveNotice({ text: "Approved “A”", tone: "ok" });
    expect(takeNotice()).toEqual({ text: "Approved “A”", tone: "ok" });
    expect(takeNotice()).toBeNull();
  });
});
