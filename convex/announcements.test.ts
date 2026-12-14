/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const DAY = 86_400_000;
const sixthPin = "Five announcements are already pinned. Unpin one first.";
type Row = Omit<Doc<"teamAnnouncements">, "_id" | "_creationTime">;

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"], name: string, extra: Partial<Doc<"appUsers">> = {}) => {
      const email = `${key}@example.invalid`;
      const auth = await ctx.db.insert("users", { email });
      const app = await ctx.db.insert("appUsers", { authUserId: auth, email, name, role, active: true, travelLead: false, financialEdit: false, ...extra });
      return { auth, app };
    };
    const coach = await account("coach", "coach", "Casey Coach");
    const lead = await account("lead", "mentor", "Jordan W.", { travelLead: true });
    const mentor = await account("mentor", "mentor", "Morgan Mentor");
    const parent = await account("parent", "parent", "Pat Parent");
    const parentLead = await account("parentlead", "parent", "Riley Parent", { parentStaffAccess: "travelLead" });
    const student = await account("student", "student", "Dev Student");
    const offRoster = await account("offroster", "student", "Sam Former");
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2027", year: 2027, status: "active", startsAt: 0, permissionVersion: "v1", createdBy: coach.app });
    const oldSeason = await ctx.db.insert("seasons", { name: "Synthetic 2026", year: 2026, status: "archived", startsAt: 0, permissionVersion: "v1", createdBy: coach.app });
    const studentFields = { legalName: "Dev Student", preferredName: "Dev", email: "student@example.invalid", subteam: "Build", travelTeam: false, active: true, roomCategoryLocked: false, allergies: { state: "none" as const }, medications: { state: "none" as const } };
    await ctx.db.insert("students", { ...studentFields, seasonId: season, userId: student.app });
    await ctx.db.insert("students", { ...studentFields, seasonId: oldSeason, userId: offRoster.app });
    // The same Parent account in two sessions: one selected Travel Lead, the other did not.
    const leadSession = await ctx.db.insert("authSessions", { userId: parentLead.auth, expirationTime: Date.now() + DAY });
    const parentSession = await ctx.db.insert("authSessions", { userId: parentLead.auth, expirationTime: Date.now() + DAY });
    await ctx.db.insert("operatingRoles", { sessionId: leadSession, userId: parentLead.app, role: "travelLead", accessRevision: 0 });
    return { coach, lead, mentor, parent, parentLead, student, offRoster, season, oldSeason, leadSession, parentSession };
  });
  const as = (user: { auth: Id<"users"> }, session = "session") => t.withIdentity({ subject: `${user.auth}|${session}` });
  const insert = (fields: Partial<Row>) => t.run(ctx => ctx.db.insert("teamAnnouncements", { seasonId: ids.season, body: "Synthetic message", authorId: ids.coach.app, authorRole: "coach", pinned: false, createdAt: 1, updatedAt: 1, ...fields }));
  const get = (id: Id<"teamAnnouncements">) => t.run(ctx => ctx.db.get(id));
  return {
    t, ids, insert, get,
    coach: as(ids.coach), lead: as(ids.lead), mentor: as(ids.mentor), parent: as(ids.parent), student: as(ids.student), offRoster: as(ids.offRoster),
    parentAsLead: as(ids.parentLead, ids.leadSession), parentAsParent: as(ids.parentLead, ids.parentSession),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Client = Fixture["coach"] | Fixture["t"];

describe("parent announcement audience", () => {
  it("requires an active family link for a Parent with a stored Travel Lead flag", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.ids.parent.app, { travelLead: true }));
    await f.coach.mutation(api.announcements.create, { body: "Synthetic parent notice", audience: "parents", pin: true });
    await expect(f.parent.query(api.announcements.pinnedForParentHome, {})).rejects.toThrow("active student link");
    // A separately selected, genuine staff session retains its staff preview.
    expect((await f.parentAsLead.query(api.announcements.pinnedForParentHome, {})).length).toBe(1);
  });

  it("routes each audience to its destinations, including legacy rows", async () => {
    const f = await fixture();
    const cases = [
      { audience: undefined, student: true, parent: false },
      { audience: "students" as const, student: true, parent: false },
      { audience: "parents" as const, student: false, parent: true },
      { audience: "both" as const, student: true, parent: true },
    ];
    for (const item of cases) {
      const id = await f.coach.mutation(api.announcements.create, { body: "Synthetic notice", audience: item.audience, pin: true });
      expect((await f.student.query(api.announcements.pinnedForHome, {})).some(row => row.id === id)).toBe(item.student);
      expect((await f.coach.query(api.announcements.pinnedForParentHome, {})).some(row => row.id === id)).toBe(item.parent);
    }
    expect((await f.coach.query(api.announcements.listForStaff, {})).pinned.map(row => row.audience)).toEqual(["both", "parents", "students", "students"]);
    await expect(f.student.query(api.announcements.pinnedForParentHome, {})).rejects.toThrow("unavailable");
    await expect(f.parent.query(api.announcements.pinnedForParentHome, {})).rejects.toThrow("active student link");
    await f.t.run(async ctx => {
      const student = await ctx.db.query("students").withIndex("by_seasonId_and_userId", q => q.eq("seasonId", f.ids.season).eq("userId", f.ids.student.app)).unique();
      await ctx.db.insert("familyLinks", { parentUserId: f.ids.parent.app, studentId: student!._id, seasonId: f.ids.season, active: true, createdBy: f.ids.coach.app });
    });
    expect((await f.parent.query(api.announcements.pinnedForParentHome, {})).map(row => row.body)).toEqual(["Synthetic notice", "Synthetic notice"]);
  });

  it("reserves parent and Both writes for Coaches, including audience changes", async () => {
    const f = await fixture();
    for (const audience of ["parents", "both"] as const) {
      const id = await f.coach.mutation(api.announcements.create, { body: "Synthetic notice", audience, pin: true });
      await expect(f.lead.mutation(api.announcements.create, { body: "Blocked", audience, pin: false })).rejects.toThrow("Only a Coach");
      for (const operation of [
        () => f.lead.mutation(api.announcements.update, { id, body: "Blocked" }),
        () => f.lead.mutation(api.announcements.pin, { id }),
        () => f.lead.mutation(api.announcements.unpin, { id }),
        () => f.lead.mutation(api.announcements.archive, { id }),
      ]) await expect(operation()).rejects.toThrow("Only a Coach");
    }
    const studentId = await f.lead.mutation(api.announcements.create, { body: "Student notice", pin: false });
    for (const audience of ["parents", "both"] as const) {
      await expect(f.lead.mutation(api.announcements.update, { id: studentId, body: "Blocked", audience })).rejects.toThrow("Only a Coach");
    }
  });
});

describe("announcement management access", () => {
  it("refuses Students, Parents, plain Mentors and signed-out visitors on every write and on the staff list", async () => {
    const f = await fixture();
    const id = await f.coach.mutation(api.announcements.create, { body: "Bring safety glasses", pin: false });
    const before = await f.get(id);
    const operations: ((client: Client) => Promise<unknown>)[] = [
      client => client.mutation(api.announcements.create, { body: "Not allowed", pin: true }),
      client => client.mutation(api.announcements.update, { id, body: "Changed" }),
      client => client.mutation(api.announcements.pin, { id }),
      client => client.mutation(api.announcements.unpin, { id }),
      client => client.mutation(api.announcements.archive, { id }),
      client => client.query(api.announcements.listForStaff, {}),
    ];
    const refused: [Client, string][] = [
      [f.student, "Only a Coach or Travel Lead"], [f.parent, "Only a Coach or Travel Lead"], [f.mentor, "Only a Coach or Travel Lead"],
      [f.parentAsParent, "Only a Coach or Travel Lead"], [f.t, "not signed in"],
    ];
    for (const [client, message] of refused) for (const operation of operations) await expect(operation(client)).rejects.toThrow(message);
    expect(await f.get(id)).toEqual(before);
    expect(await f.t.run(ctx => ctx.db.query("teamAnnouncements").take(5))).toHaveLength(1);
    expect(await f.t.run(ctx => ctx.db.query("audit").take(5))).toHaveLength(1);
  });

  it("lets a Coach, a Travel Lead and a Parent who selected Travel Lead manage any announcement, auditing each actor", async () => {
    const f = await fixture();
    const id = await f.coach.mutation(api.announcements.create, { body: "Shop opens at 6", pin: false });
    await f.lead.mutation(api.announcements.update, { id, title: "Shop hours", body: "Shop opens at 6:30" });
    await f.parentAsLead.mutation(api.announcements.pin, { id });
    await f.coach.mutation(api.announcements.unpin, { id });
    await f.lead.mutation(api.announcements.archive, { id });
    expect(await f.get(id)).toMatchObject({ authorId: f.ids.coach.app, authorRole: "coach", title: "Shop hours", body: "Shop opens at 6:30", pinned: false });
    const trail = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "teamAnnouncements").eq("entityId", id)).take(10));
    expect(trail.map(entry => [entry.action, entry.actorId])).toEqual([
      ["createAnnouncement", f.ids.coach.app], ["updateAnnouncement", f.ids.lead.app], ["pinAnnouncement", f.ids.parentLead.app],
      ["unpinAnnouncement", f.ids.coach.app], ["archiveAnnouncement", f.ids.lead.app],
    ]);
    for (const [client, author] of [[f.lead, f.ids.lead.app], [f.parentAsLead, f.ids.parentLead.app]] as const) {
      const own = await client.mutation(api.announcements.create, { body: "Travel packet is ready", pin: true });
      expect(await f.get(own)).toMatchObject({ authorId: author, authorRole: "travelLead", pinned: true });
    }
  });
});

describe("five-pin limit", () => {
  it.each(["students", "parents"] as const)("counts %s pins independently and blocks Both when that destination is full", async destination => {
    const f = await fixture();
    for (let index = 0; index < 5; index++) await f.coach.mutation(api.announcements.create, { body: `Pinned ${index}`, audience: destination, pin: true });
    const other = destination === "students" ? "parents" : "students";
    await f.coach.mutation(api.announcements.create, { body: "Fits elsewhere", audience: other, pin: true });
    await expect(f.coach.mutation(api.announcements.create, { body: "Both is full", audience: "both", pin: true })).rejects.toThrow(sixthPin);
    const waiting = await f.coach.mutation(api.announcements.create, { body: "Waiting", audience: "both", pin: false });
    await expect(f.coach.mutation(api.announcements.pin, { id: waiting })).rejects.toThrow(sixthPin);
    expect((await f.coach.query(api.announcements.pinnedForHome, {})).length).toBe(destination === "students" ? 5 : 1);
    expect((await f.coach.query(api.announcements.pinnedForParentHome, {})).length).toBe(destination === "parents" ? 5 : 1);
  });

  it("keeps the five newest pins for each destination when ten distinct rows are pinned", async () => {
    const f = await fixture();
    for (let index = 0; index < 10; index++) await f.coach.mutation(api.announcements.create, { body: `Pin ${index}`, audience: index % 2 ? "parents" : "students", pin: true });
    expect((await f.coach.query(api.announcements.pinnedForHome, {})).map(row => row.body)).toEqual(["Pin 8", "Pin 6", "Pin 4", "Pin 2", "Pin 0"]);
    expect((await f.coach.query(api.announcements.pinnedForParentHome, {})).map(row => row.body)).toEqual(["Pin 9", "Pin 7", "Pin 5", "Pin 3", "Pin 1"]);
    expect((await f.coach.query(api.announcements.listForStaff, {})).pinned).toHaveLength(10);
  });

  it("checks newly reached destinations when updating a pinned audience", async () => {
    const f = await fixture();
    const id = await f.coach.mutation(api.announcements.create, { body: "Switchable", audience: "students", pin: true });
    const parentPins = [];
    for (let index = 0; index < 5; index++) parentPins.push(await f.coach.mutation(api.announcements.create, { body: `Parent ${index}`, audience: "parents", pin: true }));
    await expect(f.coach.mutation(api.announcements.update, { id, body: "Switchable", audience: "both" })).rejects.toThrow(sixthPin);
    expect((await f.get(id))?.audience).toBe("students");
    await f.coach.mutation(api.announcements.unpin, { id: parentPins[0] });
    await f.coach.mutation(api.announcements.update, { id, body: "Switchable", audience: "both" });
    expect((await f.coach.query(api.announcements.pinnedForParentHome, {})).some(row => row.id === id)).toBe(true);
    await f.coach.mutation(api.announcements.update, { id, body: "Switchable", audience: "parents" });
    expect((await f.coach.query(api.announcements.pinnedForHome, {})).some(row => row.id === id)).toBe(false);
    expect((await f.get(id))?.audience).toBe("parents");
  });

  it("refuses a sixth pin, ignores earlier seasons and frees a slot on unpin or remove", async () => {
    const f = await fixture();
    await f.insert({ seasonId: f.ids.oldSeason, pinned: true, pinnedAt: 5 });
    const pinned = [];
    for (let index = 0; index < 5; index++) pinned.push(await f.coach.mutation(api.announcements.create, { body: `Pinned ${index}`, pin: true }));
    await expect(f.coach.mutation(api.announcements.create, { body: "One more", pin: true })).rejects.toThrow(sixthPin);
    const waiting = await f.lead.mutation(api.announcements.create, { body: "One more", pin: false });
    await expect(f.lead.mutation(api.announcements.pin, { id: waiting })).rejects.toThrow(sixthPin);
    // Pinning something already pinned is not a sixth pin.
    await f.coach.mutation(api.announcements.pin, { id: pinned[0] });
    await f.coach.mutation(api.announcements.unpin, { id: pinned[0] });
    await f.lead.mutation(api.announcements.pin, { id: waiting });
    await f.coach.mutation(api.announcements.archive, { id: pinned[1] });
    await f.coach.mutation(api.announcements.create, { body: "Fits after a removal", pin: true });
    const current = await f.t.run(ctx => ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", f.ids.season).eq("pinned", true)).take(10));
    expect(current).toHaveLength(5);
    expect(await f.get(pinned[1])).toMatchObject({ pinned: false, archivedAt: expect.any(Number) });
    expect(await f.get(pinned[1])).not.toHaveProperty("pinnedAt");
  });
});

describe("pinnedForHome", () => {
  it("returns at most five current pins, newest pin first, with names but never emails", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.ids.lead.app, { name: "lead@example.invalid" }));
    const rows = [];
    for (let index = 1; index <= 7; index++) rows.push(await f.insert({ body: `Message ${index}`, pinned: true, pinnedAt: index * 100 }));
    const expired = await f.insert({ title: "Old news", body: "Already past its date", authorId: f.ids.lead.app, authorRole: "travelLead", pinned: true, pinnedAt: 650, showUntil: 1 });
    await f.insert({ seasonId: f.ids.oldSeason, pinned: true, pinnedAt: 10_000 });
    await f.coach.mutation(api.announcements.archive, { id: rows[6] });
    const home = await f.student.query(api.announcements.pinnedForHome, {});
    expect(home.map(item => item.id)).toEqual([expired, rows[5], rows[4], rows[3], rows[2]]);
    expect(home[0]).toEqual({ id: expired, title: "Old news", body: "Already past its date", authorName: "Travel Lead", authorRole: "travelLead", pinnedAt: 650, showUntil: 1, urgent: false });
    expect(home[1]).toEqual({ id: rows[5], title: null, body: "Message 6", authorName: "Casey Coach", authorRole: "coach", pinnedAt: 600, showUntil: null, urgent: false });
    expect(JSON.stringify(home)).not.toContain("@");
  });

  it("is readable by active accounts in the season, empty for a Student off the roster or with no active season, and refused to inactive or signed-out visitors", async () => {
    const f = await fixture();
    await f.insert({ pinned: true, pinnedAt: 1 });
    const pinned = (client: Fixture["coach"]) => client.query(api.announcements.pinnedForHome, {});
    for (const client of [f.student, f.parent, f.parentAsParent, f.mentor, f.lead, f.coach]) expect(await pinned(client)).toHaveLength(1);
    // Home shows no messages instead of an error when the Student is not on this season's roster.
    expect(await pinned(f.offRoster)).toEqual([]);
    await f.t.run(async ctx => {
      const row = await ctx.db.query("students").withIndex("by_seasonId_and_userId", q => q.eq("seasonId", f.ids.season).eq("userId", f.ids.student.app)).unique();
      await ctx.db.patch(row!._id, { active: false });
    });
    expect(await pinned(f.student)).toEqual([]);
    await f.t.run(ctx => ctx.db.patch(f.ids.season, { status: "archived" }));
    for (const client of [f.offRoster, f.parent, f.lead, f.coach]) expect(await pinned(client)).toEqual([]);
    await expect(f.t.query(api.announcements.pinnedForHome, {})).rejects.toThrow("not signed in");
    await f.t.run(ctx => ctx.db.patch(f.ids.parent.app, { active: false }));
    await expect(f.parent.query(api.announcements.pinnedForHome, {})).rejects.toThrow("inactive");
  });
});

describe("announcement validation", () => {
  it("rejects empty or long text and a Show until date that has passed, on create and update", async () => {
    const f = await fixture();
    const id = await f.coach.mutation(api.announcements.create, { body: "Original", pin: false });
    const invalid: [{ title?: string; body: string; showUntil?: number }, string][] = [
      [{ body: " \n " }, "Write a message"],
      [{ body: "x".repeat(501) }, "500 characters"],
      [{ title: "t".repeat(81), body: "ok" }, "80 characters"],
      [{ body: "ok", showUntil: Date.now() - 1000 }, "hasn't passed"],
      [{ body: "ok", showUntil: Number.POSITIVE_INFINITY }, "hasn't passed"],
    ];
    for (const [args, message] of invalid) {
      await expect(f.coach.mutation(api.announcements.create, { ...args, pin: false })).rejects.toThrow(message);
      await expect(f.coach.mutation(api.announcements.update, { ...args, id })).rejects.toThrow(message);
    }
    expect(await f.get(id)).toMatchObject({ body: "Original" });
  });

  it("stores trimmed text at the limits, keeps an unchanged past date and refuses removed or earlier-season messages", async () => {
    const f = await fixture();
    const showUntil = Date.now() + DAY;
    const id = await f.coach.mutation(api.announcements.create, { title: `  ${"t".repeat(80)}  `, body: `\n${"b".repeat(500)}  `, showUntil, pin: false });
    expect(await f.get(id)).toMatchObject({ title: "t".repeat(80), body: "b".repeat(500), showUntil });
    await f.coach.mutation(api.announcements.update, { id, title: "   ", body: "Shorter" });
    const cleared = await f.get(id);
    expect(cleared).toMatchObject({ body: "Shorter" });
    expect(cleared).not.toHaveProperty("title");
    expect(cleared).not.toHaveProperty("showUntil");

    const lapsed = await f.insert({ showUntil: 1 });
    await f.coach.mutation(api.announcements.update, { id: lapsed, body: "Fixed a typo", showUntil: 1 });
    expect(await f.get(lapsed)).toMatchObject({ body: "Fixed a typo", showUntil: 1 });
    await expect(f.coach.mutation(api.announcements.update, { id: lapsed, body: "Fixed a typo", showUntil: 2 })).rejects.toThrow("hasn't passed");

    await f.coach.mutation(api.announcements.archive, { id });
    const earlier = await f.insert({ seasonId: f.ids.oldSeason });
    for (const [target, message] of [[id, "was removed"], [earlier, "earlier season"]] as const) {
      await expect(f.coach.mutation(api.announcements.update, { id: target, body: "Again" })).rejects.toThrow(message);
      await expect(f.coach.mutation(api.announcements.pin, { id: target })).rejects.toThrow(message);
      await expect(f.coach.mutation(api.announcements.archive, { id: target })).rejects.toThrow(message);
    }
  });
});

describe("listForStaff", () => {
  it("lists every pin and the newest twenty unpinned messages, leaving out removed ones", async () => {
    const f = await fixture();
    const unpinned = [];
    for (let index = 1; index <= 22; index++) unpinned.push(await f.insert({ body: `Note ${index}`, createdAt: index }));
    const firstPin = await f.insert({ pinned: true, pinnedAt: 10, createdAt: 30 });
    const secondPin = await f.insert({ pinned: true, pinnedAt: 20, createdAt: 31 });
    await f.insert({ archivedAt: 40, createdAt: 40 });
    const list = await f.lead.query(api.announcements.listForStaff, {});
    expect(list.pinned.map(row => row.id)).toEqual([secondPin, firstPin]);
    expect(list.notPinned.map(row => row.id)).toEqual(unpinned.slice(2).reverse());
    expect(list).toMatchObject({ moreNotPinned: true, pinLimit: 5 });
    expect(list.notPinned[0]).toEqual({ id: unpinned[21], audience: "students", title: null, body: "Note 22", authorName: "Casey Coach", authorRole: "coach", pinned: false, pinnedAt: null, showUntil: null, urgent: false, createdAt: 22, updatedAt: 1, assistantKeyName: null, assistantApproval: null });
  });
});

describe("staff and everyone audiences", () => {
  it("routes Staff and Everyone pins to the right homes and writes", async () => {
    const f = await fixture();
    const staff = await f.lead.mutation(api.announcements.create, { body: "Synthetic staff notice", audience: "staff", pin: true });
    const everyone = await f.coach.mutation(api.announcements.create, { body: "Synthetic team notice", audience: "everyone", pin: true });
    await expect(f.lead.mutation(api.announcements.create, { body: "Blocked", audience: "everyone", pin: false })).rejects.toThrow("Only a Coach");
    await expect(f.lead.mutation(api.announcements.create, { body: "Blocked", audience: "staff", pin: false, urgent: true })).rejects.toThrow("Only a Coach");
    const ids = (rows: { id: Id<"teamAnnouncements"> }[]) => rows.map(row => row.id).sort();
    for (const client of [f.coach, f.lead, f.mentor, f.parentAsLead]) expect(ids(await client.query(api.announcements.pinnedForStaffHome, {}))).toEqual([staff, everyone].sort());
    expect(ids(await f.student.query(api.announcements.pinnedForHome, {}))).toEqual([everyone]);
    expect(ids(await f.coach.query(api.announcements.pinnedForParentHome, {}))).toEqual([everyone]);
    for (const client of [f.student, f.parent, f.parentAsParent]) await expect(client.query(api.announcements.pinnedForStaffHome, {})).rejects.toThrow("unavailable");
    expect((await f.coach.query(api.announcements.listForStaff, {})).pinned.map(row => row.audience)).toEqual(["everyone", "staff"]);
  });

  it("stores Urgent only when a Coach sends it and shows it on every Home and the staff list", async () => {
    const f = await fixture();
    const urgent = await f.coach.mutation(api.announcements.create, { body: "Practice canceled", audience: "everyone", pin: true, urgent: true });
    const plain = await f.coach.mutation(api.announcements.create, { body: "Regular notice", audience: "everyone", pin: true, urgent: false });
    await expect(f.lead.mutation(api.announcements.create, { body: "Lead urgent", audience: "students", pin: true, urgent: true })).rejects.toThrow("Only a Coach");
    const leadPlain = await f.lead.mutation(api.announcements.create, { body: "Lead notice", audience: "students", pin: false });
    expect(await f.get(urgent)).toMatchObject({ urgent: true });
    for (const id of [plain, leadPlain]) expect(await f.get(id)).not.toHaveProperty("urgent");
    const flags = (rows: { id: Id<"teamAnnouncements">; urgent: boolean }[]) => Object.fromEntries(rows.filter(row => row.id === urgent || row.id === plain).map(row => [row.id, row.urgent]));
    const expected = { [urgent]: true, [plain]: false };
    expect(flags(await f.student.query(api.announcements.pinnedForHome, {}))).toEqual(expected);
    expect(flags(await f.coach.query(api.announcements.pinnedForParentHome, {}))).toEqual(expected);
    expect(flags(await f.mentor.query(api.announcements.pinnedForStaffHome, {}))).toEqual(expected);
    expect(flags((await f.coach.query(api.announcements.listForStaff, {})).pinned)).toEqual(expected);
  });

  it("lets only a Coach edit, pin, unpin or remove an urgent announcement", async () => {
    const f = await fixture();
    const pinned = await f.insert({ audience: "students", urgent: true, pinned: true, pinnedAt: 1 });
    const unpinned = await f.insert({ audience: "students", urgent: true });
    const refused = "Only a Coach can change an urgent announcement.";
    for (const lead of [f.lead, f.parentAsLead]) {
      await expect(lead.mutation(api.announcements.update, { id: pinned, body: "Edited" })).rejects.toThrow(refused);
      await expect(lead.mutation(api.announcements.unpin, { id: pinned })).rejects.toThrow(refused);
      await expect(lead.mutation(api.announcements.pin, { id: unpinned })).rejects.toThrow(refused);
      await expect(lead.mutation(api.announcements.archive, { id: pinned })).rejects.toThrow(refused);
    }
    expect(await f.get(pinned)).toMatchObject({ body: "Synthetic message", pinned: true });
    expect(await f.get(unpinned)).toMatchObject({ pinned: false });
    await f.coach.mutation(api.announcements.update, { id: pinned, body: "Edited" });
    await f.coach.mutation(api.announcements.pin, { id: unpinned });
    await f.coach.mutation(api.announcements.archive, { id: pinned });
    expect(await f.get(pinned)).toMatchObject({ body: "Edited", pinned: false, archivedAt: expect.any(Number) });
    expect(await f.get(unpinned)).toMatchObject({ pinned: true });
  });

  it("notifies the targeted audience once, never the author", async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture();
      const recipients = async (id: Id<"teamAnnouncements">) => {
        vi.runOnlyPendingTimers(); await f.t.finishInProgressScheduledFunctions();
        return f.t.run(async ctx => (await ctx.db.query("notifications").take(100)).filter(row => row.dedupeKey?.endsWith(`announcement:${id}`)).map(row => row.userId).sort());
      };
      const staff = await f.coach.mutation(api.announcements.create, { title: "Staff meeting", body: "Synthetic staff notice", audience: "staff", pin: false, urgent: true });
      expect(await recipients(staff)).toEqual([f.ids.lead.app, f.ids.mentor.app, f.ids.parentLead.app].sort());
      const rows = await f.t.run(async ctx => (await ctx.db.query("notifications").take(100)).filter(row => row.userId === f.ids.mentor.app));
      expect(rows.map(row => [row.title, row.category, row.urgent, row.url])).toEqual([["Staff meeting", "announcements", true, "/"]]);
      const students = await f.lead.mutation(api.announcements.create, { body: "Synthetic student notice", pin: false });
      expect(await recipients(students)).toEqual([f.ids.student.app]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("history shows which connection wrote an announcement", () => {
  it.each([
    ["approved inside the assistant", "assistant"],
    ["approved by the Coach in Venom Status", "coach"],
    ["not given", undefined],
  ] as const)("staff see the connection's name at the time (approval %s); a Coach's own announcement shows nothing; Students never see it", async (_label, approval) => {
    const f = await fixture();
    const human = await f.coach.mutation(api.announcements.create, { body: "Synthetic human notice", audience: "students", pin: true });
    const viaAssistant = await f.insert({ body: "Synthetic assistant notice", audience: "students", pinned: true, pinnedAt: 5, createdAt: 5, updatedAt: 5 });
    await f.t.run(ctx => ctx.db.insert("audit", { actorId: f.ids.coach.app, entity: "teamAnnouncements", entityId: viaAssistant, action: "createAnnouncement", at: 5, assistantKeyName: "Duet", ...(approval ? { assistantApproval: approval } : {}) }));
    // Later edits and pins by the Coach in the app do not take the connection's name away from who wrote it.
    await f.t.run(ctx => ctx.db.insert("audit", { actorId: f.ids.coach.app, entity: "teamAnnouncements", entityId: viaAssistant, action: "pinAnnouncement", at: 9 }));
    const { pinned } = await f.coach.query(api.announcements.listForStaff, {});
    expect(pinned.find(row => row.id === viaAssistant)).toMatchObject({ authorName: "Casey Coach", assistantKeyName: "Duet", assistantApproval: approval ?? null });
    expect(pinned.find(row => row.id === human)).toMatchObject({ assistantKeyName: null, assistantApproval: null });
    const forStudents = await f.student.query(api.announcements.pinnedForHome, {});
    expect(JSON.stringify(forStudents)).not.toContain("Duet");
  });
});
