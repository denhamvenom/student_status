/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import type { Id } from "../_generated/dataModel";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";

// Who gets past the access checks of media/schedule.ts (M9 contract, section C). The lowest role of each function is in convex/mediaMatrix.test.ts.
// While the functions are not built, getting past the checks means their own refusal.
const modules = import.meta.glob("/convex/**/*.ts");
const PASSED = "Venom Media can’t publish posts yet. For now, post it in Instagram or Facebook yourself, or ask a Coach.";
const NOT_FOUND = "We can’t find that post. Go back and open it again.";
const NOT_OWN = "Another Reviewer has to approve your post. Send it for review instead.";

const draftOf = (f: MediaFixture, who: Who, eventId?: Id<"events">) =>
  f.insert("posts", { authorId: f.ids[who], type: "post", title: "Synthetic", status: "draft", caption: "", items: [], tags: [], platforms: [], revision: 1, createdAt: 1, updatedAt: 1, ...(eventId ? { eventId } : {}) });
async function makeReviewer(f: MediaFixture, who: "kid" | "parent") {
  const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids[who])!;
  await f.patch(grant._id, { role: "reviewer" });
}
const sendOwn = (f: MediaFixture, who: Who, postId: Id<"posts">) => f.mutation(who, "media/schedule:sendOwn", { postId, expectedRevision: 1, content: null, when: { at: 1 } });
const REVIEWERS: Array<[string, Record<string, unknown>]> = [
  ["set", { expectedRevision: 1, expectedScheduledAt: null, at: 1 }], ["clear", { expectedScheduledAt: 1 }], ["publishNow", { expectedRevision: 1 }],
  ["takeBack", { expectedRevision: 1 }], ["retry", {}], ["settle", { platform: "instagram", posted: true }],
];

describe("sending one’s own post without a review", () => {
  it.each<Who>(["reviewer", "admin", "coach"])("is for %s, a Coach or Mentor", async who => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(sendOwn(f, who, await draftOf(f, who)))).toBe(PASSED);
  });

  // The Parent's stored role counts, not the Mentor their session may read as.
  it.each(["kid", "parent"] as const)("is never for a Student or Parent, also with Reviewer access: %s", async who => {
    const f = await mediaFixture(modules);
    await makeReviewer(f, who);
    expect(await refusalOf(sendOwn(f, who, await draftOf(f, who)))).toBe(NOT_OWN);
  });

  it("does not find another person’s post", async () => {
    const f = await mediaFixture(modules);
    for (const who of ["reviewer", "admin", "coach"] as const) expect(await refusalOf(sendOwn(f, who, await draftOf(f, "editor")))).toBe(NOT_FOUND);
  });
});

it("lets only the author ask for another try", async () => {
  const f = await mediaFixture(modules);
  const postId = await draftOf(f, "editor");
  const ask = (who: Who) => refusalOf(f.mutation(who, "media/schedule:requestRetry", { postId }));
  expect(await ask("editor")).toBe(PASSED);
  for (const who of ["other", "reviewer", "admin", "coach"] as const) expect(await ask(who)).toBe(NOT_FOUND);
});

it("tells how a post is doing to its author and Reviewers, and nothing to another Editor", async () => {
  const f = await mediaFixture(modules);
  const postId = await draftOf(f, "editor");
  for (const who of ["editor", "reviewer", "admin", "coach"] as const) expect(await refusalOf(f.query(who, "media/schedule:detail", { postId }))).toBe(PASSED);
  for (const who of ["other", "kid", "parent"] as const) expect(await f.query(who, "media/schedule:detail", { postId })).toBeNull();
});

it("does not find a post about an event a Student Reviewer may not see", async () => {
  const f = await mediaFixture(modules);
  await makeReviewer(f, "kid");
  const open = await draftOf(f, "editor", await f.event()), hidden = await draftOf(f, "editor", await f.event({ audienceKind: "mentorsOnly" }));
  for (const [name, args] of REVIEWERS) {
    expect(await refusalOf(f.mutation("kid", `media/schedule:${name}`, { postId: open, ...args }))).toBe(PASSED);
    expect(await refusalOf(f.mutation("kid", `media/schedule:${name}`, { postId: hidden, ...args }))).toBe(NOT_FOUND);
  }
  expect(await f.query("kid", "media/schedule:detail", { postId: hidden })).toBeNull();
  // Also when they wrote it.
  const mine = await draftOf(f, "kid", await f.event({ audienceKind: "mentorsOnly" }));
  expect(await refusalOf(sendOwn(f, "kid", mine))).toBe(NOT_FOUND);
  expect(await refusalOf(f.mutation("kid", "media/schedule:requestRetry", { postId: mine }))).toBe(NOT_FOUND);
});
