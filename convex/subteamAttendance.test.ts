/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { HOUR_MS } from "./lib/timeclock";

// Attendance per subteam, CAD and Leadership (owner decisions December 28 and 30, 2026). All data is synthetic.
const modules = import.meta.glob("./**/*.ts");
const NOW = Date.parse("2026-11-10T17:30:00-06:00");
const PAGE = { paginationOpts: { numItems: 50, cursor: null } };

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW); vi.stubGlobal("fetch", () => Promise.reject(new Error("No network in tests."))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

type Member = { subteam?: string; secondarySubteam?: "CAD"; leadership?: boolean; active?: boolean };
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor" | "student" | "parent", travelLead = false) => {
      const auth = await ctx.db.insert("users", { email: `${name}@example.invalid`, name });
      return { auth, user: await ctx.db.insert("appUsers", { authUserId: auth, email: `${name}@example.invalid`, name, role, travelLead, financialEdit: false, active: true }) };
    };
    const coach = await account("coach", "coach"), mentor = await account("mentor", "mentor"), lead = await account("lead", "mentor", true);
    const ann = await account("ann", "student"), ben = await account("ben", "student"), parent = await account("parent", "parent"), stranger = await account("stranger", "parent");
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: coach.user });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    return { coach, mentor, lead, ann, ben, parent, stranger, season };
  });
  const student = (name: string, member: Member, user?: Id<"appUsers">, seasonId = ids.season) => t.run(ctx => ctx.db.insert("students", { seasonId, ...(user ? { userId: user } : {}), legalName: `${name} Synthetic`, preferredName: name, firstName: name, lastName: "Synthetic", structuredNameReviewed: true, email: `${name}@example.invalid`, subteam: "", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" }, ...member }));
  // Ann: Build (stored under its old name) and CAD. Ben: Programming and Leadership.
  const annId = await student("Ann", { subteam: "Mechanical", secondarySubteam: "CAD" }, ids.ann.user), benId = await student("Ben", { subteam: "Programming", leadership: true }, ids.ben.user);
  await t.run(ctx => ctx.db.insert("familyLinks", { parentUserId: ids.parent.user, studentId: annId, seasonId: ids.season, active: true, createdBy: ids.coach.user }));
  const as = (who: { auth: Id<"users"> }) => t.withIdentity({ subject: `${who.auth}|test` });
  return { t, ids: { ...ids, annId, benId }, student, coach: as(ids.coach), mentor: as(ids.mentor), lead: as(ids.lead), ann: as(ids.ann), ben: as(ids.ben), parent: as(ids.parent), stranger: as(ids.stranger) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
let keys = 0;
const key = () => `synthetic-key-${++keys}`;
const settle = (f: Fixture) => f.t.finishAllScheduledFunctions(vi.runAllTimers);
const get = async (f: Fixture, id: Id<"timeclockSessions">) => (await f.t.run(ctx => ctx.db.get(id)))!;
const set = (f: Fixture, id: Id<"students">, member: Partial<Doc<"students">>) => f.t.run(ctx => ctx.db.patch(id, member));

async function start(f: Fixture, subteams?: string[]) {
  const made = await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "Synthetic shop night", durationMs: 2 * HOUR_MS, ...(subteams ? { subteams } : {}), key: key() });
  expect(made).toMatchObject({ ok: true });
  return made.sessionId!;
}
const clockIn = async (f: Fixture, sessionId: Id<"timeclockSessions">, students: Id<"students">[]) => {
  const { revision } = await get(f, sessionId);
  for (const studentId of students) expect(await f.mentor.mutation(api.timeclock.clockGroup, { sessionId, mode: "in", expectedRevision: revision, expected: [{ studentId, intervalId: null }], key: key() })).toMatchObject({ ok: true });
};
/** Runs the meeting to its end (every scheduled function, so its totals are ready too), then moves to the next day. */
const finish = async (f: Fixture, sessionId: Id<"timeclockSessions">) => {
  await settle(f);
  expect((await get(f, sessionId)).state).toBe("closed");
  vi.setSystemTime(Date.now() + 24 * HOUR_MS);
};
/** A two-hour meeting these students attend from start to end. */
async function hold(f: Fixture, subteams: string[] | undefined, students: Id<"students">[]) {
  const id = await start(f, subteams);
  await clockIn(f, id, students);
  await finish(f, id);
  return id;
}
/** { Build: "1/2 50% ", ... }; a group the student has left ends in "past". */
const lines = async (f: Fixture, studentId: Id<"students">) => Object.fromEntries((await f.coach.query(api.subteamAttendance.student, { studentId })).groups.map(line => [line.group, `${line.attended}/${line.held} ${line.percentage}${line.current ? "" : " past"}`]));

describe("who a meeting is for", () => {
  it.each([
    [undefined, undefined], [[], undefined], [["CAD", "Build", "CAD"], ["Build", "CAD"]], [["Leadership"], ["Leadership"]],
  ])("an unscheduled meeting started with %j is saved as %j", async (chosen, saved) => {
    const f = await fixture();
    const session = await get(f, await start(f, chosen));
    expect(session.subteams).toEqual(saved);
    expect(session.requiredOverride).toBe(false);
  });

  it("refuses a name that isn't a group and starts nothing", async () => {
    const f = await fixture();
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "X", durationMs: HOUR_MS, subteams: ["Build", "Mechanical"], key: key() })).toEqual({ ok: false, code: "UNKNOWN_SUBTEAM" });
    expect(await f.t.run(ctx => ctx.db.query("timeclockSessions").take(5))).toEqual([]);
  });

  it("a retry returns the same meeting, also from a copy that sends no list; the same key for other groups is refused", async () => {
    const f = await fixture();
    const old = { title: "Night", durationMs: HOUR_MS, key: key() }, cad = { ...old, key: key(), subteams: ["CAD", "Build"] };
    const first = await f.mentor.mutation(api.timeclock.createUnscheduled, old);
    // The receipt an old copy left before this release has this exact fingerprint.
    expect((await f.t.run(ctx => ctx.db.query("timeclockCommands").first()))!.fingerprint).toBe(JSON.stringify(["manual", "Night", HOUR_MS]));
    for (const retry of [old, { ...old, subteams: [] }]) expect(await f.mentor.mutation(api.timeclock.createUnscheduled, retry)).toEqual(first);
    const second = await f.mentor.mutation(api.timeclock.createUnscheduled, cad);
    expect(await f.mentor.mutation(api.timeclock.createUnscheduled, { ...cad, subteams: ["Build", "CAD"] })).toEqual(second);
    for (const other of [{ ...old, subteams: ["Build"] }, { ...cad, subteams: ["Build"] }, { ...cad, subteams: undefined }]) expect(await f.mentor.mutation(api.timeclock.createUnscheduled, other)).toMatchObject({ ok: false, code: "KEY_REUSED" });
  });

  it.each([
    ["subteams", ["CAD", "Programming"], ["Programming", "CAD"], "subteams"], ["everyone", undefined, undefined, "everyone"], ["mentorsOnly", undefined, undefined, "mentorsOnly"],
  ] as const)("a meeting opened from an event for %s copies its groups once", async (audienceKind, audienceSubteams, saved, forWhom) => {
    const f = await fixture();
    const eventId = await f.coach.mutation(api.admin.createEvent, { name: "Planned", type: "Team", startsAt: Date.now(), endsAt: Date.now() + 2 * HOUR_MS, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [], audienceKind, ...(audienceSubteams ? { audienceSubteams: [...audienceSubteams] } : {}), ...(audienceKind === "mentorsOnly" ? { mentorInviteUserIds: [f.ids.mentor.user] } : {}) });
    const occurrence = (await f.t.run(ctx => ctx.db.query("timeclockOccurrences").first()))!;
    const { sessionId } = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId: occurrence._id, key: key() });
    expect((await get(f, sessionId!)).subteams).toEqual(saved);
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page).toMatchObject([{ forWhom, subteams: saved ?? [], canChooseSubteams: true }]);
    await f.t.run(ctx => ctx.db.patch(eventId, { audienceKind: "subteams", audienceSubteams: ["Electrical"] }));
    expect((await get(f, sessionId!)).subteams).toEqual(saved);
  });
});

describe("counts", () => {
  it("counts each group on its own; somebody from another group gets attendance that doesn't count for it", async () => {
    const f = await fixture(), { annId, benId } = f.ids;
    expect(await f.coach.query(api.subteamAttendance.student, { studentId: annId })).toEqual({ state: "ready", groups: [
      { group: "Build", attended: 0, held: 0, percentage: null, current: true }, { group: "CAD", attended: 0, held: 0, percentage: null, current: true },
    ] });
    const both = await hold(f, ["Build", "CAD"], [annId, benId]);
    await hold(f, ["Build"], []);
    await hold(f, ["Leadership"], [annId]);
    await hold(f, undefined, [annId, benId]);
    expect(await lines(f, annId)).toEqual({ Build: "1/2 50", CAD: "1/1 100" });
    expect(await lines(f, benId)).toEqual({ Programming: "0/0 null", Leadership: "0/1 0" });
    // Ben's clock time at the Build meeting is the same as anyone's.
    expect(await f.t.run(ctx => ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", both).eq("studentId", benId)).unique())).toMatchObject({ qualifies: true, totalMs: 2 * HOUR_MS });
    const { groups } = await f.coach.query(api.subteamAttendance.overview, {});
    expect(groups.map(group => [group.group, group.held, group.members.map(member => `${member.name} ${member.attended}/${member.held}`)])).toEqual([
      ["Build", 2, ["Ann Synthetic 1/2"]], ["Electrical", 0, []], ["Machining", 0, []], ["Programming", 0, ["Ben Synthetic 0/0"]], ["Business/Media", 0, []], ["CAD", 1, ["Ann Synthetic 1/1"]], ["Leadership", 1, ["Ben Synthetic 0/1"]],
    ]);
  });

  it("measures a student who changes groups only on meetings that opened while they were in each", async () => {
    const f = await fixture(), { annId } = f.ids;
    await hold(f, ["Build", "Electrical"], [annId]);
    const during = await start(f, ["Build", "Electrical"]);
    await clockIn(f, during, [annId]);
    await set(f, annId, { subteam: "Electrical", secondarySubteam: undefined });
    await finish(f, during);
    await hold(f, ["Build", "Electrical", "CAD"], []);
    expect(await lines(f, annId)).toEqual({ Build: "2/2 100 past", Electrical: "0/1 0" });
    const build = (await f.coach.query(api.subteamAttendance.overview, {})).groups[0];
    expect(build).toMatchObject({ group: "Build", held: 3, members: [{ studentId: annId, held: 2, current: false }] });
  });

  it("keeps one record while nobody's groups change", async () => {
    const f = await fixture();
    const rosters = () => f.t.run(ctx => ctx.db.query("timeclockSubteamRosters").take(10));
    await hold(f, ["Build"], []); await hold(f, undefined, []);
    await set(f, f.ids.annId, { preferredName: "Annie" });
    await hold(f, ["Build"], []);
    expect(await rosters()).toHaveLength(1);
    await set(f, f.ids.benId, { leadership: false });
    await hold(f, ["Build"], []);
    expect((await rosters()).map(row => row.members.find(member => member.studentId === f.ids.benId)?.groups)).toEqual([["Programming", "Leadership"], ["Programming"]]);
  });

  it("leaves out meetings held while a student was inactive, and archived students from the overview", async () => {
    const f = await fixture(), { annId, benId } = f.ids;
    await set(f, annId, { active: false });
    await hold(f, ["Build"], []);
    await set(f, annId, { active: true });
    expect(await lines(f, annId)).toEqual({ Build: "0/0 null", CAD: "0/0 null" });
    await hold(f, ["Programming"], [benId]);
    await set(f, benId, { active: false, archivedAt: Date.now() });
    const { groups } = await f.coach.query(api.subteamAttendance.overview, {});
    expect(JSON.stringify(groups)).not.toContain(benId);
    expect(groups.find(group => group.group === "Programming")).toMatchObject({ held: 1, members: [] });
    await expect(f.coach.query(api.subteamAttendance.student, { studentId: benId })).rejects.toThrow("unavailable in the active season");
  });

  it("follows a late clock correction, and says so while it is worked out", async () => {
    const f = await fixture(), { annId } = f.ids;
    const id = await hold(f, ["Build"], []);
    expect(await lines(f, annId)).toMatchObject({ Build: "0/1 0" });
    const { scheduledStart, scheduledEnd } = await get(f, id);
    expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId: id, studentId: annId, kind: "add", inAt: scheduledStart, outAt: scheduledEnd, reason: "Synthetic", key: key() })).toMatchObject({ ok: true });
    expect(await f.coach.query(api.subteamAttendance.student, { studentId: annId })).toMatchObject({ state: "updating", groups: [{ group: "Build", held: 0, percentage: null }, {}] });
    await settle(f);
    expect(await lines(f, annId)).toMatchObject({ Build: "1/1 100" });
  });

  it("counts a meeting only once it closed, and not while it is under review or canceled", async () => {
    const f = await fixture(), { annId } = f.ids;
    const id = await start(f, ["Build"]);
    await clockIn(f, id, [annId]);
    vi.setSystemTime(Date.now() + HOUR_MS / 2 - 1);
    expect(await f.mentor.mutation(api.timeclock.clockOutAll, { sessionId: id, expectedRevision: 1, key: key() })).toMatchObject({ ok: true });
    expect(await lines(f, annId)).toMatchObject({ Build: "0/0 null" });
    await finish(f, id);
    expect(await lines(f, annId)).toMatchObject({ Build: "0/1 0" });
    for (const change of [{ needsReview: true }, { needsReview: false, state: "cancelled" as const }]) {
      await f.t.run(ctx => ctx.db.patch(id, change));
      expect(await lines(f, annId)).toMatchObject({ Build: "0/0 null" });
    }
  });

  it("a planned meeting canceled after it opened still runs, and counts as held", async () => {
    const f = await fixture(), { annId } = f.ids;
    const id = await start(f, ["Build"]);
    await clockIn(f, id, [annId]);
    await f.t.run(async ctx => ctx.db.patch((await ctx.db.get(id))!.occurrenceId, { cancelled: true }));
    await finish(f, id);
    expect(await lines(f, annId)).toMatchObject({ Build: "1/1 100" });
  });

  it("starts over in a new season", async () => {
    const f = await fixture();
    const held = await hold(f, ["Build"], [f.ids.annId]);
    const next = await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.season, { status: "archived" });
      return await ctx.db.insert("seasons", { name: "Next", year: 2028, status: "active", startsAt: Date.now(), permissionVersion: "test", createdBy: f.ids.coach.user });
    });
    const annNext = await f.student("Ann", { subteam: "Build" }, f.ids.ann.user, next);
    expect(await lines(f, annNext)).toEqual({ Build: "0/0 null" });
    await hold(f, ["Build"], [annNext]);
    expect(await lines(f, annNext)).toEqual({ Build: "1/1 100" });
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page).toHaveLength(1);
    await expect(f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: held, subteams: [] })).rejects.toThrow("isn't in this season");
  });
});

// Owner's rule, December 31, 2026: 30 minutes in a row. A meeting that ran under 45 minutes counts for nobody.
describe("30 minutes in a row", () => {
  const MIN = 60_000, SEC = 1000, PIN = "synthetic-pin-3190";
  beforeEach(() => { vi.stubEnv("TIMECLOCK_OPERATOR_PIN", PIN); });
  afterEach(() => { vi.unstubAllEnvs(); });
  type Visit = [inAt: number, outAt?: number];
  /** Started on the tablet for Build, 60 minutes unless `minutes`. Ann's visits are in ms after the start; one without an end lasts until the meeting's. */
  async function tablet(f: Fixture, visits: Visit[], { minutes = 60, subteams = ["Build"] as string[] | undefined, extendAt, endAt }: { minutes?: number; subteams?: string[]; extendAt?: number; endAt?: number } = {}) {
    const { annId } = f.ids, at = Date.now();
    const { sessionId: id } = await f.mentor.mutation(api.timeclock.createUnscheduled, { title: "Synthetic", durationMs: minutes * MIN, subteams, key: key() });
    const steps: [number, () => Promise<unknown>][] = [];
    for (const [inAt, outAt] of visits) {
      steps.push([inAt, () => clockIn(f, id!, [annId])]);
      if (outAt !== undefined) steps.push([outAt, async () => expect(await f.mentor.mutation(api.timeclock.clockOutAll, { sessionId: id!, expectedRevision: (await get(f, id!)).revision, key: key() })).toMatchObject({ ok: true })]);
    }
    if (extendAt !== undefined) steps.push([extendAt, async () => expect(await f.coach.mutation(api.timeclock.extend, { sessionId: id!, halfHours: 1, expectedRevision: 1, pin: PIN, key: key() })).toMatchObject({ ok: true })]);
    if (endAt !== undefined) steps.push([endAt, async () => expect(await f.coach.mutation(api.timeclock.endEvent, { sessionId: id!, expectedRevision: (await get(f, id!)).revision, pin: PIN, key: key() })).toMatchObject({ ok: true })]);
    for (const [after, run] of steps.sort((a, b) => a[0] - b[0])) { vi.setSystemTime(at + after); await run(); }
    await finish(f, id!);
    return { id: id!, at };
  }
  const build = async (f: Fixture) => (await lines(f, f.ids.annId)).Build;

  it.each<[string, Visit[], Parameters<typeof tablet>[2], string]>([
    ["clocked in 1 second after the start", [[SEC]], {}, "1/1 100"],
    ["clocked in 29 minutes after the start", [[29 * MIN]], {}, "1/1 100"],
    ["clocked in 31 minutes after the start", [[31 * MIN]], {}, "0/1 0"],
    ["29:59 in a row", [[5 * MIN, 35 * MIN - SEC]], {}, "0/1 0"],
    ["30:00 in a row", [[5 * MIN, 35 * MIN]], {}, "1/1 100"],
    ["two visits of 20 minutes", [[0, 20 * MIN], [25 * MIN, 45 * MIN]], {}, "0/1 0"],
    ["30 minutes only with the added time", [[45 * MIN]], { extendAt: 50 * MIN }, "1/1 100"],
    ["a 2-hour meeting ended after 40 minutes", [[SEC]], { minutes: 120, endAt: 40 * MIN }, "0/0 null"],
    ["a 2-hour meeting ended after 44:59", [[SEC]], { minutes: 120, endAt: 45 * MIN - SEC }, "0/0 null"],
    ["a 2-hour meeting ended after exactly 45 minutes", [[SEC]], { minutes: 120, endAt: 45 * MIN }, "1/1 100"],
    ["a 40-minute meeting", [[SEC]], { minutes: 40 }, "0/0 null"],
    ["a 40-minute meeting with added time", [[SEC]], { minutes: 40, extendAt: 20 * MIN }, "1/1 100"],
  ])("%s", async (_name, visits, options, expected) => {
    const f = await fixture();
    await tablet(f, visits, options);
    expect(await build(f)).toBe(expected);
    const short = expected === "0/0 null";
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page).toMatchObject([{ short }]);
    // A short meeting is left out on purpose, so nothing says the numbers are still being worked out.
    expect(await f.coach.query(api.subteamAttendance.overview, {})).toMatchObject({ state: "ready", groups: [{ group: "Build", held: short ? 0 : 1 }, {}, {}, {}, {}, {}, {}] });
  });

  // Nobody can clock in before staff open the meeting, so a late opening shortens it; an early one doesn't make it longer.
  it.each([
    ["60 minutes, opened 35 minutes late", 60, 35, "0/0 null"],
    ["60 minutes, opened 10 minutes late", 60, 10, "1/1 100"],
    ["40 minutes, opened 10 minutes early", 40, -10, "0/0 null"],
  ])("a planned meeting of %s", async (_name, minutes, openedAfter, expected) => {
    const f = await fixture(), { annId } = f.ids, at = Date.now() + 30 * MIN;
    await f.coach.mutation(api.admin.createEvent, { name: "Planned", type: "Team", startsAt: at, endsAt: at + minutes * MIN, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, requirements: [], audienceKind: "subteams", audienceSubteams: ["Build"] });
    const occurrence = (await f.t.run(ctx => ctx.db.query("timeclockOccurrences").first()))!;
    vi.setSystemTime(at + openedAfter * MIN);
    const id = (await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId: occurrence._id, key: key() })).sessionId!;
    // The tablet gets both times, so its End event note counts from the same moment.
    const profileId = "synthetic-profile-0001";
    const { revision } = await f.mentor.query(api.timeclock.consoleStatus, { profileId });
    expect(await f.mentor.mutation(api.timeclock.selectConsole, { profileId, selectedSessionId: id, expectedRevision: revision })).toMatchObject({ ok: true });
    expect((await f.mentor.query(api.timeclock.consoleStatus, { profileId })).session).toMatchObject({ scheduledStart: at, openedAt: at + openedAfter * MIN });
    await clockIn(f, id, [annId]);
    await finish(f, id);
    const short = expected === "0/0 null", shown = async () => [await build(f), (await f.coach.query(api.subteamAttendance.meetings, PAGE)).page[0].short];
    expect(await shown()).toEqual([expected, short]);
    // A time a Coach adds from before the opening doesn't make the meeting longer.
    const visit = (await f.t.run(ctx => ctx.db.query("timeclockIntervals").first()))!;
    expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId: id, studentId: annId, kind: "replace", originalIntervalId: visit._id, inAt: at, outAt: at + minutes * MIN, reason: "Synthetic", key: key() })).toMatchObject({ ok: true });
    await settle(f);
    expect(await shown()).toEqual([expected, short]);
  });

  it("a corrected clock time moves a student in and out; time before the start or after an early end never counts", async () => {
    const f = await fixture(), { annId } = f.ids;
    const { id, at } = await tablet(f, [], { minutes: 120, endAt: 50 * MIN });
    let target: { targetCorrectionId?: Id<"timeclockCorrections"> } = {};
    for (const [inAt, outAt, expected] of [[0, 30, "1/1 100"], [0, 29, "0/1 0"], [-20, 20, "0/1 0"], [25, 50, "0/1 0"], [20, 50, "1/1 100"]] as const) {
      expect(await f.coach.mutation(api.timeclock.correctInterval, { sessionId: id, studentId: annId, kind: target.targetCorrectionId ? "replace" : "add", ...target, inAt: at + inAt * MIN, outAt: at + outAt * MIN, reason: "Synthetic", key: key() })).toMatchObject({ ok: true });
      await settle(f);
      expect([inAt, outAt, await build(f)]).toEqual([inAt, outAt, expected]);
      target = { targetCorrectionId: (await f.t.run(ctx => ctx.db.query("timeclockCorrections").first()))!._id };
    }
  });

  it("everyone is counted when a meeting takes several steps to work out", async () => {
    const f = await fixture(), others: Id<"students">[] = [];
    for (let i = 0; i < 11; i++) others.push(await f.student(`B${i}`, { subteam: "Build" }));
    const id = await hold(f, ["Build"], [f.ids.annId, ...others]);
    const members = async () => (await f.coach.query(api.subteamAttendance.overview, {})).groups[0].members.map(member => `${member.attended}/${member.held}`);
    expect(await members()).toEqual(Array(12).fill("1/1"));
    // Working it out again starts from nobody.
    await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["Build", "CAD"] }); await settle(f);
    const state = (await f.t.run(ctx => ctx.db.query("timeclockSessionReportStates").first()))!;
    expect(new Set(state.qualifiedStudentIds).size).toBe(12); expect(state.qualifiedStudentIds).toHaveLength(12);
  });

  it("the whole team's numbers keep the hour inside the planned time, and a corrected meeting uses each rule in turn", async () => {
    const f = await fixture(), { annId } = f.ids;
    const { id } = await tablet(f, [[SEC]], { subteams: [] });
    const summary = () => f.t.run(ctx => ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", id).eq("studentId", annId)).unique());
    const hour = { qualifies: false, longestScheduledMs: HOUR_MS - SEC, scheduledMs: HOUR_MS - SEC, extendedMs: 0, totalMs: HOUR_MS - SEC };
    const breakdown = async () => { const { required, other } = await f.ann.query(api.dashboardReports.attendanceBreakdown, { studentId: annId }); return [required.attended, required.held, other.attended, other.held]; };
    expect(await summary()).toMatchObject(hour);
    await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [id], required: true }); await settle(f);
    expect([await build(f), ...await breakdown()]).toEqual(["0/0 null", 0, 1, 0, 0]);
    await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["Build"] }); await settle(f);
    expect([await build(f), ...await breakdown()]).toEqual(["1/1 100", 0, 0, 0, 1]);
    expect(await summary()).toMatchObject(hour);
    await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: [] }); await settle(f);
    expect([await build(f), ...await breakdown()]).toEqual(["0/0 null", 0, 1, 0, 0]);
  });

  it("the clock corrections view gets the subteam rule for a subteam meeting only", async () => {
    const f = await fixture(), { annId, benId } = f.ids;
    const { id } = await tablet(f, [[SEC]]);
    const rule = async (studentId: Id<"students">) => (await f.coach.query(api.timeclock.summary, { sessionId: id, studentId, asOf: Date.now() }))!;
    expect(await rule(annId)).toMatchObject({ qualifies: false, subteamRule: { there: true, short: false } });
    expect(await rule(benId)).toMatchObject({ subteamRule: { there: false, short: false } });
    await f.t.run(ctx => ctx.db.patch(id, { closedAt: Date.now() - 30 * 24 * HOUR_MS }));
    expect(await rule(annId)).toMatchObject({ subteamRule: { there: false, short: true } });
    await f.t.run(ctx => ctx.db.patch(id, { subteams: undefined }));
    expect((await rule(annId)).subteamRule).toBeUndefined();
  });

  it("the tablet knows when the open meeting is for subteams", async () => {
    const f = await fixture();
    for (const [subteams, expected, profileId] of [[undefined, undefined, "synthetic-profile-0001"], [["Build"], true, "synthetic-profile-0002"]] as const) {
      const id = await start(f, subteams && [...subteams]);
      const { revision } = await f.mentor.query(api.timeclock.consoleStatus, { profileId });
      expect(await f.mentor.mutation(api.timeclock.selectConsole, { profileId, selectedSessionId: id, expectedRevision: revision })).toMatchObject({ ok: true });
      expect((await f.mentor.query(api.timeclock.consoleStatus, { profileId })).session?.forSubteams).toBe(expected);
    }
  });
});

describe("correcting who a meeting was for", () => {
  it("counts follow both ways, with the groups at the time, an audit row and no change to clock times", async () => {
    const f = await fixture(), { annId } = f.ids;
    const id = await hold(f, undefined, [annId]);
    const clocks = () => f.t.run(async ctx => ({ intervals: await ctx.db.query("timeclockIntervals").take(10), session: { ...(await ctx.db.get(id))!, subteams: undefined } }));
    const before = await clocks();
    await set(f, annId, { subteam: "Electrical" });
    const change = async (subteams: string[]) => { const result = await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams }); await settle(f); return result; };
    expect(await change(["Electrical", "Build"])).toEqual({ changed: true, subteams: ["Build", "Electrical"] });
    expect(await lines(f, annId)).toEqual({ Build: "1/1 100 past", Electrical: "0/0 null", CAD: "0/0 null" });
    expect(await change(["Build", "Electrical"])).toEqual({ changed: false, subteams: ["Build", "Electrical"] });
    expect(await change([])).toEqual({ changed: true, subteams: [] });
    expect((await get(f, id)).subteams).toBeUndefined();
    expect(await lines(f, annId)).toEqual({ Electrical: "0/0 null", CAD: "0/0 null" });
    expect(await clocks()).toEqual(before);
    const audits = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "timeclockSession").eq("entityId", id)).take(10));
    expect(audits.filter(row => row.action === "setMeetingSubteams").map(row => [row.actorId, row.beforeJson, row.afterJson])).toEqual([
      [f.ids.coach.user, '{"subteams":[],"required":false}', '{"subteams":["Build","Electrical"],"required":false}'], [f.ids.coach.user, '{"subteams":["Build","Electrical"],"required":false}', '{"subteams":[],"required":false}'],
    ]);
  });

  it("never guesses for a meeting that opened before this, and refuses canceled meetings and unknown names", async () => {
    const f = await fixture();
    const id = await hold(f, undefined, [f.ids.annId]);
    const change = (subteams: string[]) => f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams });
    await expect(change(["Robots"])).rejects.toThrow("isn't on the list");
    await f.t.run(ctx => ctx.db.patch(id, { subteamRosterId: undefined }));
    await expect(change(["Build"])).rejects.toThrow("has no record of who was in each subteam");
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page).toMatchObject([{ forWhom: "everyone", canChooseSubteams: false }]);
    await f.t.run(ctx => ctx.db.patch(id, { state: "cancelled" }));
    await expect(change(["Build"])).rejects.toThrow("was canceled");
    expect((await get(f, id)).subteams).toBeUndefined();
  });
});

describe("Required and who a meeting was for", () => {
  const SETTINGS = { name: "Planned", type: "Team", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, audienceKind: "everyone" } as const;
  /** A two-hour meeting on Tuesday, November 10, that Ann attends, opened from an event or, without one, from Team Calendar. */
  async function planned(f: Fixture, event?: { audienceKind?: "subteams" | "students"; audienceSubteams?: string[]; audienceStudentIds?: Id<"students">[]; countsRequired?: boolean }) {
    const at = Date.now(), end = at + 2 * HOUR_MS;
    const occurrenceId = event ? (await f.coach.mutation(api.admin.createEvent, { ...SETTINGS, requirements: [], startsAt: at, endsAt: end, ...event }), (await f.t.run(ctx => ctx.db.query("timeclockOccurrences").first()))!._id)
      : await f.t.run(ctx => ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "calendar", sourceKey: "synthetic", title: "Planned", allDay: false, scheduledStart: at, scheduledEnd: end, cancelled: false, observedAt: at, revision: 1, needsReview: false }));
    const { sessionId } = await f.mentor.mutation(api.timeclock.openOccurrence, { occurrenceId, key: key() });
    await clockIn(f, sessionId!, [f.ids.annId]);
    await finish(f, sessionId!);
    return sessionId!;
  }
  const correct = async (f: Fixture, sessionId: Id<"timeclockSessions">, subteams: string[]) => { await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId, subteams }); await settle(f); };
  const mark = async (f: Fixture, sessionId: Id<"timeclockSessions">, required: boolean) => { const result = await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required }); await settle(f); return result; };
  /** What each place says about the one meeting: Ann's month page, Ann's 80% numbers, the Coach's lists and the Build line. */
  async function everywhere(f: Fixture, sessionId: Id<"timeclockSessions">) {
    const studentId = f.ids.annId, month = await f.ann.query(api.attendanceReport.month, { year: 2026, month: 11, studentId });
    const totals = await f.ann.query(api.dashboardReports.attendanceBreakdown, { studentId });
    const listed = (await f.coach.query(api.attendanceOperations.sessions, PAGE)).page[0], row = (await f.coach.query(api.subteamAttendance.meetings, PAGE)).page[0];
    expect([listed.sessionId, row.sessionId, month.events.length, totals.state]).toEqual([sessionId, sessionId, 1, "ready"]);
    return {
      month: [month.events[0].required, month.summary.requiredAttended, month.summary.requiredHeld], totals: [totals.required.attended, totals.required.held, totals.other.held],
      lists: [listed.required, row.required], build: (await lines(f, studentId)).Build,
    };
  }
  const REQUIRED = { month: [true, 1, 1], totals: [1, 1, 0], lists: [true, true], build: "0/0 null" };
  const FOR_BUILD = { month: [false, 0, 0], totals: [0, 0, 1], lists: [false, false], build: "1/1 100" };
  const NOT_REQUIRED = { ...FOR_BUILD, build: "0/0 null" };

  it.each([["by the weekday rule", undefined], ["by a Coach's choice", { countsRequired: true }]])("a whole-team Tuesday that is Required %s stops counting for the team while it is for Build, and counts again after", async (_name, event) => {
    const f = await fixture(), id = await planned(f, event);
    expect(await everywhere(f, id)).toEqual(REQUIRED);
    await correct(f, id, ["Build"]);
    expect(await everywhere(f, id)).toEqual(FOR_BUILD);
    await expect(mark(f, id, true)).rejects.toThrow("is for certain subteams. Required counts toward the whole team's 80% goal");
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page[0]).toMatchObject({ required: false, requiredIfWholeTeam: true });
    await correct(f, id, []);
    expect(await everywhere(f, id)).toEqual(REQUIRED);
  });

  it.each<[string, (f: Fixture, id: Id<"timeclockSessions">) => Promise<unknown>, string]>([
    ["picked other groups", (f, id) => correct(f, id, ["CAD"]), "Who this meeting was for changed after you opened this. Nothing was changed. Choose Cancel, then Change again to see how it is now."],
    ["marked it Not required", (f, id) => mark(f, id, false), "Whether this meeting is Required changed after you opened this. Nothing was changed. Choose Cancel, then Change again to see how it is now."],
  ])("refuses a correction when another Coach %s while the dialog was open, and changes nothing", async (_name, meanwhile, message) => {
    const f = await fixture(), id = await planned(f);
    const shown = { expectedSubteams: [], expectedRequired: true };
    await meanwhile(f, id);
    const rows = () => f.t.run(async ctx => [await ctx.db.get(id), await ctx.db.query("audit").collect(), await ctx.db.query("timeclockSessionReportStates").collect()]);
    const before = await rows();
    await expect(f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["Build"], ...shown })).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  });

  it("saves when nothing changed meanwhile, and records that Required changed too", async () => {
    const f = await fixture(), id = await planned(f);
    expect(await f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["Build"], expectedSubteams: [], expectedRequired: true })).toEqual({ changed: true, subteams: ["Build"] });
    const row = (await f.t.run(ctx => ctx.db.query("audit").collect())).find(entry => entry.action === "setMeetingSubteams")!;
    expect([row.beforeJson, row.afterJson]).toEqual(['{"subteams":[],"required":true}', '{"subteams":["Build"],"required":false}']);
  });

  it("a Build event's meeting can be marked Required once it is corrected to the whole team", async () => {
    const f = await fixture(), id = await planned(f, { audienceKind: "subteams", audienceSubteams: ["Build"] });
    expect(await everywhere(f, id)).toEqual(FOR_BUILD);
    await expect(mark(f, id, true)).rejects.toThrow("is for certain subteams");
    await correct(f, id, []);
    expect(await everywhere(f, id)).toEqual(NOT_REQUIRED);
    expect(await mark(f, id, true)).toEqual({ changedSessionIds: [id] });
    expect(await everywhere(f, id)).toEqual(REQUIRED);
    // It can be marked Required again, so nobody is warned that Not required is for good.
    expect((await f.coach.query(api.attendanceOperations.sessions, PAGE)).page[0].oneWay).toBe(false);
  });

  it("a Build event's meeting opened before records began stays Build's and can't be Required", async () => {
    const f = await fixture(), id = await planned(f, { audienceKind: "subteams", audienceSubteams: ["Build"] });
    await f.t.run(ctx => ctx.db.patch(id, { subteams: undefined, subteamRosterId: undefined }));
    expect((await f.coach.query(api.subteamAttendance.meetings, PAGE)).page).toMatchObject([{ forWhom: "subteams", subteams: ["Build"], canChooseSubteams: false }]);
    await expect(mark(f, id, true)).rejects.toThrow("is for certain subteams");
  });
});

it("gives each role only what it may see", async () => {
  const f = await fixture(), { annId, benId } = f.ids;
  const id = await hold(f, ["Build"], [annId]);
  const everyone = { coach: f.coach, mentor: f.mentor, lead: f.lead, ann: f.ann, ben: f.ben, parent: f.parent, stranger: f.stranger, nobody: f.t };
  const allowed = async (run: (who: typeof f.t | typeof f.coach) => Promise<unknown>) => {
    const names: string[] = [];
    for (const [name, who] of Object.entries(everyone)) await run(who).then(() => names.push(name), () => undefined);
    return names;
  };
  expect(await allowed(who => who.query(api.subteamAttendance.student, { studentId: annId }))).toEqual(["coach", "ann", "parent"]);
  expect(await allowed(who => who.query(api.subteamAttendance.student, { studentId: benId }))).toEqual(["coach", "ben"]);
  expect(await allowed(who => who.query(api.subteamAttendance.student, {}))).toEqual(["ann", "ben"]);
  expect(await allowed(who => who.query(api.subteamAttendance.overview, {}))).toEqual(["coach"]);
  expect(await allowed(who => who.query(api.subteamAttendance.meetings, PAGE))).toEqual(["coach"]);
  expect(await allowed(who => who.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId: id, subteams: ["Build"] }))).toEqual(["coach"]);
});

it("reads a full season within bounds: 250 meetings for all 7 groups, 100 students", async () => {
  const f = await fixture();
  const students = [f.ids.annId, f.ids.benId];
  for (let i = 0; i < 98; i++) students.push(await f.student(`S${i}`, { subteam: "Build", secondarySubteam: "CAD", leadership: true }));
  await f.t.run(async ctx => {
    const members = students.map(studentId => ({ studentId, groups: ["Build", "CAD", "Leadership"] }));
    let roster!: Id<"timeclockSubteamRosters">;
    for (let i = 0; i < 250; i++) {
      if (i % 5 === 0) roster = await ctx.db.insert("timeclockSubteamRosters", { seasonId: f.ids.season, members });
      const at = NOW - (300 - i) * 24 * HOUR_MS, end = at + HOUR_MS;
      const occurrenceId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.season, source: "manual", sourceKey: `bulk-${i}`, title: "Bulk", allDay: false, scheduledStart: at, scheduledEnd: end, cancelled: false, observedAt: at, revision: 1, needsReview: false });
      const sessionId = await ctx.db.insert("timeclockSessions", { occurrenceId, seasonId: f.ids.season, state: "closed", scheduledStart: at, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: at, openedBy: f.ids.coach.user, needsReview: false, subteams: ["Build", "CAD", "Leadership"], subteamRosterId: roster });
      await ctx.db.insert("timeclockSessionReportStates", { qualifiedStudentIds: students, sessionId, seasonId: f.ids.season, scheduledStart: at, weekday: "other", sessionState: "closed", needsReview: false, sessionRevision: 1, reportGeneration: 1, state: "ready", phase: "verify", cursor: null, processed: 100, updatedAt: at });
    }
  });
  const reads: Record<string, number[]> = {};
  for (const [name, run] of Object.entries({
    student: (ctx: Parameters<Parameters<typeof f.coach.run>[0]>[0]) => ctx.runQuery(api.subteamAttendance.student, { studentId: f.ids.annId }),
    overview: (ctx: Parameters<Parameters<typeof f.coach.run>[0]>[0]) => ctx.runQuery(api.subteamAttendance.overview, {}),
    meetings: (ctx: Parameters<Parameters<typeof f.coach.run>[0]>[0]) => ctx.runQuery(api.subteamAttendance.meetings, { paginationOpts: { numItems: 25, cursor: null } }),
  })) reads[name] = await f.coach.run(async ctx => { await run(ctx); const used = await ctx.meta.getTransactionMetrics(); return [used.documentsRead.used, used.bytesRead.used]; });
  expect(reads.student[0]).toBeLessThan(600);
  expect(reads.overview[0]).toBeLessThan(700);
  expect(reads.meetings[0]).toBeLessThan(100);
  for (const [, bytes] of Object.values(reads)) expect(bytes).toBeLessThan(4 * 1024 * 1024);
});
