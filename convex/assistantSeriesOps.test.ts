/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes } from "../shared/assistant-keys";
import { ASSISTANT_CHANGED_SINCE } from "./assistantKeys";

// Repeating meetings through assistant keys: the app's own series rules, asked for by a key and approved by its Coach.

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: "approved" | "failed" | "expired"; failureMessage: string | null }>("assistantKeys:approvePendingRequest");

/** Monday, January 4, 2027, noon in Chicago. */
const NOW = new Date("2027-01-04T18:00:00Z");
/** The app-made series meets on these Mondays; the last one is past the 8-week window, so it isn't generated yet. */
const MONDAYS = ["2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01", "2027-02-08", "2027-02-15", "2027-02-22", "2027-03-01"];
/** "Meeting: Mon, Jan 11, 2027" style text for a date. */
const dayText = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
const TOLD = "Students and Parents are told once about meetings already on the schedule.";
const NOT_TOLD = "No notice is sent to students or Parents.";
const SIGN_AGAIN = "Permission forms signed for these meetings need a new signature.";
const FEES_KEPT = "Fees already charged are not changed; correct them on Money if needed.";
const TOLD_ONCE_NEW = "Its students and their Parents are told once. It is not added to Team Calendar.";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Body = { status?: string; preview?: string; previewNote?: string[]; previewLines?: string[]; requestId?: Id<"assistantRequests">; repeat?: boolean; result?: Record<string, unknown>; error?: { code: string; message: string } };

/** Synthetic team: a Coach, a Parent of one of two students, and "Build night", a required Monday series made in the app. */
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "parent") => {
      const user = await ctx.db.insert("users", { email: `${name}@example.invalid` });
      return { user, app: await ctx.db.insert("appUsers", { authUserId: user, email: `${name}@example.invalid`, name: `Synthetic ${name}`, role, active: true, travelLead: false, financialEdit: false }) };
    };
    const coach = await account("coach", "coach"), parent = await account("parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-08-01T05:00:00Z"), permissionVersion: "DRAFT", createdBy: coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: coach.app, updatedAt: 0 });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    const student = async (name: string) => await ctx.db.insert("students", { seasonId: season, legalName: name, preferredName: name.split(" ")[0], email: `${name.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    const ava = await student("Ava Synthetic"), ben = await student("Ben Synthetic");
    await ctx.db.insert("familyLinks", { parentUserId: parent.app, studentId: ava, seasonId: season, active: true, createdBy: coach.app });
    return { coach, season, ava, ben };
  });
  const coach = t.withIdentity({ subject: `${ids.coach.user}|session` });
  const drain = async () => { for (let i = 0; i < 20; i++) { vi.advanceTimersByTime(1_000); await t.finishInProgressScheduledFunctions(); } };
  const { seriesId } = await coach.mutation(api.eventSeries.create, {
    name: "Build night", type: "Team", destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: true, firstRequired: false,
    audienceKind: "students", audienceStudentIds: [ids.ava], mandatory: true,
    rule: { startDate: MONDAYS[0], weekdays: [1], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120, untilDate: MONDAYS[7] },
  });
  await drain();
  const newKey = async (scopes: Partial<AssistantScopes> = { events: "write" }, confirmationMode: AssistantConfirmationMode = "all") => (await coach.mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode, expiry: "30d" })).token;
  const runOp = async (token: string, operation: string, args: Record<string, unknown>, dryRun = false) => {
    const response = await t.fetch("/assistant/v1/run", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ operation, args, dryRun }) });
    return { http: response.status, body: await response.json() as Body };
  };
  /** Everything a repeating-meeting change could touch, to prove a preview or refusal wrote nothing. */
  const snapshot = () => t.run(async ctx => JSON.stringify([
    await ctx.db.query("eventSeries").take(100), await ctx.db.query("events").take(500), await ctx.db.query("participants").take(500), await ctx.db.query("permissionCoverage").take(500),
    (await ctx.db.query("notifications").take(500)).length, (await ctx.db.query("assistantRequests").take(100)).length,
    (await ctx.db.query("audit").take(500)).filter(row => row.entity !== "assistantKeys" && row.entity !== "assistantRequests").length,
  ]));
  const rows = async (of: Id<"eventSeries">) => (await t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", of)).take(100)));
  const rowOn = async (key: string) => (await rows(seriesId)).find(row => row.seriesOccurrenceKey === key)!;
  const series = () => t.run(async ctx => (await ctx.db.get(seriesId))!);
  const allSeries = () => t.run(ctx => ctx.db.query("eventSeries").take(20));
  const notices = () => t.run(async ctx => (await ctx.db.query("notifications").take(500)).filter(row => row.category !== "staff").length);
  /** Every VenomTime row in full. */
  const clock = () => t.run(async ctx => JSON.stringify([await ctx.db.query("timeclockSessions").take(10), await ctx.db.query("timeclockIntervals").take(10), await ctx.db.query("timeclockStudentLocks").take(10)]));
  /** VenomTime open now with Ava clocked in: a one-time event, or the Team Calendar entry given. */
  const openVenomTime = (calendarEntry?: string) => t.run(async ctx => {
    const start = NOW.getTime() - 3_600_000, end = NOW.getTime() + 3_600_000;
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: ids.season, source: calendarEntry ? "calendar" : "manual", sourceKey: calendarEntry ?? "synthetic-today", title: "Synthetic today", allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    const sessionId = await ctx.db.insert("timeclockSessions", { occurrenceId, seasonId: ids.season, state: "open", scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: ids.coach.app, needsReview: false });
    const intervalId = await ctx.db.insert("timeclockIntervals", { sessionId, studentId: ids.ava, inAt: start, openedBy: ids.coach.app, openCommandKey: "synthetic-in", scheduleRevision: 1 });
    await ctx.db.insert("timeclockStudentLocks", { studentId: ids.ava, sessionId, intervalId });
  });
  return { t, ids, coach, seriesId, drain, newKey, runOp, snapshot, rows, rowOn, series, allSeries, notices, clock, openVenomTime };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const cancelMeeting = async (f: Fixture, key: string) => f.coach.mutation(api.eventSeries.cancelOccurrence, { eventId: (await f.rowOn(key))._id });
const newSeries = (over: Record<string, unknown>) => ({ name: "Code night", weekdays: ["Monday"], startDate: "2027-01-11", startTime: "18:00", durationMinutes: 90, location: "onsite", audience: "everyone", required: false, allowWithdrawal: true, requestKey: "code-night-0001", ...over });

/** One valid request per write: the question the Coach sees, what approval must do, and a change by a person that must stop it. */
type Case = {
  name: string; operation: string; args: (f: Fixture) => Record<string, unknown>;
  summary: RegExp; note: string[]; lines: string[];
  effect: (f: Fixture) => Promise<void>;
  drift: (f: Fixture) => Promise<unknown>;
};

async function createdSeries(f: Fixture) {
  const created = (await f.allSeries()).find(row => row.name === "Code night")!;
  // The assistant's series is the key's Coach's, never on Team Calendar, with no fee or permission form, and audited with the key's name.
  expect(created).toMatchObject({ createdBy: f.ids.coach.app, status: "active", template: { feeCents: 0, travel: expect.any(String), permissionRequired: false, firstRequired: false, overnight: false } });
  expect(created.calendarMasterId).toBeUndefined();
  const audit = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "eventSeries").eq("entityId", created._id)).take(5));
  expect(audit.map(row => [row.action, row.actorId, row.assistantKeyName])).toEqual([["create", f.ids.coach.app, "Laptop"]]);
  return { created, keys: (await f.rows(created._id)).map(row => row.seriesOccurrenceKey) };
}
const rollSeason = (f: Fixture) => f.t.run(async ctx => {
  await ctx.db.patch(f.ids.season, { status: "archived" });
  await ctx.db.insert("seasons", { name: "Synthetic next", year: 2028, status: "active", startsAt: Date.parse("2027-01-01T06:00:00Z"), permissionVersion: "DRAFT", createdBy: f.ids.coach.app });
});

const CASES: Case[] = [
  {
    name: "create, ending on a date", operation: "events.createSeries",
    args: f => newSeries({ weekdays: ["Wednesday", "Monday"], endDate: "2027-02-03", audience: "students", studentIds: [f.ids.ava], required: true }),
    summary: /^Can I create the repeating meeting “Code night” every Monday and Wednesday at 6:00\sPM, starting Jan 11, 2027\? 8 meetings, through Feb 3, 2027\.$/,
    note: ["Required signup: Ava Synthetic is signed up automatically.", TOLD_ONCE_NEW],
    lines: ["Type: Team", "Place: On site (DSHS STEM Center)", "Length: 90 minutes", "Students may withdraw: yes", "Ends: Feb 3, 2027",
      ...["2027-01-11", "2027-01-13", "2027-01-18", "2027-01-20", "2027-01-25", "2027-01-27", "2027-02-01", "2027-02-03"].map(key => `Meeting: ${dayText(key)}`)],
    effect: async f => {
      const { created, keys } = await createdSeries(f);
      expect(created).toMatchObject({ untilDate: "2027-02-03", weekdays: [1, 3], template: { onsite: true, mandatory: true } });
      expect(keys).toHaveLength(8);
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ava, { active: false })),
  },
  {
    name: "create, a number of meetings", operation: "events.createSeries",
    args: f => newSeries({ weekdays: ["Tuesday"], everyWeeks: 2, startDate: "2027-01-12", meetingCount: 3, location: "virtual", audience: "students", studentIds: [f.ids.ben], needsApproval: true, capacity: 4 }),
    summary: /^Can I create the repeating meeting “Code night” every 2 weeks on Tuesday at 6:00\sPM, starting Jan 12, 2027\? 3 meetings, through Feb 9, 2027\.$/,
    note: ["Optional signup: Ben Synthetic can sign up. A Coach or Travel Lead approves each signup.", TOLD_ONCE_NEW],
    lines: ["Type: Team", "Place: Virtual (Discord)", "Length: 90 minutes", "Capacity: 4", "Students may withdraw: yes", "Ends: after 3 meetings", ...["2027-01-12", "2027-01-26", "2027-02-09"].map(key => `Meeting: ${dayText(key)}`)],
    effect: async f => {
      const { created, keys } = await createdSeries(f);
      expect(created).toMatchObject({ count: 3, intervalWeeks: 2, template: { destination: "Virtual (Discord)", locationType: "virtual", signupMode: "approval", capacity: 4 } });
      expect(keys).toEqual(["2027-01-12", "2027-01-26", "2027-02-09"]);
    },
    drift: f => f.t.run(ctx => ctx.db.patch(f.ids.ben, { active: false })),
  },
  {
    name: "create, no end date", operation: "events.createSeries",
    args: () => newSeries({ type: "Outreach", location: "elsewhere", destination: "Synthetic Library", audience: "subteams", subteams: ["Build"] }),
    summary: /^Can I create the repeating meeting “Code night” every Monday at 6:00\sPM, starting Jan 11, 2027\? It has no end date\.$/,
    note: ["Optional signup: students in Build can sign up.", TOLD_ONCE_NEW],
    lines: ["Type: Outreach", "Place: “Synthetic Library”", "Length: 90 minutes", "Students may withdraw: yes", "Ends: no end date", ...MONDAYS.map(key => `Meeting: ${dayText(key)}`), "More meetings are added after these."],
    effect: async f => {
      const { created } = await createdSeries(f);
      expect(created.untilDate).toBeUndefined();
      expect(created.count).toBeUndefined();
      expect(created.template).toMatchObject({ audienceKind: "subteams", audienceSubteams: ["Build"], destination: "Synthetic Library" });
    },
    drift: rollSeason,
  },
  {
    name: "change the start time", operation: "events.changeSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" }),
    summary: /^Can I change the start time of “Build night” from 6:00\sPM to 7:00\sPM for meetings from Jan 25, 2027 on\?$/,
    note: [`${TOLD} ${SIGN_AGAIN}`], lines: MONDAYS.slice(2).map(key => `${dayText(key)}: changes`),
    effect: async f => {
      const next = (await f.allSeries()).find(row => row.predecessorSeriesId === f.seriesId)!;
      expect(next).toMatchObject({ localStartTime: "19:00", createdBy: f.ids.coach.app });
      expect((await f.series()).untilDate).toBe("2027-01-24");
      // Every following meeting moves to 7:00 PM (01:00 UTC), not only the first.
      const moved = await f.rows(next._id);
      expect(moved.length).toBeGreaterThanOrEqual(5);
      expect(moved.map(row => row.seriesOccurrenceKey)).toEqual(MONDAYS.slice(2, 2 + moved.length));
      expect(moved.map(row => new Date(row.startsAt).toISOString().slice(11, 16))).toEqual(moved.map(() => "01:00"));
    },
    drift: f => cancelMeeting(f, MONDAYS[3]),
  },
  {
    name: "cancel the following meetings", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[3] }),
    summary: /^Can I cancel “Build night” from Feb 1, 2027 on\? 5 scheduled meetings are canceled\.$/,
    note: [`${TOLD} ${SIGN_AGAIN}`], lines: MONDAYS.slice(3).map(dayText),
    effect: async f => {
      expect((await f.series()).untilDate).toBe("2027-01-31");
      expect((await f.rows(f.seriesId)).map(row => row.cancelled ?? false)).toEqual([false, false, false, true, true, true, true]);
    },
    drift: f => cancelMeeting(f, MONDAYS[4]),
  },
  {
    name: "end earlier", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[4] }),
    summary: /^Can I end “Build night” on Feb 8, 2027 instead of Mar 1, 2027\? 3 scheduled meetings are canceled\.$/,
    note: [`${TOLD} Permission forms signed for the canceled meetings need a new signature.`], lines: MONDAYS.slice(5).map(dayText),
    effect: async f => {
      expect((await f.series()).untilDate).toBe(MONDAYS[4]);
      expect((await f.rows(f.seriesId)).map(row => row.cancelled ?? false)).toEqual([false, false, false, false, false, true, true]);
    },
    drift: f => cancelMeeting(f, MONDAYS[6]),
  },
  {
    name: "end later", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: "2027-03-15" }),
    summary: /^Can I move the end of “Build night” from Mar 1, 2027 to Mar 15, 2027\? 2 meetings are added\.$/,
    note: ["No notice is sent to students or Parents about added meetings.", "Students are signed up for the added meetings."], lines: ["2027-03-08", "2027-03-15"].map(dayText),
    effect: async f => expect(await f.series()).toMatchObject({ untilDate: "2027-03-15", status: "active" }),
    drift: f => f.coach.mutation(api.eventSeries.setEndDate, { seriesId: f.seriesId, endDate: "2027-03-22" }),
  },
];
const TABLE = CASES.map(c => [c.name, c] as const);

describe("assistant repeating meetings: every change", { timeout: 30_000 }, () => {
  it.each(TABLE)("%s: one question from the records, and a preview changes nothing", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey();
    const before = await f.snapshot();
    const { body } = await f.runOp(token, c.operation, c.args(f), true);
    expect(body.error ?? null).toBeNull();
    expect(body.status).toBe("preview");
    expect(body.preview).toMatch(c.summary);
    expect(body.previewNote).toEqual(c.note);
    expect(body.previewLines).toEqual(c.lines);
    expect(await f.snapshot()).toBe(before);
  });

  // The question is rebuilt at approval, so nothing in it may depend on what day it is.
  it.each(TABLE)("%s: waits for the Coach, then one approval the next day makes the change", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey();
    const series = JSON.stringify(await f.allSeries());
    const { body } = await f.runOp(token, c.operation, c.args(f));
    expect(body.error ?? null).toBeNull();
    expect(body.status).toBe("pending");
    expect(JSON.stringify(await f.allSeries())).toBe(series);
    vi.setSystemTime(new Date(NOW.getTime() + 23 * 3_600_000));
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    await f.drain();
    await c.effect(f);
  });

  it.each(TABLE)("%s: under Approve in the assistant, runs right away", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.runOp(token, c.operation, c.args(f));
    expect(body.error ?? null).toBeNull();
    expect(body.status).toBe("done");
    await f.drain();
    await c.effect(f);
    expect(await f.t.run(ctx => ctx.db.query("assistantRequests").withIndex("by_status_and_expiresAt", q => q.eq("status", "pending")).take(5))).toEqual([]);
    const marked = (await f.t.run(ctx => ctx.db.query("audit").order("desc").take(300))).filter(row => row.assistantKeyName === "Laptop" && row.entity === "eventSeries");
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.every(row => row.assistantApproval === "assistant" && row.actorId === f.ids.coach.app)).toBe(true);
  });

  it.each(TABLE)("%s: refused at approval when a person changed the records after the request", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey();
    const { body } = await f.runOp(token, c.operation, c.args(f));
    expect(body.status).toBe("pending");
    await c.drift(f);
    await f.drain();
    const before = JSON.stringify([await f.allSeries(), await f.t.run(ctx => ctx.db.query("events").take(500))]);
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
    expect(JSON.stringify([await f.allSeries(), await f.t.run(ctx => ctx.db.query("events").take(500))])).toBe(before);
  });

  it.each(TABLE)("%s: needs write access to Events", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey({ events: "read" });
    const before = await f.snapshot();
    const { http, body } = await f.runOp(token, c.operation, c.args(f));
    expect(http).toBe(403);
    expect(body.error?.message).toMatch(/doesn't have write access to Events/);
    expect(await f.snapshot()).toBe(before);
  });

  it.each(CASES.filter(c => c.operation !== "events.createSeries").map(c => [c.name, c] as const))("%s: the daily job adding a meeting in between does not refuse it", async (_name, c) => {
    const f = await fixture();
    const token = await f.newKey();
    const { body } = await f.runOp(token, c.operation, c.args(f));
    await f.t.mutation(internal.eventSeries.generate, { seriesId: f.seriesId, toKey: "2027-03-02" });
    await f.drain();
    expect(await f.rows(f.seriesId)).toHaveLength(8);
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "approved", failureMessage: null });
  });
});

const takeAttendance = (f: Fixture, key: string) => f.rowOn(key).then(row => f.t.run(async ctx => {
  const meetingId = await ctx.db.insert("attendanceMeetings", { seasonId: f.ids.season, kind: "Tuesday", startsAt: row.startsAt, cancelled: false, eventId: row._id });
  await ctx.db.insert("attendanceRecords", { meetingId, studentId: f.ids.ava, present: true, recordedBy: f.ids.coach.app });
}));
const splitAtFebruary = (f: Fixture) => f.coach.mutation(api.eventSeries.editFuture, { seriesId: f.seriesId, fromKey: MONDAYS[4], localStartTime: "19:00" });
const onTeamCalendar = (f: Fixture) => f.t.run(ctx => ctx.db.patch(f.seriesId, { calendarMasterId: "syntheticmaster" }));
const atStemCenter = (f: Fixture) => f.t.run(async ctx => {
  const series = (await ctx.db.get(f.seriesId))!;
  await ctx.db.patch(f.seriesId, { template: { ...series.template, onsite: true, destination: "DSHS STEM Center" } });
});
/** Lets a Team Calendar series be changed here, as in production. Nothing is sent unless scheduled work runs. */
const calendarWritesOn = () => {
  for (const name of ["TIMECLOCK_CALENDAR_ID", "TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL", "TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY"]) vi.stubEnv(name, "synthetic");
  vi.stubEnv("STUDENT_STATUS_CALENDAR_WRITE_ENABLED", "true");
  vi.stubEnv("CONVEX_CLOUD_URL", "https://amicable-eel-413.convex.cloud");
};
const CALENDAR_OFF = /Calendar updates are turned off in this copy of Venom Status, so this Team Calendar series can't be changed here\./;

/** Requests the app would refuse, or that would change nothing: answered at once in the app's words, never sent to the Coach. */
const REFUSALS: { name: string; operation: string; args: (f: Fixture) => Record<string, unknown>; setup?: (f: Fixture) => Promise<unknown>; http?: number; message: RegExp }[] = [
  { name: "a start in the past", operation: "events.createSeries", args: () => newSeries({ startDate: "2027-01-01" }), message: /Start the series today or later\./ },
  { name: "a bad start time", operation: "events.createSeries", args: () => newSeries({ startTime: "25:00" }), message: /Choose a valid start time\./ },
  { name: "both an end date and a count", operation: "events.createSeries", args: () => newSeries({ endDate: "2027-02-01", meetingCount: 3 }), http: 400, message: /Send endDate or meetingCount, not both\./ },
  { name: "nothing to change", operation: "events.changeSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "18:00", weekdays: ["Monday"], name: "Build night" }), message: /Nothing to change: “Build night” already has these details\./ },
  // The app keeps an on-site series where it is, so a new place sent with another change must not be dropped without a word.
  { name: "a new place for a series at the STEM Center", operation: "events.changeSeries", setup: atStemCenter, args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00", destination: "Synthetic Lab" }), message: /“Build night” meets at the DSHS STEM Center, so its place can't be changed here\. Nothing was changed\./ },
  { name: "a date that is not a meeting",operation: "events.changeSeries", args: f => ({ seriesId: f.seriesId, fromDate: "2027-01-26", startTime: "19:00" }), message: /That date isn't a meeting in this series\./ },
  { name: "today", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: "2027-01-04" }), message: /Choose a meeting after today\./ },
  { name: "attendance taken", operation: "events.changeSeries", setup: f => takeAttendance(f, MONDAYS[4]), args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" }), message: /Attendance has already been taken for a meeting on or after that date\./ },
  { name: "attendance taken", operation: "events.cancelSeries", setup: f => takeAttendance(f, MONDAYS[4]), args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] }), message: /Attendance has already been taken for a meeting on or after that date\./ },
  { name: "attendance taken", operation: "events.changeSeriesEnd", setup: f => takeAttendance(f, MONDAYS[4]), args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[2] }), message: /Attendance has already been taken for a meeting after that date\./ },
  { name: "a series split earlier", operation: "events.changeSeriesEnd", setup: splitAtFebruary, args: f => ({ seriesId: f.seriesId, endDate: "2027-03-08" }), message: /This series continues as a newer series from February 8, 2027\./ },
  { name: "a date past an earlier split", operation: "events.cancelSeries", setup: splitAtFebruary, args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[5] }), message: /That date isn't a meeting in this series\./ },
  { name: "the same end date", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[7] }), message: /Nothing to change: “Build night” already ends on Mar 1, 2027\./ },
  { name: "Team Calendar writes off", operation: "events.changeSeries", setup: onTeamCalendar, args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" }), message: CALENDAR_OFF },
  { name: "Team Calendar writes off", operation: "events.cancelSeries", setup: onTeamCalendar, args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] }), message: CALENDAR_OFF },
  { name: "Team Calendar writes off", operation: "events.changeSeriesEnd", setup: onTeamCalendar, args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[2] }), message: CALENDAR_OFF },
];

describe("assistant repeating meetings: check on request", { timeout: 30_000 }, () => {
  it.each(REFUSALS.map(c => [c.operation, c.name, c] as const))("%s refuses %s", async (_operation, _name, c) => {
    const f = await fixture();
    await c.setup?.(f);
    await f.drain();
    const token = await f.newKey();
    const before = await f.snapshot();
    for (const dryRun of [true, false]) {
      const { http, body } = await f.runOp(token, c.operation, c.args(f), dryRun);
      expect(body.error?.message).toMatch(c.message);
      expect(http).toBe(c.http ?? 422);
    }
    expect(await f.snapshot()).toBe(before);
  });

  it("the same requestKey makes one series", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "assistant");
    const first = await f.runOp(token, "events.createSeries", newSeries({}));
    const again = await f.runOp(token, "events.createSeries", newSeries({}));
    expect(again.body).toMatchObject({ status: "done", repeat: true, result: { seriesId: first.body.result?.seriesId } });
    expect(await f.allSeries()).toHaveLength(2);
  });
});

describe("assistant repeating meetings: what the question says matches what happens", { timeout: 30_000 }, () => {
  it("a new name sends no notice", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "assistant");
    const args = { seriesId: f.seriesId, fromDate: MONDAYS[2], name: "Robot night" };
    const { body } = await f.runOp(token, "events.changeSeries", args, true);
    expect(body.preview).toBe("Can I rename “Build night” to “Robot night” for meetings from Jan 25, 2027 on?");
    expect(body.previewNote).toEqual([`${NOT_TOLD} ${SIGN_AGAIN}`]);
    const before = await f.notices();
    expect((await f.runOp(token, "events.changeSeries", args)).body.status).toBe("done");
    await f.drain();
    expect(await f.notices()).toBe(before);
  });

  it("new days cancel the old meetings, add the new ones and keep a meeting changed on its own", async () => {
    const f = await fixture();
    const changed = await f.rowOn(MONDAYS[3]);
    await f.coach.mutation(api.eventSeries.editOccurrence, { eventId: changed._id, name: "Synthetic kickoff" });
    const token = await f.newKey({ events: "write" }, "assistant");
    const added = ["2027-01-28", "2027-02-04", "2027-02-11", "2027-02-18", "2027-02-25"];
    const days = await f.runOp(token, "events.changeSeries", { seriesId: f.seriesId, fromDate: MONDAYS[2], weekdays: ["Thursday"] }, true);
    expect(days.body.preview).toBe("Can I change the days of “Build night” from Monday to Thursday for meetings from Jan 25, 2027 on? 6 meetings are canceled and 5 are added.");
    expect(days.body.previewLines).toEqual([...MONDAYS.slice(2).map(key => [key, key === MONDAYS[3] ? "changed on its own, canceled too" : "canceled"]), ...added.map(key => [key, "added"])].sort().map(([key, what]) => `${dayText(key)}: ${what}`));

    const args = { seriesId: f.seriesId, fromDate: MONDAYS[2], destination: "Synthetic Lab", durationMinutes: 60 };
    const both = await f.runOp(token, "events.changeSeries", args, true);
    expect(both.body.preview).toBe("Can I change 2 details of “Build night” for meetings from Jan 25, 2027 on?");
    expect(both.body.previewNote).toEqual([`${TOLD} ${SIGN_AGAIN}`, "Meetings changed on their own keep their changes."]);
    expect(both.body.previewLines).toEqual(["Place: “Synthetic Shop” → “Synthetic Lab”", "Length: 120 minutes → 60 minutes", ...MONDAYS.slice(2).map(key => `${dayText(key)}: ${key === MONDAYS[3] ? "keeps its own changes" : "changes"}`)]);
    const before = await f.notices();
    expect((await f.runOp(token, "events.changeSeries", args)).body.status).toBe("done");
    await f.drain();
    expect(await f.notices()).toBeGreaterThan(before);
    expect(await f.t.run(ctx => ctx.db.get(changed._id))).toMatchObject({ name: "Synthetic kickoff", destination: "Synthetic Shop" });
  });

  it("says Team Calendar is updated for a series that is on it", async () => {
    const f = await fixture();
    await onTeamCalendar(f);
    calendarWritesOn();
    const token = await f.newKey();
    // Previews only: nothing is written and nothing is sent to Calendar.
    for (const [operation, args] of [["events.changeSeries", { fromDate: MONDAYS[2], startTime: "19:00" }], ["events.cancelSeries", { fromDate: MONDAYS[2] }], ["events.changeSeriesEnd", { endDate: MONDAYS[2] }]] as const) {
      const { body } = await f.runOp(token, operation, { seriesId: f.seriesId, ...args }, true);
      expect(body.previewNote?.[1]).toBe("Team Calendar is updated.");
    }
  });

  it("ending a series that has no end date lists its first dates and says the later ones go too", async () => {
    const f = await fixture();
    const token = await f.newKey({ events: "write" }, "assistant");
    const made = await f.runOp(token, "events.createSeries", newSeries({}));
    await f.drain();
    const seriesId = made.body.result!.seriesId as Id<"eventSeries">;
    const { body } = await f.runOp(token, "events.changeSeriesEnd", { seriesId, endDate: MONDAYS[5] }, true);
    expect(body.preview).toBe("Can I end “Code night” on Feb 15, 2027? It has no end date now. All meetings after that date are canceled, and no more are added.");
    expect(body.previewLines).toEqual([...["2027-02-22", "2027-03-01", "2027-03-08", "2027-03-15", "2027-03-22", "2027-03-29", "2027-04-05", "2027-04-12"].map(dayText), "Later meetings are canceled too."]);
  });
});

const SERIES_KEYS = ["seriesId", "name", "type", "place", "weekdays", "everyWeeks", "startTime", "durationMinutes", "startDate", "endDate", "meetingCount", "status", "audience", "audienceSubteams", "required", "onTeamCalendar", "nextMeetings"];
/** The shared result path adds the readable "…Local" times beside each time. */
const MEETING_KEYS = ["eventId", "meetingDate", "startsAt", "startsAtLocal", "endsAt", "endsAtLocal", "cancelled", "changedOnItsOwn"];

describe("assistant repeating meetings: events.series", { timeout: 30_000 }, () => {
  it("lists this season's series with only the listed fields, in pages", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.seriesId, { calendarMasterId: "syntheticmaster", calendarError: "Synthetic Calendar error" }));
    await cancelMeeting(f, MONDAYS[1]).catch(() => null);
    await f.t.run(async ctx => {
      const row = (await ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", f.seriesId).eq("seriesOccurrenceKey", MONDAYS[1])).first())!;
      await ctx.db.patch(row._id, { cancelled: true, seriesDetached: true, calendarEventId: "syntheticinstance" });
    });
    await f.coach.mutation(api.eventSeries.create, {
      name: "Elec night", type: "Team", destination: "Synthetic Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false,
      audienceKind: "everyone", rule: { startDate: "2027-01-05", weekdays: [2, 4], intervalWeeks: 1, localStartTime: "17:30", durationMinutes: 60 },
    });
    await f.drain();
    const token = await f.newKey({ events: "read" });
    const first = await f.runOp(token, "events.series", { limit: 1 });
    const page = first.body.result as { items: Record<string, unknown>[]; nextCursor: string | null };
    expect(page.items).toHaveLength(1);
    const second = (await f.runOp(token, "events.series", { limit: 1, cursor: page.nextCursor })).body.result as typeof page;
    const items = [...page.items, ...second.items];
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual([...SERIES_KEYS].sort());
      for (const meeting of item.nextMeetings as Record<string, unknown>[]) expect(Object.keys(meeting).sort()).toEqual([...MEETING_KEYS].sort());
    }
    const build = items.find(item => item.name === "Build night")!, elec = items.find(item => item.name === "Elec night")!;
    expect(build).toMatchObject({ seriesId: f.seriesId, type: "Team", place: "Synthetic Shop", weekdays: ["Monday"], everyWeeks: 1, startTime: "18:00", durationMinutes: 120, startDate: MONDAYS[0], endDate: MONDAYS[7], meetingCount: null, status: "active", audience: "students", audienceSubteams: [], required: true, onTeamCalendar: true });
    expect(build.nextMeetings).toHaveLength(7);
    expect((build.nextMeetings as Record<string, unknown>[])[1]).toMatchObject({ meetingDate: MONDAYS[1], cancelled: true, changedOnItsOwn: true });
    expect(elec).toMatchObject({ weekdays: ["Tuesday", "Thursday"], endDate: null, required: false, onTeamCalendar: false });
    expect(elec.nextMeetings).toHaveLength(10);
    expect(JSON.stringify(items)).not.toMatch(/synthetic(master|instance)|Calendar error|Ava Synthetic/);
    expect(JSON.stringify(items)).not.toContain(f.ids.ava);
  });

  it("needs read access to Events", async () => {
    const f = await fixture();
    const { http, body } = await f.runOp(await f.newKey({ fees: "write" }), "events.series", {});
    expect(http).toBe(403);
    expect(body.error?.message).toMatch(/doesn't have read access to Events/);
  });
});

/** A series with no end, made in the app: Mondays from Jan 11, rows for the first 8 weeks. */
const createOpenSeries = async (f: Fixture, over: { count?: number } = {}) => (await f.coach.mutation(api.eventSeries.create, {
  name: "Lab night", type: "Team", destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: true, firstRequired: false,
  audienceKind: "students", audienceStudentIds: [f.ids.ava], mandatory: true,
  rule: { startDate: MONDAYS[0], weekdays: [1], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120, ...over },
})).seriesId;
/** What the daily job does as time passes: the next weeks' meetings appear. */
const addLaterMeetings = async (f: Fixture, seriesId: Id<"eventSeries">) => {
  const before = (await f.rows(seriesId)).length;
  await f.t.mutation(internal.eventSeries.generate, { seriesId, toKey: "2027-03-16" });
  await f.drain();
  expect((await f.rows(seriesId)).length).toBeGreaterThan(before);
};
const cancelOn = async (f: Fixture, seriesId: Id<"eventSeries">, key: string) => {
  const row = (await f.rows(seriesId)).find(meeting => meeting.seriesOccurrenceKey === key)!;
  await f.coach.mutation(api.eventSeries.cancelOccurrence, { eventId: row._id });
};

/** `beyond`: the first meeting asked about isn't on the schedule yet, so nothing from it on has a row until the daily job runs. */
const WAITING: { name: string; operation: string; args: Record<string, unknown>; beyond?: boolean }[] = [
  { name: "cancel", operation: "events.cancelSeries", args: { fromDate: MONDAYS[2] } },
  { name: "change the time", operation: "events.changeSeries", args: { fromDate: MONDAYS[2], startTime: "19:00" } },
  { name: "change the days", operation: "events.changeSeries", args: { fromDate: MONDAYS[2], weekdays: ["Thursday"] } },
  { name: "end on a date", operation: "events.changeSeriesEnd", args: { endDate: MONDAYS[4] } },
  { name: "cancel from a week not on the schedule yet", operation: "events.cancelSeries", args: { fromDate: "2027-03-08" }, beyond: true },
  { name: "change from a week not on the schedule yet", operation: "events.changeSeries", args: { fromDate: "2027-03-08", startTime: "19:00" }, beyond: true },
];

describe("assistant repeating meetings: a series with no end date", { timeout: 30_000 }, () => {
  it.each(WAITING.map(c => [c.name, c] as const))("%s: the daily job adding meetings while it waits does not refuse it", async (_name, c) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f);
    await f.drain();
    const token = await f.newKey();
    const { body } = await f.runOp(token, c.operation, { seriesId, ...c.args });
    expect(body.error ?? null).toBeNull();
    expect(body.status).toBe("pending");
    expect(body.previewLines?.at(-1)).toMatch(/^Later meetings /);
    await addLaterMeetings(f, seriesId);
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "approved", failureMessage: null });
  });

  it.each(WAITING.filter(c => !c.beyond).map(c => [c.name, c] as const))("%s: a person canceling a meeting while it waits still refuses it", async (_name, c) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f);
    await f.drain();
    const token = await f.newKey();
    const { body } = await f.runOp(token, c.operation, { seriesId, ...c.args });
    expect(body.status).toBe("pending");
    await cancelOn(f, seriesId, MONDAYS[5]);
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
  });

  it.each(WAITING.map(c => [c.name, c] as const))("%s: asked while a new series is still adding its first weeks", async (_name, c) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f);
    const early = (await f.rows(seriesId)).length;
    const token = await f.newKey();
    const { body } = await f.runOp(token, c.operation, { seriesId, ...c.args });
    expect(body.status).toBe("pending");
    await f.drain();
    expect((await f.rows(seriesId)).length).toBeGreaterThan(early);
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "approved", failureMessage: null });
  });

  it.each([
    ["time", { startTime: "19:00" }, "Can I change the start time of “Lab night” from 6:00 PM to 7:00 PM for meetings from Jan 25, 2027 on? It has no end date, so later meetings change too."],
    ["days", { weekdays: ["Thursday"] }, "Can I change the days of “Lab night” from Monday to Thursday for meetings from Jan 25, 2027 on? Meetings on dates no longer used are canceled, and meetings on new dates are added."],
    ["one day fewer", { weekdays: ["Monday", "Thursday"] }, "Can I change the days of “Lab night” from Monday to Monday and Thursday for meetings from Jan 25, 2027 on? Meetings on new dates are added."],
    ["every other week", { everyWeeks: 2 }, "Can I change how often “Lab night” meets from every week to every 2 weeks for meetings from Jan 25, 2027 on? Meetings on dates no longer used are canceled."],
  ] as const)("%s: the question says what happens to the meetings without counting them", async (_name, change, question) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f);
    await f.drain();
    const { body } = await f.runOp(await f.newKey(), "events.changeSeries", { seriesId, fromDate: MONDAYS[2], ...change }, true);
    expect(body.preview?.replace(/\s(?=[AP]M)/g, " ")).toBe(question);
  });

  it("canceling says every later meeting goes, never that none is left", async () => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f);
    await f.drain();
    const { body } = await f.runOp(await f.newKey(), "events.cancelSeries", { seriesId, fromDate: "2027-03-08" }, true);
    expect(body.preview).toBe("Can I cancel “Lab night” from Mar 8, 2027 on? All meetings from that date are canceled, and no more are added.");
    expect(body.previewNote).toEqual([`${TOLD} ${SIGN_AGAIN}`]);
  });
});

describe("assistant repeating meetings: what changes between asking and approving", { timeout: 30_000 }, () => {
  it("a later end is still approved after the daily job marks the series ended overnight", async () => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f, { count: 1 });
    await f.drain();
    const token = await f.newKey();
    vi.setSystemTime(new Date("2027-01-11T18:00:00Z"));
    const { body } = await f.runOp(token, "events.changeSeriesEnd", { seriesId, endDate: MONDAYS[2] });
    expect(body.status).toBe("pending");
    vi.setSystemTime(new Date("2027-01-12T13:00:00Z"));
    await f.t.mutation(internal.eventSeries.tick, { cursor: null });
    await f.drain();
    const stored = () => f.t.run(async ctx => (await ctx.db.get(seriesId))!);
    expect((await stored()).status).toBe("ended");
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    expect(await stored()).toMatchObject({ status: "active", untilDate: MONDAYS[2] });
  });

  it("a first meeting that is over by the time it is approved is refused with what to do", async () => {
    const f = await fixture();
    const token = await f.newKey();
    const over = "The first meeting, on Jan 4, 2027, would already be over. Ask for a later start date. Nothing was changed.";
    const args = newSeries({ startDate: "2027-01-04", meetingCount: 2 });
    vi.setSystemTime(new Date("2027-01-04T21:00:00Z")); // 3 PM for a 6 PM meeting
    const { body } = await f.runOp(token, "events.createSeries", args);
    expect(body.status).toBe("pending");
    vi.setSystemTime(new Date("2027-01-05T03:00:00Z")); // 9 PM the same day
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "failed", failureMessage: over });
    const again = await f.runOp(token, "events.createSeries", { ...args, requestKey: "code-night-0002" }, true);
    expect(again.http).toBe(422);
    expect(again.body.error?.message).toBe(over);
    expect(await f.allSeries()).toHaveLength(1);
  });
});

describe("assistant repeating meetings: a series longer than a year", { timeout: 60_000 }, () => {
  /** 104 weekly meetings from Jan 11, 2027, two years of Mondays. */
  const mondays = Array.from({ length: 104 }, (_, week) => new Date(Date.UTC(2027, 0, 11 + 7 * week)).toISOString().slice(0, 10));

  it.each([
    ["cancel", "events.cancelSeries", { fromDate: mondays[0] }, "104 scheduled meetings are canceled.", 104],
    ["new time", "events.changeSeries", { fromDate: mondays[0], startTime: "19:00" }, "for meetings from Jan 11, 2027 on?", 104],
    ["new days", "events.changeSeries", { fromDate: mondays[0], weekdays: ["Tuesday"] }, "104 meetings are canceled and 104 are added.", 208],
    ["earlier end", "events.changeSeriesEnd", { endDate: mondays[1] }, "102 scheduled meetings are canceled.", 102],
  ] as const)("%s counts and lists every meeting", async (_name, operation, args, ending, lines) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f, { count: 104 });
    await f.drain();
    const { body } = await f.runOp(await f.newKey(), operation, { seriesId, ...args }, true);
    expect(body.error ?? null).toBeNull();
    expect(body.preview?.endsWith(ending)).toBe(true);
    expect(body.previewLines).toHaveLength(lines);
  });

  it("the answer to a cancellation counts the same meetings the question did", async () => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f, { count: 104 });
    await f.drain();
    const { body } = await f.runOp(await f.newKey({ events: "write" }, "assistant"), "events.cancelSeries", { seriesId, fromDate: mondays[0] });
    expect(body.result).toEqual({ cancelled: 104 });
  });

  // With an end the question gave a number, and the answer must give the same one. With none, the app's own count.
  it.each([
    ["two years of meetings", { count: 104 }, mondays[1], "102 scheduled meetings are canceled.", 102],
    ["no end date", {}, MONDAYS[5], "All meetings after that date are canceled, and no more are added.", 1],
  ] as const)("the answer to an earlier end of a series with %s counts what was canceled", async (_name, over, endDate, ending, cancelled) => {
    const f = await fixture();
    const seriesId = await createOpenSeries(f, over);
    await f.drain();
    const token = await f.newKey({ events: "write" }, "assistant");
    expect((await f.runOp(token, "events.changeSeriesEnd", { seriesId, endDate }, true)).body.preview?.endsWith(ending)).toBe(true);
    expect((await f.runOp(token, "events.changeSeriesEnd", { seriesId, endDate })).body.result).toEqual({ cancelled, lastMeetingDate: endDate });
  });
});

describe("assistant repeating meetings: fees, typed places and VenomTime", { timeout: 30_000 }, () => {
  const added = "Students are signed up for the added meetings and charged $25.00 for each.";
  it.each([
    ["a later end, required", "events.changeSeriesEnd", { endDate: "2027-03-15" }, true, added],
    ["a later end, optional", "events.changeSeriesEnd", { endDate: "2027-03-15" }, false, "Students who sign up are charged $25.00 for each meeting."],
    ["a shorter end", "events.changeSeriesEnd", { endDate: MONDAYS[4] }, true, FEES_KEPT],
    ["a cancellation", "events.cancelSeries", { fromDate: MONDAYS[4] }, true, FEES_KEPT],
    ["new days", "events.changeSeries", { fromDate: MONDAYS[4], weekdays: ["Thursday"] }, true, `New meetings have the $25.00 fee. ${FEES_KEPT}`],
  ] as const)("says what happens to the fee for %s", async (_name, operation, args, mandatory, sentence) => {
    const f = await fixture();
    await f.t.run(async ctx => {
      const series = (await ctx.db.get(f.seriesId))!;
      await ctx.db.patch(f.seriesId, { template: { ...series.template, feeCents: 2500, mandatory } });
    });
    const { body } = await f.runOp(await f.newKey(), operation, { seriesId: f.seriesId, ...args }, true);
    expect(body.error ?? null).toBeNull();
    expect(body.previewNote?.[1]).toBe(sentence);
  });

  it("a typed place is quoted, so it can't pass for the STEM Center", async () => {
    const f = await fixture();
    const { body } = await f.runOp(await f.newKey(), "events.createSeries", newSeries({ location: "elsewhere", destination: "On site (DSHS STEM Center)" }), true);
    expect(body.previewLines).toContain("Place: “On site (DSHS STEM Center)”");
    expect(body.previewLines).not.toContain("Place: On site (DSHS STEM Center)");
  });

  const WRITES: [string, (f: Fixture) => Record<string, unknown>][] = [
    ["events.createSeries", () => newSeries({})],
    ["events.changeSeries", f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" })],
    ["events.cancelSeries", f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] })],
    ["events.changeSeriesEnd", f => ({ seriesId: f.seriesId, endDate: MONDAYS[2] })],
  ];
  it.each(WRITES)("%s leaves VenomTime as it was, with a student clocked in", async (operation, args) => {
    const f = await fixture();
    await f.openVenomTime();
    const before = await f.clock();
    const { body } = await f.runOp(await f.newKey({ events: "write" }, "assistant"), operation, args(f));
    expect(body.status).toBe("done");
    await f.drain();
    expect(await f.clock()).toBe(before);
  });

  // A meeting whose own date is later but which was moved to today, open in VenomTime with a student clocked in.
  it.each([
    ["events.changeSeries", { fromDate: MONDAYS[2], startTime: "19:00" }],
    ["events.changeSeries", { fromDate: MONDAYS[3], startTime: "19:00" }],
    ["events.cancelSeries", { fromDate: MONDAYS[2] }],
    ["events.cancelSeries", { fromDate: MONDAYS[3] }],
    ["events.changeSeriesEnd", { endDate: MONDAYS[2] }],
  ] as const)("%s %j is refused while a moved meeting is open in VenomTime", async (operation, args) => {
    const f = await fixture();
    await onTeamCalendar(f);
    calendarWritesOn();
    const moved = await f.rowOn(MONDAYS[3]);
    await f.t.run(ctx => ctx.db.patch(moved._id, { startsAt: NOW.getTime() - 3_600_000, endsAt: NOW.getTime() + 3_600_000, seriesDetached: true, calendarEventId: "syntheticinstance" }));
    await f.openVenomTime("syntheticinstance");
    const token = await f.newKey({ events: "write" }, "assistant");
    const clock = await f.clock(), before = await f.snapshot();
    for (const dryRun of [true, false]) {
      const { http, body } = await f.runOp(token, operation, { seriesId: f.seriesId, ...args }, dryRun);
      expect(body.error?.message).toMatch(/^Attendance has already been taken for a meeting (on or )?after that date\./);
      expect(http).toBe(422);
    }
    expect(await f.clock()).toBe(clock);
    expect(await f.snapshot()).toBe(before);
  });

  it.each([
    ["events.changeSeries", { fromDate: MONDAYS[2], startTime: "19:00" }],
    ["events.cancelSeries", { fromDate: MONDAYS[2] }],
    ["events.changeSeriesEnd", { endDate: MONDAYS[2] }],
  ] as const)("%s is refused while a meeting that is only in Venom Status, moved to today, is open in VenomTime", async (operation, args) => {
    const f = await fixture();
    const moved = await f.rowOn(MONDAYS[3]);
    await f.coach.mutation(api.eventSeries.editOccurrence, { eventId: moved._id, startsAt: NOW.getTime() - 3_600_000, endsAt: NOW.getTime() + 3_600_000 });
    const [row] = await f.t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", moved._id)).take(2));
    await f.t.run(ctx => ctx.db.patch(f.ids.ava, { firstName: "Ava", lastName: "Synthetic", structuredNameReviewed: true }));
    const { sessionId } = await f.coach.mutation(api.timeclock.openOccurrence, { occurrenceId: row._id, key: "synthetic-open-moved" });
    expect(await f.coach.mutation(api.timeclock.clockGroup, { sessionId: sessionId!, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.ava, intervalId: null }], key: "synthetic-in-moved" })).toMatchObject({ ok: true });
    const token = await f.newKey({ events: "write" }, "assistant");
    const clock = await f.clock(), before = await f.snapshot();
    for (const dryRun of [true, false]) {
      const { http, body } = await f.runOp(token, operation, { seriesId: f.seriesId, ...args }, dryRun);
      expect(body.error?.message).toMatch(/^Attendance has already been taken for a meeting (on or )?after that date\./);
      expect(http).toBe(422);
    }
    expect(await f.clock()).toBe(clock);
    expect(await f.snapshot()).toBe(before);
  });

  it.each([
    ["events.changeSeries", { fromDate: MONDAYS[2], startTime: "19:00" }],
    ["events.cancelSeries", { fromDate: MONDAYS[2] }],
    ["events.changeSeriesEnd", { endDate: MONDAYS[2] }],
  ] as const)("%s is refused while one of its meetings is still being connected to a Team Calendar entry", async (operation, args) => {
    const f = await fixture();
    const row = await f.rowOn(MONDAYS[3]);
    await f.coach.mutation(api.eventCalendar.connect, { eventId: row._id, calendarChoice: { kind: "link", eventId: "syntheticentry01" } });
    const token = await f.newKey({ events: "write" }, "assistant");
    const keyId = (await f.t.run(ctx => ctx.db.query("assistantKeys").first()))!._id;
    const before = await f.snapshot(), request = { seriesId: f.seriesId, ...args };
    for (const dryRun of [true, false]) {
      const { http, body } = await f.runOp(token, operation, request, dryRun);
      expect(body.error?.message).toBe("“Build night” isn't connected to Team Calendar yet, so an assistant can't change it now. A Coach can make this change in Venom Status.");
      expect(http).toBe(422);
    }
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId, operation, args: request })).rejects.toThrow("isn't connected to Team Calendar yet");
    expect(await f.snapshot()).toBe(before);
  });

  /** A Team Calendar series whose meeting of MONDAYS[3] now takes place at `startsAt`, not yet open in VenomTime. */
  const movedMeeting = async (f: Fixture, { startsAt = NOW.getTime() + 6 * 3_600_000, cancelled = false, calendar = true } = {}) => {
    if (calendar) await onTeamCalendar(f);
    calendarWritesOn();
    const moved = await f.rowOn(MONDAYS[3]);
    await f.t.run(ctx => ctx.db.patch(moved._id, { startsAt, endsAt: startsAt + 3_600_000, seriesDetached: true, cancelled }));
  };
  const movedToday = (next: string) => `One of these meetings was moved to today and is on Team Calendar, so an assistant can't change it here. Choose ${next}, or ask again tomorrow.`;
  const START_LATER = movedToday("a later meeting to start from");

  it.each([
    ["events.changeSeries", { fromDate: MONDAYS[2], startTime: "19:00" }, START_LATER],
    ["events.cancelSeries", { fromDate: MONDAYS[2] }, START_LATER],
    ["events.changeSeriesEnd", { endDate: MONDAYS[2] }, movedToday("a later end date")],
  ] as const)("%s is refused when a meeting it covers was moved to today on Team Calendar", async (operation, args, message) => {
    const f = await fixture();
    const request = { seriesId: f.seriesId, ...args };
    const asking = await f.newKey(), direct = await f.newKey({ events: "write" }, "assistant");
    await onTeamCalendar(f);
    calendarWritesOn();
    const asked = await f.runOp(asking, operation, request);
    expect(asked.body.status, JSON.stringify(asked.body)).toBe("pending");
    await movedMeeting(f);
    const before = await f.snapshot();
    for (const [token, dryRun] of [[asking, true], [direct, true], [direct, false]] as const) {
      const { http, body } = await f.runOp(token, operation, request, dryRun);
      expect(body.error?.message).toBe(message);
      expect(http).toBe(422);
    }
    expect(await f.snapshot()).toBe(before);
    // The run step refuses on its own, not only the preview built before it.
    const keyId = (await f.t.run(ctx => ctx.db.query("assistantKeys").first()))!._id;
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId, operation, args: request })).rejects.toThrow("moved to today");
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "failed", failureMessage: message });
  });

  it.each([
    ["events.changeSeries from after it", "events.changeSeries", { fromDate: MONDAYS[4], startTime: "19:00" }, {}],
    ["events.cancelSeries from after it", "events.cancelSeries", { fromDate: MONDAYS[4] }, {}],
    ["events.changeSeriesEnd after it", "events.changeSeriesEnd", { endDate: MONDAYS[4] }, {}],
    ["a meeting moved to tomorrow", "events.cancelSeries", { fromDate: MONDAYS[2] }, { startsAt: NOW.getTime() + 24 * 3_600_000 }],
    ["a canceled meeting", "events.cancelSeries", { fromDate: MONDAYS[2] }, { cancelled: true }],
    ["a series not on Team Calendar", "events.cancelSeries", { fromDate: MONDAYS[2] }, { calendar: false }],
  ] as const)("%s is not refused for a moved meeting", async (_name, operation, args, over) => {
    const f = await fixture();
    await movedMeeting(f, over);
    const { body } = await f.runOp(await f.newKey({ events: "write" }, "assistant"), operation, { seriesId: f.seriesId, ...args });
    expect(body.status, JSON.stringify(body)).toBe("done");
  });
});

const LOOK_AGAIN = "Ask the assistant to look again and send a new request.";
const at = (time: string) => () => vi.setSystemTime(new Date(time));
/**
 * Asked for, then refused by the app at approval. The messages are the ones convex/eventSeries.ts throws: a series' state or a
 * date won't pass on a second try, so the Coach is told to have the assistant look again. Other refusals keep their text.
 */
const LATE: { name: string; operation: string; args: (f: Fixture) => Record<string, unknown>; askedAt?: () => unknown; change: (f: Fixture) => unknown; failure: string }[] = [
  { name: "the season changed", operation: "events.changeSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" }), change: rollSeason, failure: `This series is no longer available. ${LOOK_AGAIN}` },
  { name: "the series needs review", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] }), change: f => f.t.run(ctx => ctx.db.patch(f.seriesId, { status: "needsReview" })), failure: `This series needs review or has ended. ${LOOK_AGAIN}` },
  { name: "the series was canceled", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[2] }), change: f => f.t.run(ctx => ctx.db.patch(f.seriesId, { status: "cancelled" })), failure: `This series needs review or was canceled. ${LOOK_AGAIN}` },
  { name: "the date is no longer a meeting", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[5] }), change: splitAtFebruary, failure: `That date isn't a meeting in this series. ${LOOK_AGAIN}` },
  { name: "the meeting's day came", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] }), askedAt: at("2027-01-24T18:00:00Z"), change: at("2027-01-25T15:00:00Z"), failure: `Choose a meeting after today. Change earlier meetings one at a time. ${LOOK_AGAIN}` },
  { name: "attendance was taken", operation: "events.changeSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2], startTime: "19:00" }), change: f => takeAttendance(f, MONDAYS[4]), failure: `Attendance has already been taken for a meeting on or after that date. Choose a later meeting. ${LOOK_AGAIN}` },
  { name: "attendance was taken", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[2] }), change: f => takeAttendance(f, MONDAYS[4]), failure: `Attendance has already been taken for a meeting after that date. Choose a later end date. ${LOOK_AGAIN}` },
  { name: "the start day passed", operation: "events.createSeries", args: () => newSeries({ startDate: "2027-01-04", meetingCount: 2 }), change: at("2027-01-05T15:00:00Z"), failure: `Start the series today or later. ${LOOK_AGAIN}` },
  { name: "the end day passed", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: MONDAYS[1] }), askedAt: at("2027-01-18T18:00:00Z"), change: at("2027-01-19T15:00:00Z"), failure: `Choose today or a later date. ${LOOK_AGAIN}` },
  { name: "Team Calendar writes are off", operation: "events.cancelSeries", args: f => ({ seriesId: f.seriesId, fromDate: MONDAYS[2] }), change: onTeamCalendar, failure: "Calendar updates are turned off in this copy of Venom Status, so this Team Calendar series can't be changed here." },
  { name: "the series was split", operation: "events.changeSeriesEnd", args: f => ({ seriesId: f.seriesId, endDate: "2027-03-08" }), change: splitAtFebruary, failure: "This series continues as a newer series from February 8, 2027. Choose February 7, 2027 or earlier, or change the newer series." },
];

describe("assistant repeating meetings: what the Coach reads when approval is refused", { timeout: 30_000 }, () => {
  it.each(LATE.map(c => [c.operation, c.name, c] as const))("%s after %s", async (_operation, _name, c) => {
    const f = await fixture();
    await c.askedAt?.();
    const { body } = await f.runOp(await f.newKey(), c.operation, c.args(f));
    expect(body.error ?? null).toBeNull();
    expect(body.status).toBe("pending");
    await c.change(f);
    await f.drain();
    expect(await f.coach.mutation(approve, { requestId: body.requestId! })).toEqual({ status: "failed", failureMessage: c.failure });
  });
});
