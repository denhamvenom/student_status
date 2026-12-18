/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import type { Id } from "./_generated/dataModel";
import { ASSISTANT_MAX_LEVEL, emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes, type StoredAssistantScopes } from "../shared/assistant-keys";
import { tokenHash } from "./lib/invitationIdentity";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: StoredAssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const updateKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; scopes: StoredAssistantScopes }, null>("assistantKeys:updateKey");
const listKeys = makeFunctionReference<"query", { now: number }, { keyId: Id<"assistantKeys">; scopes: AssistantScopes }[]>("assistantKeys:listKeys");

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Contact, health and money text that must never leave through a volunteering look-up (owner decision, December 2, 2026). */
const PRIVATE = ["555-0142", "555-0100", "555-0199", "avery.synthetic@example.invalid", "blake.synthetic@example.invalid", "guardian@example.invalid", "Synthetic peanut allergy", "Synthetic inhaler", "1 Synthetic Street"];

beforeEach(() => { vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/**
 * Synthetic team. Parent Avery (students Sam and Sia) and Parent Blake (student Bea) are current Parents; Parent Earlier is linked only to
 * a student of an earlier season. A "Snacks" list has spots on days 1, 2 and 3 (day 2 is full), one 40 days out, one two days ago and
 * one removed; "Field Build Day" has a whole-event job. Left out of every result: a canceled event's job, a Mentors-only event's job, a
 * removed job and a job from another season.
 */
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const now = Date.now();
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "parent", extra: Record<string, unknown> = {}) => {
      const slug = name.toLowerCase().replace(/ /g, ".");
      const user = await ctx.db.insert("users", { email: `${slug}@example.invalid` });
      const app = await ctx.db.insert("appUsers", { authUserId: user, email: `${slug}@example.invalid`, name, role, active: true, travelLead: false, financialEdit: false, ...extra });
      return { user, app };
    };
    const coach = await account("Synthetic Coach", "coach");
    const avery = await account("Avery Synthetic", "parent", { phone: "555-0142" }), blake = await account("Blake Synthetic", "parent", { phone: "555-0142" }), earlier = await account("Earlier Synthetic", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, endsAt: now + 400 * DAY, permissionVersion: "DRAFT", createdBy: coach.app });
    const oldSeason = await ctx.db.insert("seasons", { name: "Old", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: coach.app, updatedAt: 0 });
    const student = async (name: string, seasonId: Id<"seasons">) => await ctx.db.insert("students", {
      seasonId, legalName: name, preferredName: name.split(" ")[0], email: `${name.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false,
      guardianName: "Synthetic Guardian", guardianPhone: "555-0100", guardianEmail: "guardian@example.invalid", emergencyName: "Synthetic Contact", emergencyPhone: "555-0199",
      allergies: { state: "reported", text: "Synthetic peanut allergy" }, medications: { state: "reported", text: "Synthetic inhaler" },
    });
    const sam = await student("Sam Student", season), sia = await student("Sia Student", season), bea = await student("Bea Student", season), early = await student("Eli Earlier", oldSeason);
    const link = async (parent: { app: Id<"appUsers"> }, studentId: Id<"students">, seasonId: Id<"seasons">) => await ctx.db.insert("familyLinks", { parentUserId: parent.app, studentId, seasonId, active: true, createdBy: coach.app });
    await link(avery, sam, season); await link(avery, sia, season); await link(blake, bea, season); await link(earlier, early, oldSeason);

    const event = async (name: string, startsInDays: number, over: Record<string, unknown> = {}, seasonId = season) => await ctx.db.insert("events", {
      seasonId, name, type: "Team", startsAt: now + startsInDays * DAY, endsAt: now + startsInDays * DAY + 8 * HOUR, destination: "Synthetic Build Site", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open",
      allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over,
    });
    const job = async (title: string, over: Record<string, unknown> = {}, seasonId = season) => await ctx.db.insert("volunteerJobs", { seasonId, kind: "list", title, capacity: 2, createdBy: coach.app, createdAt: now, ...over });
    const slot = async (jobId: Id<"volunteerJobs">, over: Record<string, unknown>, seasonId = season) => await ctx.db.insert("volunteerSlots", { jobId, seasonId, kind: "day", allDay: false, capacity: 2, filled: 0, ...over });
    const timed = (days: number) => ({ startsAt: now + days * DAY, endsAt: now + days * DAY + 2 * HOUR });
    const sign = async (slotId: Id<"volunteerSlots">, jobId: Id<"volunteerJobs">, who: { app: Id<"appUsers"> }, at: number) => await ctx.db.insert("volunteerSignups", { slotId, jobId, userId: who.app, createdAt: at });

    const snacks = await job("Snacks for build night", { place: "Synthetic Shop" });
    const day1 = await slot(snacks, { ...timed(1), filled: 1 }), day2 = await slot(snacks, { ...timed(2), filled: 2 }), day3 = await slot(snacks, timed(3));
    const far = await slot(snacks, { ...timed(40), capacity: 1 });
    const past = await slot(snacks, { ...timed(-2), capacity: 1, filled: 1 });
    await slot(snacks, { ...timed(4), removedAt: now - HOUR, removedBy: coach.app });
    await sign(day1, snacks, avery, 1); await sign(day2, snacks, avery, 2); await sign(day2, snacks, blake, 3); await sign(past, snacks, blake, 4);

    const build = await event("Field Build Day", 5);
    const buildJob = await job("Bring tools", { kind: "eventJob", eventId: build, capacity: 3 });
    const buildSlot = await slot(buildJob, { kind: "event", eventId: build, allDay: false, capacity: 3, filled: 1 });
    await sign(buildSlot, buildJob, blake, 5);

    const canceled = await event("Canceled Day", 6, { cancelled: true });
    const canceledJob = await job("Canceled helpers", { kind: "eventJob", eventId: canceled });
    await slot(canceledJob, { kind: "event", eventId: canceled });
    const mentors = await event("Mentors Dinner", 7, { audienceKind: "mentorsOnly" });
    const mentorsJob = await job("Mentor helpers", { kind: "eventJob", eventId: mentors });
    await slot(mentorsJob, { kind: "event", eventId: mentors });
    const removedJob = await job("Removed snacks", { removedAt: now - HOUR, removedBy: coach.app });
    await slot(removedJob, timed(2));
    const earlierJob = await job("Earlier season snacks", {}, oldSeason);
    const earlierSlot = await slot(earlierJob, timed(2), oldSeason);
    await sign(earlierSlot, earlierJob, earlier, 6);
    return { coach, avery, blake, earlier, season, snacks, buildJob, earlierJob, removedJob, day1, day2, day3, far, past, buildSlot };
  });
  const as = (key: "coach") => t.withIdentity({ subject: `${ids[key].user}|session` });
  const newKey = async (scopes: Partial<AssistantScopes>) => (await as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode: "all", expiry: "30d" })).token;
  const call = async (token: string, method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await t.fetch(`/assistant/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as RunBody };
  };
  const run = (token: string, operation: string, args: Record<string, unknown> = {}) => call(token, "POST", "/run", { operation, args });
  return { t, now, ids, as, newKey, call, run };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type RunBody = { error?: { code: string; message: string }; scopes?: Record<string, string>; operations?: { name: string; access: string }[]; result?: unknown };
/** A spot as a look-up returns it (only the fields these tests read). */
type SpotRow = { slotId: string; jobTitle: string; eventName: string | null; filled: number; capacity: number; spotsLeft: number; started?: boolean; startsAtLocal: string; volunteers: { parentName: string; students: string[] }[]; [field: string]: unknown };
/** A current Parent with one student, optionally signed up for a slot. `name` is what is stored (an email address, for a Parent who signed in by email code). */
async function addParent(f: Fixture, parent: { name: string; email: string; student: string; slotId?: Id<"volunteerSlots">; jobId?: Id<"volunteerJobs"> }) {
  return await f.t.run(async ctx => {
    const user = await ctx.db.insert("users", { email: parent.email });
    const app = await ctx.db.insert("appUsers", { authUserId: user, email: parent.email, name: parent.name, role: "parent", active: true, travelLead: false, financialEdit: false });
    const student = await ctx.db.insert("students", { seasonId: f.ids.season, legalName: parent.student, preferredName: parent.student.split(" ")[0], email: `${parent.student.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("familyLinks", { parentUserId: app, studentId: student, seasonId: f.ids.season, active: true, createdBy: f.ids.coach.app });
    if (parent.slotId && parent.jobId) {
      await ctx.db.insert("volunteerSignups", { slotId: parent.slotId, jobId: parent.jobId, userId: app, createdAt: 9 });
      const slot = (await ctx.db.get(parent.slotId))!;
      await ctx.db.patch(parent.slotId, { filled: slot.filled + 1 });
    }
    return app;
  });
}

const noPrivateText = (value: unknown) => { const text = JSON.stringify(value); for (const secret of PRIVATE) expect(text).not.toContain(secret); };

const OPERATIONS: [string, Record<string, unknown>][] = [
  ["volunteering.openSpots", {}],
  ["volunteering.signups", { search: "snacks" }],
  ["volunteering.family", { search: "Avery" }],
];

describe("assistant volunteering look-ups: access", () => {
  it.each(OPERATIONS)("%s is refused for a key without the Volunteering area", async (operation, args) => {
    const f = await fixture();
    for (const scopes of [{}, { roster: "write" as const, events: "write" as const, announcements: "write" as const }]) {
      const { status, body } = await f.run(await f.newKey(scopes), operation, args);
      expect(status).toBe(403);
      expect(body.error).toMatchObject({ code: "forbidden", message: expect.stringContaining("Volunteering") });
    }
  });

  it("treats a key stored before the area existed as having no access, and every other area still works", async () => {
    const f = await fixture();
    const token = `vsk_${"ab".repeat(32)}`;
    // A key row exactly as older keys were stored: no `volunteering` field in its scopes.
    const legacy: Omit<AssistantScopes, "volunteering"> = { ...emptyAssistantScopes(), roster: "read" };
    delete (legacy as Partial<AssistantScopes>).volunteering;
    const hash = await tokenHash(token);
    const keyId = await f.t.run(ctx => ctx.db.insert("assistantKeys", { coachId: f.ids.coach.app, name: "Old key", tokenHash: hash, prefix: token.slice(0, 12), scopes: legacy, confirmationMode: "all", createdAt: 1, expiresAt: Date.now() + 30 * DAY }));
    expect(Object.keys((await f.t.run(ctx => ctx.db.get(keyId)))!.scopes)).not.toContain("volunteering");

    const whoami = await f.call(token, "GET", "/whoami");
    expect(whoami.status).toBe(200);
    expect(whoami.body.scopes).toMatchObject({ roster: "read", volunteering: "none" });
    const operations = (await f.call(token, "GET", "/operations")).body.operations as { name: string }[];
    expect(operations.map(op => op.name)).toContain("roster.list");
    expect(operations.filter(op => op.name.startsWith("volunteering."))).toEqual([]);
    for (const [operation, args] of OPERATIONS) expect((await f.run(token, operation, args)).status).toBe(403);
    expect((await f.run(token, "roster.list")).status).toBe(200);
    // The Coach's key list shows the missing value as "none".
    const keys = await f.as("coach").query(listKeys, { now: Date.now() });
    expect(keys.find(key => key.keyId === keyId)?.scopes.volunteering).toBe("none");
  });

  it("new keys default to none, only a Coach's choice turns it on, and it can never be higher than see", async () => {
    const f = await fixture();
    const { scopes: _omit, ...rest } = { name: "Laptop", scopes: emptyAssistantScopes(), confirmationMode: "all" as const, expiry: "30d" as const };
    const without: StoredAssistantScopes = { ...emptyAssistantScopes() };
    delete (without as Partial<AssistantScopes>).volunteering;
    const made = await f.as("coach").mutation(createKey, { ...rest, scopes: without });
    expect((await f.t.run(ctx => ctx.db.get(made.keyId)))!.scopes.volunteering).toBe("none");
    expect((await f.run(made.token, "volunteering.openSpots")).status).toBe(403);

    await f.as("coach").mutation(updateKey, { keyId: made.keyId, scopes: { ...emptyAssistantScopes(), volunteering: "read" } });
    expect((await f.run(made.token, "volunteering.openSpots")).status).toBe(200);
    await expect(f.as("coach").mutation(updateKey, { keyId: made.keyId, scopes: { ...emptyAssistantScopes(), volunteering: "write" } })).rejects.toThrow(/Volunteering can be seen at most/);
    expect(ASSISTANT_MAX_LEVEL.volunteering).toBe("read");
    const listed = (await f.call(made.token, "GET", "/operations")).body.operations as { name: string; access: string }[];
    expect(listed.filter(op => op.name.startsWith("volunteering.")).map(op => [op.name, op.access])).toEqual([["volunteering.openSpots", "read"], ["volunteering.signups", "read"], ["volunteering.family", "read"]]);
  });
});

describe("assistant volunteering look-ups: open spots", () => {
  const open = async (f: Fixture, args: Record<string, unknown> = {}) => {
    const { status, body } = await f.run(await f.newKey({ volunteering: "read" }), "volunteering.openSpots", args);
    expect(status).toBe(200);
    return body.result as { items: SpotRow[]; nextCursor: string | null; note?: string; rangeStart: number; rangeEnd: number };
  };

  it("lists the next 14 days soonest first, without full, removed, canceled, Mentors-only, other-season or later spots", async () => {
    const f = await fixture();
    const result = await open(f);
    expect(result.items.map(item => [item.jobTitle, item.filled, item.capacity, item.spotsLeft])).toEqual([["Snacks for build night", 1, 2, 1], ["Snacks for build night", 0, 2, 2], ["Bring tools", 1, 3, 2]]);
    expect(result.items.map(item => item.slotId)).toEqual([f.ids.day1, f.ids.day3, f.ids.buildSlot]);
    expect(result.nextCursor).toBeNull();
    expect(result.items[0]).toMatchObject({ jobKind: "list", place: "Synthetic Shop", eventId: null, eventName: null, slotKind: "day", startsAt: f.now + DAY, allDay: false });
    expect(result.items[0].startsAtLocal).toMatch(/CST|CDT/);
    // A whole-event job follows its event and shows the event's place.
    expect(result.items[2]).toMatchObject({ jobKind: "eventJob", eventName: "Field Build Day", place: "Synthetic Build Site", slotKind: "event", startsAt: f.now + 5 * DAY });
    // Open spots carry no volunteers at all, and nothing private.
    expect(result.items.every(item => !("volunteers" in item))).toBe(true);
    noPrivateText(result);
  });

  it("pages with a cursor without skipping or repeating a spot", async () => {
    const f = await fixture();
    const token = await f.newKey({ volunteering: "read" });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const { body } = await f.run(token, "volunteering.openSpots", { limit: 1, ...(cursor ? { cursor } : {}) });
      const result = body.result as { items: { slotId: string }[]; nextCursor: string | null };
      expect(result.items.length).toBeLessThanOrEqual(1);
      seen.push(...result.items.map(item => item.slotId));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([f.ids.day1, f.ids.day3, f.ids.buildSlot]);
    expect((await f.run(token, "volunteering.openSpots", { cursor: "bogus" })).status).toBe(400);
  });

  it("follows from and to, never lists a spot that has started, and refuses a bad range", async () => {
    const f = await fixture();
    expect((await open(f, { to: f.now + 60 * DAY })).items.map(item => item.slotId)).toEqual([f.ids.day1, f.ids.day3, f.ids.buildSlot, f.ids.far]);
    expect((await open(f, { from: f.now + 2.5 * DAY, to: f.now + 4 * DAY })).items.map(item => item.slotId)).toEqual([f.ids.day3]);
    // The spot two days ago is full and over; asking for it still lists nothing, and the range starts no earlier than now.
    const earlier = await open(f, { from: f.now - 3 * DAY, to: f.now + 1.5 * DAY });
    expect(earlier.items.map(item => item.slotId)).toEqual([f.ids.day1]);
    expect(earlier.rangeStart).toBeGreaterThanOrEqual(f.now);
    const over = await open(f, { from: f.now - 10 * DAY, to: f.now - 5 * DAY });
    expect(over).toMatchObject({ items: [], nextCursor: null, note: expect.stringContaining("already over") });
    const token = await f.newKey({ volunteering: "read" });
    for (const args of [{ from: f.now + DAY, to: f.now }, { from: f.now, to: f.now + 93 * DAY }]) expect((await f.run(token, "volunteering.openSpots", args)).status).toBe(400);
  });
});

describe("assistant volunteering look-ups: who signed up", () => {
  const signups = async (f: Fixture, args: Record<string, unknown>) => {
    const { status, body } = await f.run(await f.newKey({ volunteering: "read" }), "volunteering.signups", args);
    expect(status).toBe(200);
    return body.result as { items: SpotRow[]; nextCursor: string | null; note?: string };
  };

  it("shows each spot with its volunteers as Parent name and their students' names, found by id or by search", async () => {
    const f = await fixture();
    for (const args of [{ jobId: f.ids.snacks }, { search: "SNACKS for" }]) {
      const result = await signups(f, args);
      expect(result.items.map(item => [item.slotId, item.filled, item.capacity])).toEqual([[f.ids.day1, 1, 2], [f.ids.day2, 2, 2], [f.ids.day3, 0, 2]]);
      expect(result.items[0].volunteers).toEqual([{ parentName: "Avery Synthetic", students: ["Sam Student", "Sia Student"] }]);
      expect(result.items[1].volunteers).toEqual([{ parentName: "Avery Synthetic", students: ["Sam Student", "Sia Student"] }, { parentName: "Blake Synthetic", students: ["Bea Student"] }]);
      expect(result.items[2].volunteers).toEqual([]);
      expect(result.items[1].startsAtLocal).toBeTruthy();
      noPrivateText(result);
    }
    // A search can also match an event's name.
    const byEvent = await signups(f, { search: "field build" });
    expect(byEvent.items.map(item => [item.jobTitle, item.eventName, item.volunteers.map((volunteer: { parentName: string }) => volunteer.parentName)])).toEqual([["Bring tools", "Field Build Day", ["Blake Synthetic"]]]);
  });

  it("covers the dates asked for, including past spots, and pages", async () => {
    const f = await fixture();
    expect((await signups(f, { jobId: f.ids.snacks, from: f.now - 3 * DAY, to: f.now - DAY })).items.map(item => [item.slotId, item.volunteers.length])).toEqual([[f.ids.past, 1]]);
    expect((await signups(f, { jobId: f.ids.snacks, to: f.now + 60 * DAY })).items.map(item => item.slotId)).toEqual([f.ids.day1, f.ids.day2, f.ids.day3, f.ids.far]);
    const first = await signups(f, { jobId: f.ids.snacks, limit: 2 });
    expect(first.items.map(item => item.slotId)).toEqual([f.ids.day1, f.ids.day2]);
    const second = await signups(f, { jobId: f.ids.snacks, limit: 2, cursor: first.nextCursor });
    expect(second.items.map(item => item.slotId)).toEqual([f.ids.day3]);
    expect(second.nextCursor).toBeNull();
  });

  it("leaves out removed jobs, other seasons and canceled or Mentors-only events, and asks which job when none is named", async () => {
    const f = await fixture();
    // Removed and earlier-season jobs are not found at all; a canceled or Mentors-only event's job is found but has no spots to show.
    for (const search of ["removed", "earlier season"]) expect(await signups(f, { search, to: f.now + 60 * DAY })).toMatchObject({ items: [], note: expect.stringContaining("No volunteer job") });
    for (const search of ["canceled", "mentor"]) expect(await signups(f, { search, to: f.now + 60 * DAY })).toMatchObject({ items: [], note: expect.stringContaining("No spots for this job") });
    const token = await f.newKey({ volunteering: "read" });
    expect((await f.run(token, "volunteering.signups", { jobId: f.ids.earlierJob })).status).toBe(404);
    expect((await f.run(token, "volunteering.signups", { jobId: f.ids.removedJob })).status).toBe(404);
    expect((await f.run(token, "volunteering.signups", {})).status).toBe(400);
    expect((await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, search: "snacks" })).status).toBe(400);
  });
});

describe("assistant volunteering look-ups: one family", () => {
  const family = async (f: Fixture, search: string, extra: Record<string, unknown> = {}) => {
    const { status, body } = await f.run(await f.newKey({ volunteering: "read" }), "volunteering.family", { search, ...extra });
    expect(status).toBe(200);
    return body.result as { items: { parentName: string; students: string[]; spots: SpotRow[]; moreSpots?: boolean }[]; nextCursor: string | null; note?: string };
  };

  it("finds a family by the Parent's or a student's name and lists this season's spots, upcoming first then past", async () => {
    const f = await fixture();
    for (const search of ["avery", "sia stud", "SAM"]) {
      const result = await family(f, search);
      expect(result.items.map(item => item.parentName)).toEqual(["Avery Synthetic"]);
      expect(result.items[0].students).toEqual(["Sam Student", "Sia Student"]);
      expect(result.items[0].spots.map(spot => [spot.slotId, spot.jobTitle, spot.started])).toEqual([[f.ids.day1, "Snacks for build night", false], [f.ids.day2, "Snacks for build night", false]]);
      expect(result.items[0].spots[0]).toMatchObject({ filled: 1, capacity: 2, place: "Synthetic Shop" });
      noPrivateText(result);
    }
    const blake = (await family(f, "Bea")).items[0];
    expect(blake.parentName).toBe("Blake Synthetic");
    expect(blake.spots.map(spot => [spot.slotId, spot.started])).toEqual([[f.ids.day2, false], [f.ids.buildSlot, false], [f.ids.past, true]]);
  });

  it("leaves out a Parent who is only linked to an earlier season's student, and says when nobody matches", async () => {
    const f = await fixture();
    expect(await family(f, "Earlier")).toMatchObject({ items: [], note: expect.stringContaining("No family") });
    expect(await family(f, "nobody")).toMatchObject({ items: [] });
    // "Synthetic" is in every name, so both current families come back, one page of one at a time.
    const first = await family(f, "synthetic", { limit: 1 });
    expect(first.items.map(item => item.parentName)).toEqual(["Avery Synthetic"]);
    const second = await family(f, "synthetic", { limit: 1, cursor: first.nextCursor });
    expect(second.items.map(item => item.parentName)).toEqual(["Blake Synthetic"]);
    expect(second.nextCursor).toBeNull();
  });

  it("does not list a spot that was removed or whose job was removed", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.day1, { removedAt: Date.now(), filled: 0 });
      await ctx.db.patch(f.ids.snacks, { removedAt: Date.now() });
    });
    // A family with no live spot left is not listed at all.
    expect((await family(f, "avery")).items).toEqual([]);
    expect((await family(f, "bea")).items[0].spots.map(spot => spot.slotId)).toEqual([f.ids.buildSlot]);
  });
});

describe("assistant volunteering look-ups: a Parent whose stored name is their email", () => {
  const EMAIL = "casey.parent@example.invalid";

  it("shows \"Parent\" for the name, never the email, and a search cannot find an email-shaped name", async () => {
    const f = await fixture();
    await addParent(f, { name: EMAIL, email: EMAIL, student: "Cal Student", slotId: f.ids.day3, jobId: f.ids.snacks });
    const token = await f.newKey({ volunteering: "read" });
    const signups = (await f.run(token, "volunteering.signups", { jobId: f.ids.snacks })).body.result as { items: SpotRow[] };
    expect(signups.items.find(item => item.slotId === f.ids.day3)!.volunteers).toEqual([{ parentName: "Parent", students: ["Cal Student"] }]);
    expect(JSON.stringify(signups)).not.toContain("casey.parent");
    for (const search of ["@", "gmail", "example", "casey", "parent@", "invalid"]) {
      const { status, body } = await f.run(token, "volunteering.family", { search });
      expect(status).toBe(200);
      expect((body.result as { items: unknown[] }).items, search).toEqual([]);
    }
    // Their student's name still finds the family, shown as "Parent".
    const byStudent = (await f.run(token, "volunteering.family", { search: "Cal" })).body.result as { items: { parentName: string; students: string[]; spots: SpotRow[] }[] };
    expect(byStudent.items.map(item => [item.parentName, item.students, item.spots.map(spot => spot.slotId)])).toEqual([["Parent", ["Cal Student"], [f.ids.day3]]]);
    expect(JSON.stringify(byStudent)).not.toContain("casey.parent");
  });

  it("shows \"Parent\" for an empty name too, and keeps a real name as it is", async () => {
    const f = await fixture();
    await addParent(f, { name: "  ", email: "blank@example.invalid", student: "Bo Student", slotId: f.ids.day3, jobId: f.ids.snacks });
    const token = await f.newKey({ volunteering: "read" });
    const day3 = ((await f.run(token, "volunteering.signups", { jobId: f.ids.snacks })).body.result as { items: SpotRow[] }).items.find(item => item.slotId === f.ids.day3)!;
    expect(day3.volunteers).toEqual([{ parentName: "Parent", students: ["Bo Student"] }]);
    const day2 = ((await f.run(token, "volunteering.signups", { jobId: f.ids.snacks })).body.result as { items: SpotRow[] }).items.find(item => item.slotId === f.ids.day2)!;
    expect(day2.volunteers.map(volunteer => volunteer.parentName)).toEqual(["Avery Synthetic", "Blake Synthetic"]);
  });
});

describe("assistant volunteering look-ups: families that never signed up", () => {
  it("lists only families with a volunteer spot this season, even for a search that matches everyone", async () => {
    const f = await fixture();
    await addParent(f, { name: "Dana Synthetic", email: "dana@example.invalid", student: "Dina Student" });
    const token = await f.newKey({ volunteering: "read" });
    const names = async (search: string) => ((await f.run(token, "volunteering.family", { search })).body.result as { items: { parentName: string }[] }).items.map(item => item.parentName);
    expect(await names("synthetic")).toEqual(["Avery Synthetic", "Blake Synthetic"]);
    expect(await names("dana")).toEqual([]);
    expect(await names("dina")).toEqual([]);
    expect(await names("a")).toEqual(["Avery Synthetic", "Blake Synthetic"]);
    expect(await names("student")).toEqual(["Avery Synthetic", "Blake Synthetic"]);
    expect((await f.run(token, "volunteering.family", { search: "dana" })).body.result).toMatchObject({ note: expect.stringContaining("signed up") });
  });
});

describe("assistant volunteering look-ups: a long range and paging", () => {
  it("stops where the list is complete when the timed read is cut, instead of skipping earlier spots", async () => {
    const f = await fixture();
    // 401 open timed spots before everything else: the read of 400 is cut, so whole-event and later spots are not shown.
    await f.t.run(async ctx => {
      const job = await ctx.db.insert("volunteerJobs", { seasonId: f.ids.season, kind: "list", title: "Bulk helpers", capacity: 2, createdBy: f.ids.coach.app, createdAt: 1 });
      for (let i = 0; i < 401; i++) await ctx.db.insert("volunteerSlots", { jobId: job, seasonId: f.ids.season, kind: "time", allDay: false, capacity: 2, filled: 0, startsAt: f.now + 6 * HOUR + i * 60_000, endsAt: f.now + 6 * HOUR + i * 60_000 + 30_000 });
    });
    const token = await f.newKey({ volunteering: "read" });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 12; page++) {
      const { body } = await f.run(token, "volunteering.openSpots", { limit: 50, ...(cursor ? { cursor } : {}) });
      const result = body.result as { items: SpotRow[]; nextCursor: string | null; note?: string };
      expect(result.note).toContain("more spots");
      seen.push(...result.items.map(item => item.slotId));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(400);
    expect(new Set(seen).size).toBe(400);
    for (const later of [f.ids.day1, f.ids.day3, f.ids.buildSlot]) expect(seen).not.toContain(later);
  });

  it("keeps one range and one clock across pages while time moves on", async () => {
    const f = await fixture();
    const token = await f.newKey({ volunteering: "read" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(f.now);
    const first = (await f.run(token, "volunteering.openSpots", { limit: 1 })).body.result as { items: SpotRow[]; nextCursor: string };
    expect(first.items.map(item => item.slotId)).toEqual([f.ids.day1]);
    // A day and a fifth later the first spot has started; the next page still continues from where the first one stopped.
    vi.setSystemTime(f.now + 1.2 * DAY);
    const second = (await f.run(token, "volunteering.openSpots", { limit: 1, cursor: first.nextCursor })).body.result as { items: SpotRow[]; nextCursor: string; rangeStart: number };
    expect(second.items.map(item => item.slotId)).toEqual([f.ids.day3]);
    expect(second.rangeStart).toBe(f.now);
    const third = (await f.run(token, "volunteering.openSpots", { limit: 1, cursor: second.nextCursor })).body.result as { items: SpotRow[]; nextCursor: string | null };
    expect(third.items.map(item => item.slotId)).toEqual([f.ids.buildSlot]);
    expect(third.nextCursor).toBeNull();
  });

  it("does the same for who signed up, whose dates default to the next 14 days", async () => {
    const f = await fixture();
    const token = await f.newKey({ volunteering: "read" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(f.now);
    const one = (await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, limit: 1 })).body.result as { items: SpotRow[]; nextCursor: string };
    vi.setSystemTime(f.now + 1.2 * DAY);
    const two = (await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, limit: 1, cursor: one.nextCursor })).body.result as { items: SpotRow[]; nextCursor: string };
    const three = (await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, limit: 1, cursor: two.nextCursor })).body.result as { items: SpotRow[]; nextCursor: string | null };
    expect([one, two, three].map(page => page.items.map(item => item.slotId))).toEqual([[f.ids.day1], [f.ids.day2], [f.ids.day3]]);
    expect(three.nextCursor).toBeNull();
  });

  it("refuses a made-up cursor, and still follows a real one", async () => {
    const f = await fixture();
    const token = await f.newKey({ volunteering: "read" });
    const real = (await f.run(token, "volunteering.openSpots", { limit: 1 })).body.result as { nextCursor: string };
    expect((await f.run(token, "volunteering.openSpots", { limit: 1, cursor: real.nextCursor })).status).toBe(200);
    const forged = (asOf: number, from: number, to: number, after: number) => `s:${asOf}:${from}:${to}:${after}:${f.ids.day1}`;
    const now = f.now;
    const cases: [string, string][] = [
      ["a 200-day range", forged(now, now, now + 200 * DAY, now + DAY)],
      ["an old clock that lets started spots in", forged(now - 3 * DAY, now - 3 * DAY, now + 10 * DAY, now - 2 * DAY)],
      ["a range that starts before its own clock", forged(now, now - 5 * DAY, now + 10 * DAY, now + DAY)],
      ["a clock in the future", forged(now + 5 * DAY, now + 5 * DAY, now + 10 * DAY, now + 6 * DAY)],
      ["a range that ends before it starts", forged(now, now + 5 * DAY, now + DAY, now + 2 * DAY)],
      ["a position outside its range", forged(now, now, now + 10 * DAY, now + 50 * DAY)],
    ];
    for (const [label, cursor] of cases) expect((await f.run(token, "volunteering.openSpots", { cursor })).status, label).toBe(400);
    // Who signed up has no "not before now" rule, but the same range, clock and position rules.
    for (const [label, cursor] of [cases[0], cases[1], cases[3], cases[4], cases[5]]) expect((await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, cursor })).status, label).toBe(400);
    const real2 = (await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, limit: 1 })).body.result as { nextCursor: string };
    expect((await f.run(token, "volunteering.signups", { jobId: f.ids.snacks, limit: 1, cursor: real2.nextCursor })).status).toBe(200);
  });
});
