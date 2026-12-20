/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { addDays, weekdayOf } from "./lib/seriesRecurrence";
import { chicagoDate } from "./lib/calendarDates";
import { boundaryDeadline, watchBoundary } from "../src/lib/useServerBoundary";

/**
 * Efficiency P2-2: Mentor Home reads only invitations whose event has not ended (eventMentorInvites.eventEndsAt) and returns a
 * server boundary (nextChangeAt) instead of depending on a ticking minute. Synthetic data only; fake time starts 2026-11-10 (season
 * started 2026-09-01).
 */
const modules = import.meta.glob("./**/*.ts");
const MINUTE = 60_000, HOUR = 3_600_000, DAY = 24 * HOUR;
const START = Date.parse("2026-11-10T18:00:00Z");
afterEach(() => vi.useRealTimers());

async function fixture() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(START);
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    async function account(name: string, role: Doc<"appUsers">["role"], extra: Partial<Doc<"appUsers">> = {}) {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid` });
      const id = await ctx.db.insert("appUsers", { authUserId: auth, name, email: `${name}@example.invalid`, role, travelLead: false, financialEdit: false, active: true, ...extra });
      return { auth, id };
    }
    const coach = await account("ie-coach", "coach");
    const mentor = await account("ie-mentor", "mentor", { subteams: ["Build"] });
    const second = await account("ie-second", "mentor", { subteams: ["Build"] });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, startsAt: Date.parse("2026-09-01T05:00:00Z"), status: "active", permissionVersion: "DRAFT", createdBy: coach.id });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    return { coach, mentor, second, season };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|session` });
  const eventFields = (name: string, endsAt: number, extra: Partial<Doc<"events">> = {}) => ({
    seasonId: ids.season, name, type: "Team" as const, startsAt: endsAt - HOUR, endsAt, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0,
    signupMode: "assigned" as const, allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "mentorsOnly" as const, mandatory: false, ...extra,
  });
  const invite = (eventId: Id<"events">, endsAt: number | undefined, status: "invited" | "accepted" | "declined" = "invited", mentorUserId = ids.mentor.id) =>
    t.run(ctx => ctx.db.insert("eventMentorInvites", { eventId, mentorUserId, source: "individual", status, invitedBy: ids.coach.id, createdAt: 1, ...(endsAt === undefined ? {} : { eventEndsAt: endsAt }) }));
  /** An event with an invitation for the Mentor. `stamp`: the stored end time ("exact", none, or a given number). */
  const seed = async (name: string, endsOffset: number, opts: { stamp?: "exact" | "none" | number; status?: "invited" | "accepted" | "declined"; archived?: boolean } = {}) => {
    const endsAt = START + endsOffset;
    const eventId = await t.run(ctx => ctx.db.insert("events", eventFields(name, endsAt, { archived: opts.archived ?? endsOffset < 0 })));
    const stamp = opts.stamp ?? "exact";
    const inviteId = await invite(eventId, stamp === "none" ? undefined : stamp === "exact" ? endsAt : stamp, opts.status);
    return { eventId, inviteId, endsAt };
  };
  const home = (asOf = Date.now()) => as(ids.mentor).query(api.mentorHome.mentorHome, { asOf });
  const measured = async () => as(ids.mentor).run(async ctx => {
    const result = await ctx.runQuery(api.mentorHome.mentorHome, { asOf: Date.now() });
    return { result, documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used };
  });
  return { t, ids, as, seed, invite, home, measured, eventFields };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const titles = (rows: { title: string }[]) => rows.map(row => row.title);

describe("mentorHome reads only invitations for events that have not ended", () => {
  it("reads at most ~60 documents behind 450 past invitations, with the same visible result", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let i = 0; i < 450; i++) {
        const endsAt = START - 2 * HOUR - i * HOUR;
        const eventId = await ctx.db.insert("events", f.eventFields(`Past ${i}`, endsAt, { archived: true }));
        await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: f.ids.mentor.id, source: "individual", status: i % 2 ? "invited" : "accepted", invitedBy: f.ids.coach.id, createdAt: 1, eventEndsAt: endsAt });
      }
    });
    await f.seed("Soon", 2 * HOUR); await f.seed("Later", 3 * DAY, { status: "accepted" }); await f.seed("Much later", 20 * DAY);
    const { result, documentsRead } = await f.measured();
    expect(titles(result.pendingInvites)).toEqual(["Soon", "Much later"]);
    expect(titles(result.scheduled)).toEqual(["Later"]);
    expect(result.truncated).toBe(false);
    expect(documentsRead).toBeLessThanOrEqual(60);
  });

  it("still shows the same meetings when every row is from before the end time was stored (no backfill)", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let i = 0; i < 40; i++) {
        const eventId = await ctx.db.insert("events", f.eventFields(`Past ${i}`, START - 2 * HOUR - i * HOUR, { archived: true }));
        await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: f.ids.mentor.id, source: "individual", status: "invited", invitedBy: f.ids.coach.id, createdAt: 1 });
      }
    });
    await f.seed("Soon", 2 * HOUR, { stamp: "none" }); await f.seed("Later", 3 * DAY, { stamp: "none", status: "accepted" });
    const result = await f.home();
    expect(titles(result.pendingInvites)).toEqual(["Soon"]);
    expect(titles(result.scheduled)).toEqual(["Later"]);
  });

  // The same answer the old read (every row, newest first, current ones kept) gave, case by case.
  it.each([
    { name: "stamped, event still ahead", offset: 2 * HOUR, stamp: "exact", visible: true },
    { name: "not stamped (older row), event still ahead", offset: 2 * HOUR, stamp: "none", visible: true },
    { name: "stamped, event ended and archived", offset: -2 * HOUR, stamp: "exact", visible: false },
    { name: "not stamped, event ended and archived", offset: -2 * HOUR, stamp: "none", visible: false },
    { name: "stamped ahead but the event has since ended (stale value is never read as current)", offset: -2 * HOUR, stamp: START + HOUR, visible: false },
    { name: "stamped in the past but the event is still ahead (a stale value; the upcoming-events read still finds its invitation)", offset: 2 * HOUR, stamp: START - HOUR, visible: true },
    { name: "declined, event still ahead", offset: 2 * HOUR, stamp: "exact", status: "declined", visible: false },
  ] as const)("$name: visible = $visible", async ({ offset, stamp, visible, ...rest }) => {
    const f = await fixture();
    await f.seed("Case", offset, { stamp, status: "status" in rest ? rest.status : "invited" });
    const result = await f.home();
    expect(titles(result.pendingInvites).includes("Case")).toBe(visible);
  });

  it("does not read unstamped rows from before the season began (past seasons' invitations cost nothing)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START);
    const t = createTest(schema, modules);
    const ids = await t.run(async ctx => {
      const authCoach = await ctx.db.insert("users", { email: "old-coach@example.invalid" }), authMentor = await ctx.db.insert("users", { email: "old-mentor@example.invalid" });
      const coach = await ctx.db.insert("appUsers", { authUserId: authCoach, name: "old-coach", email: "old-coach@example.invalid", role: "coach", travelLead: false, financialEdit: false, active: true });
      const mentor = await ctx.db.insert("appUsers", { authUserId: authMentor, name: "old-mentor", email: "old-mentor@example.invalid", role: "mentor", travelLead: false, financialEdit: false, active: true, subteams: ["Build"] });
      const oldSeason = await ctx.db.insert("seasons", { name: "Synthetic 2025–26", year: 2026, startsAt: Date.parse("2025-09-01T05:00:00Z"), status: "archived", permissionVersion: "DRAFT", createdBy: coach });
      for (let i = 0; i < 120; i++) {
        const eventId = await ctx.db.insert("events", { seasonId: oldSeason, name: `Old ${i}`, type: "Team", startsAt: START - 200 * DAY, endsAt: START - 200 * DAY + HOUR, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "assigned", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: true, audienceKind: "mentorsOnly", mandatory: false });
        await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: mentor, source: "individual", status: "invited", invitedBy: coach, createdAt: 1 });
      }
      await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, startsAt: Date.parse("2026-09-01T05:00:00Z"), status: "active", permissionVersion: "DRAFT", createdBy: coach });
      return { authMentor };
    });
    const read = await t.withIdentity({ subject: `${ids.authMentor}|session` }).run(async ctx => {
      const result = await ctx.runQuery(api.mentorHome.mentorHome, { asOf: Date.now() });
      return { result, documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used };
    });
    expect(read.result.pendingInvites).toEqual([]);
    expect(read.documentsRead).toBeLessThanOrEqual(30);
  });
});

describe("every writer keeps eventEndsAt in step with the event's end", () => {
  const stamped = (f: Fixture) => f.t.run(async ctx => {
    const rows = await ctx.db.query("eventMentorInvites").take(500);
    return Promise.all(rows.map(async row => ({ row, endsAt: (await ctx.db.get(row.eventId))!.endsAt })));
  });
  const expectInStep = async (f: Fixture, expectedRows: number) => {
    const rows = await stamped(f);
    expect(rows).toHaveLength(expectedRows);
    for (const { row, endsAt } of rows) expect(row.eventEndsAt).toBe(endsAt);
  };
  const createArgs = (startsAt: number, endsAt: number, extra: Record<string, unknown> = {}) => ({ name: "Writer path event", type: "Team" as const, startsAt, endsAt, destination: "Synthetic venue", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open" as const, allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [], ...extra });
  const template = { type: "Team" as const, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false };
  const drain = async (f: Fixture) => { for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(5_000); await f.t.finishInProgressScheduledFunctions(); } };

  const writers: { name: string; run: (f: Fixture) => Promise<number> }[] = [
    { name: "admin.createEvent (a new event with invited Mentors)", run: async f => {
      await f.as(f.ids.coach).mutation(api.admin.createEvent, createArgs(START + 2 * HOUR, START + 3 * HOUR, { mentorInviteUserIds: [f.ids.mentor.id, f.ids.second.id] }));
      return 2;
    } },
    { name: "mentorInvites.addMentorInvites (a Coach invites more Mentors)", run: async f => {
      const { eventId } = await f.seed("Existing", 3 * HOUR);
      await f.as(f.ids.coach).mutation(api.mentorInvites.addMentorInvites, { eventId, mentorUserIds: [f.ids.second.id] });
      return 2;
    } },
    { name: "mentorMeetings.signUp (self sign-up, also series sign-ups)", run: async f => {
      const eventId = await f.t.run(ctx => ctx.db.insert("events", f.eventFields("Open", START + 3 * HOUR, { audienceKind: "everyone", signupMode: "open" })));
      await f.as(f.ids.mentor).mutation(api.mentorMeetings.signUp, { eventId });
      return 1;
    } },
    { name: "eventCalendar.update (event edit, moved later)", run: async f => {
      const { eventId } = await f.seed("Edit me", 3 * HOUR, { stamp: "none" });
      await f.as(f.ids.coach).mutation(api.eventCalendar.update, { eventId, endsAt: START + 2 * DAY });
      return 1;
    } },
    { name: "eventCalendar.update (event edit, moved earlier)", run: async f => {
      const { eventId } = await f.seed("Edit me", 5 * HOUR);
      await f.as(f.ids.coach).mutation(api.eventCalendar.update, { eventId, startsAt: START + HOUR, endsAt: START + 2 * HOUR });
      return 1;
    } },
    { name: "eventCalendar.applyObserved (Team Calendar sync)", run: async f => {
      const { eventId } = await f.seed("Synced", 3 * HOUR);
      await f.t.run(ctx => ctx.db.patch(eventId, { calendarChoice: "create", calendarSyncState: "synced", calendarRevision: 1 }));
      await f.t.run(ctx => ctx.db.insert("eventCalendarClaims", { eventId, calendarEventId: "cal_invite_ends" } as never));
      await f.t.mutation(internal.eventCalendar.applyObserved, { eventId: "cal_invite_ends", title: "Moved", location: "Venue", start: START + HOUR, end: START + 6 * HOUR, allDay: false, recurring: false, cancelled: false, etag: "e2", providerUpdatedAt: 5, description: "" });
      return 1;
    } },
    { name: "mentorMeetings.editMeeting (a Mentor edits their own meeting)", run: async f => {
      const eventId = await f.as(f.ids.mentor).mutation(api.mentorMeetings.createMeeting, { name: "Mentor night", startsAt: START + 2 * HOUR, endsAt: START + 3 * HOUR, destination: "Lab", audienceKind: "everyone", mentorInviteUserIds: [f.ids.second.id] });
      await f.as(f.ids.mentor).mutation(api.mentorMeetings.editMeeting, { eventId, endsAt: START + 4 * HOUR });
      return 1;
    } },
    { name: "eventSeries.create then editOccurrence and editFuture (a series' meetings)", run: async f => {
      const startDate = addDays(chicagoDate(START), 1);
      const { seriesId } = await f.as(f.ids.coach).mutation(api.eventSeries.create, { name: "Weekly", ...template, audienceKind: "everyone", mandatory: false, mentorInviteUserIds: [f.ids.mentor.id], rule: { startDate, weekdays: [weekdayOf(startDate)], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120 } });
      await drain(f);
      const events = (await f.t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId)).take(20))).sort((a, b) => a.startsAt - b.startsAt);
      await f.as(f.ids.coach).mutation(api.eventSeries.editOccurrence, { eventId: events[1]._id, endsAt: events[1].endsAt + HOUR });
      await f.as(f.ids.coach).mutation(api.eventSeries.editFuture, { seriesId, fromKey: events[3].seriesOccurrenceKey!, durationMinutes: 240 });
      await drain(f);
      return events.length;
    } },
  ];
  it.each(writers)("$name", async writer => {
    const f = await fixture();
    const expectedRows = await writer.run(f);
    await expectInStep(f, expectedRows);
  });

  it("moves an invitation out of Mentor Home when its event ends, and the archive stamps rows that never had a value", async () => {
    const f = await fixture();
    const { eventId, inviteId } = await f.seed("Ends soon", 30 * MINUTE, { stamp: "none" });
    expect(titles((await f.home()).pendingInvites)).toEqual(["Ends soon"]);
    vi.setSystemTime(START + 31 * MINUTE);
    await f.t.mutation(internal.eventArchive.atEnd, { eventId, endsAt: START + 30 * MINUTE });
    expect((await f.t.run(ctx => ctx.db.get(inviteId)))!.eventEndsAt).toBe(START + 30 * MINUTE);
    expect(titles((await f.home()).pendingInvites)).toEqual([]);
  });
});

describe("nextChangeAt and the browser's arguments", () => {
  /** What the browser does: ask with the current boundary time, then move it on to the clock once the server's boundary passes. */
  async function minutes<T extends { nextChangeAt?: number }>(ask: (asOf: number) => Promise<T>, spanMinutes: number) {
    const asked: number[] = [];
    let at = Date.now();
    let stop = () => {};
    let pending: Promise<void> = Promise.resolve();
    const arm = async () => {
      const asOf = Math.floor(at / MINUTE) * MINUTE;
      if (!asked.includes(asOf)) asked.push(asOf);
      const answer = await ask(asOf);
      stop();
      stop = watchBoundary(boundaryDeadline(at, answer.nextChangeAt), now => { at = now; pending = arm(); });
    };
    await arm();
    for (let i = 0; i < spanMinutes; i++) { vi.advanceTimersByTime(MINUTE); await pending }
    stop();
    return asked;
  }

  it("Mentor Home: 60 minutes make at most 2 argument sets, and one when nothing ends", async () => {
    const f = await fixture();
    await f.seed("Ends in 20 minutes", 20 * MINUTE + 17_000); await f.seed("Tomorrow", DAY + 5 * HOUR);
    const asked = await minutes(asOf => f.home(asOf), 60);
    expect(asked.length).toBeLessThanOrEqual(2);
    const first = await f.home(START);
    expect(first.nextChangeAt).toBe(Math.floor((START + 20 * MINUTE + 17_000) / MINUTE) * MINUTE + MINUTE);
    const f2 = await fixture();
    await f2.seed("Tomorrow", DAY + 5 * HOUR);
    expect((await minutes(asOf => f2.home(asOf), 60)).length).toBe(1);
  });

  /** An open Timeclock session ending at `ends`, with one student clocked in (Build: shown to the Mentor; Electrical: not). */
  const openSession = (f: Fixture, ends: number, subteam: "Build" | "Electrical" | null) => f.t.run(async ctx => {
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: `open-${ends}-${subteam}`, title: "open", allDay: false, scheduledStart: START - HOUR, scheduledEnd: ends, cancelled: false, observedAt: START - HOUR, revision: 1, needsReview: false });
    const sessionId = await ctx.db.insert("timeclockSessions", { seasonId: f.ids.season, occurrenceId, state: "open", scheduledStart: START - HOUR, scheduledEnd: ends, effectiveEnd: ends, extensionMs: 0, revision: 1, openedAt: START - HOUR, openedBy: f.ids.coach.id, needsReview: false });
    if (subteam) {
      const studentId = await ctx.db.insert("students", { seasonId: f.ids.season, legalName: `Synthetic ${subteam} ${ends}`, preferredName: `Student ${subteam}`, email: `s${ends}${subteam}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: true, roomCategory: "Boys", allergies: { state: "none" }, medications: { state: "none" } });
      await ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt: START - 30 * MINUTE, openedBy: f.ids.coach.id, openCommandKey: `k-${sessionId}`, scheduleRevision: 1 });
    }
  });
  const here = (f: Fixture, asOf: number) => f.as(f.ids.mentor).query(api.mentorClockedIn.mySubteamClockedIn, { asOf });

  it("who is here: 60 minutes make at most 2 argument sets", async () => {
    const f = await fixture();
    const ends = START + 25 * MINUTE;
    await openSession(f, ends, "Build");
    // A session ending exactly on the minute is closed from that minute on (now >= end), so the boundary is the end itself.
    expect((await here(f, START)).nextChangeAt).toBe(ends);
    const asked = await minutes(asOf => here(f, asOf), 60);
    expect(asked.length).toBeLessThanOrEqual(2);
    expect((await here(f, ends)).totalCount).toBe(0);
    expect((await here(f, ends - MINUTE)).totalCount).toBe(1);
  });

  it("who is here: a session ending mid-minute is closed from the next minute", async () => {
    const f = await fixture();
    const ends = START + 25 * MINUTE + 17_000;
    await openSession(f, ends, "Build");
    expect((await here(f, START)).nextChangeAt).toBe(START + 26 * MINUTE);
    expect((await here(f, START + 26 * MINUTE)).totalCount).toBe(0);
  });

  it("who is here: a session that shows nobody to this Mentor does not set the boundary", async () => {
    const f = await fixture();
    await openSession(f, START + 10 * MINUTE, "Electrical"); // the Mentor is Build only
    await openSession(f, START + 12 * MINUTE, null); // nobody clocked in
    await openSession(f, START + 40 * MINUTE, "Build");
    const answer = await here(f, START);
    expect(answer.totalCount).toBe(1);
    expect(answer.nextChangeAt).toBe(START + 40 * MINUTE);
    // With no listed student at all, only the day change bounds the answer.
    const g = await fixture();
    await openSession(g, START + 10 * MINUTE, "Electrical");
    const idle = await here(g, START);
    expect(idle.totalCount).toBe(0);
    expect(idle.nextChangeAt).toBeGreaterThan(START + 2 * HOUR);
  });

  it("Mentor Home: a meeting this Mentor is not shown does not set the boundary", async () => {
    const f = await fixture();
    const seriesId = await f.t.run(ctx => ctx.db.insert("eventSeries", {
      seasonId: f.ids.season, createdBy: f.ids.mentor.id, createdAt: 1, name: "My nights", status: "active", origin: "created",
      template: { type: "Team", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, audienceKind: "everyone", mandatory: false },
      localStartTime: "18:00", durationMinutes: 60, weekdays: [2], intervalWeeks: 1, startDate: "2026-11-10", timeZone: "America/Chicago", templateRevision: 1,
    }));
    // A Coach made one meeting of the Mentor's series required and Electrical-only: it is read, but this Mentor (Build) is not shown it.
    await f.t.run(ctx => ctx.db.insert("events", f.eventFields("Coach-only night", START + HOUR, { seriesId, seriesOccurrenceKey: "2026-11-10", signupMode: "open", mandatory: true, audienceKind: "subteams", audienceSubteams: ["Electrical"] })));
    await f.seed("Shown", 5 * HOUR);
    const answer = await f.home();
    expect(titles(answer.pendingInvites)).toEqual(["Shown"]);
    expect(titles([...answer.created, ...answer.signUpAvailable, ...answer.scheduled])).toEqual([]);
    expect(answer.nextChangeAt).toBe(START + 5 * HOUR + MINUTE);
  });
});

/** Efficiency P2-2 review fix M-1: invitations from before eventEndsAt existed are stamped by the sweep, no manual run. */
describe("stamping invitations that never got an end time", () => {
  const drain = async (f: Fixture) => { for (let i = 0; i < 60; i++) { vi.advanceTimersByTime(5_000); await f.t.finishInProgressScheduledFunctions(); } };
  /** `count` past events (ended, archived) each with one unstamped invitation for the Mentor. */
  const legacy = (f: Fixture, count: number, from = 0) => f.t.run(async ctx => {
    for (let i = from; i < from + count; i++) {
      const eventId = await ctx.db.insert("events", f.eventFields(`Past ${i}`, START - 2 * HOUR - i * HOUR, { archived: true }));
      await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: f.ids.mentor.id, source: "individual", status: i % 2 ? "invited" : "accepted", invitedBy: f.ids.coach.id, createdAt: 1 });
    }
  });
  const unstampedCount = (f: Fixture) => f.t.run(async ctx => (await ctx.db.query("eventMentorInvites").withIndex("by_eventEndsAt", q => q.eq("eventEndsAt", undefined)).take(1000)).length);
  /** Documents the sweep's probe reads (the same query as eventArchive.sweep runs). */
  const probeReads = (f: Fixture) => f.t.run(async ctx => {
    const row = await ctx.db.query("eventMentorInvites").withIndex("by_eventEndsAt", q => q.eq("eventEndsAt", undefined)).first();
    return { found: row !== null, documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used };
  });
  const scheduledCount = (f: Fixture) => f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").take(50)).length);

  it("stamps 250 unstamped invitations in batches of 100, each from its event's end", async () => {
    const f = await fixture();
    await legacy(f, 250);
    expect(await unstampedCount(f)).toBe(250);
    expect(await f.t.mutation(internal.eventArchive.stampInviteEnds, {})).toBe(100);
    expect(await unstampedCount(f)).toBe(150);
    expect(await f.t.mutation(internal.eventArchive.stampInviteEnds, {})).toBe(100);
    expect(await f.t.mutation(internal.eventArchive.stampInviteEnds, {})).toBe(50);
    expect(await f.t.mutation(internal.eventArchive.stampInviteEnds, {})).toBe(0);
    const wrong = await f.t.run(async ctx => (await ctx.db.query("eventMentorInvites").take(300)).filter(row => row.eventEndsAt === undefined).length);
    expect(wrong).toBe(0);
    const rows = await f.t.run(async ctx => Promise.all((await ctx.db.query("eventMentorInvites").take(300)).map(async row => [row.eventEndsAt, (await ctx.db.get(row.eventId))!.endsAt] as const)));
    for (const [stamp, endsAt] of rows) expect(stamp).toBe(endsAt);
  });

  it("the hourly sweep starts the stamping and it repeats itself until none are left", async () => {
    const f = await fixture();
    await legacy(f, 250);
    await f.t.mutation(internal.eventArchive.sweep, {});
    await drain(f);
    expect(await unstampedCount(f)).toBe(0);
  });

  it("an invitation whose event is gone leaves the unstamped set (stamped 0) and Mentor Home never shows it", async () => {
    const f = await fixture();
    const gone = await f.seed("Gone", -3 * HOUR, { stamp: "none" });
    await f.t.run(ctx => ctx.db.delete(gone.eventId));
    await f.seed("Soon", 2 * HOUR, { stamp: "none" });
    expect(await f.t.mutation(internal.eventArchive.stampInviteEnds, {})).toBe(2);
    expect((await f.t.run(ctx => ctx.db.get(gone.inviteId)))!.eventEndsAt).toBe(0);
    expect(await unstampedCount(f)).toBe(0);
    const result = await f.home();
    expect(titles(result.pendingInvites)).toEqual(["Soon"]);
    expect(result.truncated).toBe(false);
  });

  it("an idle sweep adds one indexed probe that reads no document, and schedules nothing", async () => {
    const f = await fixture();
    await f.seed("Soon", 2 * HOUR); await f.seed("Later", 3 * DAY, { status: "accepted" });
    await f.t.run(async ctx => {
      for (let i = 0; i < 300; i++) {
        const endsAt = START - 2 * HOUR - i * HOUR;
        const eventId = await ctx.db.insert("events", f.eventFields(`Past ${i}`, endsAt, { archived: true }));
        await ctx.db.insert("eventMentorInvites", { eventId, mentorUserId: f.ids.mentor.id, source: "individual", status: "invited", invitedBy: f.ids.coach.id, createdAt: 1, eventEndsAt: endsAt });
      }
    });
    // 302 stamped invitations: the probe finds nothing and reads 0 documents (the sweep's other reads are unchanged), and nothing is scheduled.
    const idle = await probeReads(f);
    expect(idle).toEqual({ found: false, documentsRead: 0 });
    expect(await f.t.mutation(internal.eventArchive.sweep, {})).toBe(0);
    expect(await scheduledCount(f)).toBe(0);
    // One unstamped invitation: the probe reads that one document and the sweep schedules the stamping.
    await f.seed("Old", -3 * HOUR, { stamp: "none" });
    expect(await probeReads(f)).toEqual({ found: true, documentsRead: 1 });
    await f.t.mutation(internal.eventArchive.sweep, {});
    expect(await scheduledCount(f)).toBe(1);
  });

  it("after stamping, a Mentor with 450 legacy past invitations reads at most ~60 documents, with the same visible result", async () => {
    const f = await fixture();
    await legacy(f, 450);
    await f.seed("Soon", 2 * HOUR, { stamp: "none" }); await f.seed("Later", 3 * DAY, { stamp: "none", status: "accepted" }); await f.seed("Much later", 20 * DAY, { stamp: "none" });
    const before = await f.measured();
    await f.t.mutation(internal.eventArchive.sweep, {});
    await drain(f);
    expect(await unstampedCount(f)).toBe(0);
    const after = await f.measured();
    expect(titles(after.result.pendingInvites)).toEqual(["Soon", "Much later"]);
    expect(titles(after.result.scheduled)).toEqual(["Later"]);
    expect(after.result).toEqual(before.result);
    expect(after.result.truncated).toBe(false);
    expect(after.documentsRead).toBeLessThanOrEqual(60);
  });
});
