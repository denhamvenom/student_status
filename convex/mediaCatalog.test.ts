/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { verifiedTagTarget } from "./lib/mediaFields";

// Directory and caption templates (M4): bounds, validation, the verified-only tag source, audit rows and role refusals.
// Role refusals for every public function are also in convex/mediaMatrix.test.ts. Synthetic data only.

const modules = import.meta.glob("./**/*.ts");
const NOT_ALLOWED = "You do not have access to this. Ask a Coach.";

async function seed() {
  const t = convexTest(schema, modules);
  const make = async (key: string, role: "coach" | "mentor") => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${key}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: key, role, travelLead: false, financialEdit: false, active: true }));
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) };
  };
  const grant = (userId: Id<"appUsers">, role: "editor" | "reviewer" | "admin", by: Id<"appUsers">) => t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: by, updatedAt: Date.now() }));
  const coach = await make("coach", "coach");
  const editor = await make("editor", "mentor"); await grant(editor.userId, "editor", coach.userId);
  const otherEditor = await make("othereditor", "mentor"); await grant(otherEditor.userId, "editor", coach.userId);
  const reviewer = await make("reviewer", "mentor"); await grant(reviewer.userId, "reviewer", coach.userId);
  const admin = await make("admin", "mentor"); await grant(admin.userId, "admin", coach.userId);
  const none = await make("none", "mentor");
  const audits = (entity: string) => t.run(ctx => ctx.db.query("audit").take(200).then(rows => rows.filter(row => row.entity === entity)));
  const fail = async (call: Promise<unknown>) => { const error = await call.then(() => null, (thrown: unknown) => thrown); expect(error).toBeInstanceOf(ConvexError); return (error as ConvexError<string>).data; };
  return { t, coach, editor, otherEditor, reviewer, admin, none, audits, fail };
}

const page = (numItems = 50) => ({ paginationOpts: { numItems, cursor: null } });
const addOrg = (reviewer: Awaited<ReturnType<typeof seed>>["reviewer"], name: string, extra: Record<string, string> = {}) => reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", name, ...extra });

describe("directory", () => {
  it("lets a Reviewer, an Admin and the Coach add entries, and keeps a trail", async () => {
    const { reviewer, admin, coach, audits } = await seed();
    await addOrg(reviewer, "Gulf Coast Machining", { instagramHandle: "@GulfCoastMachining", facebookPageName: "Gulf Coast Machining" });
    await admin.client.mutation(api.media.directory.upsert, { category: "teams", name: "Team 118 Robonauts", frcTeamNumber: "118" });
    await coach.client.mutation(api.media.directory.upsert, { category: "media", name: "Robotics Today" });
    const rows = await audits("directoryOrgs");
    expect(rows.map(row => row.action)).toEqual(["create", "create", "create"]);
    expect(JSON.parse(rows[0].afterJson ?? "{}")).toMatchObject({ name: "Gulf Coast Machining", instagramHandle: "gulfcoastmachining", verified: false });
  });

  it("refuses to change the directory for an Editor and for someone with no access, and writes nothing", async () => {
    const { editor, none, reviewer, t, audits, fail } = await seed();
    const orgId = await addOrg(reviewer, "Texas Instruments");
    const before = await audits("directoryOrgs");
    for (const who of [editor, none]) {
      expect(await fail(who.client.mutation(api.media.directory.upsert, { category: "sponsors", name: "Nope" }))).toBe(NOT_ALLOWED);
      expect(await fail(who.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 1 }))).toBe(NOT_ALLOWED);
      expect(await fail(who.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true }))).toBe(NOT_ALLOWED);
    }
    expect(await audits("directoryOrgs")).toEqual(before);
    expect(await t.run(ctx => ctx.db.query("directoryOrgs").take(10))).toHaveLength(1);
  });

  it.each([
    ["a missing name", { name: "  " }, "Add a name."],
    ["a name of 101 characters", { name: "x".repeat(101) }, "Use a name of up to 100 characters on one line."],
    ["a name with a new line", { name: "Two\nLines" }, "Use a name of up to 100 characters on one line."],
    ["a handle with a space", { name: "A", instagramHandle: "not a handle" }, "That Instagram handle does not look right."],
    ["a handle ending in a period", { name: "A", instagramHandle: "team." }, "That Instagram handle does not look right."],
    ["a handle of 31 characters", { name: "A", instagramHandle: "a".repeat(31) }, "That Instagram handle does not look right."],
    ["an account ID with letters", { name: "A", instagramUserId: "12ab5" }, "The Instagram account ID is a number"],
    ["a Page ID of 4 digits", { name: "A", facebookPageId: "1234" }, "The Facebook Page ID is a number"],
    ["a team number of 6 digits", { name: "A", frcTeamNumber: "123456" }, "Use a team number of up to 5 digits."],
    ["a Page name of 101 characters", { name: "A", facebookPageName: "p".repeat(101) }, "Use a Facebook Page name of up to 100 characters"],
  ])("refuses %s with a sentence that says what to change", async (_label, args, message) => {
    const { reviewer, fail, t } = await seed();
    const refusal = await fail(reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", ...args }));
    expect(refusal).toContain(message);
    expect(await t.run(ctx => ctx.db.query("directoryOrgs").take(5))).toEqual([]);
  });

  it("refuses an argument that is not a known category before it reaches the handler", async () => {
    const { reviewer } = await seed();
    await expect(reviewer.client.mutation(api.media.directory.upsert, { category: "people" as never, name: "A student" })).rejects.toThrow();
  });

  it("refuses a second entry with the same name or the same Instagram handle, and allows an archived one to be re-added", async () => {
    const { reviewer, fail } = await seed();
    const first = await addOrg(reviewer, "Boeing", { instagramHandle: "boeing" });
    expect(await fail(addOrg(reviewer, "Boeing"))).toBe("An entry named “Boeing” is already in the directory.");
    expect(await fail(addOrg(reviewer, "The Boeing Company", { instagramHandle: "@Boeing" }))).toBe("Another entry already uses @boeing.");
    await reviewer.client.mutation(api.media.directory.archive, { orgId: first, expectedRevision: 1 });
    await expect(addOrg(reviewer, "Boeing", { instagramHandle: "boeing" })).resolves.toBeTruthy();
  });

  it("updates with the revision shown, refuses a stale one, and clears verification only when a handle or Page changes", async () => {
    const { reviewer, fail, t } = await seed();
    const orgId = await addOrg(reviewer, "NASA Johnson Space Center", { instagramHandle: "nasa_johnson" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    const read = () => t.run(ctx => ctx.db.get(orgId));
    expect((await read())?.verifiedAt).toBeTypeOf("number");
    // A new name keeps the verification.
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA Johnson", instagramHandle: "nasa_johnson" });
    expect(await read()).toMatchObject({ name: "NASA Johnson", category: "companies", revision: 3 });
    expect((await read())?.verifiedAt).toBeTypeOf("number");
    // The same screen saving again with the old revision is refused.
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA Johnson", instagramHandle: "nasa_johnson" }))).toContain("changed since you opened it");
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { orgId, category: "companies", name: "NASA Johnson" }))).toContain("changed since you opened it");
    // A different handle is a different account: it is no longer verified, and a cleared field is removed.
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 3, category: "companies", name: "NASA Johnson", instagramHandle: "nasajsc" });
    const changed = await read();
    expect(changed?.verifiedAt).toBeUndefined();
    expect(changed?.verifiedBy).toBeUndefined();
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 4, category: "companies", name: "NASA Johnson" });
    expect((await read())?.instagramHandle).toBeUndefined();
  });

  it("verifies only an entry that has a handle or a Page name, and a verified entry is the only tag source", async () => {
    const { reviewer, fail, t } = await seed();
    const bare = await addOrg(reviewer, "Denham Community Center");
    expect(await fail(reviewer.client.mutation(api.media.directory.verify, { orgId: bare, expectedRevision: 1, verified: true }))).toContain("Add an Instagram handle or a Facebook Page name");
    const orgId = await addOrg(reviewer, "Denham ISD", { instagramHandle: "denhamisd", instagramUserId: "17841400000000001", facebookPageName: "Denham ISD", facebookPageId: "100000000000001" });
    const row = () => t.run(async ctx => (await ctx.db.get(orgId))!);
    expect(verifiedTagTarget(await row())).toBeNull();
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    expect(verifiedTagTarget(await row())).toEqual({ instagramHandle: "denhamisd", instagramUserId: "17841400000000001", facebookPageName: "Denham ISD", facebookPageId: "100000000000001" });
    expect((await row()).verifiedBy).toBeDefined();
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 2, verified: false });
    expect(verifiedTagTarget(await row())).toBeNull();
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 3, verified: true });
    await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 4 });
    expect(verifiedTagTarget(await row())).toBeNull();
  });

  it("writes an audit row for create, update, verify, unverify and archive", async () => {
    const { reviewer, audits } = await seed();
    const orgId = await addOrg(reviewer, "Robotics Today");
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 1, category: "media", name: "Robotics Today", instagramHandle: "roboticstoday" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 2, verified: true });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 3, verified: false });
    await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 4 });
    const rows = await audits("directoryOrgs");
    expect(rows.map(row => row.action)).toEqual(["create", "update", "verify", "unverify", "archive"]);
    expect(rows.every(row => row.entityId === orgId)).toBe(true);
    expect(JSON.parse(rows[4].beforeJson ?? "{}")).toMatchObject({ archived: false });
    expect(JSON.parse(rows[4].afterJson ?? "{}")).toMatchObject({ archived: true });
  });

  it("lists entries by name, by group, one bounded page at a time, and hides archived ones", async () => {
    const { reviewer, editor, fail } = await seed();
    for (const name of ["Charlie", "Alpha", "Bravo"]) await addOrg(reviewer, name);
    await reviewer.client.mutation(api.media.directory.upsert, { category: "media", name: "Delta" });
    const gone = await addOrg(reviewer, "Echo");
    await reviewer.client.mutation(api.media.directory.archive, { orgId: gone, expectedRevision: 1 });
    const all = await editor.client.query(api.media.directory.list, page());
    expect(all.page.map(row => row.name)).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    const first = await editor.client.query(api.media.directory.list, page(2));
    expect(first.page.map(row => row.name)).toEqual(["Alpha", "Bravo"]);
    expect(first.isDone).toBe(false);
    const second = await editor.client.query(api.media.directory.list, { paginationOpts: { numItems: 2, cursor: first.continueCursor } });
    expect(second.page.map(row => row.name)).toEqual(["Charlie", "Delta"]);
    const media = await editor.client.query(api.media.directory.list, { category: "media", ...page() });
    expect(media.page.map(row => row.name)).toEqual(["Delta"]);
    // Page sizes are bounded at 50, and 0 or a fraction is not a page size.
    for (const numItems of [0, 51, 2.5]) expect(await fail(editor.client.query(api.media.directory.list, page(numItems)))).toBe("Directory could not load. Reload the page and try again.");
  });

  it("shows account and Page IDs to Reviewers and Admins but not to Editors", async () => {
    const { reviewer, editor, admin } = await seed();
    await addOrg(reviewer, "Denham ISD", { instagramUserId: "17841400000000001", facebookPageId: "100000000000001", instagramHandle: "denhamisd" });
    const seenBy = async (who: typeof editor) => (await who.client.query(api.media.directory.list, page())).page[0];
    expect(await seenBy(editor)).toMatchObject({ instagramHandle: "denhamisd", instagramUserId: null, facebookPageId: null });
    expect(await seenBy(reviewer)).toMatchObject({ instagramUserId: "17841400000000001", facebookPageId: "100000000000001" });
    expect(await seenBy(admin)).toMatchObject({ instagramUserId: "17841400000000001" });
    const found = await editor.client.query(api.media.directory.search, { text: "denhamisd" });
    expect(found[0]).toMatchObject({ instagramUserId: null, facebookPageId: null });
  });

  it("searches name, handle, Facebook Page and team number, with or without the @, within a group", async () => {
    const { reviewer, editor } = await seed();
    await reviewer.client.mutation(api.media.directory.upsert, { category: "teams", name: "Team 118 Robonauts", instagramHandle: "frc118", facebookPageName: "Robonauts Houston", frcTeamNumber: "118" });
    await addOrg(reviewer, "Gulf Coast Machining", { instagramHandle: "gulfcoastmachining" });
    const names = async (text: string, category?: "teams" | "sponsors") => (await editor.client.query(api.media.directory.search, { text, ...(category ? { category } : {}) })).map(row => row.name);
    expect(await names("robonauts")).toEqual(["Team 118 Robonauts"]);
    expect(await names("@FRC118")).toEqual(["Team 118 Robonauts"]);
    expect(await names("houston")).toEqual(["Team 118 Robonauts"]);
    expect(await names("118")).toEqual(["Team 118 Robonauts"]);
    expect(await names("machin")).toEqual(["Gulf Coast Machining"]);
    expect(await names("robonauts", "sponsors")).toEqual([]);
    expect(await names("robonauts", "teams")).toEqual(["Team 118 Robonauts"]);
  });

  it("returns at most 25 search results, never an archived entry, and finds nothing for empty text", async () => {
    const { reviewer, editor } = await seed();
    for (let index = 0; index < 30; index++) await addOrg(reviewer, `Booster ${String(index).padStart(2, "0")}`);
    const hidden = await addOrg(reviewer, "Booster hidden");
    await reviewer.client.mutation(api.media.directory.archive, { orgId: hidden, expectedRevision: 1 });
    const found = await editor.client.query(api.media.directory.search, { text: "booster" });
    expect(found).toHaveLength(25);
    expect(found.map(row => row.name)).not.toContain("Booster hidden");
    // Nothing to search for gives an empty list, not an error.
    for (const text of ["", "   ", "@", "@ @", " @ @ ", "... --"]) expect(await editor.client.query(api.media.directory.search, { text })).toEqual([]);
  });

  it("stars and unstars for the caller only, lists the caller's stars by name, and drops archived entries", async () => {
    const { reviewer, editor, otherEditor } = await seed();
    const b = await addOrg(reviewer, "Bravo");
    const a = await addOrg(reviewer, "Alpha");
    const c = await addOrg(reviewer, "Charlie");
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId: b })).toBe(true);
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId: a })).toBe(true);
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId: c })).toBe(true);
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId: c })).toBe(false);
    expect((await editor.client.query(api.media.directory.favorites, {})).map(row => row.name)).toEqual(["Alpha", "Bravo"]);
    expect(await otherEditor.client.query(api.media.directory.favorites, {})).toEqual([]);
    const listed = await editor.client.query(api.media.directory.list, page());
    expect(listed.page.map(row => [row.name, row.favorite])).toEqual([["Alpha", true], ["Bravo", true], ["Charlie", false]]);
    expect((await otherEditor.client.query(api.media.directory.list, page())).page.every(row => !row.favorite)).toBe(true);
    await reviewer.client.mutation(api.media.directory.archive, { orgId: a, expectedRevision: 1 });
    expect((await editor.client.query(api.media.directory.favorites, {})).map(row => row.name)).toEqual(["Bravo"]);
  });

  it("refuses a 101st live star, but stars on archived entries do not use the limit up", async () => {
    const { reviewer, editor, t, fail } = await seed();
    const orgId = await addOrg(reviewer, "Extra");
    const userId = await t.run(async ctx => (await ctx.db.query("appUsers").take(20)).find(user => user.name === "editor")!._id);
    const filler = async (count: number, archived: boolean) => t.run(async ctx => {
      for (let index = 0; index < count; index++) {
        const id = await ctx.db.insert("directoryOrgs", { category: "media", name: `Filler ${archived} ${index}`, nameKey: `filler ${archived} ${index}`, searchText: `filler ${index}`, archived, revision: 1, updatedBy: userId, updatedAt: 1 });
        await ctx.db.insert("directoryFavorites", { userId, orgId: id });
      }
    });
    await filler(20, true);
    await filler(100, false);
    expect(await fail(editor.client.mutation(api.media.directory.toggleFavorite, { orgId }))).toBe("You can star up to 100 entries. Remove a star first.");
    // One live star is removed, so the archived ones were not counted: there is room again.
    const [live] = await editor.client.query(api.media.directory.favorites, {});
    await editor.client.mutation(api.media.directory.toggleFavorite, { orgId: live._id });
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId })).toBe(true);
    expect(await editor.client.query(api.media.directory.favorites, {})).toHaveLength(100);
  });

  it("refuses a star on an archived or missing entry, but always lets a star come off, and keeps stars through archive and restore", async () => {
    const { reviewer, editor, t, fail } = await seed();
    const orgId = await addOrg(reviewer, "Keep me");
    await editor.client.mutation(api.media.directory.toggleFavorite, { orgId });
    const revision = await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 1 });
    expect(await editor.client.query(api.media.directory.favorites, {})).toEqual([]);
    expect(await t.run(ctx => ctx.db.query("directoryFavorites").take(5))).toHaveLength(1);
    await reviewer.client.mutation(api.media.directory.restore, { orgId, expectedRevision: revision });
    expect((await editor.client.query(api.media.directory.favorites, {})).map(row => row.name)).toEqual(["Keep me"]);
    // Archived again: the star can still be removed, and a new star on it is refused.
    await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: revision + 1 });
    expect(await editor.client.mutation(api.media.directory.toggleFavorite, { orgId })).toBe(false);
    expect(await t.run(ctx => ctx.db.query("directoryFavorites").take(5))).toEqual([]);
    expect(await fail(editor.client.mutation(api.media.directory.toggleFavorite, { orgId }))).toContain("no longer in the directory");
  });

  it("refuses a star when 300 stars are stored, so the read of a person's stars stays bounded", async () => {
    const { reviewer, editor, t, fail } = await seed();
    const orgId = await addOrg(reviewer, "One too many");
    const userId = await t.run(async ctx => (await ctx.db.query("appUsers").take(20)).find(user => user.name === "editor")!._id);
    await t.run(async ctx => {
      for (let index = 0; index < 300; index++) {
        const id = await ctx.db.insert("directoryOrgs", { category: "media", name: `Gone ${index}`, nameKey: `gone ${index}`, searchText: `gone ${index}`, archived: true, revision: 2, updatedBy: userId, updatedAt: 1 });
        await ctx.db.insert("directoryFavorites", { userId, orgId: id });
      }
    });
    expect(await fail(editor.client.mutation(api.media.directory.toggleFavorite, { orgId }))).toBe("You can star up to 100 entries. Remove a star first.");
  });

  it("accepts long search text instead of refusing it, and still finds the entry from its first words", async () => {
    const { reviewer, editor } = await seed();
    await addOrg(reviewer, "Gulf Coast Machining");
    const names = async (text: string) => (await editor.client.query(api.media.directory.search, { text })).map(row => row.name);
    expect(await names(`gulf coast machining ${"filler ".repeat(40)}`)).toEqual(["Gulf Coast Machining"]);
    expect(await names(`machining ${"y".repeat(500)}`)).toEqual(["Gulf Coast Machining"]);
    expect(await names("   MACHINING   ")).toEqual(["Gulf Coast Machining"]);
  });
});

describe("directory uniqueness, hidden characters and restore", () => {
  it("compares names without regard to case or extra spaces, among live entries only", async () => {
    const { reviewer, fail } = await seed();
    const first = await addOrg(reviewer, "  Denham   ISD ");
    expect(await fail(addOrg(reviewer, "denham isd"))).toBe("An entry named “denham isd” is already in the directory.");
    expect(await fail(addOrg(reviewer, "DENHAM ISD"))).toContain("already in the directory");
    await reviewer.client.mutation(api.media.directory.archive, { orgId: first, expectedRevision: 1 });
    await expect(addOrg(reviewer, "DENHAM ISD")).resolves.toBeTruthy();
  });

  it("keeps the name as written with spaces collapsed", async () => {
    const { reviewer, editor } = await seed();
    await addOrg(reviewer, "  Gulf    Coast  Machining ");
    expect((await editor.client.query(api.media.directory.list, page())).page[0].name).toBe("Gulf Coast Machining");
  });

  it("finds a live handle even when more than 5 archived entries share it", async () => {
    const { reviewer, fail, t } = await seed();
    const userId = await t.run(async ctx => (await ctx.db.query("appUsers").take(20)).find(user => user.name === "reviewer")!._id);
    await t.run(async ctx => {
      for (let index = 0; index < 8; index++) await ctx.db.insert("directoryOrgs", { category: "media", name: `Old ${index}`, nameKey: `old ${index}`, instagramHandle: "sharedhandle", searchText: `old ${index}`, archived: true, revision: 2, updatedBy: userId, updatedAt: 1 });
    });
    await addOrg(reviewer, "Live one", { instagramHandle: "sharedhandle" });
    expect(await fail(addOrg(reviewer, "Live two", { instagramHandle: "@SharedHandle" }))).toBe("Another entry already uses @sharedhandle.");
  });

  it("keeps the Instagram account ID and the Facebook Page ID unique among live entries", async () => {
    const { reviewer, fail } = await seed();
    const first = await addOrg(reviewer, "One", { instagramUserId: "17841400000000001", facebookPageId: "100000000000001" });
    expect(await fail(addOrg(reviewer, "Two", { instagramUserId: "17841400000000001" }))).toBe("Another entry already uses that Instagram account ID.");
    expect(await fail(addOrg(reviewer, "Three", { facebookPageId: "100000000000001" }))).toBe("Another entry already uses that Facebook Page ID.");
    // Its own IDs are not a clash when it is saved again.
    await reviewer.client.mutation(api.media.directory.upsert, { orgId: first, expectedRevision: 1, category: "sponsors", name: "One renamed", instagramUserId: "17841400000000001", facebookPageId: "100000000000001" });
    await reviewer.client.mutation(api.media.directory.archive, { orgId: first, expectedRevision: 2 });
    await expect(addOrg(reviewer, "Two", { instagramUserId: "17841400000000001", facebookPageId: "100000000000001" })).resolves.toBeTruthy();
  });

  it.each([
    ["a name", { name: "Zero\u200Bwidth" }],
    ["a name with a direction mark", { name: "Right\u200Fto left" }],
    ["a name with a line separator", { name: "Line\u2028break" }],
    ["a name with an invisible operator", { name: "Join\u2063er" }],
    ["a name with a byte order mark inside", { name: "Boe\uFEFFing" }],
    ["a name with a zero-width joiner", { name: "Join\u200Der" }],
    ["a name with an emoji variation selector", { name: "Star\uFE0F" }],
    ["a name with a text variation selector", { name: "Star\uFE0E" }],
    ["a name with a combining grapheme joiner", { name: "Joined\u034F" }],
    ["a name with a Khmer invisible vowel", { name: "Khmer\u17B4" }],
    ["a name with a Mongolian variation selector", { name: "Mong\u180B" }],
    ["a name with a supplementary variation selector", { name: "Var\u{E0100}" }],
    ["a name with a deprecated format character", { name: "Old\u206A" }],
    ["a name with a paragraph separator", { name: "Para\u2029graph" }],
    ["a name with a zero-width non-joiner", { name: "Join\u200Cer" }],
    ["a name with a soft hyphen", { name: "Soft\u00ADhyphen" }],
    ["a name with an Arabic letter mark", { name: "Mark\u061Cer" }],
    ["a name with a Hangul choseong filler", { name: "Fill\u115Fer" }],
    ["a name with a Hangul jungseong filler", { name: "Fill\u1160er" }],
    ["a name with a Hangul filler", { name: "Fill\u3164er" }],
    ["a name with a half-width Hangul filler", { name: "Fill\uFFA0er" }],
    ["a name with an interlinear annotation anchor", { name: "Note\uFFF9here" }],
    ["a name with an interlinear annotation separator", { name: "Note\uFFFAhere" }],
    ["a name with an interlinear annotation terminator", { name: "Note\uFFFBhere" }],
    ["a name with a tag character", { name: "Tag\u{E0041}ged" }],
    ["a name with the last tag character", { name: "Tag\u{E007F}ged" }],
    ["a Facebook Page name with a zero-width joiner", { name: "Fine", facebookPageName: "Page\u200Dname" }],
    ["a name with a C1 control", { name: "Bell\u0085here" }],
    ["a Facebook Page name", { name: "Fine", facebookPageName: "Hid\u202Eden" }],
    ["an Instagram handle", { name: "Fine", instagramHandle: "team\u200B" }],
  ])("refuses hidden characters in %s with the same sentence", async (_label, args) => {
    const { reviewer, fail, t } = await seed();
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", ...args }))).toBe("That text has hidden characters that can’t be posted. Retype it or paste it as plain text.");
    expect(await t.run(ctx => ctx.db.query("directoryOrgs").take(5))).toEqual([]);
  });

  it("restores an archived entry with its verification, audits it, and refuses a restore that is not archived", async () => {
    const { reviewer, editor, fail, audits, t } = await seed();
    const orgId = await addOrg(reviewer, "Texas Instruments", { instagramHandle: "texasinstruments" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    const revision = await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 2 });
    expect(revision).toBe(3);
    expect((await editor.client.query(api.media.directory.list, page())).page).toEqual([]);
    expect(await fail(reviewer.client.mutation(api.media.directory.restore, { orgId, expectedRevision: 2 }))).toContain("changed since you opened it");
    await reviewer.client.mutation(api.media.directory.restore, { orgId, expectedRevision: revision });
    const listed = (await editor.client.query(api.media.directory.list, page())).page;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ name: "Texas Instruments", verified: true, revision: 4 });
    expect((await t.run(ctx => ctx.db.get(orgId)))?.verifiedBy).toBeDefined();
    expect(await fail(reviewer.client.mutation(api.media.directory.restore, { orgId, expectedRevision: 4 }))).toBe("This entry is already in the directory.");
    expect((await audits("directoryOrgs")).map(row => row.action)).toEqual(["create", "verify", "archive", "restore"]);
  });

  it("refuses a restore when another live entry has taken the name, the handle or an ID since", async () => {
    const { reviewer, fail } = await seed();
    const mk = (name: string, extra: Record<string, string> = {}) => addOrg(reviewer, name, extra);
    const a = await mk("Original", { instagramHandle: "orig", instagramUserId: "17841400000000001", facebookPageId: "100000000000001" });
    const b = await mk("Elsewhere", { instagramHandle: "elsewhere", instagramUserId: "17841400000000002", facebookPageId: "100000000000002" });
    await reviewer.client.mutation(api.media.directory.archive, { orgId: a, expectedRevision: 1 });
    await reviewer.client.mutation(api.media.directory.archive, { orgId: b, expectedRevision: 1 });
    await mk("original");
    expect(await fail(reviewer.client.mutation(api.media.directory.restore, { orgId: a, expectedRevision: 2 }))).toContain("already in the directory");
    await mk("Taker", { instagramHandle: "elsewhere" });
    expect(await fail(reviewer.client.mutation(api.media.directory.restore, { orgId: b, expectedRevision: 2 }))).toBe("Another entry already uses @elsewhere.");
  });

  it("refuses a restore by an Editor, or of an entry that does not exist", async () => {
    const { reviewer, editor, fail, t } = await seed();
    const orgId = await addOrg(reviewer, "Gone soon");
    await reviewer.client.mutation(api.media.directory.archive, { orgId, expectedRevision: 1 });
    expect(await fail(editor.client.mutation(api.media.directory.restore, { orgId, expectedRevision: 2 }))).toBe(NOT_ALLOWED);
    await t.run(ctx => ctx.db.delete(orgId));
    expect(await fail(reviewer.client.mutation(api.media.directory.restore, { orgId, expectedRevision: 2 }))).toContain("no longer in the directory");
  });
});

describe("caption templates", () => {
  const save = (who: Awaited<ReturnType<typeof seed>>["reviewer"], args: Partial<{ templateId: Id<"captionTemplates">; expectedRevision: number; name: string; body: string; facebook: string; hashtags: string[] }> = {}) =>
    who.client.mutation(api.media.templates.save, { name: "Event announcement", body: "We’re heading to {{event.name}}! Team {{team.number}} on {{event.date}}.", hashtags: ["FRC8044", "DenhamVenom"], ...args });

  it("lets a Reviewer, an Admin and the Coach save, and an Editor and the Coach read, with a trail", async () => {
    const { reviewer, admin, coach, editor, audits } = await seed();
    await save(reviewer);
    await save(admin, { name: "Meet the team", body: "Meet {{student.name}}, a {{student.subteam}} student." });
    await save(coach, { name: "Sponsor thank-you", body: "Thank you {{sponsor.name}}.", facebook: "Thank you to {{sponsor.name}} from Team {{team.number}}." });
    const rows = await editor.client.query(api.media.templates.list, {});
    expect(rows.map(row => row.name)).toEqual(["Event announcement", "Meet the team", "Sponsor thank-you"]);
    expect(rows[0]).toMatchObject({ hashtags: ["FRC8044", "DenhamVenom"], facebook: null, archived: false, revision: 1 });
    expect(rows[2].facebook).toBe("Thank you to {{sponsor.name}} from Team {{team.number}}.");
    expect((await audits("captionTemplates")).map(row => row.action)).toEqual(["create", "create", "create"]);
  });

  it("refuses to save or archive for an Editor and for someone with no access, and writes nothing", async () => {
    const { reviewer, editor, none, t, audits, fail } = await seed();
    const templateId = await save(reviewer);
    const before = await audits("captionTemplates");
    for (const who of [editor, none]) {
      expect(await fail(save(who, { name: "Nope" }))).toBe(NOT_ALLOWED);
      expect(await fail(who.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 1 }))).toBe(NOT_ALLOWED);
    }
    expect(await audits("captionTemplates")).toEqual(before);
    expect(await t.run(ctx => ctx.db.query("captionTemplates").take(5))).toHaveLength(1);
  });

  it("refuses reading for someone with no access", async () => {
    const { none, reviewer, fail } = await seed();
    const templateId = await save(reviewer);
    expect(await fail(none.client.query(api.media.templates.list, {}))).toContain("You do not have access");
    expect(await fail(none.client.query(api.media.templates.get, { templateId }))).toContain("You do not have access");
  });

  it.each([
    ["no name", { name: "  " }, "Give the template a name."],
    ["a name of 61 characters", { name: "n".repeat(61) }, "Use a name of up to 60 characters on one line."],
    ["no text", { body: "   " }, "Write the Instagram text."],
    ["text of 2,201 characters", { body: "a".repeat(2201) }, "is too long."],
    ["a field that does not exist", { body: "Hello {{student.email}}" }, "Use Insert field to add event details."],
    ["a half-written field", { body: "Hello {{event.name" }, "Use Insert field to add event details."],
    ["a field with spaces inside", { body: "Hello {{ event.name }}" }, "Use Insert field to add event details."],
    ["a control character", { body: "Hello\u0007" }, "characters that can’t be posted"],
    ["a Facebook text with an unknown field", { facebook: "Hi {{x.y}}" }, "Use Insert field to add event details."],
    ["a Facebook text of 2,201 characters", { facebook: "b".repeat(2201) }, "is too long."],
    ["a hashtag with a space", { hashtags: ["two words"] }, "Each hashtag can use only letters, numbers and underscores."],
    ["a hashtag with the #", { hashtags: ["#FRC"] }, "Each hashtag can use only letters, numbers and underscores."],
    ["31 hashtags", { hashtags: Array.from({ length: 31 }, (_, index) => `tag${index}`) }, "Use up to 30 hashtags, counting the ones in the text."],
  ])("refuses %s with a sentence that says what to change", async (_label, args, message) => {
    const { reviewer, fail, t } = await seed();
    expect(await fail(save(reviewer, args))).toContain(message);
    expect(await t.run(ctx => ctx.db.query("captionTemplates").take(5))).toEqual([]);
  });

  it("keeps the text as written, removes a repeated hashtag, and drops a blank Facebook text", async () => {
    const { reviewer, editor } = await seed();
    await save(reviewer, { name: "Plain", body: "  Two lines\nwith <b>no</b> markup & a {{event.when}} until we go.  ", facebook: "   ", hashtags: ["FRC8044", "frc8044", "Venom"] });
    const [row] = await editor.client.query(api.media.templates.list, {});
    expect(row.body).toBe("Two lines\nwith <b>no</b> markup & a {{event.when}} until we go.");
    expect(row.facebook).toBeNull();
    expect(row.hashtags).toEqual(["FRC8044", "Venom"]);
  });

  it("refuses a second template with the same name, but allows it after the first is archived", async () => {
    const { reviewer, fail } = await seed();
    const first = await save(reviewer);
    expect(await fail(save(reviewer))).toBe("A template named “Event announcement” already exists.");
    await reviewer.client.mutation(api.media.templates.archive, { templateId: first, expectedRevision: 1 });
    await expect(save(reviewer)).resolves.toBeTruthy();
  });

  it("updates with the revision shown, refuses a stale one, and removes a Facebook text that was cleared", async () => {
    const { reviewer, editor, fail, audits } = await seed();
    const templateId = await save(reviewer, { facebook: "For Facebook" });
    await save(reviewer, { templateId, expectedRevision: 1, name: "Renamed", body: "New text" });
    const [row] = await editor.client.query(api.media.templates.list, {});
    expect(row).toMatchObject({ name: "Renamed", body: "New text", facebook: null, revision: 2 });
    expect(await fail(save(reviewer, { templateId, expectedRevision: 1, name: "Stale" }))).toContain("changed since you opened it");
    expect(await fail(save(reviewer, { templateId, name: "No revision" }))).toContain("changed since you opened it");
    const rows = await audits("captionTemplates");
    expect(rows.map(r => r.action)).toEqual(["create", "update"]);
    expect(JSON.parse(rows[1].beforeJson ?? "{}")).toMatchObject({ name: "Event announcement", facebook: "For Facebook" });
    expect(JSON.parse(rows[1].afterJson ?? "{}")).toMatchObject({ name: "Renamed", facebook: null, revision: 2 });
  });

  it("archives with the revision shown, hides the template from the list, and keeps it readable by id", async () => {
    const { reviewer, editor, fail, audits } = await seed();
    const templateId = await save(reviewer);
    expect(await fail(reviewer.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 5 }))).toContain("changed since you opened it");
    await reviewer.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 1 });
    expect(await editor.client.query(api.media.templates.list, {})).toEqual([]);
    expect(await editor.client.query(api.media.templates.get, { templateId })).toMatchObject({ archived: true, revision: 2 });
    expect(await fail(reviewer.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 2 }))).toContain("no longer");
    expect(await fail(save(reviewer, { templateId, expectedRevision: 2, name: "Back" }))).toContain("no longer");
    expect((await audits("captionTemplates")).map(row => row.action)).toEqual(["create", "archive"]);
  });

  it("returns null for a template that does not exist", async () => {
    const { reviewer, editor, t } = await seed();
    const templateId = await save(reviewer);
    await t.run(ctx => ctx.db.delete(templateId));
    expect(await editor.client.query(api.media.templates.get, { templateId })).toBeNull();
  });

  it("stops at 100 active templates, so the list stays one bounded read", async () => {
    const { reviewer, t, fail, editor } = await seed();
    const userId = await t.run(async ctx => (await ctx.db.query("appUsers").take(20)).find(user => user.name === "reviewer")!._id);
    await t.run(async ctx => {
      for (let index = 0; index < 100; index++) await ctx.db.insert("captionTemplates", { name: `Template ${String(index).padStart(3, "0")}`, nameKey: `template ${String(index).padStart(3, "0")}`, body: "Go Venom", hashtags: [], archived: false, revision: 1, updatedBy: userId, updatedAt: 1 });
    });
    expect(await fail(save(reviewer))).toBe("There are already 100 templates. Archive one before adding another.");
    expect(await editor.client.query(api.media.templates.list, {})).toHaveLength(100);
  });
});

describe("caption template limits, names and restore", () => {
  const save = (who: Awaited<ReturnType<typeof seed>>["reviewer"], args: Partial<{ templateId: Id<"captionTemplates">; expectedRevision: number; name: string; body: string; facebook: string; hashtags: string[] }> = {}) =>
    who.client.mutation(api.media.templates.save, { name: "Event announcement", body: "Heading to {{event.name}}", hashtags: ["FRC8044"], ...args });

  it("counts the hashtags in the text and the hashtags line together, once each", async () => {
    const { reviewer, fail } = await seed();
    const tags = (from: number, count: number) => Array.from({ length: count }, (_, index) => `tag${from + index}`);
    // 20 in the text + 10 on the line = 30: allowed.
    await save(reviewer, { name: "At the limit", body: tags(0, 20).map(tag => `#${tag}`).join(" "), hashtags: tags(100, 10) });
    // 20 + 11 = 31: refused.
    expect(await fail(save(reviewer, { name: "Over", body: tags(0, 20).map(tag => `#${tag}`).join(" "), hashtags: tags(100, 11) }))).toBe("Use up to 30 hashtags, counting the ones in the text.");
    // The same word in both places, in any case, is one hashtag.
    await save(reviewer, { name: "Same word", body: `${tags(0, 29).map(tag => `#${tag}`).join(" ")} #FRC8044`, hashtags: ["frc8044"] });
    // A # inside a word is not a hashtag.
    await save(reviewer, { name: "Not tags", body: `${tags(0, 30).map(tag => `#${tag}`).join(" ")} a#b`, hashtags: [] });
  });

  it("counts the text and the hashtags line together toward 2,200 characters, and names the field", async () => {
    const { reviewer, fail } = await seed();
    const hashtags = ["FRC8044", "DenhamVenom"]; // "#FRC8044 #DenhamVenom" is 21 characters, plus 2 for the blank line
    const room = 2200 - 23;
    await save(reviewer, { name: "Exactly full", body: "a".repeat(room), hashtags });
    expect(await fail(save(reviewer, { name: "One over", body: "a".repeat(room + 1), hashtags }))).toBe("The Instagram text and hashtags is too long. Use up to 2,200 characters.");
    expect(await fail(save(reviewer, { name: "Body alone over", body: "a".repeat(2201), hashtags: [] }))).toBe("The Instagram text is too long. Use up to 2,200 characters.");
    expect(await fail(save(reviewer, { name: "Facebook over", facebook: "f".repeat(2201) }))).toBe("The Facebook text is too long. Use up to 2,200 characters.");
    // The Facebook text keeps its own limit and does not share the Instagram one.
    await save(reviewer, { name: "Facebook full", body: "a".repeat(room), hashtags, facebook: "f".repeat(2200) });
  });

  it.each([
    ["the name", { name: "Zero\u200Bwidth" }],
    ["the name with a zero-width joiner", { name: "Join\u200Der" }],
    ["the Instagram text", { body: "Hello\u200Fthere" }],
    ["the Facebook text", { facebook: "Hello\u2060there" }],
    ["the text with a byte order mark", { body: "Hel\uFEFFlo" }],
    ["the text with a C1 control", { body: "Hello\u0085there" }],
  ])("refuses hidden characters in %s with the same sentence", async (_label, args) => {
    const { reviewer, fail, t } = await seed();
    expect(await fail(save(reviewer, args))).toBe("That text has hidden characters that can’t be posted. Retype it or paste it as plain text.");
    expect(await t.run(ctx => ctx.db.query("captionTemplates").take(5))).toEqual([]);
  });

  it("allows normal line breaks and tabs in the text", async () => {
    const { reviewer, editor } = await seed();
    await save(reviewer, { body: "Line one\r\nLine two\n\nLine three\tTabbed", facebook: "A\nB" });
    expect((await editor.client.query(api.media.templates.list, {}))[0].facebook).toBe("A\nB");
  });

  it("compares template names without regard to case or extra spaces, among live templates only", async () => {
    const { reviewer, fail, editor } = await seed();
    const first = await save(reviewer, { name: "  Meet   the team " });
    expect(await fail(save(reviewer, { name: "MEET THE TEAM" }))).toBe("A template named “MEET THE TEAM” already exists.");
    expect((await editor.client.query(api.media.templates.list, {}))[0].name).toBe("Meet the team");
    await reviewer.client.mutation(api.media.templates.archive, { templateId: first, expectedRevision: 1 });
    await expect(save(reviewer, { name: "meet the team" })).resolves.toBeTruthy();
  });

  it("lists templates by name regardless of case", async () => {
    const { reviewer, editor } = await seed();
    for (const name of ["banana", "Apple", "cherry"]) await save(reviewer, { name });
    expect((await editor.client.query(api.media.templates.list, {})).map(row => row.name)).toEqual(["Apple", "banana", "cherry"]);
  });

  it("restores an archived template, audits it, and refuses when it is not archived or the revision is old", async () => {
    const { reviewer, editor, fail, audits } = await seed();
    const templateId = await save(reviewer);
    const revision = await reviewer.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 1 });
    expect(revision).toBe(2);
    expect(await fail(reviewer.client.mutation(api.media.templates.restore, { templateId, expectedRevision: 1 }))).toContain("changed since you opened it");
    await reviewer.client.mutation(api.media.templates.restore, { templateId, expectedRevision: revision });
    expect(await editor.client.query(api.media.templates.list, {})).toMatchObject([{ name: "Event announcement", revision: 3, archived: false }]);
    expect(await fail(reviewer.client.mutation(api.media.templates.restore, { templateId, expectedRevision: 3 }))).toBe("This template is already in the list.");
    expect((await audits("captionTemplates")).map(row => row.action)).toEqual(["create", "archive", "restore"]);
  });

  it("refuses a restore when the name was taken since, or when 100 templates are active", async () => {
    const { reviewer, editor, fail, t } = await seed();
    const first = await save(reviewer);
    await reviewer.client.mutation(api.media.templates.archive, { templateId: first, expectedRevision: 1 });
    await save(reviewer, { name: "EVENT ANNOUNCEMENT" });
    expect(await fail(reviewer.client.mutation(api.media.templates.restore, { templateId: first, expectedRevision: 2 }))).toBe("A template named “Event announcement” already exists.");
    const userId = await t.run(async ctx => (await ctx.db.query("appUsers").take(20)).find(user => user.name === "reviewer")!._id);
    const second = await save(reviewer, { name: "Second" });
    await reviewer.client.mutation(api.media.templates.archive, { templateId: second, expectedRevision: 1 });
    await t.run(async ctx => {
      for (let index = 0; index < 99; index++) await ctx.db.insert("captionTemplates", { name: `Filler ${index}`, nameKey: `filler ${index}`, body: "Go", hashtags: [], archived: false, revision: 1, updatedBy: userId, updatedAt: 1 });
    });
    expect(await editor.client.query(api.media.templates.list, {})).toHaveLength(100);
    expect(await fail(reviewer.client.mutation(api.media.templates.restore, { templateId: second, expectedRevision: 2 }))).toBe("There are already 100 templates. Archive one before adding another.");
  });

  it("refuses a restore by an Editor, or of a template that does not exist", async () => {
    const { reviewer, editor, fail, t } = await seed();
    const templateId = await save(reviewer);
    await reviewer.client.mutation(api.media.templates.archive, { templateId, expectedRevision: 1 });
    expect(await fail(editor.client.mutation(api.media.templates.restore, { templateId, expectedRevision: 2 }))).toBe(NOT_ALLOWED);
    await t.run(ctx => ctx.db.delete(templateId));
    expect(await fail(reviewer.client.mutation(api.media.templates.restore, { templateId, expectedRevision: 2 }))).toContain("no longer available");
  });
});

describe("round 3: emoji, byte order marks, save and verify", () => {
  const save = (who: Awaited<ReturnType<typeof seed>>["reviewer"], args: Partial<{ name: string; body: string; facebook: string; hashtags: string[] }> = {}) =>
    who.client.mutation(api.media.templates.save, { name: "Emoji", body: "Hello", hashtags: [], ...args });

  it("accepts the zero-width joiner in caption text, so emoji built with it are posted", async () => {
    const { reviewer, editor } = await seed();
    const technologist = "\u{1F469}\u200D\u{1F4BB}";
    const rainbow = "\u{1F3F3}\uFE0F\u200D\u{1F308}";
    await save(reviewer, { body: `Go Venom ${technologist}`, facebook: `Pride ${rainbow}` });
    const [row] = await editor.client.query(api.media.templates.list, {});
    expect(row.body).toBe(`Go Venom ${technologist}`);
    expect(row.facebook).toBe(`Pride ${rainbow}`);
  });

  it("still refuses the zero-width space and the direction marks in caption text", async () => {
    const { reviewer, fail } = await seed();
    for (const bad of ["\u200B", "\u200E", "\u200F"]) expect(await fail(save(reviewer, { body: `Hel${bad}lo` }))).toContain("hidden characters");
  });

  it("drops a byte order mark at either end of a name instead of refusing it, in every name field", async () => {
    const { reviewer, editor } = await seed();
    await reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", name: "\uFEFFBoeing\uFEFF", facebookPageName: "\uFEFFBoeing Page\uFEFF" });
    const [org] = (await editor.client.query(api.media.directory.list, page())).page;
    expect(org).toMatchObject({ name: "Boeing", facebookPageName: "Boeing Page" });
    await save(reviewer, { name: "\uFEFFMeet the team\uFEFF" });
    expect((await editor.client.query(api.media.templates.list, {}))[0].name).toBe("Meet the team");
  });

  it("treats a name that is only a byte order mark as missing", async () => {
    const { reviewer, fail } = await seed();
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", name: "\uFEFF" }))).toBe("Add a name.");
    expect(await fail(save(reviewer, { name: "\uFEFF" }))).toBe("Give the template a name.");
  });

  it("saves and verifies a new entry in one step, with an audit trail", async () => {
    const { reviewer, audits, t } = await seed();
    const orgId = await reviewer.client.mutation(api.media.directory.upsert, { category: "teams", name: "Team 118", instagramHandle: "frc118", verified: true });
    expect((await t.run(ctx => ctx.db.get(orgId)))).toMatchObject({ revision: 1 });
    expect((await t.run(ctx => ctx.db.get(orgId)))?.verifiedAt).toBeTypeOf("number");
    expect((await audits("directoryOrgs")).map(row => row.action)).toEqual(["create", "verify"]);
  });

  it("saves changes and verifies them in the same step, even when the handle changed", async () => {
    const { reviewer, audits, t } = await seed();
    const orgId = await addOrg(reviewer, "NASA", { instagramHandle: "nasa_old" });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 1, category: "companies", name: "NASA", instagramHandle: "nasa_new", verified: true });
    const org = await t.run(ctx => ctx.db.get(orgId));
    expect(org).toMatchObject({ instagramHandle: "nasa_new", revision: 2, category: "companies" });
    expect(org?.verifiedAt).toBeTypeOf("number");
    expect(org?.verifiedBy).toBeDefined();
    expect((await audits("directoryOrgs")).map(row => row.action)).toEqual(["create", "update", "verify"]);
  });

  it("saves and takes the mark off in the same step, and audits it only when there was a mark", async () => {
    const { reviewer, audits, t } = await seed();
    const orgId = await addOrg(reviewer, "NASA", { instagramHandle: "nasa" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA", instagramHandle: "nasa", verified: false });
    expect((await t.run(ctx => ctx.db.get(orgId)))?.verifiedAt).toBeUndefined();
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 3, category: "companies", name: "NASA", instagramHandle: "nasa", verified: false });
    expect((await audits("directoryOrgs")).map(row => row.action)).toEqual(["create", "verify", "update", "unverify", "update"]);
  });

  it("refuses to verify an entry with no handle or Page name, and then saves nothing", async () => {
    const { reviewer, fail, t, audits } = await seed();
    const orgId = await addOrg(reviewer, "Plain");
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 1, category: "sponsors", name: "Plain renamed", frcTeamNumber: "12", verified: true }))).toBe("Add an Instagram handle or a Facebook Page name before verifying this entry.");
    expect(await t.run(ctx => ctx.db.get(orgId))).toMatchObject({ name: "Plain", revision: 1 });
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", name: "New plain", verified: true }))).toContain("before verifying");
    expect((await audits("directoryOrgs")).map(row => row.action)).toEqual(["create"]);
  });

  it("verifies on a Page name alone, and a failed validation or a stale revision saves and verifies nothing", async () => {
    const { reviewer, fail, t } = await seed();
    const orgId = await addOrg(reviewer, "Page only", { facebookPageName: "Page only" });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 1, category: "sponsors", name: "Page only", facebookPageName: "Page only", verified: true });
    expect((await t.run(ctx => ctx.db.get(orgId)))?.verifiedAt).toBeTypeOf("number");
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 1, category: "sponsors", name: "Stale", facebookPageName: "Page only", verified: false }))).toContain("changed since you opened it");
    expect(await fail(reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "sponsors", name: "Bad", instagramHandle: "bad handle", verified: false }))).toContain("Instagram handle");
    expect(await t.run(ctx => ctx.db.get(orgId))).toMatchObject({ name: "Page only", revision: 2 });
    expect((await t.run(ctx => ctx.db.get(orgId)))?.verifiedAt).toBeTypeOf("number");
  });

  it("refuses the verified argument for an Editor like every other write", async () => {
    const { editor, fail } = await seed();
    expect(await fail(editor.client.mutation(api.media.directory.upsert, { category: "sponsors", name: "Nope", instagramHandle: "nope", verified: true }))).toBe(NOT_ALLOWED);
  });
});

describe("round 4: caption edge cases, names, audit order", () => {
  const save = (who: Awaited<ReturnType<typeof seed>>["reviewer"], args: Partial<{ name: string; body: string; facebook: string; hashtags: string[] }> = {}) =>
    who.client.mutation(api.media.templates.save, { name: "Edge", body: "Hello", hashtags: [], ...args });

  it("refuses the Arabic letter mark in a caption, and still takes emoji joiners", async () => {
    const { reviewer, fail } = await seed();
    expect(await fail(save(reviewer, { body: "Hel\u061Clo" }))).toContain("hidden characters");
    expect(await fail(save(reviewer, { facebook: "Hel\u061Clo" }))).toContain("hidden characters");
  });

  it.each([["a joiner", "\u200D"], ["joiners and spaces", "  \u200C\u200D  "]])("refuses a caption of only %s as missing", async (_label, body) => {
    const { reviewer, fail, t } = await seed();
    expect(await fail(save(reviewer, { body }))).toBe("Write the Instagram text.");
    expect(await t.run(ctx => ctx.db.query("captionTemplates").take(5))).toEqual([]);
  });

  it("drops a Facebook text of only joiners and spaces, like a blank one", async () => {
    const { reviewer, editor } = await seed();
    await save(reviewer, { facebook: " \u200D\u200C " });
    expect((await editor.client.query(api.media.templates.list, {}))[0].facebook).toBeNull();
  });

  it.each([["José Müller"], ["Ålesund Škola"], ["A&B Supply, Inc."], ["O’Brien & Sons"], ["Cafe\u0301 Réunion"]])("accepts the ordinary name %j everywhere", async name => {
    const { reviewer, editor } = await seed();
    await reviewer.client.mutation(api.media.directory.upsert, { category: "sponsors", name, facebookPageName: name });
    await save(reviewer, { name });
    expect((await editor.client.query(api.media.directory.list, page())).page[0]).toMatchObject({ name, facebookPageName: name });
    expect((await editor.client.query(api.media.templates.list, {}))[0].name).toBe(name);
  });

  it("logs a save that changes the handle and verifies as an update with no mark, then a verify from there", async () => {
    const { reviewer, audits } = await seed();
    const orgId = await addOrg(reviewer, "NASA", { instagramHandle: "nasa_old" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA", instagramHandle: "nasa_new", verified: true });
    const rows = (await audits("directoryOrgs")).slice(2);
    expect(rows.map(row => row.action)).toEqual(["update", "verify"]);
    const [update, verify] = rows.map(row => ({ before: JSON.parse(row.beforeJson ?? "null"), after: JSON.parse(row.afterJson ?? "null") }));
    expect(update.before).toMatchObject({ verified: true, instagramHandle: "nasa_old", revision: 2 });
    expect(update.after).toMatchObject({ verified: false, instagramHandle: "nasa_new", revision: 3 });
    expect(verify.before).toEqual(update.after);
    expect(verify.after).toMatchObject({ verified: true, instagramHandle: "nasa_new", revision: 3 });
  });

  it("logs the update with the mark kept when the identity did not change, then the verify", async () => {
    const { reviewer, audits } = await seed();
    const orgId = await addOrg(reviewer, "NASA", { instagramHandle: "nasa" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA Johnson", instagramHandle: "nasa", verified: true });
    const [update, verify] = (await audits("directoryOrgs")).slice(2).map(row => ({ before: JSON.parse(row.beforeJson ?? "null"), after: JSON.parse(row.afterJson ?? "null") }));
    expect(update.after).toMatchObject({ verified: true, name: "NASA Johnson" });
    expect(verify.before).toEqual(update.after);
  });

  it("logs a save that changes the handle and removes the mark as one update with no mark, and no unverify", async () => {
    const { reviewer, audits } = await seed();
    const orgId = await addOrg(reviewer, "NASA", { instagramHandle: "nasa_old" });
    await reviewer.client.mutation(api.media.directory.verify, { orgId, expectedRevision: 1, verified: true });
    await reviewer.client.mutation(api.media.directory.upsert, { orgId, expectedRevision: 2, category: "companies", name: "NASA", instagramHandle: "nasa_new", verified: false });
    expect((await audits("directoryOrgs")).slice(2).map(row => row.action)).toEqual(["update"]);
  });

  it("logs a new entry that is verified as create (no mark yet) and then verify, like an update", async () => {
    const { reviewer, audits } = await seed();
    await reviewer.client.mutation(api.media.directory.upsert, { category: "teams", name: "Team 118", instagramHandle: "frc118", verified: true });
    const [create, verify] = (await audits("directoryOrgs")).map(row => ({ before: JSON.parse(row.beforeJson ?? "null"), after: JSON.parse(row.afterJson ?? "null") }));
    expect(create.after).toMatchObject({ verified: false, revision: 1 });
    expect(verify.before).toEqual(create.after);
    expect(verify.after).toMatchObject({ verified: true });
  });
});
