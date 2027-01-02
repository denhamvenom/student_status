import { describe, expect, it } from "vitest";
import { mediaNoticeKindValidator } from "../../../../convex/lib/mediaValidators";
import { bell } from "../copy";
import { badgeText, listState, noticePath, noticeWords, type Notice } from "./logic";

const KINDS = mediaNoticeKindValidator.members.map(member => member.value);

describe("a notice’s words", () => {
  const words = (kind: Notice["kind"], actorName: string | null = "Ms. Alvarez") => noticeWords({ kind, title: "Meet the drive team", actorName });

  it("says who and what, about which post", () => {
    expect(words("sent", "Alex Example")).toBe("Alex Example sent “Meet the drive team” for review");
    expect(words("approved")).toBe("Ms. Alvarez approved your post “Meet the drive team”");
    expect(words("changes")).toBe("Ms. Alvarez asked for changes to “Meet the drive team”");
    expect(words("rejected")).toBe("Ms. Alvarez rejected your post “Meet the drive team”");
    expect(words("published", null)).toBe("“Meet the drive team” was published");
    expect(words("partial", null)).toBe("“Meet the drive team” was only partly published");
    expect(words("failed", null)).toBe("“Meet the drive team” didn’t publish");
    expect(words("returned", null)).toBe("“Meet the drive team” is back in review and needs a new approval");
    expect(words("held", null)).toBe("“Meet the drive team” didn’t go out and needs a new date and time");
    expect(words("retry_asked", "Alex Example")).toBe("Alex Example asked you to try publishing “Meet the drive team” again");
    expect(noticeWords({ kind: "account", title: "Instagram", actorName: null })).toBe("The team’s Instagram account stopped working");
  });

  it("has words for every kind the server can send, with or without a name", () => {
    for (const kind of KINDS) for (const name of ["Ms. Alvarez", null]) expect(words(kind, name)).toContain("Meet the drive team");
    expect(words("approved", null)).toBe("Someone approved your post “Meet the drive team”");
  });
});

describe("what a notice opens", () => {
  const path = (kind: Notice["kind"], mine: boolean) => noticePath({ kind, mine, postId: "p1" as Notice["postId"] });

  it.each([
    ["sent", false, "/review/p1"],
    ["approved", true, "/compose?post=p1"],
    ["changes", true, "/compose?post=p1"],
    ["rejected", true, "/compose?post=p1"],
    ["published", true, "/mine"],
    ["partial", true, "/mine"],
    ["failed", true, "/mine"],
    ["failed", false, "/review/p1"],
    ["published", false, "/review/p1"],
    ["account", false, "/settings"],
    ["returned", true, "/compose?post=p1"],
    ["returned", false, "/review/p1"],
    ["held", true, "/compose?post=p1"],
    ["held", false, "/review/p1"],
    ["retry_asked", false, "/review/p1"],
  ] as const)("a %s notice (own post: %s) opens %s", (kind, mine, opens) => {
    expect(path(kind, mine)).toBe(opens);
  });
});

describe("the unread count", () => {
  it.each([
    [0, false, null],
    [0, true, null],
    [1, false, "1"],
    [99, false, "99"],
    [100, false, "99+"],
    [100, true, "99+"],
    [3, true, "3+"],
  ])("of %i (more: %s) shows %s", (count, more, text) => {
    expect(badgeText({ count, more })).toBe(text);
  });

  it("is in the bell’s name", () => {
    expect(bell.name(0, false)).toBe("Notifications");
    expect(bell.name(1, false)).toBe("Notifications, 1 unread");
    expect(bell.name(100, true)).toBe("Notifications, at least 100 unread");
  });
});

describe("the open bell", () => {
  it.each([
    [0, "LoadingFirstPage", "loading"],
    [0, "CanLoadMore", "fetch"],
    [0, "LoadingMore", "loading"],
    [0, "Exhausted", "empty"],
    [2, "CanLoadMore", "list"],
    [2, "LoadingMore", "list"],
    [2, "Exhausted", "list"],
  ] as const)("with %i shown and %s is %s", (shown, status, state) => {
    expect(listState(shown, status)).toBe(state);
  });
});
