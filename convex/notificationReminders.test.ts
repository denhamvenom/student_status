/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const hourly = makeFunctionReference<"mutation", Record<string, never>, null>("notificationReminders:hourly");

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (key: string, role: Doc<"appUsers">["role"]) => {
      const authUserId = await ctx.db.insert("users", { email: `${key}@example.invalid` });
      return ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: key, role, active: true, travelLead: false, financialEdit: false });
    };
    const coach = await account("coach", "coach");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: 0, permissionVersion: "v1", createdBy: coach });
    const student = async (key: string, active = true) => {
      const userId = await account(key, "student");
      const parent = await account(`${key}-parent`, "parent");
      const id = await ctx.db.insert("students", { seasonId: season, userId, legalName: `Synthetic ${key}`, preferredName: key, email: `${key}@example.invalid`, subteam: "Build", active, travelTeam: true, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" }, profileCompletedAt: 1 });
      await ctx.db.insert("familyLinks", { parentUserId: parent, studentId: id, seasonId: season, active: true, createdBy: coach });
      return { id, userId, parent };
    };
    return { coach, season, a: await student("a"), b: await student("b"), c: await student("c"), inactive: await student("gone", false) };
  });
  const event = (fields: Partial<Doc<"events">>) => t.run(ctx => ctx.db.insert("events", { seasonId: ids.season, name: "Synthetic Event", type: "Competition", startsAt: 0, endsAt: 0, destination: "Synthetic Arena", travel: "Charter Bus", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...fields }));
  const join = (eventId: Id<"events">, studentId: Id<"students">, status: Doc<"participants">["status"] = "confirmed") => t.run(ctx => ctx.db.insert("participants", { eventId, studentId, status, createdAt: 0, updatedAt: 0 }));
  const runAt = async (iso: string) => {
    vi.setSystemTime(Date.parse(iso));
    await t.mutation(hourly, {});
    for (let i = 0; i < 6; i++) { vi.runOnlyPendingTimers(); await t.finishInProgressScheduledFunctions(); }
  };
  const titles = (userId: Id<"appUsers">) => t.run(async ctx => (await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", userId)).take(50)).map(row => row.title));
  return { t, ids, event, join, runAt, titles };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("R1 event tomorrow", () => {
  it("reaches confirmed students and their parents at 6 PM the day before, once", async () => {
    const f = await fixture();
    // Thu 2026-01-15 8:00 AM CST tomorrow; the other event is the day after.
    const tomorrow = await f.event({ name: "Tomorrow Meeting", startsAt: Date.parse("2026-01-15T14:00:00Z"), endsAt: Date.parse("2026-01-15T18:00:00Z") });
    const later = await f.event({ name: "Later Meeting", startsAt: Date.parse("2026-01-16T14:00:00Z"), endsAt: Date.parse("2026-01-16T18:00:00Z") });
    const cancelled = await f.event({ name: "Cancelled Meeting", cancelled: true, startsAt: Date.parse("2026-01-15T15:00:00Z"), endsAt: Date.parse("2026-01-15T18:00:00Z") });
    await f.join(tomorrow, f.ids.a.id); await f.join(tomorrow, f.ids.b.id, "pending"); await f.join(later, f.ids.a.id); await f.join(cancelled, f.ids.c.id);
    await f.runAt("2026-01-14T23:00:00Z"); // 5 PM: not R1's hour
    expect(await f.titles(f.ids.a.userId)).toEqual([]);
    await f.runAt("2026-01-15T00:00:00Z"); // 6 PM CST
    await f.runAt("2026-01-15T00:00:00Z");
    expect(await f.titles(f.ids.a.userId)).toEqual(["Tomorrow: Tomorrow Meeting"]);
    expect(await f.titles(f.ids.a.parent)).toEqual(["Tomorrow: Tomorrow Meeting"]);
    const body = await f.t.run(async ctx => (await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", f.ids.a.userId)).first())?.body);
    expect(body).toBe("Starts at 8:00 AM at Synthetic Arena.");
    for (const userId of [f.ids.b.userId, f.ids.b.parent, f.ids.c.userId]) expect(await f.titles(userId)).toEqual([]);
  });
});

describe("R3 signup closes soon", () => {
  it("reaches eligible active students with no participant row, 24–48h before close", async () => {
    const f = await fixture();
    const now = Date.parse("2026-01-14T20:00:00Z");
    const open = await f.event({ name: "Open Event", signupClosesAt: now + 36 * HOUR, startsAt: now + 5 * DAY, endsAt: now + 6 * DAY });
    await f.event({ name: "Far Event", signupClosesAt: now + 3 * DAY, startsAt: now + 5 * DAY, endsAt: now + 6 * DAY });
    await f.event({ name: "Assigned Event", signupMode: "assigned", signupClosesAt: now + 36 * HOUR, startsAt: now + 5 * DAY, endsAt: now + 6 * DAY });
    await f.join(open, f.ids.a.id); await f.join(open, f.ids.b.id, "withdrawn");
    await f.runAt("2026-01-14T20:00:00Z");
    expect(await f.titles(f.ids.c.userId)).toEqual(["Sign-up closes soon: Open Event"]);
    for (const userId of [f.ids.a.userId, f.ids.b.userId, f.ids.inactive.userId, f.ids.c.parent]) expect(await f.titles(userId)).toEqual([]);
  });
});

describe("R6 unpaid balance", () => {
  const off = "2026-01-12T23:00:00Z"; // Monday 5 PM CST, off-parity week
  const parity = "2026-01-19T23:00:00Z";

  it.each([
    ["parity Monday reaches every family with an unpaid charge", parity, {}, true],
    ["off-parity Monday skips families with nothing due soon", off, {}, false],
    ["off-parity Monday still sends when the charge is due within 7 days", off, { dueAt: Date.parse(off) + 3 * DAY }, true],
    ["off-parity Monday sends when the fee definition's due date is near", off, { definitionDueAt: Date.parse(off) + 2 * DAY }, true],
    ["a paid charge never triggers", parity, { paid: true }, false],
  ])("%s", async (_label, when, opts: { dueAt?: number; definitionDueAt?: number; paid?: boolean }, expected) => {
    const f = await fixture();
    await f.t.run(async ctx => {
      const feeDefinitionId = opts.definitionDueAt === undefined ? undefined : await ctx.db.insert("feeDefinitions", { seasonId: f.ids.season, kind: "custom", label: "Synthetic fee", defaultAmountCents: 1000, priority: 1, revision: 0, state: "active", createdBy: f.ids.coach, createdAt: 0, updatedAt: 0, dueAt: opts.definitionDueAt });
      await ctx.db.insert("charges", { studentId: f.ids.a.id, label: "Synthetic fee", amountCents: 1000, appliedCents: opts.paid ? 1000 : 0, priority: 1, createdBy: f.ids.coach, createdAt: 0, dueAt: opts.dueAt, feeDefinitionId });
    });
    await f.runAt(when);
    expect(await f.titles(f.ids.a.parent)).toEqual(expected ? ["Balance reminder"] : []);
    expect(await f.titles(f.ids.b.parent)).toEqual([]);
  });

  it("counts an unpaid charge that sits behind more than one page of paid charges", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let i = 0; i < 120; i++) await ctx.db.insert("charges", { studentId: f.ids.a.id, label: "Synthetic paid fee", amountCents: 1000, appliedCents: 1000, priority: 1, createdBy: f.ids.coach, createdAt: 0 });
      await ctx.db.insert("charges", { studentId: f.ids.a.id, label: "Synthetic unpaid fee", amountCents: 1000, appliedCents: 0, priority: 2, createdBy: f.ids.coach, createdAt: 0 });
    });
    await f.runAt(parity);
    expect(await f.titles(f.ids.a.parent)).toEqual(["Balance reminder"]);
  });
});

describe("Mentor reminders", () => {
  async function withMentors(f: Awaited<ReturnType<typeof fixture>>, eventId: Id<"events">) {
    return await f.t.run(async ctx => {
      const mentor = async (key: string) => {
        const authUserId = await ctx.db.insert("users", { email: `${key}@example.invalid` });
        return ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: key, role: "mentor", active: true, travelLead: false, financialEdit: false, subteams: ["Build"] });
      };
      const ids = { creator: await mentor("creator"), invited: await mentor("invited"), accepted: await mentor("accepted"), self: await mentor("self"), declined: await mentor("declined"), outsider: await mentor("outsider") };
      await ctx.db.patch(eventId, { createdBy: ids.creator });
      for (const [who, status, source] of [[ids.invited, "invited", "individual"], [ids.accepted, "accepted", "subteam"], [ids.self, "accepted", "self"], [ids.declined, "declined", "individual"]] as const) {
        await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: who, source, status, invitedBy: ids.creator, createdAt: 0 });
      }
      return ids;
    });
  }

  it("M2: Mentors going to tomorrow's meeting (accepted, self sign-up) get the 6 PM reminder once; others don't, including the creator of a non-Mentor-meeting event", async () => {
    const f = await fixture();
    const meeting = await f.event({ name: "Build Night", type: "Team", startsAt: Date.parse("2026-01-15T14:00:00Z"), endsAt: Date.parse("2026-01-15T18:00:00Z") });
    await f.join(meeting, f.ids.a.id);
    const m = await withMentors(f, meeting);
    await f.runAt("2026-01-14T23:00:00Z"); // 5 PM: not the reminder hour
    expect(await f.titles(m.accepted)).toEqual([]);
    await f.runAt("2026-01-15T00:00:00Z"); // 6 PM CST
    await f.runAt("2026-01-15T00:00:00Z");
    for (const userId of [m.accepted, m.self, f.ids.a.userId, f.ids.a.parent]) expect(await f.titles(userId)).toEqual(["Tomorrow: Build Night"]);
    // The fixture event has travel (not a Mentor meeting), so its creator is treated like anyone else: not signed up, no reminder.
    for (const userId of [m.creator, m.invited, m.declined, m.outsider]) expect(await f.titles(userId)).toEqual([]);
    const body = await f.t.run(async ctx => (await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", m.self)).first())?.body);
    expect(body).toBe("Starts at 8:00 AM at Synthetic Arena.");
  });

  it("M2: the creator of a Mentor meeting counts as going and gets the 6 PM reminder without an invite row", async () => {
    const f = await fixture();
    const meeting = await f.event({ name: "Mentor Night", type: "Team", travel: "None", audienceKind: "everyone", mandatory: false, startsAt: Date.parse("2026-01-15T14:00:00Z"), endsAt: Date.parse("2026-01-15T18:00:00Z") });
    const m = await withMentors(f, meeting);
    await f.runAt("2026-01-15T00:00:00Z"); // 6 PM CST
    expect(await f.titles(m.creator)).toEqual(["Tomorrow: Mentor Night"]);
  });

  it("M3: an unanswered invitation is reminded at 5 PM three days before, once per invitation; not for other days, answers or canceled meetings", async () => {
    const f = await fixture();
    // Wed 2026-01-14 5 PM CST; Sat 2026-01-17 is three days out.
    const meeting = await f.event({ name: "Saturday Build", type: "Team", startsAt: Date.parse("2026-01-17T15:00:00Z"), endsAt: Date.parse("2026-01-17T18:00:00Z") });
    const sooner = await f.event({ name: "Friday Build", type: "Team", startsAt: Date.parse("2026-01-16T15:00:00Z"), endsAt: Date.parse("2026-01-16T18:00:00Z") });
    const cancelled = await f.event({ name: "Canceled Build", type: "Team", cancelled: true, startsAt: Date.parse("2026-01-17T15:00:00Z"), endsAt: Date.parse("2026-01-17T18:00:00Z") });
    const m = await withMentors(f, meeting);
    await f.t.run(async ctx => {
      for (const eventId of [sooner, cancelled]) await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: m.invited, source: "individual", status: "invited", invitedBy: m.creator, createdAt: 0 });
    });
    await f.runAt("2026-01-14T22:00:00Z"); // 4 PM: not M3's hour
    expect(await f.titles(m.invited)).toEqual([]);
    await f.runAt("2026-01-14T23:00:00Z");
    await f.runAt("2026-01-14T23:00:00Z");
    expect(await f.titles(m.invited)).toEqual(["Reply to your invitation: Saturday Build"]);
    const row = await f.t.run(async ctx => await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", m.invited)).first());
    expect(row).toMatchObject({ category: "events", url: `/events/${meeting}`, body: "Sat, Jan 17 at 9:00 AM at Synthetic Arena. Open the meeting to accept or decline." });
    for (const userId of [m.accepted, m.self, m.declined, m.creator, m.outsider, f.ids.a.userId, f.ids.a.parent]) expect(await f.titles(userId)).toEqual([]);
  });
});

describe("hourly deadline reminders: read cost", () => {
  const run = makeFunctionReference<"mutation", { kind: string; now: number; cursor: string | null }, null>("notificationReminders:run");

  it("reads only the season row per kind (3 documents) on an idle hour with 250 upcoming events and 500 requirements", async () => {
    const f = await fixture();
    const now = Date.parse("2026-10-15T20:00:00Z");
    await f.t.run(async ctx => {
      for (let i = 0; i < 250; i++) {
        // Every deadline is more than 48h away, so nothing is due.
        const startsAt = now + (10 + i) * DAY;
        const eventId = await ctx.db.insert("events", { seasonId: f.ids.season, name: `Synthetic ${i}`, type: "Competition", startsAt, endsAt: startsAt + HOUR, destination: "Synthetic Arena", travel: "Charter Bus", overnight: true, roomingEnabled: true, roomDeadline: startsAt - 3 * DAY, feeCents: 0, signupMode: "open", signupClosesAt: startsAt - 5 * DAY, allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
        for (const key of ["a", "b"]) await ctx.db.insert("requirements", { eventId, key, label: `Synthetic ${key}`, dueAt: startsAt - 4 * DAY, kind: "checkoff" });
      }
    });
    const documentsRead = await f.t.run(async ctx => {
      for (const kind of ["r3SignupCloses", "r4RoomingDeadline", "r5RequirementDue"]) await ctx.runMutation(run, { kind, now, cursor: null });
      return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
    });
    console.info("idle hourly reminder run", { documentsRead });
    expect(documentsRead).toBeLessThanOrEqual(3);
  });
});

describe("R2 permission form missing", () => {
  // Wed 2026-01-14 5 PM CST. R2 reaches events 3 days and 1 day out, once, only when the event needs a permission form.
  const at5pm = "2026-01-14T23:00:00Z";
  it.each([
    ["3 days away", "2026-01-17T16:00:00Z", true, true],
    ["1 day away", "2026-01-15T16:00:00Z", true, true],
    ["2 days away", "2026-01-16T16:00:00Z", true, false],
    ["1 day away but no permission form needed", "2026-01-15T16:00:00Z", false, false],
  ])("%s", async (_label, startsAt, permissionRequired, expected) => {
    const f = await fixture();
    const start = Date.parse(startsAt);
    const id = await f.event({ name: "Form Event", permissionRequired, startsAt: start, endsAt: start + 4 * HOUR });
    await f.join(id, f.ids.a.id);
    await f.runAt("2026-01-14T22:00:00Z"); // 4 PM: not R2's hour
    expect(await f.titles(f.ids.a.parent)).toEqual([]);
    await f.runAt(at5pm);
    await f.runAt(at5pm);
    expect(await f.titles(f.ids.a.parent)).toEqual(expected ? ["Permission form needed"] : []);
    for (const userId of [f.ids.a.userId, f.ids.b.parent]) expect(await f.titles(userId)).toEqual([]);
  });
});

describe("R3/R4/R5 deadline reminders", () => {
  const deadline = Date.parse("2026-03-10T18:00:00Z");
  type Seed = (f: Awaited<ReturnType<typeof fixture>>, at: number, kind?: "info") => Promise<{ id: Id<"events">; who: Id<"appUsers"> }>;
  const kinds: [string, string, Seed][] = [
    ["R3 sign-up closes", "Sign-up closes soon: Deadline Event", async (f, at) => { const id = await f.event({ name: "Deadline Event", signupClosesAt: at, startsAt: at + 5 * DAY, endsAt: at + 6 * DAY }); return { id, who: f.ids.c.userId }; }],
    ["R4 rooming deadline", "Choose a room: Deadline Event", async (f, at) => { const id = await f.event({ name: "Deadline Event", overnight: true, roomingEnabled: true, roomDeadline: at, startsAt: at + 5 * DAY, endsAt: at + 6 * DAY }); await f.join(id, f.ids.a.id); return { id, who: f.ids.a.userId }; }],
    ["R5 requirement due", "Due soon: Bring a form", async (f, at, kind) => {
      const id = await f.event({ name: "Deadline Event", startsAt: at + 5 * DAY, endsAt: at + 6 * DAY });
      await f.join(id, f.ids.a.id);
      await f.t.run(ctx => ctx.db.insert("requirements", { eventId: id, key: "form", label: "Bring a form", dueAt: at, kind: kind ?? "checkoff" }));
      return { id, who: f.ids.a.userId };
    }],
  ];

  // Sent on the first hourly run with 48h or less left (never earlier, never twice); nothing when less than 24h was left at first sight.
  it.each(kinds)("%s is sent once, at the first hour within 48h", async (_label, title, seed) => {
    const f = await fixture();
    const { who } = await seed(f, deadline);
    await f.runAt(new Date(deadline - 48 * HOUR - 60_000).toISOString()); // just outside the window
    expect(await f.titles(who)).toEqual([]);
    await f.runAt(new Date(deadline - 48 * HOUR).toISOString());
    expect(await f.titles(who)).toEqual([title]);
    await f.runAt(new Date(deadline - 47 * HOUR).toISOString());
    await f.runAt(new Date(deadline - 25 * HOUR).toISOString());
    expect(await f.titles(who)).toEqual([title]);
  });

  it.each(kinds)("%s sends nothing when the deadline is 24h or less away at first sight", async (_label, _title, seed) => {
    const f = await fixture();
    const { who } = await seed(f, deadline);
    await f.runAt(new Date(deadline - 24 * HOUR).toISOString());
    await f.runAt(new Date(deadline - 2 * HOUR).toISOString());
    expect(await f.titles(who)).toEqual([]);
  });

  it("R5 never sends for a 'something to know' requirement", async () => {
    const f = await fixture();
    const { who } = await kinds[2][2](f, deadline, "info");
    await f.runAt(new Date(deadline - 36 * HOUR).toISOString());
    expect(await f.titles(who)).toEqual([]);
  });

  it("a cancelled event sends no deadline reminder of any kind", async () => {
    const f = await fixture();
    const at = deadline;
    const cancelled = await f.event({ name: "Cancelled Event", cancelled: true, signupClosesAt: at, overnight: true, roomingEnabled: true, roomDeadline: at, startsAt: at + DAY, endsAt: at + 2 * DAY });
    await f.join(cancelled, f.ids.a.id);
    await f.t.run(ctx => ctx.db.insert("requirements", { eventId: cancelled, key: "z", label: "Cancelled thing", dueAt: at, kind: "checkoff" }));
    await f.runAt(new Date(at - 36 * HOUR).toISOString());
    for (const userId of [f.ids.a.userId, f.ids.c.userId, f.ids.a.parent]) expect(await f.titles(userId)).toEqual([]);
  });

  it("an archived event, and an event in another season, send no deadline reminders", async () => {
    const f = await fixture();
    const at = deadline;
    const archived = await f.event({ name: "Archived Event", archived: true, signupClosesAt: at, roomingEnabled: true, roomDeadline: at, startsAt: at + DAY, endsAt: at + 2 * DAY });
    await f.join(archived, f.ids.a.id);
    await f.t.run(async ctx => {
      const otherSeason = await ctx.db.insert("seasons", { name: "Other", year: 2026, status: "archived", startsAt: 0, permissionVersion: "v1", createdBy: f.ids.coach });
      const other = await ctx.db.insert("events", { seasonId: otherSeason, name: "Other Season Event", type: "Competition", startsAt: at + DAY, endsAt: at + 2 * DAY, destination: "Synthetic", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
      await ctx.db.insert("requirements", { eventId: other, key: "x", label: "Other thing", dueAt: at, kind: "checkoff" });
      await ctx.db.insert("participants", { eventId: other, studentId: f.ids.a.id, status: "confirmed", createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("requirements", { eventId: archived, key: "y", label: "Archived thing", dueAt: at, kind: "checkoff" });
    });
    await f.runAt(new Date(at - 36 * HOUR).toISOString());
    for (const userId of [f.ids.a.userId, f.ids.c.userId, f.ids.a.parent]) expect(await f.titles(userId)).toEqual([]);
  });
});
