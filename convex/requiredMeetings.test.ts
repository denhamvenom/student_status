/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { choiceForKey, withChoiceFrom } from "./lib/requiredChoice";
import { HOUR_MS } from "./lib/timeclock";
import { emptyAssistantScopes } from "../shared/assistant-keys";
import { alignEventOccurrence } from "./timeclock";

// Owner decision December 28, 2026: a Coach chooses whether one, later or all meetings of a series count as Required. All data is synthetic.
const modules = import.meta.glob("./**/*.ts");
const NOW = Date.parse("2026-11-10T12:00:00-06:00"); // Tuesday, a Required weekday until kickoff on January 9, 2027
const TITLE = "Synthetic shop night", ENTRY = "syntheticentry01";
/** 6 to 8 PM in Chicago (standard time). */
const evening = (date: string) => Date.parse(`${date}T18:00:00-06:00`);

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW); vi.stubGlobal("fetch", () => Promise.reject(new Error("No network in tests."))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor" | "student" | "parent", travelLead = false) => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead, financialEdit: false, active: true }) };
    };
    const coach = await account("coach", "coach"), coach2 = await account("coach2", "coach"), lead = await account("lead", "mentor", true), mentor = await account("mentor", "mentor"), member = await account("student", "student"), parent = await account("parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const student = await ctx.db.insert("students", { seasonId: season, userId: member.user, legalName: "Synthetic Student", preferredName: "Synthetic", firstName: "Synthetic", lastName: "Student", structuredNameReviewed: true, email: "s@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    await ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "synthetic", timezone: "America/Chicago", generation: 1 });
    return { coach, coach2, lead, mentor, member, parent, season, student };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids, coach: as(ids.coach), coach2: as(ids.coach2), lead: as(ids.lead), mentor: as(ids.mentor), member: as(ids.member), parent: as(ids.parent) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Who = "coach" | "lead" | "mentor" | "member" | "parent";
type Scope = "this" | "thisAndLater" | "series";

const template = { type: "Team" as "Team" | "Outreach" | "Fundraiser", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false };
type Extra = { name?: string; type?: "Team" | "Outreach" | "Fundraiser"; isOutreach?: boolean; countsRequired?: boolean; audienceKind?: "everyone" | "subteams" | "students" | "mentorsOnly"; audienceSubteams?: string[]; audienceStudentIds?: Id<"students">[]; mentorInviteUserIds?: Id<"appUsers">[] };
const create = (f: Fixture, date: string, extra: Extra = {}, who: "coach" | "lead" = "coach") => f[who].mutation(api.admin.createEvent, { name: TITLE, ...template, startsAt: evening(date), endsAt: evening(date) + 2 * HOUR_MS, signupMode: "open", requirements: [], audienceKind: "everyone", ...extra });
const tuesdays = { startDate: "2026-11-10", weekdays: [2], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120 };
async function drain(f: Fixture, ms = 0) { for (let i = 0; i < 60; i++) { if (ms || i < 40) vi.advanceTimersByTime(ms); await f.t.finishInProgressScheduledFunctions(); } }
async function series(f: Fixture, extra: Extra & { rule?: typeof tuesdays & { untilDate?: string; count?: number } } = {}, who: "coach" | "lead" | "mentor" = "coach") {
  const { seriesId } = await f[who].mutation(api.eventSeries.create, { name: TITLE, ...template, audienceKind: "everyone", rule: tuesdays, ...extra });
  await drain(f);
  return seriesId;
}
const doc = async (f: Fixture, id: Id<"events">) => (await f.t.run(ctx => ctx.db.get(id)))!;
const rows = (f: Fixture, seriesId: Id<"eventSeries">) => f.t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId)).take(200));
const details = async (f: Fixture, eventId: Id<"events">, who: Who = "coach") => (await f[who].query(api.requiredMeetings.forEvent, { eventId }))!;
const set = (f: Fixture, eventId: Id<"events">, required: boolean, scope: Scope, who: Who = "coach") => f[who].mutation(api.requiredMeetings.setForEvent, { eventId, required, scope });
const counts = async (f: Fixture, list: Doc<"events">[]) => Promise.all(list.map(async row => (await details(f, row._id)).required));
const jobs = (f: Fixture) => f.t.run(ctx => ctx.db.query("requiredChoiceJobs").take(20));
/** The event is on Team Calendar as ENTRY: its VenomTime row becomes Team Calendar's. */
const connect = (f: Fixture, eventId: Id<"events">) => f.t.run(async ctx => {
  await ctx.db.insert("eventCalendarClaims", { calendarEventId: ENTRY, eventId });
  await ctx.db.patch(eventId, { calendarChoice: "link", calendarEventId: ENTRY, calendarEtag: "synthetic", calendarSyncState: "synced", calendarRevision: 1 });
  const row = (await ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", eventId)).unique())!;
  await ctx.db.patch(row._id, { source: "calendar", sourceKey: ENTRY });
});
let keys = 0;
/** VenomTime opens the meeting at its start; `end` also closes it. */
async function open(f: Fixture, eventId: Id<"events">, end = false) {
  const row = (await f.t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", eventId)).first()))!;
  vi.setSystemTime(row.scheduledStart! + 60_000);
  const opened = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId: row._id, key: `synthetic-key-${++keys}` });
  expect(opened).toMatchObject({ ok: true });
  if (end) { vi.setSystemTime(row.scheduledEnd! + 60_000); await f.t.mutation(internal.timeclock.scheduledClose, { sessionId: opened.sessionId!, expectedRevision: 1, expectedEnd: row.scheduledEnd! }); }
  return opened.sessionId!;
}
/** What the monthly report says about a meeting, or undefined when it isn't listed. */
const inMonth = async (f: Fixture, date: string) => (await f.coach.query(api.attendanceReport.month, { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), studentId: f.ids.student })).events.find(row => row.scheduledStart === evening(date))?.required;
const transition = (f: Fixture) => f.t.run(ctx => ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.ids.season, targetName: "Next", targetCompetitionYear: 2028, targetStartDate: "2027-06-01", targetEndDate: "2028-05-31", state: "draining", open: true, revision: 1, createdBy: f.ids.coach.user, updatedBy: f.ids.coach.user, createdAt: 1, updatedAt: 1, idempotencyKey: "synthetic-transition", requestHash: "test" }));

it("a choice covers the meetings from its date to the next choice", () => {
  const whole = withChoiceFrom(undefined, "", true), later = withChoiceFrom(whole, "2026-12-01", false);
  expect(["2026-11-24", "2026-12-01", "2027-01-05"].map(key => choiceForKey(later, key))).toEqual([true, false, false]);
  expect(withChoiceFrom(later, "2026-11-24", true)).toEqual(whole);
  expect(withChoiceFrom(later, "", false)).toEqual([{ fromKey: "", required: false }]);
  expect(choiceForKey([{ fromKey: "2026-12-01", required: true }], "2026-11-24")).toBeUndefined();
});

describe("what an upcoming meeting will count as is what it counts as once held", () => {
  it.each<[string, string, boolean, Extra, boolean]>([
    ["Tuesday before kickoff on Team Calendar", "2027-01-05", true, {}, true],
    ["Monday before kickoff on Team Calendar", "2027-01-04", true, {}, false],
    ["Tuesday from kickoff on Team Calendar", "2027-01-12", true, {}, false],
    ["Monday from kickoff on Team Calendar", "2027-01-11", true, {}, true],
    ["Tuesday only in Venom Status", "2027-01-05", false, {}, false],
    ["Tuesday only in Venom Status, chosen Required", "2027-01-05", false, { countsRequired: true }, true],
    ["Monday before kickoff, chosen Required", "2027-01-04", true, { countsRequired: true }, true],
    ["Tuesday from kickoff, chosen Required", "2027-01-12", true, { countsRequired: true }, true],
    ["Monday from kickoff, chosen Not required", "2027-01-11", true, { countsRequired: false }, false],
    ["Tuesday before kickoff, chosen Not required", "2027-01-05", true, { countsRequired: false }, false],
    ["a certain subteam's Tuesday on Team Calendar", "2027-01-05", true, { audienceKind: "subteams", audienceSubteams: ["Build"] }, false],
    ["an Outreach Tuesday on Team Calendar", "2027-01-05", true, { isOutreach: true }, false],
  ])("%s", async (_name, date, onCalendar, extra, required) => {
    const f = await fixture();
    vi.setSystemTime(Date.parse("2027-01-03T12:00:00-06:00"));
    const eventId = await create(f, date, extra);
    if (onCalendar) await connect(f, eventId);
    expect([(await details(f, eventId)).required, await inMonth(f, date)]).toEqual([required, required]);
    const sessionId = await open(f, eventId);
    const page = await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: { numItems: 5, cursor: null } });
    const state = await f.t.run(ctx => ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", sessionId)).unique());
    expect([(await details(f, eventId)).required, await inMonth(f, date), page.page[0].required, state?.required]).toEqual([required, required, required, required]);
  });
});

describe("the choice on a new event or series", () => {
  it.each<[string, (f: Fixture) => Extra, string]>([
    ["an Outreach event", () => ({ type: "Outreach" }), "Outreach is never Required"],
    ["an event marked Outreach", () => ({ isOutreach: true }), "Outreach is never Required"],
    ["an event named Outreach", () => ({ name: "Synthetic outreach night" }), "Outreach is never Required"],
    ["certain subteams", () => ({ audienceKind: "subteams", audienceSubteams: ["Build"] }), "certain subteams"],
    ["certain students", f => ({ audienceKind: "students", audienceStudentIds: [f.ids.student] }), "certain students"],
    ["Mentors only", f => ({ audienceKind: "mentorsOnly", mentorInviteUserIds: [f.ids.mentor.user] }), "Mentors only"],
  ])("Required is refused for %s, and Not required is saved", async (_name, extra, message) => {
    const f = await fixture();
    await expect(create(f, "2026-11-17", { ...extra(f), countsRequired: true })).rejects.toThrow(message);
    await expect(series(f, { ...extra(f), countsRequired: true })).rejects.toThrow(message);
    expect(await f.t.run(ctx => ctx.db.query("events").take(5))).toEqual([]);
    expect((await doc(f, await create(f, "2026-11-17", { ...extra(f), countsRequired: false }))).countsRequired).toBe(false);
  });

  it("is a Coach's only: from a Travel Lead or Mentor it changes nothing, and no choice keeps today's rules", async () => {
    const f = await fixture();
    expect(await doc(f, await create(f, "2026-11-17", { countsRequired: true }, "lead"))).not.toHaveProperty("countsRequired");
    expect(await doc(f, await create(f, "2026-11-18"))).not.toHaveProperty("countsRequired");
    for (const who of ["lead", "mentor"] as const) {
      const seriesId = await series(f, { countsRequired: true, name: `${TITLE} ${who}` }, who);
      expect(await f.t.run(ctx => ctx.db.get(seriesId))).not.toHaveProperty("requiredChoices");
      expect((await rows(f, seriesId)).filter(row => row.countsRequired !== undefined)).toEqual([]);
    }
  });

  it("goes on every meeting of the series, also the ones added weeks later, and across the time change", async () => {
    const f = await fixture();
    const seriesId = await series(f, { countsRequired: true });
    vi.setSystemTime(Date.parse("2027-02-10T12:00:00-06:00"));
    await f.t.mutation(internal.eventSeries.generate, { seriesId, toKey: "2027-04-01" });
    await drain(f);
    const spring = (await rows(f, seriesId)).filter(row => row.seriesOccurrenceKey! >= "2027-03-09" && row.seriesOccurrenceKey! <= "2027-03-16");
    // Daylight saving time starts on March 14, 2027: both are at 6 PM in Chicago.
    expect(spring.map(row => [row.startsAt, row.countsRequired])).toEqual([[Date.parse("2027-03-09T18:00:00-06:00"), true], [Date.parse("2027-03-16T18:00:00-05:00"), true]]);
    expect(await counts(f, spring)).toEqual([true, true]);
  });
});

describe("who can see and change it", () => {
  it.each<[Who]>([["lead"], ["mentor"], ["member"], ["parent"]])("%s can't change it", async who => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17");
    for (const scope of ["this", "series"] as const) await expect(set(f, eventId, true, scope, who)).rejects.toThrow("permission");
    expect(await doc(f, eventId)).not.toHaveProperty("countsRequired");
    const seen = await details(f, eventId, who);
    if (who === "lead") expect(seen).toMatchObject({ canChange: false, blocker: "Only a Coach can change whether a meeting is Required." });
    else expect(seen).toBeNull();
  });

  it("a season change pauses it, and another season's event can't be changed", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17");
    await transition(f);
    await expect(set(f, eventId, true, "this")).rejects.toThrow("The season is being updated");
    expect(await details(f, eventId)).toMatchObject({ canChange: false, blocker: expect.stringContaining("The season is being updated") });
    await f.t.run(async ctx => {
      await ctx.db.patch((await ctx.db.query("seasonTransitionPlans").first())!._id, { open: false });
      await ctx.db.patch(f.ids.season, { status: "archived" });
      await ctx.db.insert("seasons", { name: "Next", year: 2028, status: "active", startsAt: NOW, permissionVersion: "test", createdBy: f.ids.coach.user });
    });
    await expect(set(f, eventId, true, "this")).rejects.toThrow("isn't in this season");
    expect(await details(f, eventId)).toBeNull();
  });
});

describe("one meeting", () => {
  it.each([[60, 1], [61, 0]])("planned for %i minutes: counted as too short for credit: %i", async (minutes, short) => {
    const f = await fixture(), eventId = await create(f, "2026-11-12", { endsAt: evening("2026-11-12") + minutes * 60_000 } as Extra);
    expect((await details(f, eventId)).thisMeeting).toMatchObject({ toRequired: 1, toRequiredShort: short });
    await open(f, eventId);
    expect((await details(f, eventId)).thisMeeting).toMatchObject({ toRequired: 1, toRequiredHeld: 1, toRequiredShort: short });
    const seriesId = await series(f, { rule: { ...tuesdays, startDate: "2026-12-01", durationMinutes: minutes } });
    const found = await details(f, (await rows(f, seriesId))[0]._id);
    expect(found.later).toEqual({ choice: null, short: short === 1 });
  });

  it("upcoming: changes only what it counts as, survives a move, Team Calendar and a new name, and tells nobody", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17");
    const before = await doc(f, eventId), notices = await f.t.run(ctx => ctx.db.query("notifications").take(100));
    expect(await details(f, eventId)).toMatchObject({ choice: null, required: false, decidedBy: "notOnTeamCalendar", state: "upcoming", canChange: true, thisMeeting: { toRequired: 1, toNotRequired: 0 }, thisAndLater: null, series: null, job: null });
    expect(await set(f, eventId, true, "this")).toEqual({ meetings: 1, jobId: null });
    expect(await doc(f, eventId)).toEqual({ ...before, countsRequired: true });
    expect(await f.t.run(ctx => ctx.db.query("notifications").take(100))).toEqual(notices);
    await f.coach.mutation(api.eventCalendar.update, { eventId, expectedRevision: 0, startsAt: evening("2026-11-19"), endsAt: evening("2026-11-19") + HOUR_MS, name: "Synthetic outreach planning" });
    await connect(f, eventId);
    expect(await details(f, eventId)).toMatchObject({ choice: true, required: true, decidedBy: "choice" });
    await open(f, eventId);
    expect(await details(f, eventId)).toMatchObject({ state: "held", required: true });
  });

  it("held: the session is changed by the same rules, with its own record, and its times stay", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17", { countsRequired: false }), sessionId = await open(f, eventId, true);
    const before = await f.t.run(ctx => ctx.db.get(sessionId));
    expect(await set(f, eventId, true, "this")).toEqual({ meetings: 1, jobId: null });
    expect(await f.t.run(ctx => ctx.db.get(sessionId))).toEqual({ ...before, requiredOverride: true });
    expect(await f.t.run(async ctx => (await ctx.db.query("audit").take(200)).filter(row => row.action === "setRequired"))).toMatchObject([{ actorId: f.ids.coach.user, entityId: sessionId }]);
    // The session is the truth from now on, also when it is changed on its own.
    await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required: false });
    expect(await details(f, eventId)).toMatchObject({ choice: false, required: false });
  });

  it.each<[string, string, (f: Fixture, eventId: Id<"events">) => Promise<unknown>]>([
    ["canceled", "was canceled", (f, eventId) => f.t.run(ctx => ctx.db.patch(eventId, { cancelled: true }))],
    ["for Mentors only", "is for Mentors only", (f, eventId) => f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "mentorsOnly" }))],
    ["for certain subteams", "is for certain subteams", (f, eventId) => f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "subteams", audienceSubteams: ["Build"] }))],
    ["for certain students", "is for certain students", (f, eventId) => f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "students" }))],
    ["Outreach", "is an Outreach meeting", (f, eventId) => f.t.run(ctx => ctx.db.patch(eventId, { isOutreach: true }))],
    ["over and never opened", "without being opened in VenomTime", async () => vi.setSystemTime(evening("2026-11-18"))],
  ])("%s: Required is refused with the reason, and Not required is allowed", async (_name, message, arrange) => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17");
    await arrange(f, eventId);
    expect((await details(f, eventId)).thisMeeting).toMatchObject({ toRequired: 0, requiredBlocker: expect.stringContaining(message) });
    await expect(set(f, eventId, true, "this")).rejects.toThrow(message);
    expect(await set(f, eventId, false, "this")).toEqual({ meetings: 0, jobId: null });
  });

  it("a held meeting for certain students keeps the Required mark it has, and can't get it back", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17", { countsRequired: true }), sessionId = await open(f, eventId, true);
    await f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "students" }));
    const mark = (required: boolean) => f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required });
    expect(await mark(true)).toEqual({ changedSessionIds: [] });
    expect((await details(f, eventId)).required).toBe(true);
    expect(await mark(false)).toEqual({ changedSessionIds: [sessionId] });
    await expect(mark(true)).rejects.toThrow("is for certain students");
  });

  it("says before it happens that a held meeting for certain students can't be Required again", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17", { countsRequired: true }), sessionId = await open(f, eventId, true);
    const listed = async () => (await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: { numItems: 10, cursor: null } })).page.find(row => row.sessionId === sessionId);
    expect([(await details(f, eventId)).thisMeeting.oneWay, (await listed())?.oneWay]).toEqual([0, false]);
    await f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "students" }));
    expect([(await details(f, eventId)).thisMeeting.oneWay, (await listed())?.oneWay]).toEqual([1, true]);
    await set(f, eventId, false, "this");
    expect([(await details(f, eventId)).thisMeeting.oneWay, (await listed())?.oneWay]).toEqual([0, false]);
  });

  it("a held event of type Outreach without the Outreach mark can't become Required, but keeps the Required mark it has", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-18", { type: "Outreach" }), sessionId = await open(f, eventId, true);
    const mark = (required: boolean) => f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required });
    expect((await details(f, eventId)).thisMeeting).toMatchObject({ toRequired: 0, requiredBlocker: expect.stringContaining("is an Outreach meeting") });
    await expect(set(f, eventId, true, "this")).rejects.toThrow("is an Outreach meeting");
    await expect(mark(true)).rejects.toThrow("is an Outreach meeting");
    await f.t.run(ctx => ctx.db.patch(sessionId, { requiredOverride: true }));
    expect(await mark(true)).toEqual({ changedSessionIds: [] });
    expect((await details(f, eventId)).thisMeeting.oneWay).toBe(1);
    // Marked as not Outreach by a Coach: an ordinary meeting.
    await f.t.run(async ctx => { await ctx.db.patch(sessionId, { requiredOverride: false }); await ctx.db.patch(eventId, { isOutreach: false }); });
    expect(await mark(true)).toEqual({ changedSessionIds: [sessionId] });
  });

  it("choosing Required for an upcoming event of type Outreach that already counts leaves it as it is", async () => {
    const f = await fixture(), eventId = await create(f, "2026-11-17", { type: "Outreach" });
    await connect(f, eventId);
    expect((await details(f, eventId)).required).toBe(true);
    expect(await set(f, eventId, true, "this")).toEqual({ meetings: 0, jobId: null });
    expect((await details(f, eventId)).required).toBe(true);
    expect((await doc(f, eventId)).countsRequired).toBeUndefined();
  });

  it("a Fundraiser with outreach in its name can be created as Required", async () => {
    const f = await fixture();
    const eventId = await create(f, "2026-11-17", { type: "Fundraiser", name: "Synthetic outreach dinner", countsRequired: true });
    expect((await details(f, eventId)).required).toBe(true);
  });
});

describe("a meeting VenomTime opened from Team Calendar before its event was connected", () => {
  /** Tonight's Team Calendar entry, opened before any event has it. Required by the weekday rule. */
  async function opened(f: Fixture) {
    const occurrenceId = await google(f), at = evening("2026-11-10") + 60_000;
    vi.setSystemTime(at);
    const { sessionId } = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: `synthetic-key-${++keys}` });
    return (await f.t.run(ctx => ctx.db.get(sessionId!)))!;
  }
  const google = (f: Fixture) => f.t.mutation(internal.timeclock.applyCalendarOccurrence, { sourceKey: ENTRY, title: TITLE, allDay: false, scheduledStart: evening("2026-11-10"), scheduledEnd: evening("2026-11-10") + 2 * HOUR_MS, cancelled: false, observedAt: Date.now(), generation: 1 });
  const claim = (f: Fixture, eventId: Id<"events">) => f.t.run(async ctx => {
    await ctx.db.insert("eventCalendarClaims", { calendarEventId: ENTRY, eventId });
    await ctx.db.patch(eventId, { calendarChoice: "link", calendarEventId: ENTRY, calendarEtag: "synthetic", calendarSyncState: "synced", calendarRevision: 1 });
  });
  const align = (f: Fixture, eventId: Id<"events">) => f.t.run(ctx => alignEventOccurrence(ctx, eventId));

  it.each<[string, Extra, (f: Fixture, eventId: Id<"events">) => Promise<unknown>, boolean | undefined]>([
    ["the event is connected", { countsRequired: false }, align, false],
    ["the next Calendar check finds the event", { countsRequired: false }, google, false],
    ["no choice was saved, so nothing is guessed", {}, align, undefined],
    ["Required was chosen, and the event is now for one subteam", { countsRequired: true, audienceKind: "subteams", audienceSubteams: ["Build"] }, align, undefined],
  ])("%s", async (_name, { audienceKind, audienceSubteams, ...extra }, join, expected) => {
    const f = await fixture(), before = await opened(f);
    const eventId = await create(f, "2026-11-10", extra);
    if (audienceKind) await f.t.run(ctx => ctx.db.patch(eventId, { audienceKind, audienceSubteams }));
    await claim(f, eventId);
    await join(f, eventId);
    const after = (await f.t.run(ctx => ctx.db.get(before._id)))!;
    expect(after.requiredOverride).toBe(expected);
    expect({ ...after, requiredOverride: undefined }).toEqual({ ...before, requiredOverride: undefined });
    expect((await f.t.run(ctx => ctx.db.query("timeclockOccurrences").take(5))).map(row => row.eventId)).toEqual([eventId]);
    expect((await details(f, eventId)).required).toBe(expected ?? true);
    if (expected !== undefined) expect((await f.t.run(ctx => ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", before._id)).unique()))?.required).toBe(expected);
  });

  it("a meeting a Coach corrected to one subteam doesn't take a saved Required choice", async () => {
    const f = await fixture(), { _id } = await opened(f);
    await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: _id, subteams: ["Build"] });
    const eventId = await create(f, "2026-11-10", { countsRequired: true });
    await claim(f, eventId);
    await align(f, eventId);
    expect(await f.t.run(ctx => ctx.db.get(_id))).toMatchObject({ subteams: ["Build"] });
    expect((await f.t.run(ctx => ctx.db.get(_id)))?.requiredOverride).toBeUndefined();
    expect((await details(f, eventId)).required).toBe(false);
  });

  it("keeps a mark the Coach already gave it", async () => {
    const f = await fixture(), { _id } = await opened(f);
    await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [_id], required: false });
    const eventId = await create(f, "2026-11-10", { countsRequired: true });
    await claim(f, eventId);
    await align(f, eventId);
    expect((await f.t.run(ctx => ctx.db.get(_id)))?.requiredOverride).toBe(false);
  });

  it.each([["as a new meeting", false], ["as an event that was already connected", true]])("a series taken over while it is open gives it the choice: %s", async (_name, connected) => {
    const f = await fixture(), { _id } = await opened(f);
    if (connected) { const eventId = await create(f, "2026-11-10"); await claim(f, eventId); await align(f, eventId); }
    const seriesId = await f.coach.mutation(internal.eventSeries.insertAdopted, { calendarMasterId: "syntheticmaster", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], name: TITLE, date: "2026-11-10", time: "18:00", durationMinutes: 120, weekdays: [2], intervalWeeks: 1, template: { ...template, audienceKind: "everyone" }, countsRequired: false });
    await f.t.mutation(internal.eventSeriesCalendar.linkInstances, { seriesId, instances: [{ id: ENTRY, etag: "synthetic", key: "2026-11-10", startsAt: evening("2026-11-10"), endsAt: evening("2026-11-10") + 2 * HOUR_MS, cancelled: false, title: TITLE, location: "Lab" }], fromKey: "2026-11-10", toKey: "2026-11-11", refreshEtags: false });
    expect((await f.t.run(ctx => ctx.db.get(_id)))?.requiredOverride).toBe(false);
  });
});

describe("a series", () => {
  /** Nine Tuesdays from November 10, the first `held` of them held. */
  async function withHeld(held: number, extra: Parameters<typeof series>[1] = {}) {
    const f = await fixture(), seriesId = await series(f, extra);
    const list = await rows(f, seriesId);
    for (const row of list.slice(0, held)) await open(f, row._id, true);
    await drain(f);
    return { f, seriesId, list };
  }
  const truth = async (f: Fixture, seriesId: Id<"eventSeries">) => counts(f, await rows(f, seriesId));

  it("whole series: held and upcoming meetings change, at most 7 held ones at a time, and a second time changes nothing", async () => {
    const { f, seriesId, list } = await withHeld(8);
    expect(list).toHaveLength(8);
    expect((await details(f, list[2]._id)).series).toEqual({ meetings: 8, held: 8, toRequired: 8, toRequiredHeld: 8, toRequiredShort: 0, toNotRequired: 0, toNotRequiredHeld: 0, cannotBeRequired: 0, oneWay: 0, requiredBlocker: null });
    expect((await details(f, list[2]._id)).thisAndLater).toMatchObject({ meetings: 6, toRequired: 6 });
    const { meetings, jobId } = await set(f, list[2]._id, true, "series");
    expect(meetings).toBe(8);
    expect((await details(f, list[0]._id)).job).toMatchObject({ jobId, state: "running", total: 8, done: 0 });
    expect(await f.t.mutation(internal.requiredMeetings.step, { jobId: jobId! })).toBe(true);
    expect((await truth(f, seriesId)).filter(Boolean)).toHaveLength(7);
    expect((await details(f, list[0]._id)).job).toMatchObject({ state: "running", done: 7, changed: 7 });
    await drain(f);
    expect((await truth(f, seriesId)).every(Boolean)).toBe(true);
    expect((await details(f, list[0]._id)).job).toMatchObject({ state: "complete", total: 8, done: 8, changed: 8, skipped: 0, error: null });
    const marks = () => f.t.run(async ctx => (await ctx.db.query("audit").take(500)).filter(row => row.action === "setRequired").length);
    expect(await marks()).toBe(8);
    // Running a finished job again, and choosing the same again, do nothing.
    await f.t.mutation(internal.requiredMeetings.run, { jobId: jobId! });
    expect(await set(f, list[2]._id, true, "series")).toEqual({ meetings: 0, jobId: null });
    await drain(f);
    expect(await marks()).toBe(8);
  });

  it("this and later: earlier meetings stay, a meeting moved to another day follows, and meetings added later do too", async () => {
    const { f, seriesId, list } = await withHeld(1);
    await f.t.run(ctx => ctx.db.patch(list[4]._id, { seriesDetached: true, startsAt: evening("2026-11-12"), endsAt: evening("2026-11-12") + HOUR_MS }));
    await set(f, list[2]._id, true, "thisAndLater");
    await drain(f);
    expect(await truth(f, seriesId)).toEqual(list.map((_, index) => index >= 2));
    vi.setSystemTime(Date.parse("2026-12-20T12:00:00-06:00"));
    await f.t.mutation(internal.eventSeries.generate, { seriesId, toKey: "2027-02-01" });
    await drain(f);
    const added = (await rows(f, seriesId)).filter(row => row.seriesOccurrenceKey! >= "2027-01-12");
    expect(added.length).toBeGreaterThan(1);
    expect(await counts(f, added)).toEqual(added.map(() => true));
  });

  it("Outreach and subteam meetings in the series are left as they are, and counted", async () => {
    const { f, seriesId, list } = await withHeld(0);
    await f.t.run(async ctx => { await ctx.db.patch(list[1]._id, { isOutreach: true }); await ctx.db.patch(list[2]._id, { audienceKind: "subteams", audienceSubteams: ["Build"] }); });
    expect((await details(f, list[0]._id)).series).toMatchObject({ toRequired: 6, cannotBeRequired: 2 });
    expect((await set(f, list[0]._id, true, "series")).meetings).toBe(6);
    await drain(f);
    expect(await truth(f, seriesId)).toEqual(list.map((_, index) => index !== 1 && index !== 2));
  });

  it("a held meeting corrected to one subteam is left as it is, and counted; corrected back, it changes with the rest", async () => {
    const { f, seriesId, list } = await withHeld(3);
    const held = await f.t.run(ctx => ctx.db.query("timeclockSessions").take(5));
    const correct = (subteams: string[], index = 1) => f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: held.find(row => row.scheduledStart === list[index].startsAt)!._id, subteams });
    await correct(["Build"]);
    expect((await details(f, list[0]._id)).series).toMatchObject({ toRequired: 7, toRequiredHeld: 2, cannotBeRequired: 1 });
    expect((await set(f, list[0]._id, true, "series")).meetings).toBe(7);
    // Another one is corrected before the change gets to it: it is skipped, and the rest still finishes.
    await correct(["Build"], 2);
    await drain(f);
    expect(await jobs(f)).toMatchObject([{ state: "complete", changed: 6, skipped: 1 }]);
    expect(await truth(f, seriesId)).toEqual(list.map((_, index) => index !== 1 && index !== 2));
    await correct([]);
    await correct([], 2);
    expect((await details(f, list[0]._id)).series).toMatchObject({ toRequired: 2, cannotBeRequired: 0, oneWay: 0 });
    await set(f, list[0]._id, true, "series");
    await drain(f);
    expect(await truth(f, seriesId)).toEqual(list.map(() => true));
  });

  it("a series for one subteam can't be Required, and a one-time meeting has no series", async () => {
    const { f, list } = await withHeld(0, { audienceKind: "subteams", audienceSubteams: ["Build"] });
    expect((await details(f, list[0]._id)).series?.requiredBlocker).toContain("is for certain subteams");
    await expect(set(f, list[0]._id, true, "series")).rejects.toThrow("is for certain subteams");
    await expect(set(f, await create(f, "2026-11-18"), true, "thisAndLater")).rejects.toThrow("doesn't repeat");
  });

  it("splitting the series keeps every choice, also for meetings the new series adds", async () => {
    const { f, list, seriesId } = await withHeld(0, { countsRequired: true });
    await set(f, list[5]._id, false, "thisAndLater");
    const { seriesId: next } = await f.coach.mutation(api.eventSeries.editFuture, { seriesId, fromKey: list[3].seriesOccurrenceKey!, localStartTime: "19:00", name: "Synthetic outreach planning" });
    await drain(f);
    expect(await truth(f, seriesId)).toEqual([true, true, true]);
    expect(await truth(f, next)).toEqual([true, true, false, false, false]);
    vi.setSystemTime(Date.parse("2026-12-20T12:00:00-06:00"));
    await f.t.mutation(internal.eventSeries.generate, { seriesId: next, toKey: "2027-02-01" });
    await drain(f);
    expect((await truth(f, next)).slice(2).some(Boolean)).toBe(false);
  });

  it("says where the series was split, until no meeting is left on the other side", async () => {
    const { f, list, seriesId } = await withHeld(0), split = list[3].seriesOccurrenceKey!;
    expect(await details(f, list[0]._id)).toMatchObject({ splitBefore: null, splitAfter: null });
    // Moved to Thursdays: the split is still where the Coach made it, not at the first new meeting.
    const { seriesId: next } = await f.coach.mutation(api.eventSeries.editFuture, { seriesId, fromKey: split, weekdays: [4] });
    await drain(f);
    const [later] = await rows(f, next);
    expect(await details(f, list[0]._id)).toMatchObject({ splitBefore: null, splitAfter: split, series: { meetings: 3 } });
    expect(await details(f, later._id)).toMatchObject({ splitBefore: split, splitAfter: null });
    await f.t.run(async ctx => { for (const row of await ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", next)).take(200)) await ctx.db.patch(row._id, { cancelled: true }); });
    expect((await details(f, list[0]._id)).splitAfter).toBeNull();
  });

  it("the choice for meetings added later can be saved when every meeting there now already has it", async () => {
    const { f, list, seriesId } = await withHeld(0);
    expect((await details(f, list[0]._id)).later).toEqual({ choice: null, short: false });
    for (const row of list) await set(f, row._id, true, "this");
    expect(await details(f, list[0]._id)).toMatchObject({ later: { choice: null }, series: { toRequired: 0 } });
    expect(await set(f, list[0]._id, true, "series")).toEqual({ meetings: 0, jobId: null });
    expect((await details(f, list[0]._id)).later).toEqual({ choice: true, short: false });
    await f.t.run(ctx => ctx.db.patch(seriesId, { status: "ended" }));
    expect((await details(f, list[0]._id)).later).toBeNull();
  });

  it("a series taken over from Team Calendar gives its choice to new and already connected meetings, except one with its own", async () => {
    const f = await fixture();
    const [plain, chosen] = [await create(f, "2026-11-17"), await create(f, "2026-11-24", { countsRequired: false })];
    const seriesId = await f.coach.mutation(internal.eventSeries.insertAdopted, { calendarMasterId: "syntheticmaster", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], name: TITLE, date: "2026-11-10", time: "18:00", durationMinutes: 120, weekdays: [2], intervalWeeks: 1, template: { ...template, audienceKind: "everyone" }, countsRequired: true });
    await f.t.run(async ctx => { await ctx.db.insert("eventCalendarClaims", { calendarEventId: "syntheticone", eventId: plain }); await ctx.db.insert("eventCalendarClaims", { calendarEventId: "synthetictwo", eventId: chosen }); });
    const instance = (id: string, key: string, title = TITLE) => ({ id, etag: "synthetic", key, startsAt: evening(key), endsAt: evening(key) + 2 * HOUR_MS, cancelled: false, title, location: "Lab" });
    await f.t.mutation(internal.eventSeriesCalendar.linkInstances, { seriesId, instances: [instance("syntheticone", "2026-11-17"), instance("synthetictwo", "2026-11-24"), instance("syntheticthree", "2026-12-01"), instance("syntheticfour", "2026-12-08", "Synthetic outreach night")], fromKey: "2026-11-10", toKey: "2026-12-09", refreshEtags: false });
    expect((await rows(f, seriesId)).map(row => [row.seriesOccurrenceKey, row.countsRequired])).toEqual([["2026-11-17", true], ["2026-11-24", false], ["2026-12-01", true], ["2026-12-08", undefined]]);
  });

  describe("only a Coach can add meetings to a series marked Required", () => {
    const REFUSED = "A Coach marked these meetings Required, so only a Coach can add more of them. Ask a Coach to make this change.";
    const TWO_DAYS = { ...tuesdays, weekdays: [2, 4], untilDate: "2026-12-10" };
    type Edit = (f: Fixture, who: "coach" | "lead" | "mentor", seriesId: Id<"eventSeries">) => Promise<unknown>;
    const future = (change: object): Edit => (f, who, seriesId) => f[who].mutation(api.eventSeries.editFuture, { seriesId, fromKey: "2026-11-17", ...change });
    const end = (endDate: string): Edit => (f, who, seriesId) => f[who].mutation(api.eventSeries.setEndDate, { seriesId, endDate });
    /** Tuesdays and Thursdays through December 10, made by `who` and marked by a Coach. */
    async function marked(who: "lead" | "mentor", required = true) {
      const f = await fixture(), seriesId = await series(f, { rule: TWO_DAYS }, who);
      await set(f, (await rows(f, seriesId))[0]._id, required, "series");
      await drain(f);
      return { f, seriesId };
    }
    const all = async (f: Fixture) => (await f.t.run(ctx => ctx.db.query("events").take(200))).map(row => [row.seriesId, row.seriesOccurrenceKey, row.cancelled ?? false]);

    const adding: [string, Edit][] = [["another day", future({ weekdays: [1, 2, 4] })], ["a split with a later end", future({ end: { kind: "until", date: "2027-01-07" } })], ["a split with no end", future({ end: { kind: "never" } })], ["a later end date", end("2026-12-15")]];
    const cases = (["lead", "mentor"] as const).flatMap(who => adding.map(([name, edit]) => [who, name, edit] as const));
    it.each(cases)("%s: %s is refused, and a Coach can do it", async (who, _name, edit) => {
      const { f, seriesId } = await marked(who), before = await all(f);
      await expect(edit(f, who, seriesId)).rejects.toThrow(REFUSED);
      expect(await all(f)).toEqual(before);
      await edit(f, "coach", seriesId);
      expect((await all(f)).length).toBeGreaterThan(before.length);
    });

    it.each(cases)("%s: %s works when the meetings are Not required", async (who, _name, edit) => {
      const { f, seriesId } = await marked(who, false);
      await edit(f, who, seriesId);
    });

    it.each((["lead", "mentor"] as const).flatMap(who => ([
      ["a new name, place and time", future({ name: "Synthetic new name", destination: "Gym", localStartTime: "19:00" })], ["fewer days", future({ weekdays: [2] })],
      ["an earlier end", end("2026-11-24")], ["canceling", (f, by, seriesId) => f[by].mutation(api.eventSeries.cancelFuture, { seriesId, fromKey: "2026-11-17" })],
    ] as [string, Edit][]).map(([name, edit]) => [who, name, edit] as const)))("%s: %s still works", async (who, _name, edit) => {
      const { f, seriesId } = await marked(who);
      await edit(f, who, seriesId);
    });

    it("also when the added meetings are more than a year away", async () => {
      const f = await fixture(), seriesId = await series(f, { rule: { ...tuesdays, count: 60 } }, "lead");
      await set(f, (await rows(f, seriesId))[0]._id, true, "series");
      await drain(f);
      const longer = future({ end: { kind: "count", count: 104 } });
      await expect(longer(f, "lead", seriesId)).rejects.toThrow(REFUSED);
      await longer(f, "coach", seriesId);
    });

    it("says so before the later end date is chosen", async () => {
      const { f, seriesId } = await marked("lead");
      const problem = async (who: "coach" | "lead", endDate: string) => (await f[who].query(api.eventSeries.endDateDetails, { seriesId, endDate }))?.preview?.problem;
      expect([await problem("lead", "2026-12-15"), await problem("lead", "2026-12-08"), await problem("coach", "2026-12-15")]).toEqual([REFUSED, null, null]);
    });

    it("the daily job still adds the series' own meetings after a Travel Lead renamed it", async () => {
      const f = await fixture(), seriesId = await series(f, {}, "lead");
      await set(f, (await rows(f, seriesId))[0]._id, true, "series");
      await drain(f);
      const { seriesId: next } = await f.lead.mutation(api.eventSeries.editFuture, { seriesId, fromKey: "2026-11-17", name: "Synthetic new name" });
      const had = (await rows(f, next)).length;
      vi.setSystemTime(Date.parse("2026-12-20T12:00:00-06:00"));
      await f.t.mutation(internal.eventSeries.generate, { seriesId: next, toKey: "2027-02-01" });
      const now = await rows(f, next);
      expect(now.length).toBeGreaterThan(had);
      expect(now.every(row => row.countsRequired)).toBe(true);
    });
  });

  it("the record of a new or taken over series has its Required choice, when one was made", async () => {
    const f = await fixture();
    await series(f, { countsRequired: true });
    await series(f, { rule: { ...tuesdays, weekdays: [3] } });
    await f.coach.mutation(internal.eventSeries.insertAdopted, { calendarMasterId: "syntheticmaster", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], name: TITLE, date: "2026-11-10", time: "18:00", durationMinutes: 120, weekdays: [2], intervalWeeks: 1, template: { ...template, audienceKind: "everyone" }, countsRequired: false });
    const made = (await f.t.run(ctx => ctx.db.query("audit").take(200))).filter(row => row.entity === "eventSeries").map(row => [row.action, JSON.parse(row.afterJson!).requiredChoices]);
    expect(made).toEqual([["create", [{ fromKey: "", required: true }]], ["create", undefined], ["adoptGoogleSeries", [{ fromKey: "", required: false }]]]);
  });

  describe("when the change is interrupted", () => {
    it("a Coach finds it and finishes it after the last meeting was held; nobody else gets anything", async () => {
      const { f, seriesId, list } = await withHeld(3, { rule: { ...tuesdays, untilDate: "2026-11-24" } });
      const { jobId } = await set(f, list[0]._id, true, "series");
      await f.t.run(ctx => ctx.db.patch(jobId!, { state: "failed", lastError: "Synthetic reason" }));
      const listed = (who: Who) => f[who].query(api.requiredMeetings.unfinishedChanges, {});
      expect(list).toHaveLength(3);
      expect(await listed("coach")).toMatchObject([{ jobId, name: TITLE, required: true, state: "failed", done: 0, total: 3 }]);
      for (const who of ["lead", "mentor", "member", "parent"] as const) expect(await listed(who)).toEqual([]);
      expect(await f.t.query(api.requiredMeetings.unfinishedChanges, {})).toEqual([]);
      await f.coach.mutation(api.requiredMeetings.retry, { jobId: jobId! });
      expect(await listed("coach")).toMatchObject([{ state: "running" }]);
      await drain(f);
      expect(await listed("coach")).toEqual([]);
      expect(await truth(f, seriesId)).toEqual([true, true, true]);
    });

    it("Try again is recorded with who started it, and by which assistant key", async () => {
      const { f, list } = await withHeld(0);
      const { jobId } = await set(f, list[0]._id, true, "series");
      const keyId = await f.t.run(async ctx => {
        const id = await ctx.db.insert("assistantKeys", { coachId: f.ids.coach.user, name: "Laptop", prefix: "synthetic", scopes: emptyAssistantScopes(), confirmationMode: "all", createdAt: 1, expiresAt: Date.now() + HOUR_MS });
        await ctx.db.patch(jobId!, { state: "failed", assistantKeyId: id, assistantKeyName: "Laptop" });
        return id;
      });
      await f.coach2.mutation(api.requiredMeetings.retry, { jobId: jobId! });
      const record = (await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "requiredChoiceJobs").eq("entityId", jobId!)).take(5)));
      expect(record).toMatchObject([{ actorId: f.ids.coach2.user, action: "retryRequiredChoice" }]);
      expect(JSON.parse(record[0].beforeJson!)).toEqual({ actorId: f.ids.coach.user, assistantKeyId: keyId, assistantKeyName: "Laptop" });
      expect(JSON.parse(record[0].afterJson!)).toMatchObject({ required: true, scope: "series" });
      expect(record[0].assistantKeyId).toBeUndefined();
    });

    it("says so, keeps what was done, and Try again finishes the rest as the Coach who chose it", async () => {
      const { f, seriesId, list } = await withHeld(8);
      const { jobId } = await set(f, list[0]._id, true, "series");
      await f.t.mutation(internal.requiredMeetings.step, { jobId: jobId! });
      await transition(f);
      await drain(f);
      expect((await details(f, list[0]._id)).job).toMatchObject({ state: "failed", done: 7, total: 8, canRetry: true, error: expect.stringContaining("The season is being updated") });
      expect((await truth(f, seriesId)).filter(Boolean)).toHaveLength(7);
      await expect(f.coach.mutation(api.requiredMeetings.retry, { jobId: jobId! })).rejects.toThrow("The season is being updated");
      await f.t.run(async ctx => ctx.db.patch((await ctx.db.query("seasonTransitionPlans").first())!._id, { open: false }));
      await expect(f.lead.mutation(api.requiredMeetings.retry, { jobId: jobId! })).rejects.toThrow("Only a Coach");
      await f.coach2.mutation(api.requiredMeetings.retry, { jobId: jobId! });
      await f.coach2.mutation(api.requiredMeetings.retry, { jobId: jobId! });
      await drain(f);
      expect((await details(f, list[0]._id)).job).toMatchObject({ state: "complete", done: 8, changed: 8, error: null });
      const marks = await f.t.run(async ctx => (await ctx.db.query("audit").take(500)).filter(row => row.action === "setRequired").map(row => row.actorId));
      expect(marks).toEqual([...Array(7).fill(f.ids.coach.user), f.ids.coach2.user]);
    });

    it("a job that stopped without a word can be continued, but not one that is moving", async () => {
      const { f, list } = await withHeld(0);
      const { jobId } = await set(f, list[0]._id, true, "series");
      expect((await details(f, list[0]._id)).job).toMatchObject({ state: "running", canRetry: false });
      vi.setSystemTime(Date.now() + 3 * 60_000);
      expect((await details(f, list[0]._id)).job).toMatchObject({ state: "running", canRetry: true });
      await f.coach.mutation(api.requiredMeetings.retry, { jobId: jobId! });
      expect((await details(f, list[0]._id)).job).toMatchObject({ canRetry: false });
    });

    it("stops when the person who started it is no longer a Coach", async () => {
      const { f, list } = await withHeld(0);
      await set(f, list[0]._id, true, "series");
      await f.t.run(ctx => ctx.db.patch(f.ids.coach.user, { role: "mentor" }));
      await drain(f);
      expect(await jobs(f)).toMatchObject([{ state: "failed", changed: 0 }]);
    });
  });

  it("the newest choice wins over a job that isn't finished", async () => {
    const { f, seriesId, list } = await withHeld(1);
    const session = (await f.t.run(ctx => ctx.db.query("timeclockSessions").first()))!;
    await set(f, list[0]._id, true, "series");
    // Chosen while the job waits: one meeting, one held meeting on Attendance, and a later part of the series.
    await set(f, list[1]._id, false, "this");
    await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [session._id], required: false });
    await set(f, list[5]._id, false, "thisAndLater");
    // VenomTime opens a meeting before the job gets to it.
    await open(f, list[2]._id);
    await drain(f);
    expect(await truth(f, seriesId)).toEqual([false, false, true, true, true, false, false, false]);
    expect((await jobs(f)).every(job => job.state === "complete")).toBe(true);
  });
});
