/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { eventVolunteerCounts, TIMED_SLOT_SCAN } from "./lib/volunteerOverview";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 3_600_000, DAY = 24 * HOUR;

/**
 * Staff overview of open volunteer spots. Time is fixed: `NOW` is a whole minute after everything the fixture creates, so the
 * `asOf` the queries get is used as it is. Jobs and slots are inserted directly (filled is the stored count).
 */
async function fixture() {
  const t = createTest(schema, modules);
  const base = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor" | "parent" | "student", travelLead = false) => {
      const auth = await ctx.db.insert("users", { email: `${name.replace(/ /g, "")}@synthetic.test`, name });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, email: `${name.replace(/ /g, "")}@synthetic.test`, name, role, travelLead, financialEdit: false, active: true });
      const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: Date.now() + 30 * DAY });
      return { auth, user, session };
    };
    const coach = await account("Coach Casey", "coach");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, endsAt: Date.now() + 400 * DAY, permissionVersion: "DRAFT", createdBy: coach.user });
    const oldSeason = await ctx.db.insert("seasons", { name: "Old", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.user });
    return { coach, lead: await account("Lead Lee", "mentor", true), mentor: await account("Mentor Max", "mentor"), parent: await account("Parent Avery", "parent"), student: await account("Student Sam", "student"), season, oldSeason };
  });
  const as = (p: { auth: Id<"users">; session: Id<"authSessions"> }) => t.withIdentity({ subject: `${p.auth}|${p.session}` });
  const who = { coach: as(base.coach), lead: as(base.lead), mentor: as(base.mentor), parent: as(base.parent), student: as(base.student) };
  const NOW = Math.ceil(Date.now() / 60_000) * 60_000 + 60_000;

  const addEvent = async (over: Partial<Doc<"events">> = {}) => await t.run(async ctx => {
    const startsAt = NOW + 3 * DAY;
    return await ctx.db.insert("events", { seasonId: base.season, name: "Field Build Day", type: "Team", startsAt, endsAt: startsAt + 8 * HOUR, destination: "Build site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over });
  });
  const addJob = async (over: { kind?: "list" | "eventJob"; eventId?: Id<"events">; title?: string; place?: string; seasonId?: Id<"seasons">; removedAt?: number; capacity?: number } = {}) => await t.run(async ctx => {
    const kind = over.kind ?? (over.eventId ? "eventJob" : "list");
    return await ctx.db.insert("volunteerJobs", {
      seasonId: over.seasonId ?? base.season, kind, title: over.title ?? "Snacks", capacity: over.capacity ?? 2, createdBy: base.coach.user, createdAt: NOW - DAY,
      ...(over.eventId ? { eventId: over.eventId } : {}), ...(over.place ? { place: over.place } : {}), ...(over.removedAt !== undefined ? { removedAt: over.removedAt } : {}),
    });
  });
  /** A slot starting `startsAt` (a time, or omitted for a slot that follows its event). */
  const addSlot = async (jobId: Id<"volunteerJobs">, over: { startsAt?: number; kind?: "week" | "day" | "time" | "event"; eventId?: Id<"events">; seasonId?: Id<"seasons">; capacity?: number; filled?: number; removedAt?: number; allDay?: boolean } = {}) => await t.run(async ctx => {
    const kind = over.kind ?? (over.startsAt === undefined ? "event" : over.eventId ? "time" : "day");
    return await ctx.db.insert("volunteerSlots", {
      jobId, seasonId: over.seasonId ?? base.season, kind, allDay: over.allDay ?? false, capacity: over.capacity ?? 2, filled: over.filled ?? 0,
      ...(over.startsAt !== undefined ? { startsAt: over.startsAt, endsAt: over.startsAt + 2 * HOUR } : {}), ...(over.eventId ? { eventId: over.eventId } : {}), ...(over.removedAt !== undefined ? { removedAt: over.removedAt } : {}),
    });
  });
  const open = async (window: "twoWeeks" | "upcoming" = "upcoming", caller = who.coach) => await caller.query(api.volunteerStaff.openSpots, { asOf: NOW, window });
  return { t, base, who, NOW, addEvent, addJob, addSlot, open };
}

describe("who can see the overview", () => {
  it.each([["a Coach", "coach"], ["a Travel Lead", "lead"]] as const)("shows %s the spots, the Home count and event counts", async (_name, key) => {
    const f = await fixture();
    const event = await f.addEvent();
    await f.addSlot(await f.addJob({ title: "Snacks" }), { startsAt: f.NOW + DAY, capacity: 3, filled: 1 });
    await f.addSlot(await f.addJob({ eventId: event, title: "Setup" }), { capacity: 2 });
    expect((await f.open("upcoming", f.who[key])).spots.map(s => s.jobTitle)).toEqual(["Snacks", "Setup"]);
    expect(await f.who[key].query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toEqual({ openCount: 4, spotCount: 2 });
    expect(await f.who[key].query(api.volunteerStaff.eventCounts, { eventIds: [event] })).toEqual([{ eventId: event, filled: 0, capacity: 2 }]);
  });

  it.each([["a Mentor", "mentor"], ["a Parent", "parent"], ["a Student", "student"]] as const)("refuses %s: an error for the spots, null and [] for the pieces that hide", async (_name, key) => {
    const f = await fixture();
    const event = await f.addEvent();
    await f.addSlot(await f.addJob({ eventId: event }));
    await expect(f.open("upcoming", f.who[key])).rejects.toThrow("Only a Coach or Travel Lead");
    expect(await f.who[key].query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toBeNull();
    expect(await f.who[key].query(api.volunteerStaff.eventCounts, { eventIds: [event] })).toEqual([]);
  });
});

describe("open spots", () => {
  it("lists spots soonest first across lists and event jobs, with a following spot on its event's times", async () => {
    const f = await fixture();
    const event = await f.addEvent({ startsAt: f.NOW + 2 * DAY, endsAt: f.NOW + 2 * DAY + 8 * HOUR, destination: "Gym", name: "Build Day" });
    const timedEvent = await f.addEvent({ name: "Open House", destination: "Hall" });
    const list = await f.addJob({ title: "Snacks", place: "Shop" });
    const late = await f.addSlot(list, { startsAt: f.NOW + 5 * DAY });
    const early = await f.addSlot(list, { startsAt: f.NOW + DAY, kind: "week", allDay: true });
    const follows = await f.addSlot(await f.addJob({ eventId: event, title: "Setup" }), {});
    const timed = await f.addSlot(await f.addJob({ eventId: timedEvent, title: "Greeters" }), { startsAt: f.NOW + 3 * DAY, eventId: timedEvent });
    const { spots, more } = await f.open();
    expect(more).toBe(false);
    expect(spots.map(s => s.slotId)).toEqual([early, follows, timed, late]);
    expect(spots[0]).toMatchObject({ jobKind: "list", jobTitle: "Snacks", place: "Shop", eventId: null, eventName: null, slotKind: "week", allDay: true, startsAt: f.NOW + DAY, endsAt: f.NOW + DAY + 2 * HOUR, filled: 0, capacity: 2 });
    expect(spots[1]).toMatchObject({ jobKind: "eventJob", jobTitle: "Setup", place: "Gym", eventId: event, eventName: "Build Day", slotKind: "event", startsAt: f.NOW + 2 * DAY, endsAt: f.NOW + 2 * DAY + 8 * HOUR });
    expect(spots[2]).toMatchObject({ slotKind: "time", eventId: timedEvent, eventName: "Open House", place: "Hall" });
  });

  it("counts the open places of the spots it returns", async () => {
    const f = await fixture();
    const job = await f.addJob();
    await f.addSlot(job, { startsAt: f.NOW + DAY, capacity: 3, filled: 1 });
    await f.addSlot(job, { startsAt: f.NOW + 2 * DAY, capacity: 2, filled: 0 });
    await f.addSlot(job, { startsAt: f.NOW + 3 * DAY, capacity: 2, filled: 2 });
    const result = await f.open();
    expect(result.spots).toHaveLength(2);
    expect(result.openCount).toBe(4);
  });

  type F = Awaited<ReturnType<typeof fixture>>;
  // Each case adds one spot that must be left out, next to one visible spot ("Visible").
  it.each<[string, (f: F) => Promise<unknown>]>([
    ["a removed spot", async f => await f.addSlot(await f.addJob(), { startsAt: f.NOW + DAY, removedAt: f.NOW - HOUR })],
    ["a spot of a removed job", async f => await f.addSlot(await f.addJob({ removedAt: f.NOW - HOUR }), { startsAt: f.NOW + DAY })],
    ["a spot that has started", async f => await f.addSlot(await f.addJob(), { startsAt: f.NOW - HOUR })],
    ["a spot starting right now", async f => await f.addSlot(await f.addJob(), { startsAt: f.NOW })],
    ["a full spot", async f => await f.addSlot(await f.addJob(), { startsAt: f.NOW + DAY, capacity: 2, filled: 2 })],
    ["a spot of another season", async f => await f.addSlot(await f.addJob({ seasonId: f.base.oldSeason }), { startsAt: f.NOW + DAY, seasonId: f.base.oldSeason })],
    ["a timed spot of a canceled event", async f => { const e = await f.addEvent({ cancelled: true }); await f.addSlot(await f.addJob({ eventId: e }), { startsAt: f.NOW + DAY, eventId: e }); }],
    ["a following spot of a canceled event", async f => { const e = await f.addEvent({ cancelled: true }); await f.addSlot(await f.addJob({ eventId: e }), {}); }],
    ["a timed spot of an archived event", async f => { const e = await f.addEvent({ archived: true }); await f.addSlot(await f.addJob({ eventId: e }), { startsAt: f.NOW + DAY, eventId: e }); }],
    ["a timed spot of a Mentors-only event", async f => { const e = await f.addEvent({ audienceKind: "mentorsOnly" }); await f.addSlot(await f.addJob({ eventId: e }), { startsAt: f.NOW + DAY, eventId: e }); }],
    ["a following spot of a Mentors-only event", async f => { const e = await f.addEvent({ audienceKind: "mentorsOnly" }); await f.addSlot(await f.addJob({ eventId: e }), {}); }],
    ["a following spot of an event that has started", async f => { const e = await f.addEvent({ startsAt: f.NOW - HOUR, endsAt: f.NOW + HOUR }); await f.addSlot(await f.addJob({ eventId: e }), {}); }],
    ["a following spot of an event in another season", async f => { const e = await f.addEvent({ seasonId: f.base.oldSeason }); await f.addSlot(await f.addJob({ eventId: e }), {}); }],
    ["a removed following spot", async f => { const e = await f.addEvent(); await f.addSlot(await f.addJob({ eventId: e }), { removedAt: f.NOW - HOUR }); }],
  ])("leaves out %s", async (_name, seed) => {
    const f = await fixture();
    await f.addSlot(await f.addJob({ title: "Visible" }), { startsAt: f.NOW + 6 * HOUR });
    await seed(f);
    const { spots, openCount } = await f.open();
    expect(spots.map(s => s.jobTitle)).toEqual(["Visible"]);
    expect(openCount).toBe(2);
    expect(await f.who.coach.query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toEqual({ openCount: 2, spotCount: 1 });
  });

  it("keeps spots within 14 days for twoWeeks and all upcoming spots otherwise", async () => {
    const f = await fixture();
    const job = await f.addJob();
    const edge = await f.addSlot(job, { startsAt: f.NOW + 14 * DAY });
    const past = await f.addSlot(job, { startsAt: f.NOW + 14 * DAY + 1 });
    const soon = await f.addSlot(job, { startsAt: f.NOW + 10 * DAY });
    const followingJob = await f.addJob({ eventId: await f.addEvent({ startsAt: f.NOW + 20 * DAY, endsAt: f.NOW + 21 * DAY }) });
    const later = await f.addSlot(followingJob, {});
    expect((await f.open("twoWeeks")).spots.map(s => s.slotId)).toEqual([soon, edge]);
    expect((await f.open("upcoming")).spots.map(s => s.slotId)).toEqual([soon, edge, past, later]);
    expect(await f.who.coach.query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toEqual({ openCount: 4, spotCount: 2 });
  });

  it.each([[100, false], [101, true]])("returns at most 100 spots: %i open, more is %s", async (count, more) => {
    const f = await fixture();
    const job = await f.addJob();
    for (let i = 0; i < count; i++) await f.addSlot(job, { startsAt: f.NOW + DAY + i * HOUR, capacity: 1 });
    const result = await f.open();
    expect(result.spots).toHaveLength(100);
    expect(result.more).toBe(more);
    expect(result.openCount).toBe(100);
    // Soonest first, so the one left out is the latest.
    expect(result.spots[99].startsAt).toBe(f.NOW + DAY + 99 * HOUR);
  });

  it("stays soonest first when the timed read is cut: nothing after its last slot is listed, and more is true", async () => {
    const f = await fixture();
    const job = await f.addJob({ title: "Full lists" });
    // The timed read takes the first TIMED_SLOT_SCAN slots by start. All are full except the first, so they use up the read.
    await f.t.run(async ctx => {
      for (let i = 1; i <= TIMED_SLOT_SCAN; i++) await ctx.db.insert("volunteerSlots", { jobId: job, seasonId: f.base.season, kind: "day", allDay: false, capacity: 1, filled: i === 1 ? 0 : 1, startsAt: f.NOW + i * HOUR, endsAt: f.NOW + i * HOUR + HOUR });
    });
    const lastRead = f.NOW + TIMED_SLOT_SCAN * HOUR;
    const unread = await f.addSlot(await f.addJob({ title: "Unread" }), { startsAt: lastRead + DAY });
    const before = await f.addEvent({ startsAt: f.NOW + 2 * DAY, endsAt: f.NOW + 3 * DAY, name: "Before the cut" });
    const after = await f.addEvent({ startsAt: lastRead + 5 * DAY, endsAt: lastRead + 6 * DAY, name: "After the cut" });
    await f.addSlot(await f.addJob({ eventId: before, title: "Early event spot" }), {});
    await f.addSlot(await f.addJob({ eventId: after, title: "Late event spot" }), {});
    const result = await f.open();
    expect(result.spots.map(s => s.jobTitle)).toEqual(["Full lists", "Early event spot"]);
    expect(result.spots.map(s => s.slotId)).not.toContain(unread);
    expect(result.more).toBe(true);
  });

  it("shows the Home count over all spots in 14 days even when the overview is cut at 100", async () => {
    const f = await fixture();
    const job = await f.addJob();
    for (let i = 0; i < 120; i++) await f.addSlot(job, { startsAt: f.NOW + DAY + i * HOUR, capacity: 1 });
    expect(await f.who.coach.query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toEqual({ openCount: 120, spotCount: 120 });
  });

  it("returns nothing when there is nothing to fill", async () => {
    const f = await fixture();
    expect(await f.open()).toEqual({ spots: [], openCount: 0, more: false });
    expect(await f.who.coach.query(api.volunteerStaff.openSpotsSummary, { asOf: f.NOW })).toEqual({ openCount: 0, spotCount: 0 });
  });
});

describe("event counts", () => {
  it("counts filled and needed across an event's live jobs, only for events that have one", async () => {
    const f = await fixture();
    const busy = await f.addEvent();
    const noJobs = await f.addEvent();
    const onlyRemoved = await f.addEvent();
    const otherSeason = await f.addEvent({ seasonId: f.base.oldSeason });
    const a = await f.addJob({ eventId: busy });
    await f.addSlot(a, { capacity: 4, filled: 3 });
    const b = await f.addJob({ eventId: busy });
    await f.addSlot(b, { startsAt: f.NOW + DAY, eventId: busy, capacity: 2, filled: 1 });
    await f.addSlot(b, { startsAt: f.NOW + 2 * DAY, eventId: busy, capacity: 2, filled: 0 });
    await f.addSlot(b, { startsAt: f.NOW + 3 * DAY, eventId: busy, capacity: 9, filled: 9, removedAt: f.NOW - HOUR });
    await f.addSlot(await f.addJob({ eventId: busy, removedAt: f.NOW - HOUR }), { capacity: 7, filled: 7 });
    await f.addSlot(await f.addJob({ eventId: onlyRemoved, removedAt: f.NOW - HOUR }), { capacity: 5 });
    await f.addSlot(await f.addJob({ eventId: otherSeason, seasonId: f.base.oldSeason }), { seasonId: f.base.oldSeason });
    const counts = await f.who.coach.query(api.volunteerStaff.eventCounts, { eventIds: [busy, noJobs, onlyRemoved, otherSeason, busy] });
    expect(counts).toEqual([{ eventId: busy, filled: 4, capacity: 8 }]);
  });

  it("stops starting new events once the slot read limit is reached and leaves the rest out", async () => {
    const f = await fixture();
    const events = [await f.addEvent(), await f.addEvent(), await f.addEvent()];
    for (const event of events) {
      const job = await f.addJob({ eventId: event });
      await f.addSlot(job, { capacity: 2, filled: 1 });
      await f.addSlot(job, { startsAt: f.NOW + DAY, eventId: event, capacity: 2, filled: 1 });
    }
    const counts = async (limit: number) => await f.t.run(async ctx => await eventVolunteerCounts(ctx, (await ctx.db.get(f.base.season))!, events, limit));
    // Each event reads 2 slots: a limit of 3 lets the second event start (2 < 3) and stops before the third (4 >= 3).
    expect((await counts(3)).map(row => row.eventId)).toEqual([events[0], events[1]]);
    expect((await counts(2)).map(row => row.eventId)).toEqual([events[0]]);
    expect((await counts(100)).map(row => row.eventId)).toEqual(events);
    expect((await counts(100))[0]).toEqual({ eventId: events[0], filled: 2, capacity: 4 });
  });

  it("takes at most 100 events", async () => {
    const f = await fixture();
    const event = await f.addEvent();
    await expect(f.who.coach.query(api.volunteerStaff.eventCounts, { eventIds: Array(101).fill(event) })).rejects.toThrow("at most 100");
    expect(await f.who.coach.query(api.volunteerStaff.eventCounts, { eventIds: [] })).toEqual([]);
  });
});
