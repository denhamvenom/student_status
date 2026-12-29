/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { HOUR_MS } from "./lib/timeclock";
import { addedEntryId } from "./lib/timeclockReads";

// Owner decision December 28, 2026: a meeting saved in Venom Status is on VenomTime at once, exactly once, also after Team Calendar learns of it.
const modules = import.meta.glob("./**/*.ts");
const MIN = 60_000, DAY = 24 * HOUR_MS;
// Tuesday November 10, 2026 in Chicago, a Required weekday. All data is synthetic.
const NOW = Date.parse("2026-11-10T17:30:00-06:00"), START = NOW - 30 * MIN, END = START + 2 * HOUR_MS;
const ENTRY = "syntheticentry01", TITLE = "Synthetic shop night";

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW); vi.stubGlobal("fetch", () => Promise.reject(new Error("No network in tests."))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor" | "student" | "parent") => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead: false, financialEdit: false, active: true }) };
    };
    const coach = await account("coach", "coach"), mentor = await account("mentor", "mentor"), member = await account("student", "student"), parent = await account("parent", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const student = await ctx.db.insert("students", { seasonId: season, userId: member.user, legalName: "Synthetic Student", preferredName: "Synthetic", firstName: "Synthetic", lastName: "Student", structuredNameReviewed: true, email: "s@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    await ctx.db.insert("familyLinks", { parentUserId: parent.user, studentId: student, seasonId: season, active: true, createdBy: coach.user });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: coach.user, updatedAt: 0 });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    await ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "synthetic", timezone: "America/Chicago", generation: 1 });
    return { coach, mentor, member, parent, season, student };
  });
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids, coach: as(ids.coach), mentor: as(ids.mentor), member: as(ids.member), parent: as(ids.parent) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Audience = { audienceKind?: "everyone" | "mentorsOnly" | "subteams"; audienceSubteams?: string[] };

const template = { type: "Team" as const, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false };
const create = (f: Fixture, startsAt = START, endsAt = END, audience: Audience = {}) => f.coach.mutation(api.admin.createEvent, { name: TITLE, ...template, startsAt, endsAt, signupMode: "open", requirements: [], audienceKind: "everyone", ...(audience.audienceKind === "mentorsOnly" ? { mentorInviteUserIds: [f.ids.mentor.user] } : {}), ...audience });
/** A Coach saves the event's edit form, which sends the revision it loaded. */
const update = async (f: Fixture, eventId: Id<"events">, change: { name?: string; startsAt?: number; endsAt?: number; cancelled?: boolean }) => f.coach.mutation(api.eventCalendar.update, { eventId, expectedRevision: (await f.t.run(ctx => ctx.db.get(eventId)))!.calendarRevision ?? 0, ...change });
const occurrences = (f: Fixture) => f.t.run(ctx => ctx.db.query("timeclockOccurrences").take(200));
const only = async (f: Fixture) => { const rows = await occurrences(f); expect(rows).toHaveLength(1); return rows[0]; };
const today = (f: Fixture, asOf = Date.now()) => f.mentor.query(api.timeclock.todayEvents, { asOf });
const session = async (f: Fixture, id: Id<"timeclockSessions">) => (await f.t.run(ctx => ctx.db.get(id)))!;
let keys = 0;
const key = () => `synthetic-key-${++keys}`;

/** Opens the meeting on a tablet and clocks the student in. */
async function open(f: Fixture, occurrenceId: Id<"timeclockOccurrences">) {
  const opened = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: key() });
  expect(opened).toMatchObject({ ok: true, existing: false });
  return opened.sessionId!;
}
const clockIn = async (f: Fixture, sessionId: Id<"timeclockSessions">) => expect(await f.mentor.mutation(api.timeclock.clockGroup, { sessionId, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.student, intervalId: null }], key: key() })).toMatchObject({ ok: true });

/** What one refresh reads for an entry, as VenomTime gets it. */
const google = async (f: Fixture, sourceKey = ENTRY, { title = TITLE, start = START, end = END, cancelled = false } = {}) => f.t.mutation(internal.timeclock.applyCalendarOccurrence, {
  sourceKey, title, allDay: false, scheduledStart: start, scheduledEnd: end, cancelled, observedAt: Date.now(), generation: (await f.t.run(ctx => ctx.db.query("timeclockCalendarSync").first()))!.generation,
});
/** A full refresh that lists none of the entries. */
const fullRefresh = async (f: Fixture) => {
  const generation = await f.t.run(async ctx => {
    const sync = (await ctx.db.query("timeclockCalendarSync").first())!;
    await ctx.db.patch(sync._id, { generation: sync.generation + 1 });
    return sync.generation + 1;
  });
  await f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation, cursor: null, windowStart: Date.now() - 60 * DAY });
};
/** Venom Status starts adding the event to Team Calendar; returns the entry's id. The push itself never runs here. */
const adding = (f: Fixture, eventId: Id<"events">) => f.t.run(async ctx => { await ctx.db.patch(eventId, { calendarChoice: "create", calendarSyncState: "pending", calendarRevision: 1 }); return await addedEntryId(eventId); });
const added = async (f: Fixture, eventId: Id<"events">, calendarEventId: string) => {
  await f.t.run(async ctx => { if (!await ctx.db.query("eventCalendarClaims").withIndex("by_calendarEventId", q => q.eq("calendarEventId", calendarEventId)).unique()) await ctx.db.insert("eventCalendarClaims", { calendarEventId, eventId }); });
  await f.t.mutation(internal.eventCalendar.finishPush, { eventId, revision: 1, calendarEventId, etag: "synthetic", providerUpdatedAt: Date.now() });
};
/** An event that is on Team Calendar, as ENTRY. */
const linked = (f: Fixture, eventId: Id<"events">) => f.t.run(async ctx => {
  await ctx.db.insert("eventCalendarClaims", { calendarEventId: ENTRY, eventId });
  await ctx.db.patch(eventId, { calendarChoice: "link", calendarEventId: ENTRY, calendarEtag: "synthetic", calendarSyncState: "synced", calendarRevision: 1 });
});
const stillRunning = async (f: Fixture) => (await f.t.run(ctx => ctx.db.query("notifications").take(200))).filter(row => row.title === "Meeting still running").map(row => row.body.replace(/\s/g, " "));

describe("a meeting made in Venom Status", () => {
  it("is on the tablet as soon as it is saved, and follows every change until it is opened", async () => {
    const f = await fixture();
    const eventId = await create(f);
    const first = await only(f);
    expect(first).toMatchObject({ source: "app", sourceKey: eventId, eventId, title: TITLE, scheduledStart: START, scheduledEnd: END, cancelled: false });
    expect(await today(f)).toEqual([expect.objectContaining({ occurrenceId: first._id, title: TITLE, available: true })]);

    await update(f, eventId, { name: "Synthetic code night", endsAt: END + HOUR_MS });
    expect(await today(f)).toEqual([expect.objectContaining({ occurrenceId: first._id, title: "Synthetic code night", scheduledEnd: END + HOUR_MS })]);
    await update(f, eventId, { startsAt: START + DAY, endsAt: END + DAY });
    expect(await today(f)).toEqual([]);
    expect(await today(f, NOW + DAY)).toEqual([expect.objectContaining({ occurrenceId: first._id })]);
    await update(f, eventId, { cancelled: true });
    expect(await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId: first._id, key: key() })).toMatchObject({ ok: false, code: "UNAVAILABLE" });
    await update(f, eventId, { cancelled: false });
    expect(await only(f)).toMatchObject({ _id: first._id, cancelled: false, scheduledStart: START + DAY });
  });

  it("is not on the tablet when it is longer than 18 hours or already over, and comes back when an archived event gets a later time", async () => {
    const f = await fixture();
    const long = await create(f, START, START + 19 * HOUR_MS);
    expect(await occurrences(f)).toEqual([]);
    await update(f, long, { endsAt: END });
    const row = await only(f);
    await update(f, long, { endsAt: START + 19 * HOUR_MS });
    expect((await only(f)).cancelled).toBe(true);
    // Archived by mistake while its new time is still ahead: the hourly sweep brings both back.
    await f.t.run(ctx => ctx.db.patch(long, { archived: true, startsAt: START + DAY, endsAt: END + DAY }));
    await f.t.mutation(internal.eventArchive.sweep, {});
    expect(await only(f)).toMatchObject({ _id: row._id, cancelled: false, scheduledStart: START + DAY });
  });

  it("repeating: every meeting is listed once, and follows a split, one canceled meeting and the end of the series", async () => {
    const f = await fixture();
    const { seriesId } = await f.coach.mutation(api.eventSeries.create, { name: TITLE, ...template, audienceKind: "everyone", rule: { startDate: "2026-11-11", weekdays: [3], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120 } });
    const drain = async () => { for (let i = 0; i < 20; i++) { vi.advanceTimersByTime(1_000); await f.t.finishInProgressScheduledFunctions(); } };
    await drain();
    /** Tablet rows must match the live events one to one. */
    const agree = async (count: number) => {
      const events = (await f.t.run(ctx => ctx.db.query("events").take(200))).filter(row => !row.cancelled).map(row => [row._id, row.name, row.startsAt, row.endsAt]).sort();
      expect((await occurrences(f)).filter(row => !row.cancelled).map(row => [row.eventId, row.title, row.scheduledStart, row.scheduledEnd]).sort()).toEqual(events);
      expect(events).toHaveLength(count);
    };
    await agree(8);
    const { seriesId: later } = await f.coach.mutation(api.eventSeries.editFuture, { seriesId, fromKey: "2026-12-02", localStartTime: "19:00", name: "Synthetic later night", end: { kind: "never" } });
    await drain();
    await agree(8);
    expect((await occurrences(f)).filter(row => row.title === "Synthetic later night" && !row.cancelled)).toHaveLength(5);
    const one = (await f.t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", later).eq("seriesOccurrenceKey", "2026-12-09")).unique()))!;
    await f.coach.mutation(api.eventSeries.cancelOccurrence, { eventId: one._id });
    await agree(7);
    await f.coach.mutation(api.eventSeries.cancelFuture, { seriesId: later, fromKey: "2026-12-16" });
    await drain();
    await agree(4);
  });
});

describe("a meeting Team Calendar learns of", () => {
  it.each([["not opened yet", false], ["already running", true]])("stays the same meeting on the tablet: %s", async (_name, running) => {
    const f = await fixture();
    const eventId = await create(f);
    const { _id } = await only(f);
    const sessionId = running ? await open(f, _id) : undefined;
    if (sessionId) await clockIn(f, sessionId);
    const before = sessionId && await session(f, sessionId);
    const entry = await adding(f, eventId);
    // The refresh can find the entry before the push has recorded it.
    await google(f, entry);
    expect(await only(f)).toMatchObject({ _id, source: "calendar", sourceKey: entry, eventId, cancelled: false });
    await added(f, eventId, entry);
    await google(f, entry);
    expect(await only(f)).toMatchObject({ _id, source: "calendar", sourceKey: entry });
    if (sessionId) {
      expect(await session(f, sessionId)).toEqual(before);
      expect(await f.t.run(ctx => ctx.db.query("timeclockIntervals").take(5))).toHaveLength(1);
      expect(await stillRunning(f)).toEqual([]);
    }
    expect(await today(f)).toHaveLength(1);
  });

  const OPENED = ["neither was", "the event was", "the entry was", "both were"] as const;
  const JOINS = OPENED.flatMap(opened => (["the event", "the entry"] as const).flatMap(first => (["a Coach connects them", "a refresh finds the connection"] as const).map(joined => [opened, first, joined] as const)));
  it.each(JOINS)("becomes one with an entry that was listed separately: %s opened, %s was listed first, %s", async (opened, first, joined) => {
    const f = await fixture();
    let entryRow: Id<"timeclockOccurrences"> | undefined;
    if (first === "the entry") entryRow = await google(f);
    const eventId = await create(f);
    entryRow ??= await google(f);
    const own = (await occurrences(f)).find(row => row.source === "app")!;
    const held: Id<"timeclockSessions">[] = [];
    if (opened === "the event was" || opened === "both were") held.push(await open(f, own._id));
    if (opened === "the entry was" || opened === "both were") held.push(await open(f, entryRow));
    const before = await Promise.all(held.map(id => session(f, id)));
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (joined === "a Coach connects them") {
      await f.coach.mutation(api.eventCalendar.connect, { eventId, calendarChoice: { kind: "link", eventId: ENTRY } });
      // Two rows until Team Calendar has confirmed the connection.
      expect(await occurrences(f)).toHaveLength(2);
      await added(f, eventId, ENTRY);
      expect(await occurrences(f)).toHaveLength(opened === "both were" ? 2 : 1);
    } else await linked(f, eventId);
    await google(f);
    await google(f);
    expect(await Promise.all(held.map(id => session(f, id)))).toEqual(before);
    if (opened === "both were") {
      expect((await occurrences(f)).map(row => row._id).sort()).toEqual([entryRow, own._id].sort());
      expect(await today(f)).toHaveLength(2);
      expect(warned).toHaveBeenCalled();
      expect(JSON.stringify(warned.mock.calls)).not.toContain(TITLE);
    } else {
      expect(await only(f)).toMatchObject({ _id: opened === "the event was" ? own._id : entryRow, source: "calendar", sourceKey: ENTRY, eventId });
      expect(await today(f)).toHaveLength(1);
      expect(warned).not.toHaveBeenCalled();
    }
    warned.mockRestore();
  });

  it("a connection Team Calendar never confirmed leaves the entry's own running meeting alone, whatever happens to the event", async () => {
    const f = await fixture();
    const entryRow = await google(f, ENTRY, { title: "Synthetic other meeting", start: START + 10 * MIN });
    const sessionId = await open(f, entryRow);
    await clockIn(f, sessionId);
    const state = () => f.t.run(async ctx => ({ row: (await ctx.db.get(entryRow))!, session: await ctx.db.get(sessionId), visits: await ctx.db.query("timeclockIntervals").take(5) }));
    const before = await state();
    const connect = (eventId: Id<"events">, calendarChoice: { kind: "create" } | { kind: "link"; eventId: string }) => f.coach.mutation(api.eventCalendar.connect, { eventId, calendarChoice });
    const refused = (eventId: Id<"events">, revision: number) => f.t.mutation(internal.eventCalendar.finishPush, { eventId, revision, error: "Synthetic refusal", replaceable: true });

    const eventId = await create(f, START, END, { audienceKind: "mentorsOnly" });
    const own = (await occurrences(f)).find(row => row.eventId === eventId)!;
    await connect(eventId, { kind: "link", eventId: ENTRY });
    // A refresh meanwhile, and the family's own attendance, still treat the entry as Team Calendar's.
    await google(f, ENTRY, { title: "Synthetic other meeting", start: START + 10 * MIN });
    expect(await state()).toEqual(before);
    expect((await f.member.query(api.attendanceReport.month, { year: 2026, month: 11, studentId: f.ids.student })).events).toMatchObject([{ title: "Synthetic other meeting" }]);
    await refused(eventId, 1);
    await connect(eventId, { kind: "link", eventId: "syntheticthird01" });
    await refused(eventId, 2);
    await connect(eventId, { kind: "create" });
    expect(await state()).toEqual(before);
    expect((await occurrences(f)).filter(row => row.eventId === eventId)).toEqual([expect.objectContaining({ _id: own._id, source: "app", title: TITLE, cancelled: false })]);

    // Canceled while it is still being connected: only the event's own row is.
    const second = await create(f);
    await connect(second, { kind: "link", eventId: ENTRY });
    await update(f, second, { cancelled: true });
    expect(await state()).toEqual(before);
    expect((await occurrences(f)).filter(row => row.eventId === second)).toEqual([expect.objectContaining({ source: "app", cancelled: true })]);
    expect(await stillRunning(f)).toEqual([]);
  });

  it("opened from an entry whose connection is not confirmed, a meeting takes nothing from the event", async () => {
    const f = await fixture();
    const entryRow = await google(f);
    const eventId = await create(f);
    await f.t.run(ctx => ctx.db.patch(eventId, { isOutreach: true }));
    await f.coach.mutation(api.eventCalendar.connect, { eventId, calendarChoice: { kind: "link", eventId: ENTRY } });
    const opened = await session(f, await open(f, entryRow));
    expect([opened.outreachOverride, opened.requiredOverride]).toEqual([undefined, undefined]);
  });

  it("an entry that is another event's meeting can't be connected, even before that event has recorded it", async () => {
    const f = await fixture();
    const first = await create(f);
    const entry = await adding(f, first);
    await google(f, entry);
    const before = await only(f);
    const second = await create(f, START + DAY, END + DAY);
    await expect(f.coach.mutation(api.eventCalendar.connect, { eventId: second, calendarChoice: { kind: "link", eventId: entry } })).rejects.toThrow("already connected to another event");
    await expect(f.coach.mutation(api.admin.createEvent, { name: "Synthetic copy", ...template, startsAt: START, endsAt: END, signupMode: "open", requirements: [], audienceKind: "everyone", calendarChoice: { kind: "link", eventId: entry } })).rejects.toThrow("already connected to another event");
    expect((await occurrences(f)).find(row => row._id === before._id)).toEqual(before);
  });

  it.each([["not opened yet", false], ["already running", true]])("is Venom Status's own again when a repeating meeting loses its Team Calendar entry and goes on: %s", async (_name, running) => {
    const f = await fixture();
    const master = "syntheticmaster", entry = `${master}_20261110T230000Z`;
    const eventId = await create(f);
    const { _id } = await only(f);
    const seriesId = await f.t.run(async ctx => {
      const seriesId = await ctx.db.insert("eventSeries", { seasonId: f.ids.season, createdBy: f.ids.coach.user, createdAt: 1, name: TITLE, status: "active", origin: "created", templateRevision: 1, template: { ...template, signupMode: "open", audienceKind: "everyone", mandatory: false }, timeZone: "America/Chicago", startDate: "2026-11-10", weekdays: [2], intervalWeeks: 1, localStartTime: "17:00", durationMinutes: 120 });
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: entry, eventId });
      await ctx.db.patch(eventId, { seriesId, seriesOccurrenceKey: "2026-11-10", calendarChoice: "link", calendarEventId: entry, calendarEtag: "synthetic", calendarSyncState: "synced", calendarRevision: 1 });
      return seriesId;
    });
    await google(f, entry);
    const sessionId = running ? await open(f, _id) : undefined;
    const before = sessionId && await session(f, sessionId);
    expect(await only(f)).toMatchObject({ _id, source: "calendar" });
    await f.t.mutation(internal.eventSeriesCalendar.dropStaleClaims, { seriesId, oldMasterId: master });
    expect(await only(f)).toMatchObject({ _id, source: "app", sourceKey: eventId, eventId, cancelled: false });
    // The old entry is gone from Team Calendar; the meeting is not.
    await fullRefresh(f);
    expect(await today(f)).toEqual([expect.objectContaining({ occurrenceId: _id, available: true })]);
    if (sessionId) expect(await session(f, sessionId)).toEqual(before);
    expect(await stillRunning(f)).toEqual([]);
  });

  it("deleted in Team Calendar, a Mentors-only meeting listed before the release stays hidden from families", async () => {
    const f = await fixture();
    const eventId = await create(f, START, END, { audienceKind: "mentorsOnly" });
    await linked(f, eventId);
    await google(f);
    const { _id } = await only(f);
    const sessionId = await open(f, _id);
    await f.t.run(async ctx => { await ctx.db.patch(_id, { eventId: undefined }); await ctx.db.patch(eventId, { calendarActorId: f.ids.coach.user }); });
    // Google answers 404 for the entry.
    await f.t.mutation(internal.eventCalendar.applyObserved, { eventId: ENTRY, title: "", location: "", allDay: false, recurring: false, cancelled: true, authoritativeGone: true, description: "" });
    expect(await f.t.run(ctx => ctx.db.get(eventId))).toMatchObject({ cancelled: true, calendarSyncState: "synced" });
    expect((await f.t.run(ctx => ctx.db.get(eventId)))!.calendarEtag).toBeUndefined();
    expect((await only(f)).eventId).toBe(eventId);
    expect((await session(f, sessionId)).state).toBe("open");
    for (const who of ["member", "parent"] as const) expect(JSON.stringify(await f[who].query(api.attendanceReport.month, { year: 2026, month: 11, studentId: f.ids.student }))).not.toContain(TITLE);
  });

  it("a full refresh leaves meetings that are only in Venom Status alone", async () => {
    const f = await fixture();
    await create(f);
    const mine = await only(f);
    // Someone's own entry, which no event here is connected to, is deleted in Team Calendar.
    const other = await google(f, "syntheticother01", { title: "Synthetic other entry" });
    await fullRefresh(f);
    const listed = await today(f);
    expect(listed).toHaveLength(2);
    expect(listed.find(row => row.occurrenceId === mine._id)).toMatchObject({ title: TITLE, state: "unopened", available: true });
    expect(listed.find(row => row.occurrenceId === other)).toMatchObject({ state: "cancelled", available: false });
    expect((await occurrences(f)).find(row => row._id === mine._id)).toEqual(mine);
  });
});

describe("the 15-minute check", () => {
  it("lists meetings saved before the release while Team Calendar is off, and then writes nothing more", async () => {
    vi.stubEnv("TIMECLOCK_CALENDAR_ID", "");
    const f = await fixture();
    const upcoming: Id<"events">[] = [];
    for (let i = 0; i < 60; i++) upcoming.push(await create(f, START + (i % 10) * DAY, END + (i % 10) * DAY));
    await create(f, START + 30 * DAY, END + 30 * DAY);
    const gone = await create(f);
    await update(f, gone, { cancelled: true });
    await f.t.run(async ctx => { for (const row of await ctx.db.query("timeclockOccurrences").take(200)) await ctx.db.delete(row._id); });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const refresh = async () => { try { await f.t.action(internal.calendar.refresh, {}); } catch { /* Team Calendar is off */ } };
    await refresh();
    const rows = await occurrences(f);
    expect(rows.map(row => row.eventId).sort()).toEqual([...upcoming].sort());
    await refresh();
    expect(await occurrences(f)).toEqual(rows);
    // A row that no longer matches its event is put right.
    await f.t.run(ctx => ctx.db.patch(rows[0]._id, { scheduledEnd: END - HOUR_MS }));
    await refresh();
    expect((await occurrences(f)).find(row => row._id === rows[0]._id)?.scheduledEnd).toBe(rows[0].scheduledEnd);
    quiet.mockRestore();
  });
});

describe("a change in Venom Status while the meeting runs", () => {
  const CANCELED = `“${TITLE}” was canceled in Venom Status while it was running. Clocks keep running until 7:00 PM.`;
  const CHANGED = `The time of “${TITLE}” changed in Venom Status while it was running. Clocks keep running until 7:00 PM.`;
  it.each<[string, boolean, { cancelled?: boolean; startsAt?: number; endsAt?: number }, string]>([
    ["cancellation of a meeting only here", false, { cancelled: true }, CANCELED], ["cancellation of a Team Calendar meeting", true, { cancelled: true }, CANCELED],
    ["an earlier end of a meeting only here", false, { endsAt: NOW + 10 * MIN }, CHANGED], ["an earlier end of a Team Calendar meeting", true, { endsAt: NOW + 10 * MIN }, CHANGED],
  ])("%s never stops the clocks and tells Coaches once, also when Team Calendar repeats it", async (_name, onCalendar, change, said) => {
    const f = await fixture();
    const eventId = await create(f);
    if (onCalendar) { await linked(f, eventId); await google(f); }
    const sessionId = await open(f, (await only(f))._id);
    await clockIn(f, sessionId);
    const before = await session(f, sessionId);
    await update(f, eventId, change);
    if (onCalendar) { await google(f, ENTRY, { cancelled: change.cancelled, end: change.endsAt }); await fullRefresh(f); }
    expect(await session(f, sessionId)).toEqual(before);
    const told = await stillRunning(f);
    expect(told[0]).toContain(said);
    expect(told.filter(body => body.includes("canceled in") || body.includes("changed in"))).toHaveLength(1);
    if (!onCalendar || change.cancelled) expect(told).toHaveLength(1);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await session(f, sessionId)).toMatchObject({ state: "closed", closedAt: END, needsReview: false });
  });

  it("follows a later end without a notice", async () => {
    const f = await fixture();
    const eventId = await create(f);
    const sessionId = await open(f, (await only(f))._id);
    await update(f, eventId, { endsAt: END + HOUR_MS });
    expect(await session(f, sessionId)).toMatchObject({ state: "open", scheduledStart: START, effectiveEnd: END + HOUR_MS });
    expect(await stillRunning(f)).toEqual([]);
  });
});

// Tuesday before kickoff, and Monday from kickoff: the weekdays that make a Team Calendar meeting Required.
describe.each([["a Tuesday before kickoff", NOW], ["a Monday in build season", Date.parse("2027-01-11T17:30:00-06:00")]])("on %s", (_day, now) => {
  it.each([["only in Venom Status starts Not required", false], ["on Team Calendar starts Required", true]])("a meeting %s, and My attendance says so before it is opened", async (_name, onCalendar) => {
    vi.setSystemTime(now);
    const f = await fixture();
    const start = now - 30 * MIN, end = start + 2 * HOUR_MS;
    const eventId = await create(f, start, end);
    if (onCalendar) { await linked(f, eventId); await google(f, ENTRY, { start, end }); }
    const date = new Date(now), month = () => f.member.query(api.attendanceReport.month, { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, studentId: f.ids.student });
    expect((await month()).events).toMatchObject([{ title: TITLE, sessionState: null, required: onCalendar }]);
    await open(f, (await only(f))._id);
    expect((await month()).events).toMatchObject([{ title: TITLE, sessionState: "open", required: onCalendar }]);
  });
});

describe("who sees a meeting in attendance", () => {
  const titles = async (f: Fixture, who: "member" | "parent" | "coach") => (await f[who].query(api.attendanceReport.month, { year: 2026, month: 11, studentId: f.ids.student })).events.map(row => row.title);
  it.each<[string, Audience, string[]]>([
    ["everyone's", {}, [TITLE]], ["the student's subteam's", { audienceKind: "subteams", audienceSubteams: ["Build"] }, [TITLE]],
    ["Mentors only", { audienceKind: "mentorsOnly" }, []], ["another subteam's", { audienceKind: "subteams", audienceSubteams: ["Electrical"] }, []],
  ])("%s: before and after it is held", async (_name, audience, family) => {
    const f = await fixture();
    await create(f, START, END, audience);
    expect([await titles(f, "member"), await titles(f, "parent")]).toEqual([family, family]);
    const sessionId = await open(f, (await only(f))._id);
    expect([await titles(f, "member"), await titles(f, "parent"), await titles(f, "coach")]).toEqual([family, family, [TITLE]]);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await session(f, sessionId)).state).toBe("closed");
    expect([await titles(f, "member"), await titles(f, "parent"), await titles(f, "coach")]).toEqual([family, family, [TITLE]]);
    for (const who of ["member", "parent"] as const) {
      const lists = await Promise.all((["required", "other", "build", "outreach"] as const).map(kind => f[who].query(api.dashboardReports.attendanceSessions, { studentId: f.ids.student, kind, paginationOpts: { numItems: 10, cursor: null } })));
      const home = await f[who].query(api.dashboardReports.familyAttendance, { studentId: f.ids.student, asOf: Date.now(), includeHistory: true, paginationOpts: { numItems: 10, cursor: null } });
      if (!family.length) expect(JSON.stringify([lists, home])).not.toContain(TITLE);
    }
  });

  it("a canceled one is not listed", async () => {
    const f = await fixture();
    await update(f, await create(f), { cancelled: true });
    expect([await titles(f, "member"), await titles(f, "parent")]).toEqual([[], []]);
  });
});

it("a family's page doesn't refresh at another audience's meeting times, so they stay unknown", async () => {
  const f = await fixture();
  vi.setSystemTime(START - 10 * MIN);
  await create(f, START, END, { audienceKind: "mentorsOnly" });
  await open(f, (await only(f))._id);
  const next = async (who: "member" | "parent" | "coach") => (await f[who].query(api.dashboardReports.familyAttendance, { studentId: f.ids.student, asOf: Date.now() })).nextRefreshAt;
  const quiet = await next("member");
  expect(quiet).toBeGreaterThan(END);
  expect(await next("coach")).toBe(START);
  vi.setSystemTime(START + MIN);
  expect([await next("member"), await next("parent")]).toEqual([quiet, quiet]);
  expect(await next("coach")).toBe(START + MIN + 30_000);
});

it.each<[string, (f: Fixture, eventId: Id<"events">, name: string) => Promise<unknown>]>([
  ["in Venom Status", (f, eventId, name) => update(f, eventId, { name })],
  ["on Team Calendar", async (f, eventId, title) => { await linked(f, eventId); await google(f, ENTRY, { title }); }],
])("a meeting a Coach marked Required stays Required when it is renamed to an outreach name %s", async (_where, rename) => {
  const f = await fixture();
  const eventId = await create(f);
  const sessionId = await open(f, (await only(f))._id);
  await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required: true });
  await rename(f, eventId, "Synthetic outreach planning");
  const row = async () => (await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: { numItems: 5, cursor: null } })).page[0];
  expect(await row()).toMatchObject({ title: "Synthetic outreach planning", required: true, outreach: false });
  // Without a Coach's mark the name still decides.
  const other = await create(f, START + MIN, END);
  await open(f, (await occurrences(f)).find(item => item.eventId === other)!._id);
  await update(f, other, { name: "Synthetic outreach fair" });
  expect(await row()).toMatchObject({ title: "Synthetic outreach fair", required: false, outreach: true });
});

it("meetings from Venom Status don't use up the day's tablet-made events", async () => {
  const f = await fixture();
  for (let i = 0; i < 12; i++) {
    await create(f, START + i * MIN, END);
    const row = (await occurrences(f)).at(-1) as Doc<"timeclockOccurrences">;
    vi.setSystemTime(NOW + i * MIN);
    await open(f, row._id);
  }
  expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "Synthetic extra session", durationMs: HOUR_MS, key: key() })).toMatchObject({ ok: true });
});
