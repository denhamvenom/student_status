/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../testMediaFixture";
import { publishingFlags, publishingPaused } from "./media/settings";

// The team's switches (M9 contract, sections B and C). The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const OFF = { fbMultiPhoto: false, fbStories: false, fbMentionLinks: false };
type Setting = "publishingPaused" | "metaAppLive" | "fbMultiPhoto" | "fbStories" | "fbMentionLinks";
type View = { publishingPaused: boolean; metaAppLive: boolean; flags: typeof OFF; updatedAt: number | null; updatedByName: string | null };
const read = (f: MediaFixture, who: Who = "admin") => f.query<View>(who, "media/settings:get");
const change = (f: MediaFixture, setting: Setting, on: boolean, expectedUpdatedAt: number | null, who: Who = "admin") => f.mutation(who, "media/settings:update", { change: { setting, on }, expectedUpdatedAt });
const gate = (f: MediaFixture) => f.t.run(async ctx => ({ paused: await publishingPaused(ctx), flags: await publishingFlags(ctx) }));

describe("before anyone changed anything", () => {
  it("publishing is paused and every flag is off", async () => {
    const f = await mediaFixture(modules);
    expect(await read(f)).toEqual({ publishingPaused: true, metaAppLive: false, flags: OFF, updatedAt: null, updatedByName: null });
    expect(await gate(f)).toEqual({ paused: true, flags: OFF });
    expect(await f.rows("mediaSettings")).toEqual([]);
  });

  it("another switch leaves publishing paused, and phone uploads as they were", async () => {
    const f = await mediaFixture(modules);
    await change(f, "fbStories", true, null);
    expect(await f.rows("mediaSettings")).toMatchObject([{ key: "team", publishingPaused: true, metaAppLive: false, phoneUpload: "editors", flags: { ...OFF, fbStories: true }, updatedBy: f.ids.admin, updatedAt: NOW }]);
    expect((await gate(f)).paused).toBe(true);
  });
});

describe("changing a switch", () => {
  it.each<Setting>(["publishingPaused", "metaAppLive", "fbMultiPhoto", "fbStories", "fbMentionLinks"])("changes only %s, both ways", async setting => {
    const f = await mediaFixture(modules);
    const start = { publishingPaused: false, metaAppLive: false, flags: OFF };
    await f.insert("mediaSettings", { key: "team", ...start, phoneUpload: "adults", updatedBy: f.ids.coach, updatedAt: 5 });
    await change(f, setting, true, 5);
    const on = setting === "publishingPaused" || setting === "metaAppLive" ? { ...start, [setting]: true } : { ...start, flags: { ...OFF, [setting]: true } };
    expect(await read(f)).toEqual({ ...on, updatedAt: NOW, updatedByName: "admin" });
    await change(f, setting, false, NOW);
    // Within the same millisecond, and still told apart.
    expect(await read(f)).toEqual({ ...start, updatedAt: NOW + 1, updatedByName: "admin" });
    expect((await f.rows("mediaSettings")).map(row => row.phoneUpload)).toEqual(["adults"]);
  });

  it("is audited with what was and what is", async () => {
    const f = await mediaFixture(modules);
    await change(f, "publishingPaused", false, null);
    expect((await gate(f)).paused).toBe(false);
    const [row] = await f.rows("audit");
    expect(row).toMatchObject({ actorId: f.ids.admin, entity: "mediaSettings", action: "update" });
    expect([JSON.parse(row.beforeJson!), JSON.parse(row.afterJson!)]).toEqual([{ publishingPaused: true, metaAppLive: false, flags: OFF }, { publishingPaused: false, metaAppLive: false, flags: OFF }]);
  });

  it("is refused to the second of two Admins", async () => {
    const f = await mediaFixture(modules);
    const stale = "These settings changed since you opened them. Reload the page, then make your change again.";
    await change(f, "publishingPaused", true, null, "coach");
    const before = [await f.rows("mediaSettings"), await f.rows("audit")];
    expect(await refusalOf(change(f, "publishingPaused", false, null))).toBe(stale);
    expect(await refusalOf(change(f, "publishingPaused", false, NOW - 1))).toBe(stale);
    expect([await f.rows("mediaSettings"), await f.rows("audit")]).toEqual(before);
  });

  it.each<Who>(["reviewer", "editor", "kid", "parent", "none"])("is refused to %s, and so is reading", async who => {
    const f = await mediaFixture(modules);
    for (const call of [change(f, "publishingPaused", false, null, who), read(f, who)]) expect(await refusalOf(call)).toBe("You do not have access to this. Ask a Coach.");
    expect(await f.rows("mediaSettings")).toEqual([]);
  });
});

describe("the flags when a post is sent", () => {
  it("are the team’s own, whatever the screen thinks", async () => {
    const f = await mediaFixture(modules);
    const items = await Promise.all([1, 2].map(async () => { const assetId = await f.asset(f.ids.other); return { assetId, variantIds: [await f.variant(assetId, f.ids.editor)] }; }));
    const content = { type: "post", caption: "Go Venom", facebookCaption: null, items, tags: [], platforms: ["facebook"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null };
    const draft = await f.mutation<{ postId: string; revision: number }>("editor", "media/posts:create", { content });
    const submit = () => f.mutation("editor", "media/posts:submit", { postId: draft.postId, expectedRevision: draft.revision });
    expect(await refusalOf(submit())).toBe("Facebook can take only one photo for now. Keep one photo or turn off Facebook, then send it again.");
    await change(f, "fbMultiPhoto", true, null);
    expect(await submit()).toEqual({ revision: 2 });
  });
});
