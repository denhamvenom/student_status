/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyAssistantScopes } from "../shared/assistant-keys";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";

/** Synthetic data only. Coach Home's two lookups, checked against the functions behind the pages they link to where one exists. */
const modules = import.meta.glob("./**/*.ts");
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Noon in Chicago on Thursday, December 17, 2026. The fixture's rows are created on December 1. */
const NOW = Date.parse("2026-12-17T18:00:00Z");
const TONIGHT = Date.parse("2026-12-18T06:00:00Z");
const HASH = "a".repeat(64);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T18:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Test = ReturnType<typeof createTest>;
type Student = Partial<Doc<"students">> & { legalName: string };

async function fixture(t: Test = createTest(schema, modules)) {
  const base = await t.run(async ctx => {
    const account = async (name: string, role: Doc<"appUsers">["role"], extra: Partial<Doc<"appUsers">> = {}, sessionRole?: Doc<"operatingRoles">["role"]) => {
      const email = `${name}@example.invalid`;
      const auth = await ctx.db.insert("users", { email });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, name, email, role, travelLead: false, financialEdit: false, active: true, ...extra });
      const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: NOW + 30 * DAY });
      if (sessionRole) await ctx.db.insert("operatingRoles", { sessionId: session, userId: user, role: sessionRole, accessRevision: 0 });
      return { auth, user, session };
    };
    const coach = await account("coach", "coach");
    const people = {
      coach,
      coachInParentSession: await account("coach-parent-session", "coach", {}, "parent"),
      otherCoach: await account("other-coach", "coach"),
      inactiveCoach: await account("inactive-coach", "coach", { active: false }),
      mentor: await account("mentor", "mentor"),
      travelLead: await account("lead", "mentor", { travelLead: true }),
      parent: await account("parent", "parent"),
      parentAsLead: await account("parent-lead", "parent", { parentStaffAccess: "travelLead" }, "travelLead"),
      student: await account("student", "student"),
    };
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, startsAt: 0, status: "active", permissionVersion: "DRAFT", permissionSigningPaused: false, createdBy: coach.user });
    const oldSeason = await ctx.db.insert("seasons", { name: "Synthetic 2025–26", year: 2026, startsAt: 0, status: "archived", permissionVersion: "DRAFT", createdBy: coach.user });
    const version = await ctx.db.insert("permissionVersions", { seasonId: season, version: "T1", title: "Synthetic", wording: "Synthetic", schoolName: "Synthetic", teamName: "Synthetic", medications: [], administrationText: "Synthetic", acknowledgmentText: "Synthetic", createdBy: coach.user, createdAt: 1 });
    return { people, season, oldSeason, version };
  });
  const coachId = base.people.coach.user;
  const as = (who: keyof typeof base.people) => t.withIdentity({ subject: `${base.people[who].auth}|${base.people[who].session}` });
  const coach = as("coach");

  const add = {
    event: (over: Partial<Doc<"events">> = {}) => t.run(ctx => {
      const startsAt = over.startsAt ?? NOW + 3 * DAY;
      return ctx.db.insert("events", { seasonId: base.season, name: "Build night", type: "Team", startsAt, endsAt: startsAt + 2 * HOUR, destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over });
    }),
    series: () => t.run(ctx => ctx.db.insert("eventSeries", {
      seasonId: base.season, createdBy: coachId, createdAt: 1, name: "Daily build", status: "active", origin: "created",
      template: { type: "Team", destination: "Synthetic lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false },
      localStartTime: "16:00", durationMinutes: 120, weekdays: [1], intervalWeeks: 1, startDate: "2026-12-01", timeZone: "America/Chicago", templateRevision: 1,
    })),
    student: (over: Student = { legalName: "Avery Parkerson" }) => t.run(ctx => ctx.db.insert("students", { seasonId: base.season, preferredName: over.legalName.split(" ")[0], email: "synthetic@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, ...over })),
    signUp: (eventId: Id<"events">, studentId: Id<"students">, over: Partial<Doc<"participants">> = {}) => t.run(ctx => ctx.db.insert("participants", { eventId, studentId, status: "confirmed", createdAt: 1, updatedAt: 1, ...over })),
    /** `count` students signed up for the event. */
    async crowd(eventId: Id<"events">, count: number) {
      const students: Id<"students">[] = [];
      for (let i = 0; i < count; i++) { const id = await add.student({ legalName: `Student${i} Parkerson` }); await add.signUp(eventId, id); students.push(id); }
      return students;
    },
    form: (eventId: Id<"events">, studentId: Id<"students">, state: "accepted" | "pending" | "correction", over: Partial<Doc<"permissionCoverage">> = {}) => t.run(async ctx => {
      const submission = await ctx.db.insert("permissionSubmissions", { studentId, seasonId: base.season, typedName: "Synthetic Guardian", wordingVersion: "T1", eventIds: [eventId], answersJson: "{}", signedAt: 1, versionId: base.version, source: "electronic", synthetic: true, snapshotFormat: 1, snapshotHash: HASH });
      const review = state === "pending" ? undefined : await ctx.db.insert("permissionReviews", { submissionId: submission, status: state, reviewedBy: coachId, reviewedAt: 1, snapshotHash: HASH, controlledCoverage: [{ eventId, priorRevision: 1 }] });
      await ctx.db.insert("permissionCoverage", { seasonId: base.season, studentId, eventId, state, revision: 2, updatedAt: 1, updatedBy: coachId, latestSubmissionId: submission, latestReviewId: review, versionId: base.version, sealedSnapshotFormat: 1, sealedSnapshotHash: HASH, synthetic: true, source: "electronic", ...over });
    }),
    job: (title: string, over: Partial<Doc<"volunteerJobs">> = {}) => t.run(ctx => ctx.db.insert("volunteerJobs", { seasonId: base.season, kind: over.eventId ? "eventJob" : "list", title, capacity: 2, createdBy: coachId, createdAt: 1, ...over })),
    /** A slot of its own time, or one that follows its event when `startsAt` is left out. */
    slot: (jobId: Id<"volunteerJobs">, startsAt: number | undefined, filled = 0, capacity = 2, over: Partial<Doc<"volunteerSlots">> = {}) => t.run(ctx => ctx.db.insert("volunteerSlots", { jobId, seasonId: base.season, kind: startsAt === undefined ? "event" : "day", allDay: false, filled, capacity, ...(startsAt === undefined ? {} : { startsAt, endsAt: startsAt + HOUR }), ...over })),
    withdrawal: (eventId: Id<"events">, studentId: Id<"students">, status: Doc<"withdrawalRequests">["status"], jobState?: Doc<"financialOperationJobs">["state"]) => t.run(async ctx => {
      const participantId = await ctx.db.insert("participants", { eventId, studentId, status: "confirmed", createdAt: 1, updatedAt: 1 });
      const idempotencyKey = `${eventId}-${studentId}-${status}-${jobState}`;
      const jobId = jobState && await ctx.db.insert("financialOperationJobs", { kind: "withdrawal", studentId, eventId, actorId: coachId, generation: 1, state: jobState, step: 1, amountCents: 98765, committedCents: 0, idempotencyKey, chargeCursor: null, reason: "Synthetic", updatedAt: 1, ...(jobState === "failed" ? { lastError: "Synthetic 555-0105" } : {}) });
      await ctx.db.insert("withdrawalRequests", { eventId, studentId, participantId, status, jobId, requestedBy: coachId, requestedAt: 1, idempotencyKey });
    }),
    first: (studentId: Id<"students">, status: Doc<"firstRegistrationStates">["status"], seasonId = base.season) => t.run(ctx => ctx.db.insert("firstRegistrationStates", { studentId, seasonId, status, revision: 1, teamAccepted: status === "verified", consentRelease: status === "verified" })),
    notice: (eventId: Id<"events">, studentId: Id<"students">, over: Partial<Doc<"wholeTeamLeaveNotices">> = {}) => t.run(async ctx => {
      const participantId = await ctx.db.insert("participants", { eventId, studentId, status: "withdrawn", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("wholeTeamLeaveNotices", { seasonId: base.season, eventId, studentId, participantId, leftAt: 1, ...over });
    }),
    assistantRequest: (over: Partial<Doc<"assistantRequests">> = {}) => t.run(async ctx => {
      const owner = over.coachId ?? coachId;
      const keyId = await ctx.db.insert("assistantKeys", { coachId: owner, name: "Synthetic key", prefix: "vsk_x", scopes: emptyAssistantScopes(), confirmationMode: "all", createdAt: 1, expiresAt: NOW + 90 * DAY });
      await ctx.db.insert("assistantRequests", { keyId, coachId: owner, operation: "first.verify", argsJson: "{}", preview: "Synthetic", status: "pending", createdAt: 1, expiresAt: NOW + 2 * DAY, ...over });
    }),
    session: (effectiveEnd: number, over: Partial<Doc<"timeclockSessions">> = {}) => t.run(async ctx => {
      const seasonId = over.seasonId ?? base.season;
      const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId, source: "manual", sourceKey: `s-${effectiveEnd}`, title: "Synthetic", allDay: false, scheduledStart: NOW - 3 * HOUR, scheduledEnd: effectiveEnd, cancelled: false, observedAt: 1, revision: 1, needsReview: false });
      return await ctx.db.insert("timeclockSessions", { seasonId, occurrenceId, state: "open", scheduledStart: NOW - 3 * HOUR, scheduledEnd: effectiveEnd, effectiveEnd, extensionMs: 0, revision: 1, openedAt: NOW - 3 * HOUR, openedBy: coachId, needsReview: false, ...over });
    }),
    clockIn: (sessionId: Id<"timeclockSessions">, studentId: Id<"students">, inAt: number, outAt?: number) => t.run(ctx => ctx.db.insert("timeclockIntervals", { sessionId, studentId, inAt, outAt, openedBy: coachId, openCommandKey: `${sessionId}-${studentId}-${inAt}`, scheduleRevision: 1 })),
    many: (count: number, insert: (ctx: MutationCtx, index: number) => Promise<unknown>) => t.run(async ctx => { for (let i = 0; i < count; i++) await insert(ctx, i); }),
  };
  return {
    t, ...base, as, coach, add,
    summary: (asOf = NOW) => coach.query(api.coachHome.summary, { asOf }),
    here: (asOf = NOW) => coach.query(api.coachHome.whoIsHere, { asOf }),
  };
}

/** Turns the Google calendar settings on (synthetic values) for functions that check them. Restored after each test. */
function calendarSettings() {
  vi.stubEnv("TIMECLOCK_CALENDAR_ID", "synthetic-calendar@example.invalid");
  vi.stubEnv("TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL", "service@example.invalid");
  vi.stubEnv("TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY", "synthetic");
  vi.stubEnv("STUDENT_STATUS_CALENDAR_WRITE_ENABLED", "true");
  vi.stubEnv("CONVEX_CLOUD_URL", "https://amicable-eel-413.convex.cloud");
}

describe("access", () => {
  it.each([
    ["a Coach", "coach", true],
    ["a Coach with a Parent role saved on the session", "coachInParentSession", true],
    ["a deactivated Coach", "inactiveCoach", false],
    ["a Mentor", "mentor", false],
    ["a Travel Lead", "travelLead", false],
    ["a Parent", "parent", false],
    ["a Parent acting as a Travel Lead", "parentAsLead", false],
    ["a Student", "student", false],
    ["someone signed out", null, false],
  ] as const)("%s: same answer as other Coach-only lookups", async (_name, who, allowed) => {
    const f = await fixture();
    const caller = who === null ? f.t : f.as(who);
    const results = await Promise.allSettled([
      caller.query(api.bulkInvites.listConnectionRequests, {}),
      caller.query(api.coachHome.summary, { asOf: NOW }),
      caller.query(api.coachHome.whoIsHere, { asOf: NOW }),
    ]);
    expect(results.map(result => result.status)).toEqual(Array(3).fill(allowed ? "fulfilled" : "rejected"));
  });

  it.each([["not a number", Number.NaN], ["past the end of the calendar", 1e300]])("refuses a clock that is %s with a plain message", async (_name, asOf) => {
    const f = await fixture();
    await expect(f.summary(asOf)).rejects.toThrow("Home could not load");
    await expect(f.here(asOf)).rejects.toThrow("Clocked-in students could not load");
  });

  it("treats a clock from before the season as the season's creation, not an error", async () => {
    const f = await fixture();
    expect((await f.summary(0)).nextChangeAt).toBeGreaterThan(Date.parse("2026-12-01T18:00:00Z"));
    expect((await f.here(0)).count).toBe(0);
  });
});

describe("Needs you counts", () => {
  it.each([[0, 0, false], [3, 3, false], [100, 100, false], [101, 100, true]])("shows %i pending join requests as %i (capped: %s)", async (rows, count, capped) => {
    const f = await fixture();
    const request = (status: "pending" | "approved") => ({ authUserId: f.people.parent.auth, email: "join@example.invalid", firstName: "Join", lastName: "Request", seasonId: f.season, status, createdAt: 1 });
    await f.add.many(rows, ctx => ctx.db.insert("joinRequests", request("pending")));
    await f.add.many(1, ctx => ctx.db.insert("joinRequests", request("approved")));
    expect((await f.summary()).needsYou.joinRequests).toEqual({ count, capped });
  });

  it("counts only pending withdrawal requests of this season, as the Withdrawals page lists them", async () => {
    const f = await fixture();
    const event = await f.add.event(), oldEvent = await f.add.event({ seasonId: f.oldSeason });
    const student = await f.add.student(), oldStudent = await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason });
    for (const status of ["pending", "processing", "approved", "denied"] as const) await f.add.withdrawal(event, student, status);
    await f.add.withdrawal(oldEvent, oldStudent, "pending");
    const page = await f.coach.query(api.withdrawals.pendingWithdrawals, {});
    expect(page.filter(row => row.status === "pending")).toHaveLength(1);
    expect((await f.summary()).needsYou.withdrawalRequests).toEqual({ count: 1, capped: false });
  });

  it("counts a withdrawal whose money step stopped, and not one still running", async () => {
    const f = await fixture();
    const event = await f.add.event(), oldEvent = await f.add.event({ seasonId: f.oldSeason });
    const student = await f.add.student(), oldStudent = await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason });
    await f.add.withdrawal(event, student, "processing", "running");
    expect((await f.summary()).needsYou.withdrawalRequests).toEqual({ count: 0, capped: false });
    await f.add.withdrawal(event, student, "processing", "failed");
    await f.add.withdrawal(oldEvent, oldStudent, "processing", "failed");
    const page = await f.coach.query(api.withdrawals.pendingWithdrawals, {});
    expect(page.filter(row => row.progress?.state === "failed")).toHaveLength(1);
    expect((await f.summary()).needsYou.withdrawalRequests).toEqual({ count: 1, capped: false });
    await f.add.withdrawal(event, student, "pending");
    expect((await f.summary()).needsYou.withdrawalRequests).toEqual({ count: 2, capped: false });
  });

  it.each([
    ["more are being processed than are read", 0, 101, "running", 0],
    ["pending and stopped ones together pass 100", 60, 60, "failed", 100],
  ] as const)("says the withdrawal count may be short when %s", async (_name, pending, processing, state, count) => {
    const f = await fixture();
    const event = await f.add.event(), student = await f.add.student();
    for (let i = 0; i < pending; i++) await f.add.withdrawal(event, student, "pending");
    for (let i = 0; i < processing; i++) await f.add.withdrawal(event, student, "processing", state);
    expect((await f.summary()).needsYou.withdrawalRequests).toEqual({ count, capped: true });
  });

  it("counts active students of this season whose FIRST registration waits for a Coach", async () => {
    const f = await fixture();
    const inactive = await f.add.student({ legalName: "Gone Student", active: false }), old = await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason });
    await f.add.student({ legalName: "Nothing Reported" });
    await f.add.first(await f.add.student({ legalName: "Verified Student" }), "verified");
    await f.add.first(await f.add.student({ legalName: "Reopened Student" }), "needsCompletion");
    await f.add.first(inactive, "awaitingVerification");
    await f.add.first(old, "awaitingVerification", f.oldSeason);
    expect((await f.summary()).needsYou.firstRegistrations).toEqual({ count: 0, capped: false });
    await f.add.first(await f.add.student(), "awaitingVerification");
    expect((await f.summary()).needsYou.firstRegistrations).toEqual({ count: 1, capped: false });
  });

  it.each([
    ["exactly 100 waiting", 100, 0, { count: 100, capped: false }],
    ["more than 100 waiting", 101, 0, { count: 100, capped: true }],
    ["a roster longer than is read", 1, 500, { count: 1, capped: true }],
  ])("FIRST registrations to check: %s", async (_name, waiting, others, expected) => {
    const f = await fixture();
    await f.add.many(waiting + others, async (ctx, i) => {
      const studentId = await ctx.db.insert("students", { seasonId: f.season, legalName: `Student${i} Parkerson`, preferredName: "Student", email: "synthetic@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } });
      if (i < waiting) await ctx.db.insert("firstRegistrationStates", { studentId, seasonId: f.season, status: "awaitingVerification", revision: 1, teamAccepted: false, consentRelease: false });
    });
    expect((await f.summary()).needsYou.firstRegistrations).toEqual(expected);
  });

  it("counts leave notices as the Leave notices page lists them: not dismissed, and from this season", async () => {
    const f = await fixture();
    const event = await f.add.event(), oldEvent = await f.add.event({ seasonId: f.oldSeason });
    const student = await f.add.student(), oldStudent = await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason });
    await f.add.notice(event, student);
    await f.add.notice(event, student, { dismissedAt: 2 });
    await f.add.notice(oldEvent, oldStudent, { seasonId: f.oldSeason });
    await f.add.notice(event, oldStudent);
    const page = await f.coach.query(api.withdrawals.wholeTeamLeaveNoticesPage, { paginationOpts: { numItems: 50, cursor: null } });
    expect(page.page).toHaveLength(1);
    expect((await f.summary()).needsYou.wholeTeamLeaveNotices).toEqual({ count: 1, capped: false });
  });

  it("counts this Coach's assistant requests as the approval list shows them", async () => {
    const f = await fixture();
    await f.add.assistantRequest();
    await f.add.assistantRequest({ coachId: f.people.otherCoach.user });
    await f.add.assistantRequest({ expiresAt: NOW });
    await f.add.assistantRequest({ status: "approved" });
    await f.add.assistantRequest({ status: "denied" });
    await f.add.assistantRequest({ operation: "requests.list" });
    expect(await f.coach.query(api.assistantKeys.listPendingRequests, { now: NOW })).toHaveLength(1);
    expect((await f.summary()).needsYou.assistantRequests).toEqual({ count: 1, capped: false });
  });

  it("counts profile corrections as the old Coach page did: pending, this season, active students", async () => {
    const f = await fixture();
    const student = await f.add.student(), inactive = await f.add.student({ legalName: "Gone Student", active: false }), old = await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason });
    await f.t.run(async ctx => {
      const correction = (studentId: Id<"students">, over: Partial<Doc<"profileCorrectionRequests">> = {}) => ctx.db.insert("profileCorrectionRequests", { seasonId: f.season, studentId, field: "legalName", requestedBy: f.people.parent.user, requestedAt: 1, note: "Synthetic", status: "pending", ...over });
      await correction(student);
      await correction(student, { field: "roomCategory" });
      await correction(student, { status: "approved" });
      await correction(student, { status: "denied" });
      await correction(inactive);
      await correction(old);
      await correction(old, { seasonId: f.oldSeason });
    });
    expect(await f.coach.query(api.workflowSummaries.profileCorrections, {})).toEqual({ count: 2, more: false });
    expect((await f.summary()).needsYou.profileCorrections).toEqual({ count: 2, capped: false });
  });

  it("counts sign-ups waiting for approval on the events the Events list shows, events under way included", async () => {
    const f = await fixture();
    const student = await f.add.student();
    const listed = [await f.add.event({ signupMode: "approval" }), await f.add.event({ startsAt: NOW + 90 * DAY }), await f.add.event({ name: "Under way", startsAt: NOW - HOUR })];
    for (const event of listed) await f.add.signUp(event, student, { status: "pending" });
    for (const status of ["confirmed", "waitlist", "withdrawn"] as const) await f.add.signUp(listed[0], await f.add.student({ legalName: `Student ${status}` }), { status });
    for (const over of [{ cancelled: true }, { cancelled: true, startsAt: NOW - HOUR }, { archived: true }, { archived: true, startsAt: NOW - HOUR }, { seasonId: f.oldSeason }]) await f.add.signUp(await f.add.event(over), student, { status: "pending" });
    const list = await f.coach.query(api.workflowSummaries.waitingSignupsForEvents, { eventIds: listed });
    expect(list.reduce((sum, row) => sum + row.count, 0)).toBe(3);
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ count: 3, capped: false, eventId: listed[2], eventName: "Under way" });
  });

  it.each([
    ["exactly 100 waiting", 100, 1, { count: 100, capped: false }],
    ["more than 100 waiting, over two events", 101, 1, { count: 100, capped: true }],
    ["more events than are read", 1, 301, { count: 1, capped: true }],
  ])("sign-ups to approve: %s", async (_name, waiting, events, expected) => {
    const f = await fixture();
    const first = await f.add.event({ startsAt: NOW + HOUR }), second = await f.add.event({ startsAt: NOW + 2 * HOUR });
    const student = await f.add.student();
    await f.add.many(waiting, (ctx, i) => ctx.db.insert("participants", { eventId: i % 2 ? second : first, studentId: student, status: "pending", createdAt: 1, updatedAt: 1 }));
    for (let i = 2; i < events; i++) await f.add.event({ startsAt: NOW + (i + 1) * HOUR });
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ ...expected, eventId: first, eventName: "Build night" });
  });

  it("counts a sign-up to approve on the 280th event of a season of 300", async () => {
    const f = await fixture();
    const student = await f.add.student();
    let trip: Id<"events"> | undefined;
    for (let i = 0; i < 300; i++) {
      const event = await f.add.event({ name: i === 279 ? "Spring Trip" : `Meeting ${i}`, startsAt: NOW + (i + 1) * HOUR });
      if (i === 279) trip = event;
    }
    await f.add.signUp(trip!, student, { status: "pending" });
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ count: 1, capped: false, eventId: trip, eventName: "Spring Trip" });
  }, 60_000);

  it("names the soonest event with a sign-up to approve, a repeating meeting included, and none when nobody waits", async () => {
    const f = await fixture();
    const student = await f.add.student(), seriesId = await f.add.series();
    const signups = async () => (await f.summary()).needsYou.signupsToApprove;
    // Made latest first, so the order comes from the start times.
    const later = await f.add.event({ name: "Later", startsAt: NOW + 5 * DAY }), meeting = await f.add.event({ name: "Meeting", seriesId, startsAt: NOW + 2 * DAY });
    const lateUnderWay = await f.add.event({ name: "Late under way", startsAt: NOW - HOUR }), earlyUnderWay = await f.add.event({ name: "Early under way", startsAt: NOW - 90 * MINUTE });
    await f.add.signUp(await f.add.event({ seriesId, startsAt: NOW + DAY }), student); // sooner, but nobody waits
    expect(await signups()).toEqual({ count: 0, capped: false, eventId: null, eventName: null });
    for (const [count, eventId, eventName] of [[1, later, "Later"], [2, meeting, "Meeting"], [3, lateUnderWay, "Late under way"], [4, earlyUnderWay, "Early under way"]] as const) {
      await f.add.signUp(eventId, student, { status: "pending" });
      expect(await signups()).toEqual({ count, capped: false, eventId, eventName });
    }
  });

  it("leaves out sign-ups of students who are no longer active: nobody can approve or decline them", async () => {
    const f = await fixture();
    const soonest = await f.add.event({ startsAt: NOW + DAY }), later = await f.add.event({ name: "Later", startsAt: NOW + 2 * DAY });
    await f.add.signUp(soonest, await f.add.student({ legalName: "Gone Student", active: false }), { status: "pending" });
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ count: 0, capped: false, eventId: null, eventName: null });
    await f.add.signUp(later, await f.add.student(), { status: "pending" });
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ count: 1, capped: false, eventId: later, eventName: "Later" });
  });

  it.each([
    ["one event has more waiting rows than are read", 101, 0],
    ["the roster is longer than is read", 0, 501],
  ])("says the sign-ups count may be short when %s", async (_name, inactiveRows, activeStudents) => {
    const f = await fixture();
    const event = await f.add.event(), gone = await f.add.student({ legalName: "Gone Student", active: false });
    await f.add.many(inactiveRows, ctx => ctx.db.insert("participants", { eventId: event, studentId: gone, status: "pending", createdAt: 1, updatedAt: 1 }));
    await f.add.many(activeStudents, (ctx, i) => ctx.db.insert("students", { seasonId: f.season, legalName: `Student${i} Parkerson`, preferredName: "Student", email: "synthetic@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
    expect((await f.summary()).needsYou.signupsToApprove).toEqual({ count: 0, capped: true, eventId: null, eventName: null });
  });

  it("counts Team Calendar problems as the staff alert lists them, and none while Calendar writes are off", async () => {
    const f = await fixture();
    const linked = { calendarChoice: "create", calendarSyncState: "failed" } as const;
    await f.add.event(linked);
    await f.add.event({ ...linked, calendarSyncState: "conflict" });
    await f.add.event({ ...linked, startsAt: NOW - HOUR }); // running now
    await f.add.event({ ...linked, startsAt: NOW - DAY }); // over
    await f.add.event({ ...linked, archived: true });
    await f.add.event({ ...linked, seasonId: f.oldSeason });
    await f.add.event({ calendarSyncState: "failed" }); // no longer linked
    expect((await f.summary()).needsYou.calendarSyncProblems).toEqual({ count: 0, more: false });
    calendarSettings();
    const alert = await f.coach.query(api.eventCalendar.syncProblems, { asOf: NOW });
    expect(alert.items).toHaveLength(3);
    expect((await f.summary()).needsYou.calendarSyncProblems).toEqual({ count: 3, more: false });
  });

  it.each<[string, boolean, { lastSuccessAt: number; lastError?: string; unreadableEntries?: string[] } | null, boolean]>([
    ["not set up", false, null, false],
    ["set up, never refreshed", true, null, true],
    ["refreshed 59 minutes ago", true, { lastSuccessAt: NOW - HOUR + 60_000 }, false],
    ["last refreshed an hour ago", true, { lastSuccessAt: NOW - HOUR }, true],
    ["refreshed, then an error", true, { lastSuccessAt: NOW - 60_000, lastError: "Synthetic" }, true],
    ["refreshed, with an entry skipped", true, { lastSuccessAt: NOW - 60_000, unreadableEntries: ["bad"] }, false],
  ])("VenomTime calendar %s", async (_name, configured, row, stale) => {
    const f = await fixture();
    if (configured) calendarSettings();
    if (row) await f.t.run(ctx => ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "h", timezone: "America/Chicago", generation: 1, ...row }));
    expect((await f.summary()).needsYou.timeclockCalendarStale).toBe(stale);
  });
});

describe("permission forms", () => {
  it("counts a form only when a Coach accepted it, as Event readiness does", async () => {
    const f = await fixture();
    const event = await f.add.event({ permissionRequired: true });
    const [accepted, waiting, correction, asked] = await f.add.crowd(event, 5); // the fifth has not signed
    await f.add.form(event, accepted, "accepted");
    await f.add.form(event, waiting, "pending");
    await f.add.form(event, correction, "correction");
    await f.add.form(event, asked, "accepted", { signatureRequestedAt: 5 }); // asked to sign again
    // Not counted at all: inactive, another season, only asked to join, waitlisted.
    await f.add.signUp(event, await f.add.student({ legalName: "Gone Student", active: false }));
    await f.add.signUp(event, await f.add.student({ legalName: "Old Student", seasonId: f.oldSeason }));
    await f.add.signUp(event, await f.add.student({ legalName: "Asking Student" }), { status: "pending" });
    await f.add.signUp(event, await f.add.student({ legalName: "Waiting Student" }), { status: "waitlist" });

    const readiness = await f.coach.query(api.app.eventReadiness, { eventId: event });
    expect(readiness.students.map((row: { permissionStatus?: string }) => row.permissionStatus).sort()).toEqual(["accepted", "missing", "missing", "missing", "missing"]);
    const forms = { missing: 4, turnedIn: 1, total: 5 };
    const result = await f.summary();
    expect(result.needsYou.formsDue).toEqual({ events: [{ eventId: event, name: "Build night", startsAt: NOW + 3 * DAY, forms }], more: false });
    expect(result.comingUp[0]).toMatchObject({ signedUp: 5, forms });
    expect(result.truncated).toBe(false);
  });

  // Day 0 is Thursday, December 17, so day 14 is December 31 in Chicago (UTC-6).
  it.each([
    ["later today", "2026-12-18T05:30:00Z", {}, true],
    ["day 14, late in the evening", "2027-01-01T05:30:00Z", {}, true],
    ["day 15, at midnight", "2027-01-01T06:00:00Z", {}, false],
    ["already started", "2026-12-17T17:00:00Z", {}, false],
    ["canceled", "2026-12-20T18:00:00Z", { cancelled: true }, false],
    ["archived", "2026-12-20T18:00:00Z", { archived: true }, false],
    ["no form needed", "2026-12-20T18:00:00Z", { permissionRequired: false }, false],
  ])("window: an event %s", async (_name, startsAt, over, due) => {
    const f = await fixture();
    await f.add.crowd(await f.add.event({ permissionRequired: true, startsAt: Date.parse(startsAt), ...over }), 1);
    expect((await f.summary()).needsYou.formsDue.events).toHaveLength(due ? 1 : 0);
  });

  it("leaves out events with every form in, lists six at most and says when there are more", async () => {
    const f = await fixture();
    const done = await f.add.event({ permissionRequired: true, startsAt: NOW + HOUR });
    const [student] = await f.add.crowd(done, 1);
    await f.add.form(done, student, "accepted");
    for (let i = 0; i < 6; i++) await f.add.signUp(await f.add.event({ name: `Event ${i}`, permissionRequired: true, startsAt: NOW + (i + 1) * DAY }), student);
    expect((await f.summary()).needsYou.formsDue).toMatchObject({ events: Array.from({ length: 6 }, (_, i) => ({ name: `Event ${i}` })), more: false });
    await f.add.signUp(await f.add.event({ name: "Event 6", permissionRequired: true, startsAt: NOW + 7 * DAY }), student);
    const { formsDue } = (await f.summary()).needsYou;
    expect(formsDue.events).toHaveLength(6);
    expect(formsDue.more).toBe(true);
  });

  it("does not call forms missing while Whole Team enrollment is still adding students", async () => {
    const f = await fixture();
    const event = await f.add.event({ permissionRequired: true, enrollmentState: "running", overnight: true, roomingEnabled: true });
    await f.add.crowd(event, 1);
    const result = await f.summary();
    expect(result.needsYou.formsDue).toEqual({ events: [], more: true });
    expect(result.comingUp[0].rooms).toBe("notFinal");
    expect(result.truncated).toBe(true);
  });
});

describe("Coming up", () => {
  it("lists the next four by start time, one per series, without canceled, archived, started or other-season events", async () => {
    const f = await fixture();
    const seriesId = await f.add.series();
    // Made out of order. "Long trip" ends last but starts first.
    await f.add.event({ name: "Fifth", startsAt: NOW + 9 * DAY });
    await f.add.event({ name: "Series, second meeting", seriesId, startsAt: NOW + 3 * DAY });
    await f.add.event({ name: "Series, first meeting", seriesId, startsAt: NOW + 2 * DAY });
    await f.add.event({ name: "Fair", startsAt: NOW + 5 * DAY, onsite: true, calendarRecurring: true });
    await f.add.event({ name: "Long trip", startsAt: NOW + DAY, endsAt: NOW + 20 * DAY });
    await f.add.event({ name: "Fourth", startsAt: NOW + 6 * DAY, destination: "  " });
    await f.add.event({ name: "Canceled", startsAt: NOW + HOUR, cancelled: true });
    await f.add.event({ name: "Archived", startsAt: NOW + HOUR, archived: true });
    await f.add.event({ name: "Started", startsAt: NOW - HOUR });
    await f.add.event({ name: "Old season", startsAt: NOW + HOUR, seasonId: f.oldSeason });
    expect((await f.summary()).comingUp.map(event => [event.name, event.repeats, event.location])).toEqual([
      ["Long trip", false, "Synthetic lab"], ["Series, first meeting", true, "Synthetic lab"], ["Fair", true, "On site"], ["Fourth", false, null],
    ]);
  });

  it.each([
    ["no team transport", { travel: "None" }, null, { state: "notApplicable" }],
    ["too few bus seats", { travel: "School Bus", busSeats: 1, additionalAdults: 2 }, null, { state: "open", seatsNeeded: 3 }],
    ["seats made up by an approved driver", { travel: "Team Carpool", busSeats: 0 }, { seats: 4 }, { state: "ready" }],
    ["seats but no driver who can tow", { travel: "Team Carpool", trailerRequired: true }, { seats: 4 }, { state: "open", seatsNeeded: 0 }],
    ["enrollment not finished", { travel: "School Bus", busSeats: 9, enrollmentState: "running" as const }, null, { state: "open", seatsNeeded: 0 }],
  ])("transport: %s", async (_name, over, driver, transport) => {
    const f = await fixture();
    const event = await f.add.event(over);
    await f.add.crowd(event, 2);
    await f.add.signUp(event, await f.add.student({ legalName: "Drives Alone" }), { independentTravel: true });
    if (driver) await f.t.run(async ctx => {
      const driverId = await ctx.db.insert("drivers", { seasonId: f.season, name: "Synthetic Driver", phone: "synthetic", email: "driver@example.invalid", seats: driver.seats, approved: true });
      await ctx.db.insert("eventVehicles", { eventId: event, driverId, seats: driver.seats });
    });
    expect((await f.summary()).comingUp[0].transport).toEqual(transport);
  });

  it.each([
    ["not overnight", { overnight: false }, ["settled", "settled"], "notApplicable"],
    ["rooming off", { roomingEnabled: false }, ["settled", "settled"], "notApplicable"],
    ["everyone in a finalized room", {}, ["settled", "settled"], "final"],
    ["one student without a room", {}, ["settled", null], "notFinal"],
    ["one student in a room that is not finalized", {}, ["settled", "open"], "notFinal"],
    ["one room under review", {}, ["settled", "review"], "notFinal"],
  ] as const)("rooms: %s", async (_name, over, places, rooms) => {
    const f = await fixture();
    const event = await f.add.event({ overnight: true, roomingEnabled: true, ...over });
    const students = await f.add.crowd(event, places.length);
    await f.t.run(async ctx => {
      for (const [index, place] of places.entries()) {
        if (!place) continue;
        const groupId = await ctx.db.insert("roomGroups", { eventId: event, category: "Girls", name: `Room ${index}`, finalized: place !== "open", needsReview: place === "review", adultFifthException: false, createdBy: f.people.coach.user });
        await ctx.db.insert("roomMemberships", { eventId: event, groupId, studentId: students[index], joinedAt: 1 });
      }
    });
    expect((await f.summary()).comingUp[0].rooms).toBe(rooms);
    const readiness = await f.coach.query(api.app.eventReadiness, { eventId: event });
    expect(readiness.rooming?.state).toBe({ notApplicable: "notApplicable", final: "ready", notFinal: "open" }[rooms]);
  });

  it("shows an event's volunteer places as the Events list does, and null without a job", async () => {
    const f = await fixture();
    const event = await f.add.event(), plain = await f.add.event({ startsAt: NOW + 4 * DAY });
    await f.add.slot(await f.add.job("Snacks", { eventId: event }), undefined, 1, 4, { eventId: event });
    await f.add.slot(await f.add.job("Setup", { eventId: event }), undefined, 2, 2, { eventId: event });
    await f.add.slot(await f.add.job("Removed", { eventId: event, removedAt: 1 }), undefined, 0, 9, { eventId: event });
    expect(await f.coach.query(api.volunteerStaff.eventCounts, { eventIds: [event, plain] })).toEqual([{ eventId: event, filled: 3, capacity: 6 }]);
    expect((await f.summary()).comingUp.map(row => row.volunteerSpots)).toEqual([{ filled: 3, capacity: 6 }, null]);
  });

  // Day 7 is Thursday, December 24 in Chicago (UTC-6).
  it.each([
    ["day 7, late in the evening", "2026-12-25T05:30:00Z", { transport: { state: "ready" }, rooms: "final", volunteerSpots: { filled: 1, capacity: 4 } }],
    ["day 8, at midnight", "2026-12-25T06:00:00Z", { transport: null, rooms: null, volunteerSpots: null }],
  ])("transport, rooms and volunteer places on %s", async (_name, startsAt, details) => {
    const f = await fixture();
    const event = await f.add.event({ startsAt: Date.parse(startsAt), travel: "School Bus", busSeats: 9, overnight: true, roomingEnabled: true, permissionRequired: true });
    const [student] = await f.add.crowd(event, 1);
    await f.t.run(async ctx => {
      const groupId = await ctx.db.insert("roomGroups", { eventId: event, category: "Girls", name: "Room", finalized: true, needsReview: false, adultFifthException: false, createdBy: f.people.coach.user });
      await ctx.db.insert("roomMemberships", { eventId: event, groupId, studentId: student, joinedAt: 1 });
    });
    await f.add.slot(await f.add.job("Snacks", { eventId: event }), undefined, 1, 4, { eventId: event });
    // Sign-ups and forms are given for every listed event.
    expect((await f.summary()).comingUp).toEqual([expect.objectContaining({ signedUp: 1, forms: { missing: 1, turnedIn: 0, total: 1 }, ...details })]);
  });
});

describe("Volunteer needs", () => {
  it("counts the open spots the Volunteers page lists, and shows the four jobs whose next open spot is soonest", async () => {
    const f = await fixture();
    const event = await f.add.event({ name: "Week 1 Regional", startsAt: NOW + 2 * DAY });
    const canceled = await f.add.event({ cancelled: true });
    // The next spot is full, so the next OPEN one is on day 3. Started spots count for nothing.
    const greeters = await f.add.job("Greeters");
    await f.add.slot(greeters, NOW - DAY, 0, 9);
    await f.add.slot(greeters, NOW + DAY, 2, 2);
    await f.add.slot(greeters, NOW + 3 * DAY, 1, 3);
    await f.add.slot(greeters, NOW + 10 * DAY, 0, 2);
    const snacks = await f.add.job("Snacks", { eventId: event });
    await f.add.slot(snacks, undefined, 1, 4, { eventId: event });
    await f.add.slot(await f.add.job("Full list"), NOW + HOUR, 2, 2);
    await f.add.slot(await f.add.job("For a canceled event", { eventId: canceled }), undefined, 0, 2, { eventId: canceled });
    await f.add.slot(await f.add.job("Removed", { removedAt: 1 }), NOW + HOUR);
    await f.add.slot(await f.add.job("Old season", { seasonId: f.oldSeason }), NOW + HOUR, 0, 2, { seasonId: f.oldSeason });
    await f.add.slot(await f.add.job("Beyond two weeks"), NOW + 30 * DAY);
    await f.add.slot(await f.add.job("Fourth"), NOW + 20 * DAY);
    await f.add.slot(await f.add.job("Fifth"), NOW + 40 * DAY);

    const page = await f.coach.query(api.volunteerStaff.openSpots, { asOf: NOW, window: "upcoming" });
    const { volunteerNeeds } = await f.summary();
    expect(page.spots).toHaveLength(6);
    expect(volunteerNeeds).toMatchObject({ openSpots: page.spots.length, more: page.more });
    expect(volunteerNeeds.items.map(item => item.name)).toEqual(["Snacks", "Greeters", "Fourth", "Beyond two weeks"]);
    expect(volunteerNeeds.items.slice(0, 2)).toEqual([
      { kind: "eventJob", jobId: snacks, eventId: event, name: "Snacks", eventName: "Week 1 Regional", filled: 1, capacity: 4, nextSpotStartsAt: NOW + 2 * DAY },
      { kind: "list", jobId: greeters, eventId: null, name: "Greeters", eventName: null, filled: 3, capacity: 7, nextSpotStartsAt: NOW + 3 * DAY },
    ]);
  });
});

describe("Key dates and season reminders", () => {
  it.each([[2027, Date.parse("2027-01-09T06:00:00Z")], [2028, null]])("kickoff for %i", async (year, kickoffAt) => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(f.season, { year }));
    expect((await f.summary()).keyDates.kickoffAt).toBe(kickoffAt);
  });

  it("finds the next competition past the events in Coming up, and the reminders' states", async () => {
    const f = await fixture();
    expect(await f.summary()).toMatchObject({ keyDates: { nextCompetition: null }, seasonReminders: { attendanceRecalc: "uninitialized", nextSeasonPlan: null } });
    for (let i = 1; i <= 5; i++) await f.add.event({ startsAt: NOW + i * DAY });
    await f.add.event({ type: "Competition", name: "Canceled Regional", startsAt: NOW + 50 * DAY, cancelled: true });
    const regional = await f.add.event({ type: "Competition", name: "Week 1 Regional", startsAt: NOW + 60 * DAY });
    await f.t.run(async ctx => {
      await ctx.db.insert("attendanceReportBackfills", { seasonId: f.season, state: "failed", cursor: null, processed: 1, updatedAt: 1 });
      const coach = f.people.coach.user;
      await ctx.db.insert("seasonTransitionPlans", { sourceSeasonId: f.season, targetName: "Next", targetCompetitionYear: 2028, targetStartDate: "2027-08-01", targetEndDate: "2028-05-31", state: "draft", open: true, revision: 1, createdBy: coach, updatedBy: coach, createdAt: 1, updatedAt: 1, idempotencyKey: "synthetic", requestHash: "h" });
    });
    expect(await f.summary()).toMatchObject({
      keyDates: { nextCompetition: { eventId: regional, name: "Week 1 Regional", startsAt: NOW + 60 * DAY } },
      seasonReminders: { attendanceRecalc: "failed", nextSeasonPlan: { state: "draft", targetStartDate: "2027-08-01" } },
    });
  });
});

describe("Who's here now", () => {
  it("lists five short names, earliest first and without times, with the full count, and leaves out everyone not here", async () => {
    const f = await fixture();
    const open = await f.add.session(NOW + 2 * HOUR), second = await f.add.session(NOW + 3 * HOUR);
    const over = await f.add.session(NOW - MINUTE), closed = await f.add.session(NOW + HOUR, { state: "closed" });
    const names: Student[] = [
      { legalName: "Avery Parkerson" }, { legalName: "Blake Quillan Rowntree Jr." }, { legalName: "Casey Sandoval", preferredName: "Mary Ann" },
      { legalName: "Drew Tillman", lastName: "de la Cruzado" }, { legalName: "Emery" }, { legalName: "Finley Underhill", preferredName: "" }, { legalName: "Gray Vandermeer" },
    ];
    for (const [index, name] of names.entries()) await f.add.clockIn(index % 2 ? second : open, await f.add.student(name), NOW - (60 - index) * MINUTE);
    await f.add.clockIn(open, await f.add.student({ legalName: "Clocked Out" }), NOW - 2 * HOUR, NOW - HOUR);
    await f.add.clockIn(open, await f.add.student({ legalName: "Not Active", active: false }), NOW - 2 * HOUR);
    await f.add.clockIn(open, await f.add.student({ legalName: "Old Season", seasonId: f.oldSeason }), NOW - 2 * HOUR);
    await f.add.clockIn(over, await f.add.student({ legalName: "Session Over" }), NOW - 2 * HOUR);
    await f.add.clockIn(closed, await f.add.student({ legalName: "Session Closed" }), NOW - 2 * HOUR);
    const result = await f.here();
    expect(result).toMatchObject({ count: 7, firstClockInAt: NOW - HOUR, truncated: false });
    expect(result.students).toEqual([{ displayName: "Avery P." }, { displayName: "Blake R." }, { displayName: "Mary S." }, { displayName: "Drew D." }, { displayName: "Emery" }]);
    expect(JSON.stringify(result)).not.toMatch(/Parkerson|Quillan|Rowntree|Sandoval|Tillman|Cruzado|Underhill|Vandermeer/);
  });

  it("counts a student clocked in twice once, from the earlier time", async () => {
    const f = await fixture();
    const student = await f.add.student();
    await f.add.clockIn(await f.add.session(NOW + HOUR), student, NOW - MINUTE);
    await f.add.clockIn(await f.add.session(NOW + 2 * HOUR), student, NOW - HOUR);
    expect(await f.here()).toMatchObject({ count: 1, firstClockInAt: NOW - HOUR });
  });
});

/** An answer without its boundary, to compare what people see. */
const shown = ({ nextChangeAt: _boundary, ...rest }: { nextChangeAt: number }) => rest;

describe("nextChangeAt", () => {
  type Setup = (f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>;
  const summaryCases: [string, number, Setup][] = [
    ["an event starts", NOW + 90 * MINUTE, f => f.add.event({ startsAt: NOW + 90 * MINUTE })],
    ["an event starts between two minutes", NOW + 91 * MINUTE, f => f.add.event({ startsAt: NOW + 90 * MINUTE + 1 })],
    ["an open volunteer spot starts", NOW + 45 * MINUTE, async f => f.add.slot(await f.add.job("Snacks"), NOW + 45 * MINUTE)],
    ["a full spot of a listed job starts", NOW + 45 * MINUTE, async f => {
      const job = await f.add.job("Snacks");
      await f.add.slot(job, NOW + 45 * MINUTE, 2, 2);
      await f.add.slot(job, NOW + 5 * DAY);
    }],
    ["an assistant request expires", NOW + 10 * MINUTE, f => f.add.assistantRequest({ expiresAt: NOW + 10 * MINUTE })],
    ["a calendar-problem event ends", NOW + HOUR, async f => {
      calendarSettings();
      await f.t.run(ctx => ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "h", timezone: "America/Chicago", generation: 1, lastSuccessAt: NOW - HOUR }));
      await f.add.event({ calendarChoice: "create", calendarSyncState: "failed", startsAt: NOW - HOUR, endsAt: NOW + HOUR });
    }],
    ["the VenomTime calendar goes an hour without a refresh", NOW + 50 * 60_000, async f => {
      calendarSettings();
      await f.t.run(ctx => ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: "h", timezone: "America/Chicago", generation: 1, lastSuccessAt: NOW - 10 * 60_000 }));
    }],
    ["the day changes and an event enters the forms window", TONIGHT, async f => f.add.crowd(await f.add.event({ permissionRequired: true, startsAt: Date.parse("2027-01-01T20:00:00Z") }), 1)],
  ];
  it.each(summaryCases)("summary: %s", async (_name, boundary, setup) => {
    const f = await fixture();
    await setup(f);
    const first = await f.summary();
    expect(first.nextChangeAt).toBe(boundary);
    // The same answer until the last minute before, a different one at the boundary, and a later boundary then.
    expect(await f.summary(boundary - MINUTE)).toEqual(first);
    const after = await f.summary(boundary);
    expect(shown(after)).not.toEqual(shown(first));
    expect(after.nextChangeAt).toBeGreaterThan(boundary);
  });

  it("whoIsHere: moves when a session with someone clocked in ends, and ignores one nobody counted is in", async () => {
    const f = await fixture();
    const quiet = await f.add.session(NOW + 10 * MINUTE), busy = await f.add.session(NOW + 30 * MINUTE + 1);
    await f.add.clockIn(quiet, await f.add.student({ legalName: "Not Active", active: false }), NOW - HOUR);
    await f.add.clockIn(busy, await f.add.student(), NOW - HOUR);
    const boundary = NOW + 31 * MINUTE;
    const first = await f.here();
    expect(first).toMatchObject({ count: 1, nextChangeAt: boundary });
    expect(await f.here(boundary - MINUTE)).toEqual(first);
    expect(await f.here(boundary)).toMatchObject({ count: 0, nextChangeAt: TONIGHT });
  });

  it("is never later than the next Chicago midnight", async () => {
    const f = await fixture();
    await f.add.event({ startsAt: NOW + 5 * DAY });
    expect((await f.summary()).nextChangeAt).toBe(TONIGHT);
    expect((await f.here()).nextChangeAt).toBe(TONIGHT);
    expect((await f.summary(TONIGHT)).nextChangeAt).toBe(TONIGHT + DAY);
  });
});

it("returns no contact details, addresses, health answers, full names or money", async () => {
  const f = await fixture();
  const event = await f.add.event({ permissionRequired: true, travel: "Team Carpool", feeCents: 98765 });
  const student = await f.add.student({
    legalName: "Avery Parkerson", email: "secret@example.invalid", guardianName: "Guardian Parkerson", guardianPhone: "555-0101", guardianEmail: "guardian@example.invalid", emergencyName: "Emergency Contact",
    emergencyPhone: "555-0102", allergies: { state: "reported", text: "Synthetic peanut allergy" }, medications: { state: "reported", text: "Synthetic inhaler" },
  });
  await f.add.signUp(event, student);
  await f.add.withdrawal(event, student, "pending");
  await f.add.notice(event, student);
  await f.add.assistantRequest({ preview: "Synthetic request about Parkerson", argsJson: "{\"note\":\"555-0103\"}" });
  await f.t.run(async ctx => {
    await ctx.db.insert("charges", { studentId: student, eventId: event, label: "Fee", amountCents: 98765, appliedCents: 0, priority: 1, createdBy: f.people.coach.user, createdAt: 1 });
    await ctx.db.insert("joinRequests", { authUserId: f.people.parent.auth, email: "join@example.invalid", firstName: "Joining", lastName: "Requester", seasonId: f.season, status: "pending", createdAt: 1 });
    const driverId = await ctx.db.insert("drivers", { seasonId: f.season, name: "Synthetic Driver", phone: "555-0104", email: "driver@example.invalid", seats: 4, approved: true });
    await ctx.db.insert("eventVehicles", { eventId: event, driverId, seats: 4 });
  });
  await f.add.clockIn(await f.add.session(NOW + HOUR), student, NOW - HOUR);
  await f.add.withdrawal(event, student, "processing", "failed");
  await f.add.first(student, "awaitingVerification");
  const summary = await f.summary(), here = await f.here();
  expect(summary).toMatchObject({ needsYou: { joinRequests: { count: 1 }, withdrawalRequests: { count: 2 }, firstRegistrations: { count: 1 }, wholeTeamLeaveNotices: { count: 1 }, assistantRequests: { count: 1 } } });
  expect(here.students).toEqual([{ displayName: "Avery P." }]);
  expect(JSON.stringify([summary, here])).not.toMatch(/@|555-|Parkerson|Guardian|Emergency|Driver|Requester|peanut|inhaler|98765|allerg|medication|phone|email|address|cents/i);
});

describe("read limits", () => {
  /** Four events in Coming up and four more in the forms window, everyone signed up with an accepted form, carpool and rooms. */
  async function busy(t: Test, students: number) {
    const f = await fixture(t);
    const roster: Id<"students">[] = [];
    for (let i = 0; i < students; i++) roster.push(await f.add.student({ legalName: `Student${i} Parkerson` }));
    for (let i = 1; i <= 8; i++) {
      const event = await f.add.event({ name: `Event ${i}`, startsAt: NOW + i * DAY, permissionRequired: true, travel: "Team Carpool", overnight: true, roomingEnabled: true });
      for (const student of roster) { await f.add.signUp(event, student); await f.add.form(event, student, "accepted"); }
      await f.add.slot(await f.add.job("Snacks", { eventId: event }), undefined, 0, 2, { eventId: event });
    }
    return f;
  }

  it("reads a full team's busy two weeks well inside Convex's limits", async () => {
    const f = await busy(createTest(schema, modules), 60);
    const { result, used } = await f.coach.run(async ctx => {
      const result = await ctx.runQuery(api.coachHome.summary, { asOf: NOW });
      return { result, used: await ctx.meta.getTransactionMetrics() };
    });
    expect(result).toMatchObject({ truncated: false, needsYou: { formsDue: { events: [], more: false } } });
    expect(result.comingUp.map(event => event.forms)).toEqual(Array(4).fill({ missing: 0, turnedIn: 60, total: 60 }));
    expect(used.databaseQueries.used).toBeLessThan(4_096 / 2);
    expect(used.documentsRead.used).toBeLessThan(32_000 / 4);
  });

  // The same code under limits it would pass: it must stop early and say so, never fail.
  it.each([
    ["database calls", { databaseQueries: 200 }],
    ["documents", { documentsRead: 9_000 }],
  ])("stops early instead of failing when the %s run out", async (_name, transactionLimits) => {
    const f = await busy(convexTest({ schema, modules, transactionLimits }) as Test, 12);
    const result = await f.summary();
    expect(result.truncated).toBe(true);
    expect(result.comingUp).toHaveLength(4);
    expect(result.comingUp.every(event => event.signedUp === 12)).toBe(true);
    expect(result.volunteerNeeds.openSpots).toBe(8);
    expect(result.needsYou.formsDue.more).toBe(true);
  });
});
