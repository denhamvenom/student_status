/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";

// IMPLEMENTATION.md 3.5 (calendar.range), Q8 and A-L8. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
const DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

type Entry = Record<string, unknown> & { view: "full" | "limited"; title: string; status: string; time: number };
type Range = { posts: Entry[]; events: Array<{ name: string }>; truncated: boolean };
const range = (f: MediaFixture, who: Who, from = NOW, to = NOW + 30 * DAY) => f.query<Range>(who, "media/calendar:range", { from, to });
const post = (f: MediaFixture, title: string, extra: Partial<Doc<"posts">> = {}, author: Who = "editor"): Promise<Id<"posts">> =>
  f.insert("posts", { authorId: f.ids[author], type: "post", title, status: "pending", caption: title, items: [], tags: [], platforms: ["instagram"], revision: 1, plannedAt: NOW + DAY, createdAt: NOW, updatedAt: NOW, ...extra });
const titles = (result: Range) => result.posts.map(entry => entry.title);
const BAD = "The calendar could not load. Reload the page and try again.";

describe("the range", () => {
  it("is Editor and up, and at most 62 days", async () => {
    const f = await mediaFixture(modules);
    expect(await refusalOf(range(f, "none"))).toBe("You do not have access to this. Ask a Coach.");
    await range(f, "editor", NOW, NOW + 62 * DAY);
    for (const to of [NOW + 62 * DAY + 1, NOW, NOW - 1, Number.POSITIVE_INFINITY, Number.NaN]) expect(await refusalOf(range(f, "editor", NOW, to))).toBe(BAD);
    expect(await refusalOf(range(f, "editor", Number.NEGATIVE_INFINITY, NOW))).toBe(BAD);
  });

  it("puts a post at its scheduled time, else its planned time, from the start up to but not including the end", async () => {
    const f = await mediaFixture(modules);
    await post(f, "At the start", { plannedAt: NOW });
    await post(f, "At the end", { plannedAt: NOW + 30 * DAY });
    await post(f, "Before", { plannedAt: NOW - 1 });
    await post(f, "No date", { plannedAt: undefined });
    await post(f, "Scheduled into the range", { status: "scheduled", plannedAt: NOW - DAY, scheduledAt: NOW + 2 * DAY });
    await post(f, "Scheduled out of the range", { status: "scheduled", plannedAt: NOW + DAY, scheduledAt: NOW + 40 * DAY });
    for (const who of ["editor", "other"] as const) {
      const result = await range(f, who);
      expect(result.posts.map(entry => [entry.title, entry.time])).toEqual([["At the start", NOW], ["Scheduled into the range", NOW + 2 * DAY]]);
      expect(result.truncated).toBe(false);
    }
  });

  it("returns the earliest 100 of everything, planned, scheduled and one’s own, and says when there are more", async () => {
    const f = await mediaFixture(modules);
    const ids: Id<"posts">[] = [];
    // Written latest first, so that the order they are read in is the order of their times.
    for (let i = 100; i >= 0; i--) {
      const at = NOW + i + 1;
      ids[i] = await (i % 3 === 0 ? post(f, `Post ${i}`, { plannedAt: at }, "other") : i % 3 === 1 ? post(f, `Post ${i}`, { status: "scheduled", plannedAt: NOW + 20 * DAY, scheduledAt: at }, "other")
        : post(f, `Post ${i}`, { status: "draft", plannedAt: at }));
    }
    const earliest = Array.from({ length: 100 }, (_, i) => `Post ${i}`);
    const result = await range(f, "editor");
    expect(titles(result)).toEqual(earliest);
    expect(result.truncated).toBe(true);
    await f.t.run(ctx => ctx.db.delete(ids[100]));
    expect(await range(f, "editor")).toMatchObject({ truncated: false });
    expect(titles(await range(f, "editor"))).toEqual(earliest);
  });

  it("stays inside Convex’s limits with the largest posts a Student Reviewer can be given", async () => {
    const f = await mediaFixture(modules, { transactionLimits: true });
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.kid)!;
    await f.patch(grant._id, { role: "reviewer" });
    // Three bytes a character: the longest drafts, the longest texts that can be sent and the longest event words.
    const draftText = "字".repeat(10_000), sentText = "字".repeat(2_200), name = "字".repeat(250), destination = "字".repeat(500);
    const orgId = await f.org();
    const tags = Array.from({ length: 20 }, () => ({ orgId, name: "字".repeat(120), inPhoto: true }));
    const assetId = await f.asset(f.ids.editor);
    const items = Array.from({ length: 10 }, () => ({ assetId, variantIds: [] }));
    for (let i = 0; i < 101; i++) {
      const eventId = await f.event({ name, destination });
      const postId = await post(f, `Post ${i}`, { caption: draftText, facebookCaption: draftText, eventId, items, plannedAt: NOW + i + 1 });
      await f.insert("postReviews", { postId, revision: 1, decision: "submitted", by: f.ids.editor, at: NOW, snapshot: { type: "post", event: { eventId, name, startsAt: NOW }, instagramText: sentText, facebookText: sentText, items, tags, platforms: ["instagram"], plannedAt: NOW + i + 1 } });
    }
    // As many events as the range reads.
    for (let i = 101; i < 500; i++) await f.event({ name, destination });
    const result = await range(f, "kid");
    expect(result.posts).toHaveLength(100);
    expect(result.events).toHaveLength(500);
    expect(result.truncated).toBe(true);
  }, 120_000);
});

describe("who sees what", () => {
  const statuses = ["draft", "changes", "pending", "approved", "scheduled", "publishing", "published", "partial", "failed", "cancelled"] as const;
  const shared = ["pending", "approved", "scheduled", "publishing", "published", "partial", "failed"];

  it("shows one’s own posts in every status but canceled, and other people’s only from review on", async () => {
    const f = await mediaFixture(modules);
    for (const [index, status] of statuses.entries()) await post(f, status, { status, plannedAt: NOW + index + 1 });
    expect(titles(await range(f, "editor"))).toEqual(statuses.filter(status => status !== "cancelled"));
    for (const who of ["other", "reviewer", "coach"] as const) expect(titles(await range(f, who))).toEqual(shared);
  });

  it("gives an Editor only these things of someone else’s failed post", async () => {
    const f = await mediaFixture(modules);
    const assetId = await f.asset(f.ids.editor);
    await post(f, "Broke", { status: "failed", items: [{ assetId, variantIds: [] }] });
    const [entry] = (await range(f, "other")).posts;
    expect(entry).toEqual({ view: "limited", title: "Broke", type: "post", platforms: ["instagram"], status: "failed", time: NOW + DAY });
    expect((await range(f, "kid")).posts).toEqual([entry]);
  });

  it("gives the author and a Reviewer the whole entry", async () => {
    const f = await mediaFixture(modules);
    const postId = await post(f, "Mine");
    for (const [who, mine] of [["editor", true], ["reviewer", false]] as const) {
      expect((await range(f, who)).posts).toEqual([{ view: "full", id: postId, title: "Mine", type: "post", platforms: ["instagram"], status: "pending", time: NOW + DAY, mine, authorName: "editor", authorTeamLabel: null, picture: null }]);
    }
  });

  it("leaves a Mentors-only event and its posts out for a Student, keeping the Student’s own without its words", async () => {
    const f = await mediaFixture(modules);
    const eventId = await f.event({ name: "Mentor dinner", audienceKind: "mentorsOnly", startsAt: NOW + DAY, endsAt: NOW + DAY + 1 });
    await f.event({ name: "Kickoff", startsAt: NOW + 2 * DAY, endsAt: NOW + 2 * DAY + 1 });
    await post(f, "Mentor dinner", { eventId, caption: "{{event.name}}" });
    const forKid = await range(f, "kid");
    expect(forKid.posts).toEqual([]);
    expect(forKid.events.map(event => event.name)).toEqual(["Kickoff"]);
    expect((await range(f, "editor")).events.map(event => event.name)).toEqual(["Mentor dinner", "Kickoff"]);
    await post(f, "Mentor dinner", { eventId, caption: "{{event.name}}" }, "kid");
    const own = await range(f, "kid");
    expect(titles(own)).toEqual(["Untitled post"]);
    expect(JSON.stringify(own)).not.toContain("Mentor dinner");
  });

  it("includes an event that reaches into the range and leaves out canceled ones", async () => {
    const f = await mediaFixture(modules);
    await f.event({ name: "Already under way", startsAt: NOW - DAY, endsAt: NOW + DAY });
    await f.event({ name: "Over", startsAt: NOW - 2 * DAY, endsAt: NOW - DAY });
    await f.event({ name: "Called off", cancelled: true, startsAt: NOW + DAY, endsAt: NOW + 2 * DAY });
    await f.event({ name: "After", startsAt: NOW + 30 * DAY, endsAt: NOW + 31 * DAY });
    expect((await range(f, "editor")).events.map(event => event.name)).toEqual(["Already under way"]);
  });
});
