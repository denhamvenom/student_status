/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ASSISTANT_LIMITS, ASSISTANT_OPERATIONS, emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes, type StoredAssistantScopes } from "../shared/assistant-keys";
import { tokenHash } from "./lib/invitationIdentity";
import { MAX_REQUIRED_CHANGES } from "./attendanceOperations";
import { ASSISTANT_CHANGED_SINCE } from "./assistantKeys";
import { MAX_SESSIONS_FOR_UNSCHEDULED, MAX_UNSCHEDULED_PER_DAY } from "./lib/timeclock";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: StoredAssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: "approved" | "failed" | "expired"; failureMessage: string | null }>("assistantKeys:approvePendingRequest");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// Tuesday November 10, 2026, 5 PM in Chicago. All data is synthetic.
const NOW = Date.parse("2026-11-10T17:00:00-06:00");
/** Text that must never leave through a VenomTime look-up: contact and health details, who ran the clock and why a time was corrected. */
const PRIVATE = ["555-0100", "guardian@example.invalid", "Synthetic peanut allergy", "Synthetic correction reason", "synthetic-profile", "Synthetic Operator", "openedBy", "closedBy", "reason", "openCommandKey"];

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Body = { status?: string; error?: { code: string; message: string }; result?: unknown; requestId?: Id<"assistantRequests">; preview?: string; previewNote?: string[]; previewLines?: string[]; needsApproval?: boolean; repeat?: boolean };
type Created = { sessionId: Id<"timeclockSessions">; title: string; state: string; scheduledStart: number; scheduledEnd: number };
type EventResult = { event: Record<string, unknown>; items: { studentId: string; name: string; intervals: { inAt: number; outAt: number | null }[]; totalMinutes: number; adjustedByCoach: boolean }[]; nextCursor: string | null };

/** A Coach, a second operator and five students of this season (Ann to Eli), with no VenomTime events yet. */
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor") => {
      const auth = await ctx.db.insert("users", { email: `${role}@example.invalid` });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${role}@example.invalid`, name, role, active: true, travelLead: false, financialEdit: false }) };
    };
    const coach = await account("Synthetic Coach", "coach"), operator = await account("Synthetic Operator", "mentor");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    const oldSeason = await ctx.db.insert("seasons", { name: "Old", year: 2026, status: "archived", startsAt: 0, permissionVersion: "test", createdBy: coach.user });
    const students: Id<"students">[] = [];
    for (const name of ["Ann", "Ben", "Cam", "Dee", "Eli"]) students.push(await ctx.db.insert("students", {
      seasonId: season, legalName: `${name} Synthetic`, preferredName: name, firstName: name, lastName: "Synthetic", structuredNameReviewed: true, email: `${name}@example.invalid`, subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false,
      guardianPhone: "555-0100", guardianEmail: "guardian@example.invalid", allergies: { state: "reported", text: "Synthetic peanut allergy" }, medications: { state: "none" },
    }));
    return { coach, operator, season, oldSeason, students };
  });
  const coach = t.withIdentity({ subject: `${ids.coach.auth}|session` });
  const operator = t.withIdentity({ subject: `${ids.operator.auth}|session` });
  const newKey = async (scopes: Partial<AssistantScopes> = { attendance: "write" }, confirmationMode: AssistantConfirmationMode = "all") =>
    await coach.mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode, expiry: "30d" });
  const run = async (token: string, operation: string, args: Record<string, unknown> = {}, dryRun?: boolean) => {
    const response = await t.fetch("/assistant/v1/run", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ operation, args, ...(dryRun === undefined ? {} : { dryRun }) }) });
    return { status: response.status, body: await response.json() as Body };
  };
  const read = async <T>(token: string, operation: string, args: Record<string, unknown> = {}) => {
    const { status, body } = await run(token, operation, args);
    expect(status, JSON.stringify(body)).toBe(200);
    return body.result as T;
  };
  /** An event made straight in the database, with one open or ended session. */
  const session = async (title: string, start: number, end: number, over: { state?: "open" | "closed"; seasonId?: Id<"seasons"> } = {}) => await t.run(async ctx => {
    const seasonId = over.seasonId ?? ids.season, state = over.state ?? "open";
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId, source: "calendar", sourceKey: `synthetic-${title}-${start}`, title, allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, observedAt: start, revision: 1, needsReview: false });
    return await ctx.db.insert("timeclockSessions", { occurrenceId, seasonId, state, scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: ids.operator.user, needsReview: false, ...(state === "closed" ? { closedAt: end } : {}) });
  });
  /** A clock-in, with its clock-out unless `outAt` is left out (then the student holds the lock, as after a real tap). */
  const visit = async (sessionId: Id<"timeclockSessions">, studentId: Id<"students">, inAt: number, outAt?: number) => await t.run(async ctx => {
    const intervalId = await ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt, outAt, openedBy: ids.operator.user, ...(outAt === undefined ? {} : { closedBy: ids.operator.user }), openCommandKey: `synthetic-${studentId}-${inAt}`, scheduleRevision: 1 });
    if (outAt === undefined) await ctx.db.insert("timeclockStudentLocks", { studentId, sessionId, intervalId });
    return intervalId;
  });
  /** Every session, visit and lock, whole rows. */
  const clockRows = async () => await t.run(async ctx => ({ sessions: await ctx.db.query("timeclockSessions").collect(), intervals: await ctx.db.query("timeclockIntervals").collect(), locks: await ctx.db.query("timeclockStudentLocks").collect() }));
  /** Rows `someoneClockedIn` made, which `events` leaves out: a test sees only what came after. */
  const already = new Set<string>();
  const events = async () => await t.run(async ctx => ({ sessions: (await ctx.db.query("timeclockSessions").collect()).filter(row => !already.has(row._id)), occurrences: (await ctx.db.query("timeclockOccurrences").collect()).filter(row => !already.has(row._id)) }));
  /**
   * A student clocked in to another open event. Returns a check that every session, visit and lock that was there is unchanged
   * and that no visit or lock was added (a new event adds a session of its own).
   */
  const someoneClockedIn = async () => {
    const sessionId = await session("Already open", NOW - HOUR, NOW + 10 * HOUR);
    await visit(sessionId, ids.students[0], NOW - HOUR);
    const before = await clockRows();
    expect([before.sessions.length, before.intervals.length, before.locks.length]).toEqual([1, 1, 1]);
    for (const row of before.sessions) { already.add(row._id); already.add(row.occurrenceId); }
    return async () => {
      const after = await clockRows();
      expect({ ...after, sessions: after.sessions.filter(row => row._id === sessionId) }).toEqual(before);
    };
  };
  const requests = async () => await t.run(ctx => ctx.db.query("assistantRequests").collect());
  return { t, ids, coach, operator, newKey, run, read, session, visit, clockRows, events, someoneClockedIn, requests };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const keysOf = (value: object) => Object.keys(value).sort();
const noPrivateText = (value: unknown) => { const text = JSON.stringify(value); for (const secret of PRIVATE) expect(text).not.toContain(secret); };

const READS = (sessionId: string): [string, Record<string, unknown>][] => [["timeclock.today", {}], ["timeclock.clockedIn", {}], ["timeclock.events", {}], ["timeclock.event", { sessionId }]];

describe("assistant VenomTime look-ups", () => {
  it("are refused without attendance access", async () => {
    const f = await fixture();
    const sessionId = await f.session("Build", NOW - HOUR, NOW + HOUR);
    const { token } = await f.newKey({ events: "write", roster: "write" });
    for (const [operation, args] of READS(sessionId)) {
      const { status, body } = await f.run(token, operation, args);
      expect(status, operation).toBe(403);
      expect(body.error?.message).toContain("Attendance");
    }
  });

  it("show today's events and who is clocked in now, field by field", async () => {
    const f = await fixture();
    const [ann, ben, cam, dee] = f.ids.students;
    const open = await f.session("Build night", NOW - 2 * HOUR, NOW + HOUR);
    const ended = await f.session("Morning work", NOW - 8 * HOUR, NOW - 6 * HOUR, { state: "closed" });
    // Still marked open but past its effective end: nobody in it counts as clocked in.
    const overdue = await f.session("Overdue", NOW - 5 * HOUR, NOW - MIN);
    await f.visit(open, ben, NOW - 30 * MIN);
    await f.visit(open, ann, NOW - HOUR);
    await f.visit(open, cam, NOW - 2 * HOUR, NOW - HOUR);
    await f.visit(overdue, dee, NOW - 4 * HOUR);
    await f.visit(ended, dee, NOW - 8 * HOUR, NOW - 7 * HOUR);
    const { token } = await f.newKey({ attendance: "read" });

    const today = await f.read<{ items: Record<string, unknown>[] }>(token, "timeclock.today");
    expect(keysOf(today)).toEqual(["items"]);
    for (const item of today.items) expect(keysOf(item)).toEqual(["allDay", "clockedInCount", "effectiveEnd", "effectiveEndLocal", "scheduledEnd", "scheduledEndLocal", "scheduledStart", "scheduledStartLocal", "sessionId", "state", "title"]);
    expect(today.items.map(item => [item.title, item.sessionId, item.state, item.clockedInCount])).toEqual([["Morning work", ended, "closed", 0], ["Overdue", overdue, "open", 0], ["Build night", open, "open", 2]]);

    const now = await f.read<{ count: number; items: Record<string, unknown>[]; moreNotListed: boolean }>(token, "timeclock.clockedIn");
    expect(keysOf(now)).toEqual(["count", "items", "moreNotListed"]);
    for (const item of now.items) expect(keysOf(item)).toEqual(["clockedInAt", "clockedInAtLocal", "eventTitle", "name", "sessionId", "studentId"]);
    expect(now).toMatchObject({ count: 2, moreNotListed: false });
    expect(now.items.map(item => [item.studentId, item.name, item.eventTitle, item.sessionId, item.clockedInAt])).toEqual([[ann, "Ann Synthetic", "Build night", open, NOW - HOUR], [ben, "Ben Synthetic", "Build night", open, NOW - 30 * MIN]]);

    // Someone who is no longer on the roster is left out.
    await f.t.run(ctx => ctx.db.patch(ben, { active: false }));
    expect((await f.read<{ count: number }>(token, "timeclock.clockedIn")).count).toBe(1);
    noPrivateText([today, now]);
  });

  it("list this season's events newest first, a page at a time", async () => {
    const f = await fixture();
    const older = await f.session("Older", NOW - 3 * DAY, NOW - 3 * DAY + HOUR, { state: "closed" });
    const newer = await f.session("Newer", NOW - DAY, NOW - DAY + HOUR, { state: "closed" });
    await f.session("Last season", NOW - 2 * DAY, NOW - 2 * DAY + HOUR, { state: "closed", seasonId: f.ids.oldSeason });
    const { token } = await f.newKey({ attendance: "read" });
    const first = await f.read<{ items: Record<string, unknown>[]; nextCursor: string | null }>(token, "timeclock.events", { limit: 1 });
    expect(keysOf(first)).toEqual(["items", "nextCursor"]);
    expect(keysOf(first.items[0])).toEqual(["effectiveEnd", "effectiveEndLocal", "needsReview", "outreach", "required", "scheduledEnd", "scheduledEndLocal", "scheduledStart", "scheduledStartLocal", "sessionId", "state", "title"]);
    // Monday and Saturday before kickoff: not Required by the weekday rule.
    expect(first.items[0]).toMatchObject({ sessionId: newer, title: "Newer", state: "closed", needsReview: false, required: false, outreach: false });
    const second = await f.read<{ items: Record<string, unknown>[]; nextCursor: string | null }>(token, "timeclock.events", { limit: 1, cursor: first.nextCursor });
    expect(second.items.map(item => item.sessionId)).toEqual([older]);
  });

  it("show each student's times with Coach corrections applied", async () => {
    const f = await fixture();
    const [ann, ben, cam] = f.ids.students;
    const start = NOW - DAY, end = start + 3 * HOUR;
    const sessionId = await f.session("Build", start, end, { state: "closed" });
    const annVisit = await f.visit(sessionId, ann, start, start + HOUR);
    await f.visit(sessionId, ann, start + 2 * HOUR, start + 2.5 * HOUR);
    const benVisit = await f.visit(sessionId, ben, start, start + HOUR);
    const correct = (studentId: Id<"students">, over: { kind: "add" | "replace" | "void"; originalIntervalId?: Id<"timeclockIntervals">; inAt?: number; outAt?: number }, key: string) =>
      f.coach.mutation(api.timeclock.correctInterval, { sessionId, studentId, reason: "Synthetic correction reason", key: `synthetic-correct-${key}`, ...over });
    const { token } = await f.newKey({ attendance: "read" });
    const before = await f.read<EventResult>(token, "timeclock.event", { sessionId });
    expect(before.items.map(item => [item.name, item.totalMinutes, item.adjustedByCoach])).toEqual([["Ann Synthetic", 90, false], ["Ben Synthetic", 60, false]]);

    expect((await correct(ann, { kind: "replace", originalIntervalId: annVisit, inAt: start, outAt: start + 2 * HOUR }, "replace-ann")).ok).toBe(true);
    expect((await correct(ben, { kind: "void", originalIntervalId: benVisit }, "void-ben")).ok).toBe(true);
    // Cam never tapped in: the Coach added the whole visit.
    expect((await correct(cam, { kind: "add", inAt: start + HOUR, outAt: end }, "add-cam")).ok).toBe(true);

    const after = await f.read<EventResult>(token, "timeclock.event", { sessionId });
    expect(keysOf(after)).toEqual(["event", "items", "nextCursor"]);
    expect(keysOf(after.event)).toEqual(["effectiveEnd", "effectiveEndLocal", "needsReview", "outreach", "required", "scheduledEnd", "scheduledEndLocal", "scheduledStart", "scheduledStartLocal", "sessionId", "state", "title"]);
    for (const item of after.items) {
      expect(keysOf(item)).toEqual(["adjustedByCoach", "intervals", "name", "studentId", "totalMinutes"]);
      for (const interval of item.intervals) expect(keysOf(interval)).toEqual(["inAt", "inAtLocal", "outAt", "outAtLocal"]);
    }
    expect(after.items.map(item => [item.studentId, item.intervals.map(x => [x.inAt, x.outAt]), item.totalMinutes, item.adjustedByCoach])).toEqual([
      [ann, [[start, start + 2 * HOUR], [start + 2 * HOUR, start + 2.5 * HOUR]], 150, true],
      [ben, [], 0, true],
      [cam, [[start + HOUR, end]], 120, true],
    ]);
    expect(after.nextCursor).toBeNull();
    noPrivateText(after);
  });

  it("show a visit still open with no clock-out, and the event's end once it has passed", async () => {
    const f = await fixture();
    const [ann] = f.ids.students;
    const sessionId = await f.session("Build", NOW - HOUR, NOW + HOUR);
    await f.visit(sessionId, ann, NOW - 45 * MIN);
    const { token } = await f.newKey({ attendance: "read" });
    const during = await f.read<EventResult>(token, "timeclock.event", { sessionId });
    expect(during.items[0]).toMatchObject({ intervals: [{ inAt: NOW - 45 * MIN, outAt: null }], totalMinutes: 45, adjustedByCoach: false });
    vi.setSystemTime(NOW + 2 * HOUR);
    const later = await f.read<EventResult>(token, "timeclock.event", { sessionId });
    expect(later.items[0]).toMatchObject({ intervals: [{ inAt: NOW - 45 * MIN, outAt: NOW + HOUR }], totalMinutes: 105 });
  });

  it("page through every student once, however many visits each has, and refuse another season's event", async () => {
    const f = await fixture();
    const [ann, ben, cam, dee, eli] = f.ids.students;
    const start = NOW - DAY;
    const sessionId = await f.session("Build", start, start + 3 * HOUR, { state: "closed" });
    for (const studentId of [ann, cam, eli]) for (let i = 0; i < 3; i++) await f.visit(sessionId, studentId, start + i * HOUR, start + i * HOUR + 10 * MIN);
    // Ben has only an added visit (first in the middle of the id order), Dee both a tap and an added visit.
    await f.visit(sessionId, dee, start, start + 10 * MIN);
    for (const studentId of [ben, dee]) expect((await f.coach.mutation(api.timeclock.correctInterval, { sessionId, studentId, kind: "add", inAt: start + HOUR, outAt: start + 2 * HOUR, reason: "Synthetic correction reason", key: `synthetic-add-${studentId.replace(/[^A-Za-z0-9]/g, "-")}` })).ok).toBe(true);
    const { token } = await f.newKey({ attendance: "read" });
    for (const limit of [1, 2, 5]) {
      const seen: string[] = [];
      let cursor: string | null = null, pages = 0;
      do {
        const result: EventResult = await f.read<EventResult>(token, "timeclock.event", { sessionId, limit, cursor });
        expect(result.items.length).toBeLessThanOrEqual(limit);
        seen.push(...result.items.map(item => item.studentId));
        cursor = result.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(seen).toEqual([...f.ids.students].sort());
      expect(pages).toBe(Math.ceil(5 / limit));
    }
    expect((await f.run(token, "timeclock.event", { sessionId, cursor: "u:nobody" })).status).toBe(400);
    const old = await f.session("Last season", start, start + HOUR, { state: "closed", seasonId: f.ids.oldSeason });
    const refused = await f.run(token, "timeclock.event", { sessionId: old });
    expect(refused.status).toBe(404);
    expect(refused.body.error?.message).toBe("That VenomTime event isn't in the current season.");
  });
});

const START = { title: "Saturday build", durationMinutes: 120, requestKey: "synthetic-request-1" };

describe("assistant timeclock.createEvent", () => {
  it("previews without changing anything", async () => {
    const f = await fixture();
    const unchanged = await f.someoneClockedIn();
    const { token } = await f.newKey();
    const { status, body } = await f.run(token, "timeclock.createEvent", START, true);
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "preview", needsApproval: true, preview: "Can I start the one-time VenomTime event “Saturday build” for 2 hours?", previewNote: ["It starts as soon as this is approved, and students can clock in then. It starts as Not required.", "Students and parents will see this meeting in Venom Status. Nobody is clocked in or out by this."], previewLines: [] });
    expect(await f.events()).toEqual({ sessions: [], occurrences: [] });
    expect(await f.requests()).toEqual([]);
    expect(await f.t.run(ctx => ctx.db.query("timeclockCommands").collect())).toEqual([]);
    await unchanged();
  });

  it("waits for the Coach, then one approval hours later starts it from the approval time", async () => {
    const f = await fixture();
    const unchanged = await f.someoneClockedIn();
    const { token } = await f.newKey();
    const asked = await f.run(token, "timeclock.createEvent", START);
    expect(asked.body.status).toBe("pending");
    expect(await f.events()).toEqual({ sessions: [], occurrences: [] });

    vi.setSystemTime(NOW + 3 * HOUR);
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    const { sessions, occurrences } = await f.events();
    expect(occurrences).toMatchObject([{ source: "manual", title: "Saturday build", scheduledStart: NOW + 3 * HOUR, scheduledEnd: NOW + 5 * HOUR }]);
    expect(sessions).toMatchObject([{ state: "open", openedBy: f.ids.coach.user, openedAt: NOW + 3 * HOUR, scheduledStart: NOW + 3 * HOUR, effectiveEnd: NOW + 5 * HOUR }]);
    // Sending it again returns the first answer and makes nothing more.
    const again = await f.run(token, "timeclock.createEvent", START);
    expect(again.body).toMatchObject({ status: "done", repeat: true, result: { sessionId: sessions[0]._id, title: "Saturday build", state: "open", scheduledStart: NOW + 3 * HOUR, scheduledEnd: NOW + 5 * HOUR } });
    expect((await f.events()).sessions).toHaveLength(1);
    await unchanged();
  });

  it("runs at once when the Coach approves in the assistant, once per requestKey, whatever characters the key has", async () => {
    const f = await fixture();
    const unchanged = await f.someoneClockedIn();
    const { token, keyId } = await f.newKey({ attendance: "write" }, "assistant");
    const args = { title: "Drive practice", durationMinutes: 90, requestKey: "clé d’essai: samedi ☕ 1" };
    const first = await f.run(token, "timeclock.createEvent", args);
    expect(first.body.status, JSON.stringify(first.body)).toBe("done");
    const result = first.body.result as Created;
    expect(keysOf(result)).toEqual(["scheduledEnd", "scheduledEndLocal", "scheduledStart", "scheduledStartLocal", "sessionId", "state", "title"]);
    expect(result).toMatchObject({ title: "Drive practice", state: "open", scheduledStart: NOW, scheduledEnd: NOW + 90 * MIN });
    expect((await f.run(token, "timeclock.createEvent", args)).body).toMatchObject({ status: "done", repeat: true, result: { sessionId: result.sessionId } });
    // Even without the assistant's own record of the request, the app's retry key finds the event instead of making another.
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantRequests").collect()) await ctx.db.delete(row._id); });
    expect((await f.run(token, "timeclock.createEvent", args)).body).toMatchObject({ status: "done", result: { sessionId: result.sessionId } });
    expect((await f.events()).sessions).toMatchObject([{ openedBy: f.ids.coach.user }]);
    // Without that record, the same requestKey for something else is refused in words a Coach can read on the approval card.
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantRequests").collect()) await ctx.db.delete(row._id); });
    expect((await f.run(token, "timeclock.createEvent", { ...args, title: "Another practice" })).body.error?.message).toBe("This request was already used for a different VenomTime event. Ask the assistant to send a new request.");
    // The same requestKey from another key is another event.
    const other = await f.newKey({ attendance: "write" }, "assistant");
    expect((await f.run(other.token, "timeclock.createEvent", args)).body.status).toBe("done");
    expect((await f.events()).sessions).toHaveLength(2);
    const audit = await f.t.run(ctx => ctx.db.query("audit").collect());
    expect(audit.filter(row => row.action === "assistantWrite")[0]).toMatchObject({ actorId: f.ids.coach.user, assistantKeyId: keyId });
    await unchanged();
  });

  const refusals: [string, (f: Fixture) => Promise<unknown>, string][] = [
    ["the day limit", async f => {
      for (let i = 0; i < MAX_UNSCHEDULED_PER_DAY; i++) expect((await f.coach.mutation(api.timeclock.createUnscheduled, { title: "Extra", durationMs: HOUR, key: `synthetic-extra-${i}` })).ok).toBe(true);
    }, `already created ${MAX_UNSCHEDULED_PER_DAY} unscheduled VenomTime events today`],
    ["the month limit", async f => {
      for (let i = 0; i < MAX_SESSIONS_FOR_UNSCHEDULED; i++) await f.session(`Seeded ${i}`, NOW - 2 * DAY + i * MIN, NOW - 2 * DAY + i * MIN + MIN, { state: "closed" });
    }, "No more unscheduled VenomTime events can be created this month. Save this meeting as an event in Venom Status instead"],
    ["a season change", async f => await f.t.run(ctx => ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.ids.season, targetName: "Next", targetCompetitionYear: 2028, targetStartDate: "2027-09-01", targetEndDate: "2028-08-31", state: "draining", open: true, revision: 1, createdBy: f.ids.coach.user, updatedBy: f.ids.coach.user, createdAt: 0, updatedAt: 0, idempotencyKey: "synthetic-transition", requestHash: "test" })), "The season is being updated, so new VenomTime events are paused."],
  ];
  it.each(refusals)("says %s in plain words before anything waits for the Coach", async (_name, arrange, message) => {
    const f = await fixture();
    const unchanged = await f.someoneClockedIn();
    await arrange(f);
    const before = (await f.events()).sessions.length;
    const { token } = await f.newKey();
    for (const dryRun of [true, false]) {
      const { status, body } = await f.run(token, "timeclock.createEvent", START, dryRun);
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ code: "rejected", message: expect.stringContaining(message) });
    }
    expect((await f.events()).sessions).toHaveLength(before);
    expect(await f.requests()).toEqual([]);
    await unchanged();
  });

  it("is refused for a key that can only see Attendance, and for a length over 18 hours", async () => {
    const f = await fixture();
    const unchanged = await f.someoneClockedIn();
    const reader = await f.newKey({ attendance: "read" }, "assistant");
    for (const dryRun of [true, false]) expect((await f.run(reader.token, "timeclock.createEvent", START, dryRun)).status).toBe(403);
    const writer = await f.newKey({ attendance: "write" }, "assistant");
    expect((await f.run(writer.token, "timeclock.createEvent", { ...START, durationMinutes: 1081 })).status).toBe(400);
    expect((await f.events()).sessions).toEqual([]);
    await unchanged();
  });

  it("never clocks anyone in or out", async () => {
    const f = await fixture();
    const [ann] = f.ids.students;
    const other = await f.session("Build night", NOW - HOUR, NOW + HOUR);
    expect((await f.operator.mutation(api.timeclock.clockGroup, { sessionId: other, mode: "in", expectedRevision: 1, expected: [{ studentId: ann, intervalId: null }], key: "synthetic-clock-in-1" })).ok).toBe(true);
    const before = await f.clockRows();
    expect(before.intervals).toHaveLength(1);
    expect(before.locks).toHaveLength(1);

    const asking = await f.newKey();
    const asked = await f.run(asking.token, "timeclock.createEvent", START);
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toMatchObject({ status: "approved" });
    const direct = await f.newKey({ attendance: "write" }, "assistant");
    expect((await f.run(direct.token, "timeclock.createEvent", START)).body.status).toBe("done");
    expect((await f.events()).sessions).toHaveLength(3);
    // Two new events, each with a session of its own; the row that was there, every visit and every lock are identical.
    const after = await f.clockRows();
    expect({ ...after, sessions: after.sessions.filter(row => row._id === other) }).toEqual(before);

    const writes = Object.entries(ASSISTANT_OPERATIONS).filter(([name, op]) => op.access === "write" && (op.category === "attendance" || name.startsWith("timeclock."))).map(([name]) => name);
    expect(writes).toEqual(["attendance.setMeetingGroups", "timeclock.createEvent", "attendance.setRequired", "attendance.setRequiredChoice"]);
    for (const operation of ["timeclock.clockIn", "timeclock.clockOut", "timeclock.clockOutAll", "timeclock.endEvent", "timeclock.extend", "timeclock.openEvent"]) {
      const { status, body } = await f.run(direct.token, operation, { sessionId: other, studentId: ann, requestKey: "synthetic-request-2" });
      expect(status, operation).toBe(404);
      expect(body.error?.message).toContain(`no assistant operation called "${operation}"`);
    }
    expect(await f.clockRows()).toEqual(after);
  });

  it("starts the event as Not required, whatever the weekday", async () => {
    const f = await fixture();
    const { token } = await f.newKey({ attendance: "write" }, "assistant");
    const { body } = await f.run(token, "timeclock.createEvent", START);
    expect(body.status, JSON.stringify(body)).toBe("done");
    expect((await f.clockRows()).sessions).toEqual([expect.objectContaining({ requiredOverride: false })]);
  });
});

describe("assistant attendance.setRequired", () => {
  // Closing report rebuilds are scheduled: setTimeout is held too, so a test runs them itself.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); });

  /** Two held Tuesday meetings (Required by the weekday rule) and a Thursday one (not), with students' times in the first two. */
  async function meetings(f: Fixture) {
    const held = (title: string, daysAgo: number) => f.session(title, NOW - daysAgo * DAY, NOW - daysAgo * DAY + 2 * HOUR, { state: "closed" });
    const first = await held("Team meeting", 14), second = await held("Snow day", 7), thursday = await held("Shop night", 5);
    const [ann, ben] = f.ids.students;
    await f.visit(first, ann, NOW - 14 * DAY, NOW - 14 * DAY + HOUR);
    await f.visit(second, ben, NOW - 7 * DAY, NOW - 7 * DAY + HOUR);
    return { first, second, thursday };
  }
  const overrides = async (f: Fixture, sessionIds: Id<"timeclockSessions">[]) => await f.t.run(async ctx => await Promise.all(sessionIds.map(async id => (await ctx.db.get(id))!.requiredOverride ?? null)));
  /** Every clock row, without the one field this change may write. */
  const clockTimes = async (f: Fixture) => {
    const rows = await f.clockRows();
    return { ...rows, sessions: rows.sessions.map(session => ({ ...session, requiredOverride: undefined })) };
  };
  const settle = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const listed = async (f: Fixture, token: string) => Object.fromEntries((await f.read<{ items: { sessionId: string; required: boolean }[] }>(token, "timeclock.events")).items.map(item => [item.sessionId, item.required]));

  it("asks one question without student names, changes nothing until approved, then only marks the meetings", async () => {
    const f = await fixture();
    const { first, second, thursday } = await meetings(f);
    // Someone is clocked in right now, so there is a lock to leave alone too.
    await f.visit(await f.session("Open now", NOW - HOUR, NOW + 10 * HOUR), f.ids.students[2], NOW - HOUR);
    const before = await clockTimes(f);
    const { token } = await f.newKey();
    // Named out of order: the details list them oldest first.
    const args = { sessionIds: [thursday, second, first], required: false };
    const question = {
      preview: "Can I mark 2 meetings Not required: Tue, Oct 27, 2026 and Tue, Nov 3, 2026?",
      previewNote: ["They will stop counting toward required attendance for every student, both those who came and those who missed, and become Other meetings.", "No clock-in or clock-out times change."],
      previewLines: ["“Team meeting” · Tue, Oct 27, 2026: Required → Not required", "“Snow day” · Tue, Nov 3, 2026: Required → Not required", "“Shop night” · Thu, Nov 5, 2026: Not required, stays the same"],
    };
    const preview = await f.run(token, "attendance.setRequired", args, true);
    expect(preview.body).toMatchObject({ status: "preview", needsApproval: true, ...question });
    for (const name of ["Ann", "Ben", "Synthetic"]) expect(JSON.stringify(preview.body)).not.toContain(name);
    expect(await f.requests()).toEqual([]);
    expect(await overrides(f, [first, second, thursday])).toEqual([null, null, null]);

    const asked = await f.run(token, "attendance.setRequired", args);
    expect(asked.body).toMatchObject({ status: "pending", ...question });
    expect(await overrides(f, [first, second, thursday])).toEqual([null, null, null]);
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    await settle(f);
    expect(await overrides(f, [first, second, thursday])).toEqual([false, false, null]);
    expect(JSON.parse((await f.requests())[0].resultJson!)).toEqual({ changedSessionIds: [second, first] });
    expect(await listed(f, token)).toMatchObject({ [first]: false, [second]: false, [thursday]: false });
    expect(await clockTimes(f)).toEqual(before);
    expect([before.intervals.length, before.locks.length]).toEqual([3, 1]);
  });

  it("runs at once when the Coach approves in the assistant, and marks a meeting Required again", async () => {
    const f = await fixture();
    const { second } = await meetings(f);
    const before = await clockTimes(f);
    const { token, keyId } = await f.newKey({ attendance: "write" }, "assistant");
    const off = await f.run(token, "attendance.setRequired", { sessionIds: [second], required: false });
    expect(off.body).toMatchObject({ status: "done", result: { changedSessionIds: [second] } });
    await settle(f);
    expect((await listed(f, token))[second]).toBe(false);
    const on = await f.run(token, "attendance.setRequired", { sessionIds: [second], required: true }, true);
    expect(on.body).toMatchObject({ needsApproval: false, preview: "Can I mark “Snow day” on Tue, Nov 3, 2026 Required?", previewNote: ["It will count toward required attendance for every student: attended for those there for 1 hour in a row during the planned time, missed for everyone else.", "No clock-in or clock-out times change."] });
    expect((await f.run(token, "attendance.setRequired", { sessionIds: [second], required: true })).body.status).toBe("done");
    await settle(f);
    expect(await overrides(f, [second])).toEqual([true]);
    expect(await clockTimes(f)).toEqual(before);
    const audit = await f.t.run(ctx => ctx.db.query("audit").collect());
    expect(audit.filter(row => row.action === "setRequired")).toMatchObject([{ actorId: f.ids.coach.user, assistantKeyId: keyId }, { actorId: f.ids.coach.user, assistantKeyId: keyId }]);
  });

  /** `count` more held meetings, all on Monday, November 9 (not Required by the weekday rule), one minute apart. */
  async function extras(f: Fixture, count: number) {
    const ids = [];
    for (let i = 0; i < count; i++) ids.push(await f.session(`Extra ${i}`, NOW - DAY + i * MIN, NOW - DAY + (i + 1) * MIN, { state: "closed" }));
    return ids;
  }

  it("says a meeting is in progress, and takes and names 7 at once", async () => {
    const f = await fixture();
    const open = await f.session("Open now", NOW - HOUR, NOW + 10 * HOUR);
    const sessionIds = [open, ...await extras(f, 6)];
    const { token } = await f.newKey();
    const one = await f.run(token, "attendance.setRequired", { sessionIds: [open], required: false }, true);
    expect(one.body.preview).toBe("Can I mark “Open now” on Tue, Nov 10, 2026 Not required?");
    expect(one.body.previewLines).toEqual(["“Open now” · Tue, Nov 10, 2026, in progress: Required → Not required"]);

    await f.t.run(ctx => ctx.db.patch(open, { requiredOverride: false }));
    const seven = await f.run(token, "attendance.setRequired", { sessionIds, required: true });
    expect(seven.body.preview).toBe(`Can I mark 7 meetings Required: ${"Mon, Nov 9, 2026, ".repeat(5)}Mon, Nov 9, 2026 and Tue, Nov 10, 2026?`);
    expect(await f.coach.mutation(approve, { requestId: seven.body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    await settle(f);
    expect(await overrides(f, sessionIds)).toEqual(Array(7).fill(true));
  });

  it("waits for the Coach under Confirm sensitive changes only", async () => {
    const f = await fixture();
    const { second } = await meetings(f);
    const { token } = await f.newKey({ attendance: "write" }, "sensitive");
    expect((await f.run(token, "attendance.setRequired", { sessionIds: [second], required: false })).body.status).toBe("pending");
    expect(await overrides(f, [second])).toEqual([null]);
  });

  type Meetings = Awaited<ReturnType<typeof meetings>>;
  const refused: [string, (f: Fixture, rows: Meetings) => Promise<{ args: Record<string, unknown>; scopes?: Partial<AssistantScopes> }>, number, string][] = [
    ["a key that can only see Attendance", async (_f, rows) => ({ args: { sessionIds: [rows.second], required: false }, scopes: { attendance: "read" } }), 403, "Attendance"],
    ["a canceled meeting", async (f, rows) => { await f.t.run(ctx => ctx.db.patch(rows.second, { state: "cancelled" })); return { args: { sessionIds: [rows.first, rows.second], required: false } }; }, 422, "“Snow day” was canceled, so it never counts."],
    // Already not Required by the weekday rule: still refused for being canceled, not as nothing to change.
    ["only a canceled meeting already Not required", async (f, rows) => { await f.t.run(ctx => ctx.db.patch(rows.thursday, { state: "cancelled" })); return { args: { sessionIds: [rows.thursday], required: false } }; }, 422, "was canceled"],
    ["an Outreach meeting set to Required", async (f, rows) => ({ args: { sessionIds: [rows.first, await f.session("Library outreach", NOW - 3 * DAY, NOW - 3 * DAY + HOUR, { state: "closed" })], required: true } }), 422, "Outreach is never Required"],
    ["another season's meeting", async (f, rows) => ({ args: { sessionIds: [rows.first, await f.session("Last season", NOW - 3 * DAY, NOW - 3 * DAY + HOUR, { state: "closed", seasonId: f.ids.oldSeason })], required: false } }), 404, "That VenomTime event isn't in the current season."],
    ["a change that changes nothing", async (_f, rows) => ({ args: { sessionIds: [rows.first, rows.second], required: true } }), 422, "Nothing to change: those meetings are already Required."],
    ["more meetings than one request takes", async (f, rows) => {
      return { args: { sessionIds: [rows.first, ...await extras(f, MAX_REQUIRED_CHANGES)], required: false } };
    }, 400, "sessionIds"],
  ];
  it.each(refused)("refuses %s before anything waits for the Coach", async (_name, arrange, status, message) => {
    expect(ASSISTANT_LIMITS.requiredMeetings).toBe(MAX_REQUIRED_CHANGES);
    const f = await fixture();
    const rows = await meetings(f);
    const { args, scopes } = await arrange(f, rows);
    const before = await f.clockRows();
    for (const mode of ["all", "assistant"] as const) {
      const { token } = await f.newKey(scopes ?? { attendance: "write" }, mode);
      for (const dryRun of [true, false]) {
        const answer = await f.run(token, "attendance.setRequired", args, dryRun);
        expect(answer.status, JSON.stringify(answer.body)).toBe(status);
        expect(answer.body.error?.message).toContain(message);
      }
    }
    expect(await f.requests()).toEqual([]);
    expect(await f.clockRows()).toEqual(before);
  });

  it.each<[string, (f: Fixture, rows: Meetings) => Promise<unknown>]>([
    ["a Coach changed one of the meetings", (f, rows) => f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [rows.second], required: false })],
    // Not in the question or its lines: only the fingerprint sees it.
    ["one of them was canceled", (f, rows) => f.t.run(ctx => ctx.db.patch(rows.second, { state: "cancelled" }))],
  ])("refuses approval when %s after the request", async (_name, change) => {
    const f = await fixture();
    const rows = await meetings(f);
    const { token } = await f.newKey();
    const asked = await f.run(token, "attendance.setRequired", { sessionIds: [rows.first, rows.second], required: false });
    expect(asked.body.status).toBe("pending");
    await change(f, rows);
    await settle(f);
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
    expect(await overrides(f, [rows.first])).toEqual([null]);
  });
});

const OPEN_IN_VENOMTIME = "“Build night” is open in VenomTime now, so an assistant can't cancel it or change its time. A Coach can make this change in Venom Status.";
describe("a key with Attendance but without Events", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); });

  it("learns nothing about events that are only in Venom Status, except that a meeting was opened", async () => {
    const f = await fixture();
    const [ann] = f.ids.students;
    await f.t.run(ctx => ctx.db.insert("attendanceReportBackfills", { seasonId: f.ids.season, state: "complete", cursor: null, processed: 0, updatedAt: 1 }));
    const create = (name: string, startsAt: number) => f.coach.mutation(api.admin.createEvent, { name, type: "Team", startsAt, endsAt: NOW + 2 * HOUR, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [], audienceKind: "everyone" });
    const heldId = await create("Private outreach plan", NOW - HOUR);
    await create("Private surprise party", NOW + HOUR);
    const [row] = await f.t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", heldId)).take(2));
    await openInVenomTime(f, { eventId: heldId, occurrenceId: row._id, entry: "" });
    const held = (await f.clockRows()).sessions[0]._id;
    const listed = await f.session("Build night", NOW - 2 * HOUR, NOW + HOUR);

    const answers = async (scopes: Partial<AssistantScopes>) => {
      const { token } = await f.newKey({ attendance: "write", ...scopes }, "all");
      const direct = await f.newKey({ attendance: "write", ...scopes }, "assistant");
      const mark = { sessionIds: [held, listed], required: false };
      return {
        today: await f.read<{ items: { title: string }[] }>(token, "timeclock.today"), clockedIn: await f.read(token, "timeclock.clockedIn"), events: await f.read<{ items: { title: string }[] }>(token, "timeclock.events"),
        event: await f.read<{ event: { title: string } }>(token, "timeclock.event", { sessionId: held }), month: await f.read<{ events: { title: string }[] }>(token, "attendance.month", { studentId: ann, year: 2026, month: 11 }),
        preview: (await f.run(token, "attendance.setRequired", mark, true)).body, asked: (await f.run(token, "attendance.setRequired", mark)).body,
        refused: (await f.run(direct.token, "attendance.setRequired", { sessionIds: [held], required: true })).body,
        cards: await f.requests(),
      };
    };
    const without = await answers({});
    expect(JSON.stringify(without)).not.toContain("Private");
    expect(without.today.items.map(item => item.title).sort()).toEqual(["Build night", "Team meeting"]);
    expect(without.events.items.map(item => item.title).sort()).toEqual(["Build night", "Team meeting"]);
    expect(without.month.events.map(item => item.title).sort()).toEqual(["Build night", "Team meeting"]);
    expect(without.event.event.title).toBe("Team meeting");
    expect(without.preview.previewLines?.join()).toContain("Team meeting");
    expect(without.asked.status).toBe("pending");
    expect(without.refused.error?.message).toContain("“Team meeting” is an Outreach meeting");
    // The approval still goes through.
    expect(await f.coach.mutation(approve, { requestId: without.asked.requestId! })).toMatchObject({ status: "approved" });

    const withEvents = await answers({ events: "read" });
    expect(withEvents.today.items.map(item => item.title).sort()).toEqual(["Build night", "Private outreach plan", "Private surprise party"]);
    expect(withEvents.month.events.map(item => item.title).sort()).toEqual(["Build night", "Private outreach plan", "Private surprise party"]);
    expect(withEvents.event.event.title).toBe("Private outreach plan");
  });
});

const UNSENT_CHANGE = "“Build night” is open in VenomTime now, and an earlier change to it hasn't reached Team Calendar yet, so an assistant can't change it now. A Coach can make this change in Venom Status.";
/** How an event is tied to its Team Calendar entry. "adding": Venom Status is still adding it and has not recorded the entry. */
type CalendarLink = "both" | "event" | "claim" | "adding";

/** An event on Team Calendar from an hour ago to two hours from now, and the VenomTime occurrence a Calendar update made for it. */
async function calendarEvent(f: Fixture, link: CalendarLink = "both") {
  return await f.t.run(async ctx => {
    const eventId = await ctx.db.insert("events", {
      seasonId: f.ids.season, name: "Build night", type: "Team", startsAt: NOW - HOUR, endsAt: NOW + 2 * HOUR, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open",
      allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, calendarRevision: 1,
      ...(link === "adding" ? { calendarChoice: "create" as const, calendarSyncState: "failed" as const } : { calendarChoice: "link" as const, calendarEtag: "synthetic-etag", calendarSyncState: "synced" as const, ...(link === "claim" ? {} : { calendarEventId: "synthetic-build-entry" }) }),
    });
    const entry = link === "adding" ? `ss${(await tokenHash(eventId)).slice(0, 40)}` : "synthetic-build-entry";
    if (link === "both" || link === "claim") await ctx.db.insert("eventCalendarClaims", { calendarEventId: entry, eventId });
    await ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "synthetic", timezone: "America/Chicago", generation: 1 });
    const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "calendar", sourceKey: entry, title: "Build night", allDay: false, scheduledStart: NOW - HOUR, scheduledEnd: NOW + 2 * HOUR, providerUpdatedAt: NOW - DAY, cancelled: false, observedAt: NOW - DAY, revision: 1, needsReview: false });
    return { eventId, occurrenceId, entry };
  });
}
type CalendarEvent = Awaited<ReturnType<typeof calendarEvent>>;

/** An operator opens the event in VenomTime and clocks Ann in. */
async function openInVenomTime(f: Fixture, { occurrenceId }: CalendarEvent) {
  const opened = await f.operator.mutation(api.timeclock.openOccurrence, { occurrenceId, key: "synthetic-open-build" });
  expect(opened.ok).toBe(true);
  expect((await f.operator.mutation(api.timeclock.clockGroup, { sessionId: opened.sessionId!, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.students[0], intervalId: null }], key: "synthetic-build-clock-in" })).ok).toBe(true);
}

/** What the next Team Calendar update tells VenomTime: the event as Venom Status now has it (the push sends it to Google). */
async function calendarUpdate(f: Fixture, { eventId, entry }: CalendarEvent) {
  const event = (await f.t.run(ctx => ctx.db.get(eventId)))!;
  await f.t.mutation(internal.timeclock.applyCalendarOccurrence, { sourceKey: entry, title: event.name, allDay: false, scheduledStart: event.startsAt, scheduledEnd: event.endsAt, cancelled: event.cancelled ?? false, providerUpdatedAt: Date.now(), observedAt: Date.now(), generation: 1 });
}

const TIME_CHANGES: [string, "events.cancel" | "events.updateDetails", Record<string, unknown>, Record<string, unknown>][] = [
  ["canceling", "events.cancel", {}, { cancelled: true }],
  ["an earlier end", "events.updateDetails", { endsAt: NOW - 10 * MIN }, { endsAt: NOW - 10 * MIN }],
  ["a later end", "events.updateDetails", { endsAt: NOW + 3 * HOUR }, { endsAt: NOW + 3 * HOUR }],
  ["a new start", "events.updateDetails", { startsAt: NOW - 30 * MIN }, { startsAt: NOW - 30 * MIN }],
];

describe("assistant event changes while VenomTime has the event open", () => {
  // Calendar pushes and event closes are scheduled; setTimeout is held too, so none runs behind a test's back.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); });

  it.each(TIME_CHANGES)("refuses %s at preview and when approved in the assistant, so nobody is clocked out or moved", async (_name, operation, change) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await openInVenomTime(f, event);
    const before = await f.clockRows();
    expect([before.sessions.length, before.intervals.length, before.locks.length]).toEqual([1, 1, 1]);
    const asking = await f.newKey({ events: "write" }, "all"), direct = await f.newKey({ events: "write" }, "assistant");
    const args = { eventId: event.eventId, ...change };
    const answers = [];
    for (const [key, dryRun] of [[asking, true], [asking, false], [direct, true], [direct, false]] as const) answers.push(await f.run(key.token, operation, args, dryRun));
    // The harm first: after the next Calendar update every session, visit and lock is still the same.
    await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
    for (const { status, body } of answers) {
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ code: "rejected", message: OPEN_IN_VENOMTIME });
    }
    expect(await f.requests()).toEqual([]);
    // The run step refuses on its own, not only the preview built before it.
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId: direct.keyId, operation, args })).rejects.toThrow("is open in VenomTime now");
  });

  it.each(TIME_CHANGES)("refuses %s of a meeting that is only in Venom Status, but allows a new name, while it is open", async (_name, operation, change) => {
    const f = await fixture();
    const eventId = await f.coach.mutation(api.admin.createEvent, { name: "Build night", type: "Team", startsAt: NOW - HOUR, endsAt: NOW + 2 * HOUR, destination: "Synthetic Shop", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [], audienceKind: "everyone" });
    const [row] = await f.t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", eventId)).take(2));
    await openInVenomTime(f, { eventId, occurrenceId: row._id, entry: "" });
    const before = await f.clockRows();
    const { token, keyId } = await f.newKey({ events: "write" }, "assistant");
    for (const dryRun of [true, false]) {
      const { status, body } = await f.run(token, operation, { eventId, ...change }, dryRun);
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ code: "rejected", message: OPEN_IN_VENOMTIME });
    }
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId, operation, args: { eventId, ...change } })).rejects.toThrow("is open in VenomTime now");
    expect((await f.run(token, "events.updateDetails", { eventId, name: "Build night (shop)" })).body.status).toBe("done");
    expect(await f.clockRows()).toEqual(before);
  });

  it.each(TIME_CHANGES)("refuses %s at approval when VenomTime opened the event after the request", async (_name, operation, change) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    const { token } = await f.newKey({ events: "write" }, "all");
    const asked = await f.run(token, operation, { eventId: event.eventId, ...change });
    expect(asked.body.status, JSON.stringify(asked.body)).toBe("pending");
    await openInVenomTime(f, event);
    const before = await f.clockRows();
    const decided = await f.coach.mutation(approve, { requestId: asked.body.requestId! });
    await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
    expect(decided).toEqual({ status: "failed", failureMessage: OPEN_IN_VENOMTIME });
  });

  it.each(TIME_CHANGES)("still allows %s before VenomTime opens the event, with another event open", async (_name, operation, change, changed) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    const unchanged = await f.someoneClockedIn();
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, operation, { eventId: event.eventId, ...change });
    expect(body.status, JSON.stringify(body)).toBe("done");
    expect(await f.t.run(ctx => ctx.db.get(event.eventId))).toMatchObject(changed);
    await calendarUpdate(f, event);
    await unchanged();
  });

  it.each([["", false], [", also after VenomTime extended it", true]] as const)("still allows a new name and place while a synced event is open%s, and nobody's clock changes", async (_name, extended) => {
    vi.stubEnv("TIMECLOCK_OPERATOR_PIN", "synthetic-test-pin-3190");
    const f = await fixture();
    const event = await calendarEvent(f);
    await openInVenomTime(f, event);
    if (extended) {
      const [session] = (await f.clockRows()).sessions;
      expect((await f.operator.mutation(api.timeclock.extend, { sessionId: session._id, halfHours: 2, expectedRevision: session.revision, pin: "synthetic-test-pin-3190", key: "synthetic-extend-build" })).ok).toBe(true);
    }
    const before = await f.clockRows();
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, "events.updateDetails", { eventId: event.eventId, name: "Build night (shop)", destination: "Synthetic Lab", startsAt: NOW - HOUR, endsAt: NOW + 2 * HOUR });
    expect(body.status, JSON.stringify(body)).toBe("done");
    expect(await f.t.run(ctx => ctx.db.get(event.eventId))).toMatchObject({ name: "Build night (shop)", destination: "Synthetic Lab" });
    await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
  });

  it("refuses a new name or place while an earlier time change has not reached Team Calendar", async () => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await openInVenomTime(f, event);
    // A Coach ended it early and the push failed: VenomTime still has the old end.
    await f.t.run(ctx => ctx.db.patch(event.eventId, { endsAt: NOW - 10 * MIN, calendarSyncState: "failed", calendarSyncError: "Synthetic push failure" }));
    const before = await f.clockRows();
    const asking = await f.newKey({ events: "write" }, "all"), direct = await f.newKey({ events: "write" }, "assistant");
    const args = { eventId: event.eventId, name: "Build night (shop)" };
    const answers = [];
    for (const [key, dryRun] of [[asking, true], [asking, false], [direct, false]] as const) answers.push(await f.run(key.token, "events.updateDetails", args, dryRun));
    // A rename would be pushed with the unsent end, and the next Calendar update would clock Ann out.
    if ((await f.t.run(ctx => ctx.db.get(event.eventId)))!.name !== "Build night") await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
    for (const { status, body } of answers) {
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ code: "rejected", message: UNSENT_CHANGE });
    }
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId: direct.keyId, operation: "events.updateDetails", args })).rejects.toThrow("hasn't reached Team Calendar yet");
  });

  it("refuses a new name or place when a synced meeting's time differs from the open session's", async () => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await openInVenomTime(f, event);
    // A repeating-meeting change moved the end, and it never reached Google: the meeting still says 'synced'.
    await f.t.run(ctx => ctx.db.patch(event.eventId, { endsAt: NOW - 10 * MIN }));
    const before = await f.clockRows();
    const { token, keyId } = await f.newKey({ events: "write" }, "assistant");
    const args = { eventId: event.eventId, destination: "Synthetic Lab" };
    const answers = [await f.run(token, "events.updateDetails", args, true), await f.run(token, "events.updateDetails", args)];
    if ((await f.t.run(ctx => ctx.db.get(event.eventId)))!.destination !== "Synthetic Shop") await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
    for (const { status, body } of answers) {
      expect(status).toBe(422);
      expect(body.error?.message).toBe(UNSENT_CHANGE);
    }
    await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId, operation: "events.updateDetails", args })).rejects.toThrow("hasn't reached Team Calendar yet");
  });

  it("still allows a new name while an all-day entry is open with its own window", async () => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await openInVenomTime(f, event);
    await f.t.run(async ctx => {
      await ctx.db.patch(event.occurrenceId, { allDay: true });
      const session = (await ctx.db.query("timeclockSessions").first())!;
      await ctx.db.patch(session._id, { scheduledStart: NOW, scheduledEnd: NOW + 5 * HOUR, effectiveEnd: NOW + 5 * HOUR });
    });
    const before = await f.clockRows();
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, "events.updateDetails", { eventId: event.eventId, name: "Build night (shop)" });
    expect(body.status, JSON.stringify(body)).toBe("done");
    expect(await f.clockRows()).toEqual(before);
  });

  it.each<[string, "events.cancel" | "events.updateDetails", Record<string, unknown>]>([
    ["canceling", "events.cancel", {}], ["a new name", "events.updateDetails", { name: "Synthetic new name" }], ["a new place", "events.updateDetails", { destination: "Synthetic Lab" }], ["a later end", "events.updateDetails", { endsAt: NOW + 3 * HOUR }],
  ])("refuses %s while the event is still being connected to a Team Calendar entry, open or not", async (_name, operation, change) => {
    const refusal = "“Build night” isn't connected to Team Calendar yet, so an assistant can't change it now. A Coach can make this change in Venom Status.";
    for (const opened of [true, false]) {
      const f = await fixture();
      const event = await calendarEvent(f);
      if (opened) await openInVenomTime(f, event);
      const asking = await f.newKey({ events: "write" }, "all"), direct = await f.newKey({ events: "write" }, "assistant");
      const args = { eventId: event.eventId, ...change };
      // Asked for while the event was connected; at approval it no longer is.
      const asked = opened ? null : await f.run(asking.token, operation, args);
      await f.t.run(ctx => ctx.db.patch(event.eventId, { calendarEtag: undefined, calendarSyncState: "pending" }));
      const before = await f.t.run(ctx => ctx.db.get(event.eventId)), clock = await f.clockRows();
      for (const [key, dryRun] of [[asking, true], [direct, true], [direct, false]] as const) {
        const { status, body } = await f.run(key.token, operation, args, dryRun);
        expect(status).toBe(422);
        expect(body.error).toMatchObject({ code: "rejected", message: refusal });
      }
      await expect(f.t.mutation(internal.assistantKeys.trialWrite, { keyId: direct.keyId, operation, args })).rejects.toThrow("isn't connected to Team Calendar yet");
      if (asked) expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "failed", failureMessage: refusal });
      expect(await f.t.run(ctx => ctx.db.get(event.eventId))).toEqual(before);
      expect(await f.clockRows()).toEqual(clock);
    }
  });

  it.each<[string, CalendarLink]>([["only the event's own entry id", "event"], ["only a claim on the entry", "claim"], ["an entry Venom Status is still recording", "adding"]])("finds the open event through %s", async (_name, link) => {
    const f = await fixture();
    const event = await calendarEvent(f, link);
    await openInVenomTime(f, event);
    const { token } = await f.newKey({ events: "write" }, "all");
    const { status, body } = await f.run(token, "events.cancel", { eventId: event.eventId }, true);
    expect(status).toBe(422);
    expect(body.error?.message).toBe(OPEN_IN_VENOMTIME);
  });
});

/** VenomTime's entry for the event, and what was recorded about its schedule. */
const entryRows = (f: Fixture, { occurrenceId }: CalendarEvent) => f.t.run(async ctx => ({ entry: (await ctx.db.get(occurrenceId))!, revisions: await ctx.db.query("timeclockScheduleRevisions").collect() }));

describe("assistant event changes before VenomTime opens the event", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); });

  // What opening the event gives right after the change: a refusal code, or the new window.
  it.each<[string, "events.cancel" | "events.updateDetails", Record<string, unknown>, string | [number, number]]>([
    ["canceling", "events.cancel", {}, "UNAVAILABLE"],
    ["an end already past", "events.updateDetails", { endsAt: NOW - 10 * MIN }, "INVALID_WINDOW"],
    ["an earlier end", "events.updateDetails", { endsAt: NOW + HOUR }, [NOW - HOUR, NOW + HOUR]],
    ["a later end", "events.updateDetails", { endsAt: NOW + 3 * HOUR }, [NOW - HOUR, NOW + 3 * HOUR]],
    ["a new start", "events.updateDetails", { startsAt: NOW - 30 * MIN }, [NOW - 30 * MIN, NOW + 2 * HOUR]],
  ])("%s also updates VenomTime's entry, so the next Calendar update changes nobody's clock", async (_name, operation, change, opens) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, operation, { eventId: event.eventId, ...change });
    expect(body.status, JSON.stringify(body)).toBe("done");
    const changed = await entryRows(f, event);

    // An operator opens the event before the next Calendar refresh, and clocks Ann in if that works.
    const opened = await f.operator.mutation(api.timeclock.openOccurrence, { occurrenceId: event.occurrenceId, key: "synthetic-open-after" });
    if (opened.ok) expect((await f.operator.mutation(api.timeclock.clockGroup, { sessionId: opened.sessionId!, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.students[0], intervalId: null }], key: "synthetic-clock-in-after" })).ok).toBe(true);
    const before = await f.clockRows();
    await calendarUpdate(f, event);
    // The harm first: the refresh finds nothing new, so it touches no session, visit or lock.
    expect(await f.clockRows()).toEqual(before);

    if (typeof opens === "string") {
      expect(opened).toMatchObject({ ok: false, code: opens });
      expect(before).toEqual({ sessions: [], intervals: [], locks: [] });
    } else {
      expect(opened.ok).toBe(true);
      expect(before.sessions[0]).toMatchObject({ scheduledStart: opens[0], scheduledEnd: opens[1], effectiveEnd: opens[1] });
      expect(before.intervals).toHaveLength(1);
    }
    const cause = operation === "events.cancel" ? "cancellation" : "calendar";
    expect(changed.entry).toMatchObject({ revision: 2, cancelled: cause === "cancellation" });
    expect(changed.revisions.map(row => [row.revision, row.cause, row.newStart, row.newEnd])).toEqual([[2, cause, changed.entry.scheduledStart, changed.entry.scheduledEnd]]);
    expect((await entryRows(f, event)).revisions).toEqual(changed.revisions);
  });

  it.each<[string, { endsAt?: number; cancelled?: boolean }]>([
    ["new time", { endsAt: NOW + HOUR }],
    ["cancellation", { cancelled: true }],
  ])("a rename also passes on an earlier %s that never reached Google", async (_name, unsent) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await f.t.run(ctx => ctx.db.patch(event.eventId, { ...unsent, calendarSyncState: "failed", calendarSyncError: "Synthetic push failure" }));
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, "events.updateDetails", { eventId: event.eventId, name: "Build night (shop)" });
    expect(body.status, JSON.stringify(body)).toBe("done");

    // Opened before the next Calendar update, which now carries the earlier change too.
    const opened = await f.operator.mutation(api.timeclock.openOccurrence, { occurrenceId: event.occurrenceId, key: "synthetic-open-after" });
    if (opened.ok) expect((await f.operator.mutation(api.timeclock.clockGroup, { sessionId: opened.sessionId!, mode: "in", expectedRevision: 1, expected: [{ studentId: f.ids.students[0], intervalId: null }], key: "synthetic-clock-in-after" })).ok).toBe(true);
    const before = await f.clockRows();
    await calendarUpdate(f, event);
    expect(await f.clockRows()).toEqual(before);
    expect(opened.ok).toBe(!unsent.cancelled);
  });

  /**
   * Someone edited the Google entry an hour ago (its description, say). An assistant then moved the event three hours later and
   * the push stopped on a conflict. Staff open it at its new start and clock Ann in.
   */
  const movedThenOpened = async () => {
    const f = await fixture();
    const event = await calendarEvent(f);
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, "events.updateDetails", { eventId: event.eventId, startsAt: NOW + 3 * HOUR, endsAt: NOW + 6 * HOUR });
    expect(body.status, JSON.stringify(body)).toBe("done");
    await f.t.run(ctx => ctx.db.patch(event.eventId, { calendarSyncState: "conflict" }));
    vi.setSystemTime(NOW + 3 * HOUR + MIN);
    await openInVenomTime(f, event);
    vi.setSystemTime(NOW + 5 * HOUR);
    const before = await f.clockRows();
    expect([before.sessions.length, before.intervals.length, before.locks.length]).toEqual([1, 1, 1]);
    return { f, event, before };
  };
  /** The entry as Google has it: a refresh of `generation` reads it. */
  const googleRead = (f: Fixture, { entry }: CalendarEvent, generation: number, providerUpdatedAt: number, start: number, end: number) =>
    f.t.mutation(internal.timeclock.applyCalendarOccurrence, { sourceKey: entry, title: "Build night", allDay: false, scheduledStart: start, scheduledEnd: end, cancelled: false, providerUpdatedAt, observedAt: Date.now(), generation });

  it("a refresh that reads the older Google version leaves the clock alone", async () => {
    const { f, event, before } = await movedThenOpened();
    await googleRead(f, event, 1, NOW - HOUR, NOW - HOUR, NOW + 2 * HOUR);
    expect(await f.clockRows()).toEqual(before);
  });

  it("a full sync that reads the older Google version leaves the clock alone and keeps the entry", async () => {
    const { f, event, before } = await movedThenOpened();
    await f.t.run(async ctx => { await ctx.db.patch((await ctx.db.query("timeclockCalendarSync").first())!._id, { generation: 2 }); });
    await googleRead(f, event, 2, NOW - HOUR, NOW - HOUR, NOW + 2 * HOUR);
    await f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation: 2, cursor: null, windowStart: Date.now() - 60 * DAY });
    expect(await f.clockRows()).toEqual(before);
    expect((await entryRows(f, event)).entry.cancelled).toBe(false);
  });

  it("a Google edit made after the assistant's change still applies", async () => {
    const { f, event } = await movedThenOpened();
    await googleRead(f, event, 1, NOW + HOUR, NOW + 3 * HOUR, NOW + 7 * HOUR);
    expect((await f.clockRows()).sessions[0]).toMatchObject({ state: "open", scheduledEnd: NOW + 7 * HOUR, effectiveEnd: NOW + 7 * HOUR });
    expect((await entryRows(f, event)).entry).toMatchObject({ scheduledEnd: NOW + 7 * HOUR, providerUpdatedAt: NOW + HOUR });
  });

  it.each<[string, (f: Fixture, event: CalendarEvent) => Promise<unknown>]>([
    ["an all-day entry's days", (f, event) => f.t.run(ctx => ctx.db.patch(event.occurrenceId, { allDay: true, scheduledStart: undefined, scheduledEnd: undefined, allDayStartDate: "2026-11-10", allDayEndDate: "2026-11-11" }))],
    ["an entry that was opened and has ended", async (f, event) => {
      await openInVenomTime(f, event);
      const sessionId = (await f.clockRows()).sessions[0]._id;
      expect((await f.operator.mutation(api.timeclock.clockGroup, { sessionId, mode: "out", expectedRevision: 1, expected: [{ studentId: f.ids.students[0], intervalId: (await f.clockRows()).intervals[0]._id }], key: "synthetic-clock-out" })).ok).toBe(true);
      await f.t.run(ctx => ctx.db.patch(sessionId, { state: "closed", closedAt: NOW }));
    }],
  ])("a new time leaves %s alone", async (_name, arrange) => {
    const f = await fixture();
    const event = await calendarEvent(f);
    await arrange(f, event);
    const before = { ...await entryRows(f, event), clock: await f.clockRows() };
    const { token } = await f.newKey({ events: "write" }, "assistant");
    const { body } = await f.run(token, "events.updateDetails", { eventId: event.eventId, endsAt: NOW + 3 * HOUR });
    expect(body.status, JSON.stringify(body)).toBe("done");
    // Only whose entry it is gets recorded.
    expect({ ...await entryRows(f, event), clock: await f.clockRows() }).toEqual({ ...before, entry: { ...before.entry, eventId: event.eventId } });
  });
});

describe("assistant and who a meeting is for", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); });
  const settle = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
  /** Every clock row, without the one field this change may write. */
  const clockTimes = async (f: Fixture) => { const rows = await f.clockRows(); return { ...rows, sessions: rows.sessions.map(session => ({ ...session, subteams: undefined })) }; };
  /** A held meeting with a record of who was in each group. */
  const meeting = async (f: Fixture) => {
    const id = await f.session("Shop night", NOW - 5 * DAY, NOW - 5 * DAY + 2 * HOUR, { state: "closed" });
    await f.t.run(async ctx => ctx.db.patch(id, { subteamRosterId: await ctx.db.insert("timeclockSubteamRosters", { seasonId: f.ids.season, members: [{ studentId: f.ids.students[0], groups: ["Build"] }] }) }));
    await f.visit(id, f.ids.students[0], NOW - 5 * DAY, NOW - 5 * DAY + 2 * HOUR);
    return id;
  };
  const groups = async (f: Fixture, id: Id<"timeclockSessions">) => (await f.t.run(ctx => ctx.db.get(id)))!.subteams;

  it("starts an event for the groups it names, and the question names them", async () => {
    const f = await fixture();
    const { token } = await f.newKey({ attendance: "write" }, "assistant");
    const args = { ...START, subteams: ["CAD", "Build"] };
    expect((await f.run(token, "timeclock.createEvent", args, true)).body.preview).toContain("for Build and CAD, lasting ");
    expect((await f.run(token, "timeclock.createEvent", args)).body.status).toBe("done");
    expect((await f.clockRows()).sessions.map(session => session.subteams)).toEqual([["Build", "CAD"]]);
    expect((await f.run(token, "timeclock.createEvent", { ...START, subteams: ["Mechanical"] })).status).toBe(400);
  });

  it.each([
    [{}, "Students and parents will see this meeting in Venom Status.", ["Saturday build"]],
    [{ subteams: ["Build"] }, "Students in Build and their parents will see this meeting in Venom Status.", ["Saturday build"]],
    [{ subteams: ["Build", "CAD"] }, "Students in those subteams and their parents will see this meeting in Venom Status.", ["Saturday build"]],
    [{ title: "Notes at www.example.invalid" }, "Its name has a web address, so it won't be added to Events. Students and parents can still see the name on Attendance.", []],
    [{ title: "Notes at www.example.invalid", subteams: ["Build", "CAD"] }, "Its name has a web address, so it won't be added to Events. Students in Build and CAD and their parents can still see the name on Attendance.", []],
  ])("the question for %j says who will see it, and that is what happens", async (extra, note, events) => {
    const f = await fixture(), unchanged = await f.someoneClockedIn();
    const { token } = await f.newKey({ attendance: "write" }, "assistant"), args = { ...START, ...extra };
    expect((await f.run(token, "timeclock.createEvent", args, true)).body.previewNote![1]).toBe(`${note} Nobody is clocked in or out by this.`);
    // Attendance access is enough: this key has no Events access. A repeat makes no second event.
    for (const _ of [1, 2]) expect((await f.run(token, "timeclock.createEvent", args)).body.status).toBe("done");
    expect((await f.t.run(ctx => ctx.db.query("events").collect())).filter(event => event.importedFrom === "tablet").map(event => event.name)).toEqual(events);
    await unchanged();
  });

  it.each([
    [44, ["Build"], "Subteam meetings under 45 minutes don't count toward subteam attendance."],
    [45, ["Build"], "It counts toward subteam attendance only for students in Build who are there at least 30 minutes in a row."],
    [120, ["CAD", "Build"], "It counts toward subteam attendance only for students in those subteams who are there at least 30 minutes in a row."],
  ])("says what counts for a %i-minute event for %j, and still starts it", async (durationMinutes, subteams, sentence) => {
    const f = await fixture(), { token } = await f.newKey(), args = { ...START, durationMinutes, subteams };
    expect((await f.run(token, "timeclock.createEvent", args, true)).body.previewNote).toEqual([`It starts as soon as this is approved, and any student can clock in then. It starts as Not required. ${sentence}`, `Students in ${subteams.length === 1 ? subteams[0] : "those subteams"} and their parents will see this meeting in Venom Status. Nobody is clocked in or out by this.`]);
    const asked = await f.run(token, "timeclock.createEvent", args);
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "approved", failureMessage: null });
  });

  it("doesn't promise that a meeting which ran under 45 minutes will count", async () => {
    const f = await fixture(), id = await meeting(f);
    await f.t.run(ctx => ctx.db.patch(id, { closedAt: NOW - 5 * DAY + 40 * MIN }));
    const { body } = await f.run((await f.newKey()).token, "attendance.setMeetingGroups", { sessionId: id, subteams: ["Build"] }, true);
    expect(body.previewNote![0]).toBe("It won't count toward subteam attendance: it ran under 45 minutes. It won't count toward required attendance either.");
  });

  it("corrects a held meeting after one clear question, and changes nothing else", async () => {
    const f = await fixture();
    const id = await meeting(f), before = await clockTimes(f);
    const { token } = await f.newKey();
    const asked = await f.run(token, "attendance.setMeetingGroups", { sessionId: id, subteams: ["CAD", "Build"] });
    expect(asked.body).toMatchObject({ status: "pending", preview: "Can I change who “Shop night” on Thu, Nov 5, 2026 was for, from the whole team to Build and CAD?", previewLines: ["“Shop night” · Thu, Nov 5, 2026: the whole team → Build and CAD; stays Not required"] });
    expect(await groups(f, id)).toBeUndefined();
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "approved", failureMessage: null });
    await settle(f);
    expect(await groups(f, id)).toEqual(["Build", "CAD"]);
    const direct = await f.newKey({ attendance: "write" }, "assistant");
    expect((await f.run(direct.token, "attendance.setMeetingGroups", { sessionId: id, subteams: [] })).body.status).toBe("done");
    await settle(f);
    expect(await groups(f, id)).toBeUndefined();
    expect(await clockTimes(f)).toEqual(before);
  });

  it.each([["while it runs", false], ["after it ended", true]])("a name given in Venom Status %s is hidden from a key without Events access, as other events are", async (_, ended) => {
    const f = await fixture(), { token } = await f.newKey({ attendance: "write" }, "assistant"), { token: events } = await f.newKey({ attendance: "write", events: "read" });
    const { sessionId } = (await f.run(token, "timeclock.createEvent", START)).body.result as { sessionId: Id<"timeclockSessions"> };
    const name = async (key: string) => ((await f.run(key, "timeclock.event", { sessionId })).body.result as { event: { title: string } }).event.title;
    expect(await name(token)).toBe("Saturday build");
    if (ended) await f.t.run(ctx => ctx.db.patch(sessionId, { state: "closed", closedAt: NOW }));
    const event = (await f.t.run(ctx => ctx.db.query("events").collect())).find(row => row.importedFrom)!;
    await f.coach.mutation(api.eventCalendar.update, { eventId: event._id, expectedRevision: 0, name: "Private plan" });
    expect([await name(token), await name(events)]).toEqual(["Team meeting", "Private plan"]);
    expect(JSON.stringify((await f.run(token, "attendance.setMeetingGroups", { sessionId, subteams: ["Build"] }, true)).body)).not.toContain("Private plan");
  });

  it("a correction says when the meeting's event changes too, and changes both", async () => {
    const f = await fixture(), { token } = await f.newKey({ attendance: "write" }, "assistant");
    const { sessionId } = (await f.run(token, "timeclock.createEvent", START)).body.result as { sessionId: Id<"timeclockSessions"> };
    const args = { sessionId, subteams: ["Build"] }, note = "Its event in Venom Status will be for Build too.";
    expect((await f.run(token, "attendance.setMeetingGroups", args, true)).body.previewNote!.join(" ")).toContain(note);
    expect((await f.run(token, "attendance.setMeetingGroups", args)).body.status).toBe("done");
    expect(await groups(f, sessionId)).toEqual(["Build"]);
    expect((await f.t.run(ctx => ctx.db.query("events").collect())).find(event => event.importedFrom)).toMatchObject({ audienceKind: "subteams", audienceSubteams: ["Build"] });
  });

  it("the question says when required attendance changes, both ways, and approval is refused when that changed meanwhile", async () => {
    const f = await fixture(), id = await meeting(f), { token } = await f.newKey(), { token: direct } = await f.newKey({ attendance: "write" }, "assistant");
    await f.t.run(ctx => ctx.db.patch(id, { requiredOverride: true }));
    const ask = async (subteams: string[]) => (await f.run(token, "attendance.setMeetingGroups", { sessionId: id, subteams }, true)).body;
    expect(await ask(["Build"])).toMatchObject({
      preview: "Can I change who “Shop night” on Thu, Nov 5, 2026 was for, from the whole team to Build, and make it Not required?",
      previewNote: [
        "It will count toward subteam attendance for students who were in Build when it was opened and there at least 30 minutes in a row, not toward required attendance.",
        "It is Required now. It will stop counting toward required attendance for every student, both those who came and those who missed, and become an Other meeting. No clock-in or clock-out times change.",
      ],
      previewLines: ["“Shop night” · Thu, Nov 5, 2026: the whole team → Build; Required → Not required"],
    });
    expect((await f.run(direct, "attendance.setMeetingGroups", { sessionId: id, subteams: ["Build"] })).body.status).toBe("done");
    expect(await ask(["CAD"])).toMatchObject({ previewLines: ["“Shop night” · Thu, Nov 5, 2026: Build → CAD; stays Not required"] });
    expect(await ask([])).toMatchObject({
      preview: "Can I change who “Shop night” on Thu, Nov 5, 2026 was for, from Build to the whole team, and make it Required?",
      previewNote: [
        "It will stop counting toward any subteam's attendance.",
        "It is Not required now. It will count toward required attendance for every student: attended for those there for 1 hour in a row during the planned time, missed for everyone else. No clock-in or clock-out times change.",
      ],
      previewLines: ["“Shop night” · Thu, Nov 5, 2026: Build → the whole team; Not required → Required"],
    });
    const asked = await f.run(token, "attendance.setMeetingGroups", { sessionId: id, subteams: [] });
    await f.t.run(ctx => ctx.db.patch(id, { requiredOverride: false }));
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
    expect(await groups(f, id)).toEqual(["Build"]);
  });

  it("each short-meeting note is said only for the attendance the meeting will count toward", async () => {
    const f = await fixture(), id = await meeting(f), { token } = await f.newKey(), start = NOW - 5 * DAY;
    const note = async (subteams: string[]) => (await f.run(token, "attendance.setMeetingGroups", { sessionId: id, subteams }, true)).body.previewNote!;
    const plan = (minutes: number, groups?: string[]) => f.t.run(ctx => ctx.db.patch(id, { requiredOverride: true, scheduledEnd: start + minutes * MIN, effectiveEnd: start + minutes * MIN, closedAt: start + minutes * MIN, subteams: groups }));
    const warning = "This meeting is planned for 1 hour or less.", stops = "It is Required now. It will stop counting toward required attendance for every student, both those who came and those who missed, and become an Other meeting. No clock-in or clock-out times change.";
    await plan(40);
    expect(await note(["Build"])).toEqual(["It won't count toward subteam attendance: it ran under 45 minutes. It won't count toward required attendance either.", stops]);
    await plan(50);
    expect(await note(["Build"])).toEqual([expect.stringContaining("there at least 30 minutes in a row"), stops]);
    for (const [minutes, warned] of [[40, true], [60, true], [61, false]] as const) {
      await plan(minutes, ["Build"]);
      const [subteams, required] = await note([]);
      expect(subteams).toBe("It will stop counting toward any subteam's attendance.");
      expect([minutes, required.includes(warning)]).toEqual([minutes, warned]);
    }
    await f.t.run(ctx => ctx.db.patch(id, { requiredOverride: false, scheduledEnd: start + 40 * MIN }));
    expect((await note([]))[1]).toBe("It stays Not required. No clock-in or clock-out times change.");
  });

  it("says a meeting for Mentors only already counts for no subteam", async () => {
    const f = await fixture(), id = await meeting(f);
    await f.t.run(async ctx => {
      const eventId = await ctx.db.insert("events", { seasonId: f.ids.season, name: "Shop night", type: "Team", startsAt: NOW - 5 * DAY, endsAt: NOW - 5 * DAY + 2 * HOUR, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, audienceKind: "mentorsOnly" });
      await ctx.db.patch((await ctx.db.get(id))!.occurrenceId, { source: "app", sourceKey: eventId, eventId });
    });
    const { status, body } = await f.run((await f.newKey({ attendance: "write", events: "read" })).token, "attendance.setMeetingGroups", { sessionId: id, subteams: [] }, true);
    expect([status, body.error?.message]).toEqual([422, "Nothing to change: that meeting already counts for no subteam."]);
  });

  it("refuses approval when a Coach changed the groups after the request", async () => {
    const f = await fixture();
    const id = await meeting(f);
    const asked = await f.run((await f.newKey()).token, "attendance.setMeetingGroups", { sessionId: id, subteams: ["Build"] });
    await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["CAD"] });
    expect(await f.coach.mutation(approve, { requestId: asked.body.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
    expect(await groups(f, id)).toEqual(["CAD"]);
  });

  it.each<[string, Partial<Doc<"timeclockSessions">>, string[], Partial<AssistantScopes>, number, string]>([
    ["a key that can only see Attendance", {}, ["Build"], { attendance: "read" }, 403, "Attendance"],
    ["a canceled meeting", { state: "cancelled" }, ["Build"], { attendance: "write" }, 422, "was canceled"],
    ["a meeting without a record of the subteams", { subteamRosterId: undefined }, ["Build"], { attendance: "write" }, 422, "has no record of who was in each subteam"],
    ["no change", {}, [], { attendance: "write" }, 422, "already for the whole team"],
  ])("refuses %s before anything waits for the Coach", async (_name, change, subteams, scopes, status, message) => {
    const f = await fixture();
    const id = await meeting(f);
    await f.t.run(ctx => ctx.db.patch(id, change));
    for (const mode of ["all", "assistant"] as const) for (const dryRun of [true, false]) {
      const answer = await f.run((await f.newKey(scopes, mode)).token, "attendance.setMeetingGroups", { sessionId: id, subteams }, dryRun);
      expect(answer.status, JSON.stringify(answer.body)).toBe(status);
      expect(answer.body.error?.message).toContain(message);
    }
    expect(await f.requests()).toEqual([]);
  });

  it.each<[string, string[] | undefined, Partial<Doc<"events">>, string[]]>([
    ["Mentors only", undefined, { audienceKind: "mentorsOnly" }, ["Mentor"]],
    ["certain students", undefined, { audienceKind: "students" }, ["specific students"]],
    ["subteams", ["Programming"], { audienceKind: "subteams", audienceSubteams: ["Programming"] }, ["Programming"]],
  ])("a key without Events doesn't learn that a hidden event was for %s", async (_name, subteams, audience, secrets) => {
    const f = await fixture(), id = await meeting(f);
    await f.t.run(async ctx => {
      const eventId = await ctx.db.insert("events", { seasonId: f.ids.season, name: "Shop night", type: "Team", startsAt: NOW - 5 * DAY, endsAt: NOW - 5 * DAY + 2 * HOUR, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...audience });
      await ctx.db.patch((await ctx.db.get(id))!.occurrenceId, { source: "app", sourceKey: eventId, eventId });
      await ctx.db.patch(id, { subteams });
    });
    const ask = async (chosen: string[], scopes: Partial<AssistantScopes> = {}) => (await f.run((await f.newKey({ attendance: "write", ...scopes })).token, "attendance.setMeetingGroups", { sessionId: id, subteams: chosen }, true)).body;
    expect(await ask(["Build"])).toMatchObject({
      preview: "Can I change who “Team meeting” on Thu, Nov 5, 2026 was for to Build?",
      previewLines: ["“Team meeting” · Thu, Nov 5, 2026: → Build; stays Not required"],
    });
    const whole = await ask([]);
    if (subteams) expect(whole).toMatchObject({ preview: "Can I change who “Team meeting” on Thu, Nov 5, 2026 was for to the whole team?", previewNote: ["It will count toward no subteam's attendance.", expect.any(String)] });
    else expect(whole.error?.message).toBe("Nothing to change: that meeting is already set that way.");
    for (const secret of ["Shop night", "Mentors only", ...secrets]) expect(JSON.stringify([await ask(["Build"]), whole])).not.toContain(secret);
    expect(JSON.stringify(await ask(["Build"], { events: "read" }))).toContain("Shop night");
  });

  it("calls a Venom Status meeting \"Team meeting\" for a key without Events", async () => {
    const f = await fixture();
    const id = await meeting(f);
    await f.t.run(async ctx => ctx.db.patch((await ctx.db.get(id))!.occurrenceId, { source: "app" }));
    const ask = async (scopes: Partial<AssistantScopes>) => JSON.stringify((await f.run((await f.newKey({ attendance: "write", ...scopes })).token, "attendance.setMeetingGroups", { sessionId: id, subteams: ["Build"] }, true)).body);
    const without = await ask({});
    expect(without).toContain("Team meeting");
    expect(without).not.toContain("Shop night");
    expect(await ask({ events: "read" })).toContain("Shop night");
  });
});
