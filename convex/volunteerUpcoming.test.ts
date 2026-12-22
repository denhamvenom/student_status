/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { byStart, currentStudentsOfParent, eventIsForParent, eventLoader, eventOpenForVolunteers, liveSlots, parentSlotView, requireVolunteerParent, slotTimes, volunteerNow } from "./lib/volunteerData";
import { cancelDeadline, canCancel } from "./lib/volunteerSlots";
import { MAX_UPCOMING_EVENTS, MAX_UPCOMING_SLOTS } from "./lib/volunteerUpcoming";
import schema from "./schema";
import { cardsBoundary } from "../src/features/volunteer/parent/boundary";

const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000, HOUR = 3_600_000, DAY = 24 * HOUR;
/** Everything is placed relative to this minute, so the fixture reads the same on any day. */
const T0 = Math.ceil(Date.now() / MIN) * MIN;

/**
 * The two queries as they were before efficiency plan P2-3 (the season's newest 300 event jobs, the newest 200 and 100 sign-ups),
 * copied here so the new reads can be compared with them on the same data.
 */
async function legacyOpenJobs(ctx: QueryCtx, asOf: number) {
  const { user, season } = await requireVolunteerParent(ctx);
  const now = volunteerNow(asOf, season, user);
  const mine = new Map<Id<"volunteerSlots">, Doc<"volunteerSignups">>();
  for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", user._id)).order("desc").take(200)) mine.set(signup.slotId, signup);
  const loadEvent = eventLoader(ctx);
  async function jobWithSlots(job: Doc<"volunteerJobs">) {
    const slots = [];
    for (const slot of await liveSlots(ctx, job._id)) {
      const times = slotTimes(slot, await loadEvent(slot.eventId));
      if (times && times.startsAt > now) slots.push({ times, view: parentSlotView(slot, times, mine.get(slot._id), now) });
    }
    if (!slots.length) return null;
    slots.sort((a, b) => byStart(a.times, b.times));
    return { jobId: job._id, title: job.title, note: job.note ?? null, place: job.place ?? null, slots: slots.map(s => s.view) };
  }
  const lists = [];
  const listJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "list").eq("removedAt", undefined)).order("desc").take(50);
  for (const job of listJobs) { const view = await jobWithSlots(job); if (view) lists.push({ view, first: view.slots[0].startsAt }); }
  lists.sort((a, b) => a.first - b.first);
  const students = await currentStudentsOfParent(ctx, user._id, season);
  const byEvent = new Map<Id<"events">, { event: Doc<"events">; jobs: NonNullable<Awaited<ReturnType<typeof jobWithSlots>>>[] }>();
  const forParent = new Map<Id<"events">, boolean>();
  const eventJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "eventJob").eq("removedAt", undefined)).order("desc").take(300);
  for (const job of eventJobs) {
    const event = await loadEvent(job.eventId);
    if (!eventOpenForVolunteers(event, season, now)) continue;
    if (!forParent.has(event._id)) forParent.set(event._id, await eventIsForParent(ctx, event, students));
    if (!forParent.get(event._id)) continue;
    const view = await jobWithSlots(job);
    if (!view) continue;
    const group = byEvent.get(event._id) ?? { event, jobs: [] };
    group.jobs.push(view);
    byEvent.set(event._id, group);
  }
  const events = [...byEvent.values()].map(({ event, jobs }) => ({ event: { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination }, jobs }));
  events.sort((a, b) => a.event.startsAt - b.event.startsAt);
  return { lists: lists.map(l => l.view), events };
}

async function legacyMySignups(ctx: QueryCtx, asOf: number) {
  const { user, season } = await requireVolunteerParent(ctx);
  const now = volunteerNow(asOf, season, user);
  const loadEvent = eventLoader(ctx);
  const rows = [];
  for (const signup of await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", user._id)).order("desc").take(100)) {
    const slot = await ctx.db.get(signup.slotId), job = await ctx.db.get(signup.jobId);
    if (!slot || slot.removedAt !== undefined || !job || job.removedAt !== undefined || job.seasonId !== season._id) continue;
    const event = await loadEvent(slot.eventId);
    const times = slotTimes(slot, event);
    if (!times || times.endsAt <= now) continue;
    rows.push({
      signupId: signup._id, slotId: slot._id, jobId: job._id, jobKind: job.kind, title: job.title, note: job.note ?? null, place: job.place ?? null,
      event: event ? { eventId: event._id, name: event.name, startsAt: event.startsAt, endsAt: event.endsAt, place: event.destination } : null,
      slotKind: slot.kind, startsAt: times.startsAt, endsAt: times.endsAt, allDay: slot.allDay,
      canCancel: canCancel(times.startsAt, now), cancelBy: cancelDeadline(times.startsAt), eventCanceled: event?.cancelled === true, addedByStaff: signup.addedBy !== undefined,
    });
  }
  return rows.sort(byStart);
}

/**
 * Synthetic data. `past` adds a season's worth of finished things (40 past events with jobs, 100 past sign-ups in this season and
 * 200 in two earlier seasons); the part that is still ahead is the same either way.
 */
async function build(past: boolean) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "parent") => {
      const auth = await ctx.db.insert("users", { email: `${name}@synthetic.test`, name });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@synthetic.test`, name, role, travelLead: false, financialEdit: false, active: true });
      const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: Date.now() + 30 * DAY });
      return { auth, user, session };
    };
    const coach = await account("coach", "coach"), parentA = await account("parentA", "parent"), parentB = await account("parentB", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: Date.parse("2026-09-01"), endsAt: T0 + 400 * DAY, permissionVersion: "DRAFT", createdBy: coach.user });
    const old1 = await ctx.db.insert("seasons", { name: "Old 1", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.user });
    const old2 = await ctx.db.insert("seasons", { name: "Old 2", year: 2024, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.user });
    const student = async (name: string, subteam: string) => await ctx.db.insert("students", { seasonId: season, legalName: name, preferredName: name, email: `${name}@synthetic.test`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    const link = async (parent: { user: Id<"appUsers"> }, studentId: Id<"students">) => await ctx.db.insert("familyLinks", { parentUserId: parent.user, studentId, seasonId: season, active: true, createdBy: coach.user });
    await link(parentA, await student("sam", "Other"));
    await link(parentB, await student("bea", "Build"));

    const event = async (name: string, startsAt: number, endsAt: number, over: Record<string, unknown> = {}) => await ctx.db.insert("events", { seasonId: season, name, type: "Team", startsAt, endsAt, destination: "Build site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over });
    type SlotSpec = { kind: "week" | "day" | "time" | "event"; startsAt?: number; endsAt?: number; capacity?: number; filled?: number; removed?: boolean };
    const job = async (seasonId: Id<"seasons">, kind: "list" | "eventJob", title: string, slots: SlotSpec[], eventId?: Id<"events">, removed = false) => {
      const jobId = await ctx.db.insert("volunteerJobs", { seasonId, kind, ...(eventId ? { eventId } : {}), title, note: `${title} note`, capacity: 2, createdBy: coach.user, createdAt: T0, ...(removed ? { removedAt: T0 - HOUR, removedBy: coach.user } : {}) });
      const slotIds: Id<"volunteerSlots">[] = [];
      for (const s of slots) slotIds.push(await ctx.db.insert("volunteerSlots", { jobId, seasonId, ...(eventId ? { eventId } : {}), kind: s.kind, ...(s.startsAt !== undefined ? { startsAt: s.startsAt, endsAt: s.endsAt } : {}), allDay: false, capacity: s.capacity ?? 2, filled: s.filled ?? 0, ...(s.removed ? { removedAt: T0 - HOUR, removedBy: coach.user } : {}) }));
      return { jobId, slotIds };
    };
    const signup = async (who: { user: Id<"appUsers"> }, slotId: Id<"volunteerSlots">, jobId: Id<"volunteerJobs">, createdAt: number, addedBy?: Id<"appUsers">) => await ctx.db.insert("volunteerSignups", { slotId, jobId, userId: who.user, createdAt, ...(addedBy ? { addedBy } : {}) });

    // ---- Lists (this season)
    const day = (n: number, hour = 17) => T0 + n * DAY + (hour - 12) * HOUR;
    const l1 = await job(season, "list", "Snacks", [1, 2, 3, 4, 5].map((n, i) => ({ kind: "day" as const, startsAt: day(n), endsAt: day(n) + 2 * HOUR, capacity: 2, filled: i === 2 ? 2 : i === 0 || i === 3 ? 1 : 0 })));
    await signup(parentA, l1.slotIds[0], l1.jobId, T0 - 5 * DAY);          // inside 48 hours: cannot cancel
    await signup(parentA, l1.slotIds[3], l1.jobId, T0 - 4 * DAY, coach.user); // added by staff, can cancel
    await signup(parentB, l1.slotIds[2], l1.jobId, T0 - 3 * DAY);
    // A list with a slot under way (started, not ended) and one ahead.
    const l2 = await job(season, "list", "Cleanup", [{ kind: "day", startsAt: T0 - HOUR, endsAt: T0 + HOUR, filled: 1 }, { kind: "week", startsAt: day(9), endsAt: day(9) + 3 * HOUR }]);
    await signup(parentA, l2.slotIds[0], l2.jobId, T0 - 2 * DAY);
    // Removed list, removed slot, list of another season.
    await job(season, "list", "Removed list", [{ kind: "day", startsAt: day(2), endsAt: day(2) + HOUR }], undefined, true);
    const l3 = await job(season, "list", "One slot removed", [{ kind: "day", startsAt: day(2), endsAt: day(2) + HOUR }, { kind: "day", startsAt: day(3), endsAt: day(3) + HOUR, removed: true }]);
    await signup(parentA, l3.slotIds[1], l3.jobId, T0 - DAY);               // on a removed slot: not listed
    const lOld = await job(old1, "list", "Last year", [{ kind: "day", startsAt: day(2), endsAt: day(2) + HOUR }]);
    await signup(parentA, lOld.slotIds[0], lOld.jobId, T0 - DAY);            // earlier season: not listed
    // Two lists whose first slots start at the same moment (order of ties).
    await job(season, "list", "Tie one", [{ kind: "day", startsAt: day(6), endsAt: day(6) + HOUR }]);
    await job(season, "list", "Tie two", [{ kind: "day", startsAt: day(6), endsAt: day(6) + 2 * HOUR }]);

    // ---- Events ahead
    const whole = await event("Whole team build day", day(3), day(3) + 8 * HOUR, { audienceKind: "everyone", mandatory: true });
    const wj1 = await job(season, "eventJob", "Lunch", [{ kind: "event", capacity: 2, filled: 2 }], whole);      // full
    await signup(parentA, wj1.slotIds[0], wj1.jobId, T0 - DAY);              // follows the event
    await signup(parentB, wj1.slotIds[0], wj1.jobId, T0 - DAY);
    const wj2 = await job(season, "eventJob", "Setup crew", [{ kind: "time", startsAt: day(3), endsAt: day(3) + 2 * HOUR, filled: 1 }, { kind: "time", startsAt: day(3) + 3 * HOUR, endsAt: day(3) + 5 * HOUR }], whole);
    await signup(parentA, wj2.slotIds[0], wj2.jobId, T0 - DAY);
    const underway = await event("Event under way", T0 - 2 * HOUR, T0 + 6 * HOUR, { audienceKind: "everyone" });
    const uj = await job(season, "eventJob", "Greeter", [{ kind: "event" }, ], underway);                         // started: not open, but my spot stays
    await signup(parentA, uj.slotIds[0], uj.jobId, T0 - 3 * DAY);
    await job(season, "eventJob", "Later helper", [{ kind: "time", startsAt: T0 + 2 * HOUR, endsAt: T0 + 5 * HOUR }], underway);
    const canceled = await event("Canceled event", day(4), day(4) + 4 * HOUR, { audienceKind: "everyone", cancelled: true });
    const cj = await job(season, "eventJob", "Canceled job", [{ kind: "event" }], canceled);
    await signup(parentA, cj.slotIds[0], cj.jobId, T0 - DAY);                // shown in Your spots as canceled, not in Help needed
    const mentors = await event("Mentors only", day(4), day(4) + 4 * HOUR, { audienceKind: "mentorsOnly" });
    await job(season, "eventJob", "Mentor job", [{ kind: "event" }], mentors);
    const build = await event("Build subteam day", day(5), day(5) + 4 * HOUR, { audienceKind: "subteams", audienceSubteams: ["Build"] });
    const bj = await job(season, "eventJob", "Build job", [{ kind: "event" }], build);                           // only parentB's student
    await signup(parentB, bj.slotIds[0], bj.jobId, T0 - DAY);
    const legacy = await event("Legacy event (no audience)", day(7), day(7) + 4 * HOUR);
    await job(season, "eventJob", "Legacy job", [{ kind: "event" }], legacy);
    await job(season, "eventJob", "Removed event job", [{ kind: "event" }], legacy, true);
    const tieA = await event("Tie event A", day(8), day(8) + 3 * HOUR, { audienceKind: "everyone" });
    const tieB = await event("Tie event B", day(8), day(8) + 3 * HOUR, { audienceKind: "everyone" });
    await job(season, "eventJob", "Tie job B", [{ kind: "event" }], tieB);
    await job(season, "eventJob", "Tie job A", [{ kind: "event" }], tieA);
    await job(season, "eventJob", "Tie job A2", [{ kind: "event" }], tieA);
    await event("Event without jobs", day(2), day(2) + HOUR, { audienceKind: "everyone" });
    // Sweep lag: ended but not yet archived, and not ended but archived (moved later; the sweep will repair it).
    const lag = await event("Ended, not yet archived", T0 - 3 * HOUR, T0 - HOUR, { audienceKind: "everyone" });
    const lagJob = await job(season, "eventJob", "Lag job", [{ kind: "event" }, { kind: "time", startsAt: T0 + HOUR, endsAt: T0 + 2 * HOUR }], lag);
    await signup(parentA, lagJob.slotIds[1], lagJob.jobId, T0 - DAY);        // a time slot that outlives its event: still listed in Your spots
    const moved = await event("Moved later, still archived", day(2), day(2) + HOUR, { audienceKind: "everyone", archived: true });
    const mj = await job(season, "eventJob", "Moved job", [{ kind: "event" }], moved);
    await signup(parentA, mj.slotIds[0], mj.jobId, T0 - DAY);

    if (past) {
      for (let i = 0; i < 40; i++) {
        const endsAt = T0 - (i + 1) * DAY, startsAt = endsAt - 3 * HOUR;
        const e = await event(`Past event ${i}`, startsAt, endsAt, { audienceKind: "everyone", archived: true });
        const pj = await job(season, "eventJob", `Past job ${i}`, [{ kind: "event" }, { kind: "time", startsAt, endsAt: startsAt + HOUR }], e);
        await signup(parentA, pj.slotIds[0], pj.jobId, startsAt - DAY);
        await signup(parentB, pj.slotIds[1], pj.jobId, startsAt - DAY);
      }
      // 60 finished weekly slots of a list, A on every one, in this season; 100 in each of two earlier seasons.
      const finished = await job(season, "list", "Finished weekly list", Array.from({ length: 60 }, (_, i) => ({ kind: "week" as const, startsAt: T0 - (i + 2) * 7 * DAY, endsAt: T0 - (i + 2) * 7 * DAY + 3 * HOUR })));
      for (const [i, slotId] of finished.slotIds.entries()) await signup(parentA, slotId, finished.jobId, T0 - (i + 2) * 7 * DAY - DAY);
      for (const old of [old1, old2]) {
        const earlier = await job(old, "list", "Earlier season list", Array.from({ length: 100 }, (_, i) => ({ kind: "day" as const, startsAt: T0 - (i + 1) * DAY - 400 * DAY, endsAt: T0 - (i + 1) * DAY - 400 * DAY + HOUR })));
        for (const [i, slotId] of earlier.slotIds.entries()) await signup(parentA, slotId, earlier.jobId, T0 - (i + 1) * DAY - 401 * DAY);
      }
    }
    return { parentA, parentB };
  });
  const as = (p: { auth: Id<"users">; session: Id<"authSessions"> }) => t.withIdentity({ subject: `${p.auth}|${p.session}` });
  return { t, parentA: as(ids.parentA), parentB: as(ids.parentB) };
}
type Fixture = Awaited<ReturnType<typeof build>>;

/** Runs a query reference or a body inside one transaction and reports how many documents it read. */
async function measured<T>(parent: Fixture["parentA"], body: (ctx: QueryCtx) => Promise<T>) {
  return await parent.run(async ctx => {
    const result = await body(ctx as unknown as QueryCtx);
    const metrics = await ctx.meta.getTransactionMetrics();
    return { result, documentsRead: metrics.documentsRead.used, databaseQueries: metrics.databaseQueries.used };
  });
}
const withoutBoundary = <T extends { nextChangeAt?: number }>(value: T) => { const { nextChangeAt: _unused, ...rest } = value; return rest; };

const SAMPLE_TIMES = [0, 20 * MIN, 90 * MIN, 25 * HOUR, 2 * DAY + 5 * HOUR, 3 * DAY + 100 * MIN, 5 * DAY, 8 * DAY, 20 * DAY].map(offset => T0 + offset);

describe("Parent volunteer reads: same answers as before", () => {
  // The same data with and without the past: both must equal what the old queries return (which ignore the past once it is filtered out).
  it.each([["early in the season", false], ["late in the season, with a lot behind it", true]])("openJobs and mySignups equal the old answers, %s", async (_name, past) => {
    const f = await build(past);
    for (const [who, parent] of [["parentA", f.parentA], ["parentB", f.parentB]] as const) {
      for (const asOf of SAMPLE_TIMES) {
        const next = await parent.query(api.volunteer.openJobs, { asOf });
        const before = (await measured(parent, ctx => legacyOpenJobs(ctx, asOf))).result;
        expect(withoutBoundary(next), `${who} openJobs at +${(asOf - T0) / MIN} min`).toEqual(before);
        const mineNext = await parent.query(api.volunteer.mySignups, { asOf });
        expect(mineNext, `${who} mySignups at +${(asOf - T0) / MIN} min`).toEqual((await measured(parent, ctx => legacyMySignups(ctx, asOf))).result);
      }
    }
  });

  it("covers the cases that matter (the data is not trivially empty)", async () => {
    const f = await build(false);
    const open = await f.parentA.query(api.volunteer.openJobs, { asOf: T0 });
    expect(open.lists.map(l => l.title)).toEqual(["Snacks", "One slot removed", "Tie two", "Tie one", "Cleanup"]);
    const titles = open.events.flatMap(group => group.jobs.map(job => job.title));
    expect(titles).toEqual(expect.arrayContaining(["Lunch", "Setup crew", "Later helper", "Legacy job", "Tie job A", "Tie job A2", "Tie job B"]));
    expect(titles).not.toContain("Canceled job");     // canceled event
    expect(titles).not.toContain("Mentor job");       // Mentors-only
    expect(titles).not.toContain("Build job");        // audience: Build subteam only
    expect(titles).not.toContain("Removed event job");
    expect(titles).not.toContain("Lag job");          // ended, not archived yet
    expect(titles).not.toContain("Moved job");        // archived
    expect(open.lists.map(l => l.title)).not.toContain("Last year");
    expect(open.lists.map(l => l.title)).not.toContain("Removed list");
    const lunch = open.events.flatMap(g => g.jobs).find(j => j.title === "Lunch")!;
    expect(lunch.slots[0]).toMatchObject({ full: true, mine: true });
    const mine = await f.parentA.query(api.volunteer.mySignups, { asOf: T0 });
    expect(mine.map(row => row.title)).toEqual(expect.arrayContaining(["Cleanup", "Canceled job", "Lag job", "Moved job", "Greeter", "Lunch", "Snacks"]));
    expect(mine.find(row => row.title === "Canceled job")).toMatchObject({ eventCanceled: true });
    expect(mine.map(row => row.title)).not.toContain("Last year");
    const b = await f.parentB.query(api.volunteer.openJobs, { asOf: T0 });
    expect(b.events.flatMap(g => g.jobs).map(j => j.title)).toContain("Build job");
  });
});

describe("Parent volunteer reads: documents read stay flat over the season", () => {
  it("reads the same number of documents early and late in the season", async () => {
    const early = await build(false), late = await build(true);
    const read = async (f: Fixture) => ({
      open: await measured(f.parentA, async ctx => await ctx.runQuery(api.volunteer.openJobs, { asOf: T0 })),
      mine: await measured(f.parentA, async ctx => await ctx.runQuery(api.volunteer.mySignups, { asOf: T0 })),
      oldOpen: await measured(f.parentA, ctx => legacyOpenJobs(ctx, T0)),
      oldMine: await measured(f.parentA, ctx => legacyMySignups(ctx, T0)),
    });
    const [a, b] = [await read(early), await read(late)];
    console.info("documents read (early -> late season)", JSON.stringify({
      openJobs: { before: [a.oldOpen.documentsRead, b.oldOpen.documentsRead], after: [a.open.documentsRead, b.open.documentsRead] },
      mySignups: { before: [a.oldMine.documentsRead, b.oldMine.documentsRead], after: [a.mine.documentsRead, b.mine.documentsRead] },
      databaseQueries: { openJobs: [a.open.databaseQueries, b.open.databaseQueries], mySignups: [a.mine.databaseQueries, b.mine.databaseQueries] },
    }));
    expect(b.open.documentsRead).toBe(a.open.documentsRead);
    expect(b.mine.documentsRead).toBe(a.mine.documentsRead);
    expect(b.open.databaseQueries).toBe(a.open.databaseQueries);
    expect(b.mine.databaseQueries).toBe(a.mine.databaseQueries);
    // And the old queries really did grow (the test would pass trivially if the fixture's past were invisible to them).
    expect(b.oldOpen.documentsRead).toBeGreaterThan(a.oldOpen.documentsRead);
    expect(b.oldMine.documentsRead).toBeGreaterThan(a.oldMine.documentsRead);
    expect(b.open.documentsRead).toBeLessThan(b.oldOpen.documentsRead);
    expect(b.mine.documentsRead).toBeLessThan(b.oldMine.documentsRead);
  });
});

describe("nextChangeAt and the screen's argument sets", () => {
  it("is the next slot start, event end, cancel cutoff or Chicago midnight, rounded up to the minute", async () => {
    const f = await build(false);
    const open = await f.parentA.query(api.volunteer.openJobs, { asOf: T0 });
    const cutoffs = open.lists.flatMap(l => l.slots).concat(open.events.flatMap(g => g.jobs.flatMap(j => j.slots))).flatMap(s => [s.startsAt, ...(s.mine && s.cancelBy !== null ? [s.cancelBy + 1] : [])]);
    const expected = Math.min(...cutoffs.filter(x => x > T0).map(x => Math.ceil(x / MIN) * MIN));
    expect(open.nextChangeAt).toBeGreaterThan(T0);
    expect(open.nextChangeAt! % MIN).toBe(0);
    expect(open.nextChangeAt).toBeLessThanOrEqual(expected);
    // Asked again at that moment, the answer is different from the one before (a boundary is a real change) ...
    const after = await f.parentA.query(api.volunteer.openJobs, { asOf: open.nextChangeAt! });
    if (open.nextChangeAt === expected) expect(withoutBoundary(after)).not.toEqual(withoutBoundary(open));
    // ... and asked at any moment before it, the answer is the same.
    const before = await f.parentA.query(api.volunteer.openJobs, { asOf: open.nextChangeAt! - MIN });
    expect(withoutBoundary(before)).toEqual(withoutBoundary(open));
  });

  it("is capped at the next Chicago midnight when nothing is coming up", async () => {
    const t = createTest(schema, modules);
    const ids = await t.run(async ctx => {
      const auth = await ctx.db.insert("users", { email: "p@synthetic.test" });
      const coach = await ctx.db.insert("appUsers", { authUserId: await ctx.db.insert("users", { email: "c@synthetic.test" }), email: "c@synthetic.test", name: "C", role: "coach", travelLead: false, financialEdit: false, active: true });
      const parent = await ctx.db.insert("appUsers", { authUserId: auth, email: "p@synthetic.test", name: "P", role: "parent", travelLead: false, financialEdit: false, active: true });
      const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: Date.now() + DAY });
      const season = await ctx.db.insert("seasons", { name: "S", year: 2026, status: "active", startsAt: 0, endsAt: T0 + 400 * DAY, permissionVersion: "DRAFT", createdBy: coach });
      const student = await ctx.db.insert("students", { seasonId: season, legalName: "s", preferredName: "s", email: "s@synthetic.test", subteam: "Other", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
      await ctx.db.insert("familyLinks", { parentUserId: parent, studentId: student, seasonId: season, active: true, createdBy: coach });
      return { auth, session };
    });
    const parent = t.withIdentity({ subject: `${ids.auth}|${ids.session}` });
    const open = await parent.query(api.volunteer.openJobs, { asOf: T0 });
    expect(open).toMatchObject({ lists: [], events: [] });
    expect(open.nextChangeAt).toBeGreaterThan(T0);
    expect(open.nextChangeAt! - T0).toBeLessThanOrEqual(25 * HOUR);
  });

  /**
   * The screen's loop: arguments (`at`) move only when the combined boundary passes. Counts how many different argument sets the two queries
   * see while the clock runs for 60 minutes from `start`.
   */
  async function argumentSets(f: Fixture, start: number, minutes = 60) {
    let at = start, sets = 1;
    // The queries are asked again only when their arguments change, as on the screen.
    const deadlineFor = async () => cardsBoundary(at, await f.parentA.query(api.volunteer.openJobs, { asOf: at }), await f.parentA.query(api.volunteer.mySignups, { asOf: at }));
    let deadline = await deadlineFor();
    for (let clock = start; clock <= start + minutes * MIN; clock += MIN) {
      if (deadline !== undefined && deadline > at && clock >= deadline) { at = clock; sets++; deadline = await deadlineFor(); }
    }
    return sets;
  }

  it("changes arguments at most once per boundary in an hour, and not at all when nothing changes", async () => {
    const f = await build(true);
    // Quiet hour: the next slot or cutoff is far off, so the arguments never change.
    const quiet = Math.ceil((T0 + 12 * HOUR) / MIN) * MIN;
    const before = await f.parentA.query(api.volunteer.openJobs, { asOf: quiet });
    expect(before.nextChangeAt! - quiet).toBeGreaterThan(HOUR);
    expect(await argumentSets(f, quiet)).toBe(1);
    // An hour with one slot ending in it: exactly one more set of arguments.
    const start = T0 + 30 * MIN;
    const open = await f.parentA.query(api.volunteer.openJobs, { asOf: start });
    const mine = await f.parentA.query(api.volunteer.mySignups, { asOf: start });
    const moments = new Set<number>();
    const inWindow = (moment: number) => { const rounded = Math.ceil(moment / MIN) * MIN; if (rounded > start && rounded <= start + HOUR) moments.add(rounded); };
    for (const slot of open.lists.flatMap(l => l.slots).concat(open.events.flatMap(g => g.jobs.flatMap(j => j.slots)))) { inWindow(slot.startsAt); if (slot.mine && slot.cancelBy !== null) inWindow(slot.cancelBy + 1); }
    for (const row of mine) { inWindow(row.endsAt); inWindow(row.cancelBy + 1); }
    const busy = await argumentSets(f, start);
    expect(moments.size).toBeGreaterThan(0);
    expect(busy).toBe(1 + moments.size);
    console.info("argument sets over 60 minutes", JSON.stringify({ quietHour: 1, hourWithBoundaries: busy, boundariesInIt: moments.size, before: "one new set every minute (60 in an hour)" }));
  }, 30_000);
});

/**
 * A season with more still ahead than one read looks at: one list with `slotCount` slots, one by one hour (soonest first), and `eventCount`
 * whole-team events, each with one job, one hour apart. The Parent holds the first and a far-ahead slot and event job of each.
 */
async function crowded(slotCount: number, eventCount: number) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const authCoach = await ctx.db.insert("users", { email: "c@synthetic.test" });
    const coach = await ctx.db.insert("appUsers", { authUserId: authCoach, email: "c@synthetic.test", name: "C", role: "coach", travelLead: false, financialEdit: false, active: true });
    const auth = await ctx.db.insert("users", { email: "p@synthetic.test" });
    const parent = await ctx.db.insert("appUsers", { authUserId: auth, email: "p@synthetic.test", name: "P", role: "parent", travelLead: false, financialEdit: false, active: true });
    const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: Date.now() + DAY });
    const season = await ctx.db.insert("seasons", { name: "S", year: 2026, status: "active", startsAt: 0, endsAt: T0 + 900 * DAY, permissionVersion: "DRAFT", createdBy: coach });
    const student = await ctx.db.insert("students", { seasonId: season, legalName: "s", preferredName: "s", email: "s@synthetic.test", subteam: "Other", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("familyLinks", { parentUserId: parent, studentId: student, seasonId: season, active: true, createdBy: coach });
    const list = await ctx.db.insert("volunteerJobs", { seasonId: season, kind: "list", title: "Long list", capacity: 2, createdBy: coach, createdAt: T0 });
    const listSlots: Id<"volunteerSlots">[] = [];
    for (let i = 0; i < slotCount; i++) listSlots.push(await ctx.db.insert("volunteerSlots", { jobId: list, seasonId: season, kind: "day", startsAt: T0 + (i + 1) * HOUR, endsAt: T0 + (i + 1) * HOUR + 30 * MIN, allDay: false, capacity: 2, filled: 0 }));
    const eventJobs: { job: Id<"volunteerJobs">; slot: Id<"volunteerSlots"> }[] = [];
    for (let i = 0; i < eventCount; i++) {
      const startsAt = T0 + (i + 1) * HOUR;
      const event = await ctx.db.insert("events", { seasonId: season, name: `Event ${i}`, type: "Team", startsAt, endsAt: startsAt + 30 * MIN, destination: "Site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "everyone" });
      const job = await ctx.db.insert("volunteerJobs", { seasonId: season, kind: "eventJob", eventId: event, title: `Job ${i}`, capacity: 2, createdBy: coach, createdAt: T0 });
      eventJobs.push({ job, slot: await ctx.db.insert("volunteerSlots", { jobId: job, seasonId: season, eventId: event, kind: "event", allDay: false, capacity: 2, filled: 0 }) });
    }
    const hold = async (slotId: Id<"volunteerSlots">, jobId: Id<"volunteerJobs">) => { await ctx.db.insert("volunteerSignups", { slotId, jobId, userId: parent, createdAt: T0 - HOUR }); };
    await hold(listSlots[0], list);
    await hold(listSlots[slotCount - 1], list);
    await hold(eventJobs[0].slot, eventJobs[0].job);
    await hold(eventJobs[eventCount - 1].slot, eventJobs[eventCount - 1].job);
    return { auth, session };
  });
  return t.withIdentity({ subject: `${ids.auth}|${ids.session}` });
}

describe("Parent volunteer reads: a crowded season is cut soonest-first, and says so", () => {
  const measure = async (parent: Awaited<ReturnType<typeof crowded>>) => {
    const open = await parent.run(async ctx => { const result = await ctx.runQuery(api.volunteer.openJobs, { asOf: T0 }); const m = await ctx.meta.getTransactionMetrics(); return { result, documentsRead: m.documentsRead.used, databaseQueries: m.databaseQueries.used }; });
    const mine = await parent.run(async ctx => { const result = await ctx.runQuery(api.volunteer.mySignups, { asOf: T0 }); const m = await ctx.meta.getTransactionMetrics(); return { result, documentsRead: m.documentsRead.used, databaseQueries: m.databaseQueries.used }; });
    return { open, mine };
  };

  it("at exactly the window nothing is cut and `truncated` is absent", async () => {
    const { open, mine } = await measure(await crowded(MAX_UPCOMING_SLOTS, MAX_UPCOMING_EVENTS));
    expect(open.result.truncated).toBeUndefined();
    expect(open.result.lists[0].slots).toHaveLength(MAX_UPCOMING_SLOTS);
    expect(open.result.events).toHaveLength(MAX_UPCOMING_EVENTS);
    expect(mine.result.map(row => row.title)).toEqual(expect.arrayContaining(["Long list", "Job 0", `Job ${MAX_UPCOMING_EVENTS - 1}`]));
    console.info("reads at the window (not cut)", JSON.stringify({ openJobs: { documentsRead: open.documentsRead, databaseQueries: open.databaseQueries }, mySignups: { documentsRead: mine.documentsRead, databaseQueries: mine.databaseQueries } }));
  }, 120_000);

  it("past the window keeps the soonest rows, sets `truncated`, keeps nextChangeAt inside the window and stays under the read bound", async () => {
    const { open, mine } = await measure(await crowded(MAX_UPCOMING_SLOTS + 50, MAX_UPCOMING_EVENTS + 50));
    expect(open.result.truncated).toBe(true);
    const slots = open.result.lists[0].slots;
    expect(slots).toHaveLength(MAX_UPCOMING_SLOTS);
    expect(slots[0].startsAt).toBe(T0 + HOUR);
    expect(slots[slots.length - 1].startsAt).toBe(T0 + MAX_UPCOMING_SLOTS * HOUR);        // the farthest-future 50 are the ones left out
    expect(open.result.events).toHaveLength(MAX_UPCOMING_EVENTS);
    expect(open.result.events[0].event.name).toBe("Event 0");
    expect(open.result.events[open.result.events.length - 1].event.name).toBe(`Event ${MAX_UPCOMING_EVENTS - 1}`);
    // The first change is the first slot start (T0 + 1 h), inside the window.
    expect(open.result.nextChangeAt).toBe(T0 + HOUR);
    // mySignups keeps the sign-ups inside the window and leaves out the ones beyond it.
    const titles = mine.result.map(row => row.title);
    expect(titles).toContain("Job 0");
    expect(titles).not.toContain(`Job ${MAX_UPCOMING_EVENTS + 49}`);
    expect(mine.result.filter(row => row.title === "Long list").map(row => row.startsAt)).toEqual([T0 + HOUR]);
    // Reads at (and past) the cap stay under a stated bound: 4,096 queries and 16,384 documents are Convex's per-transaction limits.
    console.info("reads past the window (cut)", JSON.stringify({ openJobs: { documentsRead: open.documentsRead, databaseQueries: open.databaseQueries }, mySignups: { documentsRead: mine.documentsRead, databaseQueries: mine.databaseQueries } }));
    expect(open.documentsRead).toBeLessThan(2_000);
    expect(open.databaseQueries).toBeLessThan(2_400);
    expect(mine.documentsRead).toBeLessThan(2_000);
    expect(mine.databaseQueries).toBeLessThan(2_400);
  }, 120_000);
});
