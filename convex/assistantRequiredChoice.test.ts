/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes, type StoredAssistantScopes } from "../shared/assistant-keys";
import { ASSISTANT_CHANGED_SINCE } from "./assistantKeys";
import { setRequiredChoiceFor } from "./requiredMeetings";
import { HOUR_MS } from "./lib/timeclock";

// Choosing which meetings are Required with an assistant key: the same change as a Coach's, asked about by name. All data is synthetic.
const modules = import.meta.glob("./**/*.ts");
const createKey = makeFunctionReference<"mutation", { name: string; scopes: StoredAssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const updateKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; scopes: StoredAssistantScopes }, null>("assistantKeys:updateKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: string; failureMessage: string | null }>("assistantKeys:approvePendingRequest");
const NOW = Date.parse("2026-11-10T12:00:00-06:00"); // Tuesday
const SET = "attendance.setRequiredChoice", LOOK = "attendance.requiredChoice", NAME = "Private shop night";
type Body = { status?: string; error?: { code: string; message: string; nextStep: string }; result?: Record<string, unknown>; requestId?: Id<"assistantRequests">; preview?: string; previewNote?: string[]; previewLines?: string[] };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); vi.setSystemTime(NOW); vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); vi.stubGlobal("fetch", () => Promise.reject(new Error("No network in tests."))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "coach@example.invalid" });
    const user = await ctx.db.insert("appUsers", { authUserId: auth, email: "coach@example.invalid", name: "Synthetic Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T00:00:00-05:00"), permissionVersion: "test", createdBy: user });
    return { auth, user, season };
  });
  const coach = t.withIdentity({ subject: `${ids.auth}|session` });
  const newKey = (scopes: Partial<AssistantScopes>, mode: AssistantConfirmationMode = "assistant") => coach.mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode: mode, expiry: "30d" });
  const run = async (token: string, operation: string, args: Record<string, unknown>, dryRun = false) => {
    const response = await t.fetch("/assistant/v1/run", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ operation, args, dryRun }) });
    return { status: response.status, body: await response.json() as Body };
  };
  const drain = async () => { for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(0); await t.finishInProgressScheduledFunctions(); } };
  /** Three Tuesdays from today, only in Venom Status. */
  const { seriesId } = await coach.mutation(api.eventSeries.create, { name: NAME, type: "Team", destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false, audienceKind: "everyone", rule: { startDate: "2026-11-10", weekdays: [2], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120, count: 3 } });
  await drain();
  const rows = () => t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId)).take(10));
  const open = async (eventId: Id<"events">) => {
    const row = (await t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", eventId)).first()))!;
    vi.setSystemTime(row.scheduledStart! + 60_000);
    return (await coach.mutation(api.timeclock.openOccurrence, { occurrenceId: row._id, key: `synthetic-${eventId}` })).sessionId!;
  };
  const clock = () => t.run(async ctx => ({ sessions: (await ctx.db.query("timeclockSessions").take(20)).map(({ requiredOverride: _mark, ...row }) => row), intervals: await ctx.db.query("timeclockIntervals").take(20), occurrences: await ctx.db.query("timeclockOccurrences").take(50) }));
  return { t, ids, coach, newKey, run, drain, seriesId, rows, open, clock };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const FULL = { attendance: "write", events: "read" } as const;

it("names every meeting that would change, changes nothing until it is approved, then finishes the series and marks who did it", async () => {
  const f = await fixture(), [first, second] = await f.rows();
  await f.open(first._id);
  await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: second._id, required: true, scope: "this" });
  const before = await f.clock(), { token, keyId } = await f.newKey(FULL, "all"), args = { eventId: first._id, required: true, scope: "series" };
  const question = {
    preview: `Can I mark every meeting in the series of “${NAME}” on Tue, Nov 10, 2026 Required? 2 meetings will change.`,
    previewNote: ["They will count toward required attendance for every student: attended for those there for 1 hour in a row during the planned time, missed for everyone else. Meetings added to the series later will be Required too.", "No clock times, signups or fees change, and nobody is notified."],
    previewLines: [`“${NAME}” · Tue, Nov 10, 2026, already held or in progress: Not required → Required`, `“${NAME}” · Tue, Nov 24, 2026: Not required → Required`],
  };
  expect((await f.run(token, SET, args, true)).body).toMatchObject({ status: "preview", ...question });
  const asked = (await f.run(token, SET, args)).body;
  expect(asked).toMatchObject({ status: "pending", ...question });
  await f.drain();
  expect((await f.rows()).map(row => row.countsRequired)).toEqual([undefined, true, undefined]);
  expect(await f.coach.mutation(approve, { requestId: asked.requestId! })).toEqual({ status: "approved", failureMessage: null });
  await f.drain();
  for (const row of await f.rows()) expect((await f.run(token, LOOK, { eventId: row._id })).body.result).toMatchObject({ name: NAME, required: true, series: { toRequired: 0 }, job: { state: "complete", changed: 2 } });
  expect(await f.clock()).toEqual(before);
  const audits = await f.t.run(async ctx => (await ctx.db.query("audit").take(200)).filter(row => row.assistantKeyId === keyId).map(row => row.action));
  expect(audits).toEqual(expect.arrayContaining(["setRequired", "setRequiredChoice"]));
});

it("asks again when a meeting changed after the request, and says when there is nothing to change", async () => {
  const f = await fixture(), [first, second] = await f.rows(), { token } = await f.newKey(FULL, "all");
  const asked = (await f.run(token, SET, { eventId: first._id, required: true, scope: "thisAndLater" })).body;
  await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: second._id, required: true, scope: "this" });
  expect(await f.coach.mutation(approve, { requestId: asked.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
  expect((await f.run(token, SET, { eventId: second._id, required: true, scope: "this" })).body.error?.message).toBe("Nothing to change: that meeting is already Required.");
});

it("says where the series was split, also when nothing there would change", async () => {
  const f = await fixture(), [first, second] = await f.rows(), { token } = await f.newKey(FULL, "all");
  await f.coach.mutation(api.eventSeries.editFuture, { seriesId: f.seriesId, fromKey: second.seriesOccurrenceKey!, localStartTime: "19:00" });
  await f.drain();
  const after = "This series was split on November 17, 2026. Meetings from that day on are a separate series and don't change here. To change them, choose one of those meetings.";
  const before = "This series was split on November 17, 2026. Meetings before that day are a separate series and don't change here. To change them, choose one of those meetings.";
  // Minutes apart: a key can ask about a whole series only a few times in a row.
  const ask = async (eventId: Id<"events">, scope: string, required = true) => (vi.setSystemTime(Date.now() + 5 * 60_000), await f.run(token, SET, { eventId, required, scope }, true)).body;
  for (const scope of ["series", "thisAndLater"]) expect((await ask(first._id, scope)).previewNote?.join(" ")).toContain(after);
  expect((await ask(second._id, "series")).previewNote?.join(" ")).toContain(before);
  for (const [eventId, scope] of [[first._id, "this"], [second._id, "thisAndLater"]] as const) expect((await ask(eventId, scope)).previewNote?.join(" ")).not.toContain("was split");
  await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: first._id, required: true, scope: "series" });
  await f.drain();
  expect((await ask(first._id, "series")).error?.message).toBe(`Nothing to change: those meetings are already Required. ${after}`);
  expect((await f.run(token, LOOK, { eventId: first._id })).body.result).toMatchObject({ splitBefore: null, splitAfter: "2026-11-17", laterChoice: true });
});

it.each<[string, string]>([["attendance.setRequired", "a held meeting"], [SET, "the choice for its event"]])("%s says before it happens that %s can't be Required again", async operation => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey(FULL, "all");
  const sessionId = await f.open(first._id);
  await f.coach.mutation(api.attendanceOperations.setRequired, { sessionIds: [sessionId], required: true });
  const args = operation === SET ? { eventId: first._id, required: false, scope: "this" } : { sessionIds: [sessionId], required: false };
  const warning = "This can't be changed back: the meeting is Outreach or only for some people, so it can't be Required again.";
  expect((await f.run(token, operation, args, true)).body.previewNote?.join(" ")).not.toContain(warning);
  await f.t.run(ctx => ctx.db.patch(first._id, { audienceKind: "students" }));
  const { previewNote, previewLines } = (await f.run(token, operation, args, true)).body;
  expect(previewNote?.join(" ")).toContain(warning);
  expect(previewLines?.[0]).toMatch(/Required → Not required, can't be changed back$/);
});

it("refuses Required for a held event of type Outreach", async () => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey(FULL);
  const sessionId = await f.open(first._id);
  await f.t.run(ctx => ctx.db.patch(first._id, { type: "Outreach" }));
  for (const [operation, args] of [[SET, { eventId: first._id, required: true, scope: "this" }], ["attendance.setRequired", { sessionIds: [sessionId], required: true }]] as const)
    expect((await f.run(token, operation, args)).body.error?.message).toContain("is an Outreach meeting, and Outreach is never Required.");
});

it.each<[string, Partial<AssistantScopes>]>([["See on Attendance only", { attendance: "read", events: "write" }], ["no Attendance", { events: "write" }]])("a key with %s can't change it", async (_name, scopes) => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey(scopes);
  expect((await f.run(token, SET, { eventId: first._id, required: true, scope: "this" })).status).toBe(403);
  expect((await f.rows())[0].countsRequired).toBeUndefined();
});

it("a key without Events learns nothing about meetings that are only in Venom Status", async () => {
  const f = await fixture(), [first, second] = await f.rows(), { token } = await f.newKey({ attendance: "write" });
  const missing = await f.t.run(async ctx => { const { _id, _creationTime, ...copy } = (await ctx.db.get(second._id))!; void _id; void _creationTime; const id = await ctx.db.insert("events", { ...copy, seriesId: undefined }); await ctx.db.delete(id); return id; });
  const ask = (eventId: Id<"events">, scope = "this") => f.run(token, SET, { eventId, required: true, scope });
  // Not opened: the same answer as for an event that doesn't exist.
  expect(await ask(second._id)).toEqual(await ask(missing));
  expect(await f.run(token, LOOK, { eventId: second._id })).toEqual(await f.run(token, LOOK, { eventId: missing }));
  await f.open(first._id);
  const series = await ask(first._id, "series");
  expect(series).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
  const one = await f.run(token, SET, { eventId: first._id, required: true, scope: "this" }, true);
  expect(one.body.preview).toBe("Can I mark “Team meeting” on Tue, Nov 10, 2026 Required?");
  expect(JSON.stringify([series, one, await f.run(token, LOOK, { eventId: first._id })])).not.toContain("Private");
  expect((await f.rows()).every(row => row.countsRequired === undefined)).toBe(true);
});

it("a key without Events isn't told about other meetings of the series, and a refusal hides the name", async () => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey({ attendance: "write" }), full = await f.newKey(FULL);
  const sessionId = await f.open(first._id);
  await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: first._id, required: true, scope: "series" });
  const look = async (key: string) => (await f.run(key, LOOK, { eventId: first._id })).body.result;
  expect(await look(token)).toMatchObject({ required: false, this: { meetings: 1 }, thisAndLater: null, series: null, job: null });
  expect(await look(full.token)).toMatchObject({ thisAndLater: { meetings: 3 }, series: { meetings: 3 }, job: { state: "running" } });
  // A second session of the same event is Outreach, so a meeting that already counts gets as far as the change itself.
  await f.t.run(async ctx => {
    await ctx.db.patch(sessionId, { requiredOverride: true });
    const { _id, _creationTime, ...session } = (await ctx.db.get(sessionId))!, { _id: rowId, _creationTime: created, ...row } = (await ctx.db.get(session.occurrenceId))!;
    void _id; void _creationTime; void rowId; void created;
    await ctx.db.insert("timeclockSessions", { ...session, occurrenceId: await ctx.db.insert("timeclockOccurrences", row), outreachOverride: true });
  });
  await expect(f.t.run(async ctx => setRequiredChoiceFor(ctx, (await ctx.db.get(f.ids.user))!, { eventId: first._id, required: true, scope: "this" }, undefined, async () => ({ name: "Team meeting", hidden: true })))).rejects.toThrow("“Team meeting” is an Outreach meeting");
});

it("a change to a series costs five of the ten changes a key can make at once", async () => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey(FULL);
  const change = async (required: boolean, scope: string) => (await f.run(token, SET, { eventId: first._id, required, scope })).status;
  expect([await change(true, "series"), await change(false, "thisAndLater"), await change(true, "this")]).toEqual([200, 200, 429]);
});

it("tells the Coach that an approved change goes on in the background", async () => {
  const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey(FULL, "all");
  await f.run(token, SET, { eventId: first._id, required: true, scope: "series" });
  expect(await f.coach.query(makeFunctionReference<"query", { now: number }, { background: boolean }[]>("assistantKeys:listPendingRequests"), { now: Date.now() })).toMatchObject([{ background: true }]);
});

describe("adding meetings to a series marked Required", () => {
  const CHANGE = "events.changeSeries", END = "events.changeSeriesEnd";
  it.each<[string, (id: Id<"eventSeries">) => Record<string, unknown>, string]>([
    [CHANGE, seriesId => ({ seriesId, fromDate: "2026-11-17", weekdays: ["Tuesday", "Thursday"] }), "1 added meeting is Required, so it counts toward required attendance and the 80% goal."],
    [END, seriesId => ({ seriesId, endDate: "2026-12-08" }), "2 added meetings are Required, so they count toward required attendance and the 80% goal."],
  ])("%s needs See and change on Attendance, and says how many added meetings are Required", async (operation, argsFor, sentence) => {
    const f = await fixture(), [first] = await f.rows(), args = argsFor(f.seriesId);
    const plain = await f.newKey({ events: "write", attendance: "read" }), both = await f.newKey({ events: "write", attendance: "write" });
    const note = async (token: string) => (await f.run(token, operation, args, true)).body.previewNote?.join(" ");
    expect(await note(plain.token)).not.toContain("80% goal");
    // Asked while nothing was Required: the approval must not go through once it is.
    const asking = await f.newKey({ events: "write", attendance: "write" }, "all"), asked = (await f.run(asking.token, operation, args)).body;
    await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: first._id, required: true, scope: "series" });
    await f.drain();
    expect(await f.coach.mutation(approve, { requestId: asked.requestId! })).toEqual({ status: "failed", failureMessage: ASSISTANT_CHANGED_SINCE });
    for (const dryRun of [true, false]) expect(await f.run(plain.token, operation, args, dryRun)).toMatchObject({ status: 403, body: { error: { code: "forbidden", message: "This change adds meetings that count as Required, and this assistant key can't add those. Nothing was changed." } } });
    expect(await f.rows()).toHaveLength(3);
    expect(await note(both.token)).toContain(sentence);
    expect((await f.run(both.token, operation, args)).body.status).toBe("done");
  });

  it("a rename needs only Events", async () => {
    const f = await fixture(), [first] = await f.rows(), { token } = await f.newKey({ events: "write" });
    await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: first._id, required: true, scope: "series" });
    await f.drain();
    expect((await f.run(token, CHANGE, { seriesId: f.seriesId, fromDate: "2026-11-17", name: "Synthetic new name" })).body.status).toBe("done");
  });
});

const SHORT_ONE = "This meeting is planned for 1 hour or less. Students need 1 hour in a row during the planned time to get credit, so most or all will be marked down as missing it.";
const SHORT_BOTH = "These meetings are planned for 1 hour or less. Students need 1 hour in a row during the planned time to get credit, so most or all will be marked down as missing them.";

it("warns before a meeting planned for 1 hour or less becomes Required", async () => {
  const f = await fixture(), [first, second] = await f.rows(), { token } = await f.newKey(FULL, "all");
  const plan = (row: typeof first, minutes: number) => f.t.run(async ctx => {
    await ctx.db.patch(row._id, { endsAt: row.startsAt + minutes * 60_000 });
    for (const occurrence of await ctx.db.query("timeclockOccurrences").withIndex("by_eventId", q => q.eq("eventId", row._id)).take(5)) await ctx.db.patch(occurrence._id, { scheduledEnd: row.startsAt + minutes * 60_000 });
  });
  const note = async (operation: string, args: object) => (vi.setSystemTime(Date.now() + 60_000), await f.run(token, operation, { ...args }, true)).body.previewNote!.join(" ");
  await plan(first, 61);
  expect(await note(SET, { eventId: first._id, required: true, scope: "this" })).not.toContain("1 hour or less");
  await plan(first, 60);
  expect(await note(SET, { eventId: first._id, required: true, scope: "this" })).toContain(SHORT_ONE);
  expect(await note(SET, { eventId: first._id, required: true, scope: "series" })).toContain(SHORT_ONE.replace("This meeting is", "1 of these meetings is"));
  await plan(second, 30);
  expect(await note(SET, { eventId: first._id, required: true, scope: "series" })).toContain(SHORT_BOTH.replace("These meetings are", "2 of these meetings are"));
  const sessionId = await f.open(first._id);
  expect(await note("attendance.setRequired", { sessionIds: [sessionId], required: true })).toContain(SHORT_ONE);
  await f.t.run(async ctx => { const session = (await ctx.db.get(sessionId))!; await ctx.db.patch(sessionId, { scheduledEnd: session.scheduledStart + 61 * 60_000 }); });
  expect(await note("attendance.setRequired", { sessionIds: [sessionId], required: true })).not.toContain("1 hour or less");
});

it("never warns about, or gets stuck on, a short meeting that was corrected to certain subteams", async () => {
  const f = await fixture(), [first, second] = await f.rows(), { token } = await f.newKey(FULL, "all");
  const held = await f.open(first._id), other = await f.open(second._id);
  const correct = (sessionId: Id<"timeclockSessions">, subteams: string[]) => f.coach.mutation(api.subteamAttendance.setMeetingSubteams, { sessionId, subteams });
  await f.t.run(async ctx => { for (const id of [held, other]) { const session = (await ctx.db.get(id))!; await ctx.db.patch(id, { requiredOverride: false, scheduledEnd: session.scheduledStart + 50 * 60_000 }); } });
  await correct(held, ["Build"]);
  // One of the two short ones can still be Required, so the warning counts only that one.
  expect((await f.coach.query(api.requiredMeetings.forEvent, { eventId: second._id }))!.series).toMatchObject({ toRequired: 2, toRequiredShort: 1, cannotBeRequired: 1 });
  expect((await f.run(token, SET, { eventId: second._id, required: true, scope: "series" }, true)).body.previewNote!.join(" ")).toContain("1 of these meetings is planned for 1 hour or less.");
  expect((await f.coach.query(api.attendanceOperations.sessions, { paginationOpts: { numItems: 5, cursor: null } })).page.map(row => [row.sessionId, row.neverRequired])).toEqual([[other, false], [held, true]]);
  expect(JSON.stringify((await f.run(token, "timeclock.event", { sessionId: held })).body)).not.toContain("neverRequired");
  // The second one is corrected too, after the change began and stopped with only these two left.
  const { jobId } = await f.coach.mutation(api.requiredMeetings.setForEvent, { eventId: second._id, required: true, scope: "series" });
  await correct(other, ["CAD"]);
  await f.t.run(ctx => ctx.db.patch(jobId!, { state: "failed", pending: [first._id, second._id] }));
  await f.coach.mutation(api.requiredMeetings.retry, { jobId: jobId! });
  await f.drain();
  expect(await f.coach.query(api.requiredMeetings.unfinishedChanges, {})).toEqual([]);
  expect(await f.t.run(ctx => ctx.db.get(jobId!))).toMatchObject({ state: "complete", changed: 0, skipped: 2 });
  expect((await f.clock()).sessions.map(session => session.subteams)).toEqual([["Build"], ["CAD"]]);
});

it.each<[string, object]>([["Mentors only", { audienceKind: "mentorsOnly" }], ["certain students", { audienceKind: "students" }], ["certain subteams", { audienceKind: "subteams", audienceSubteams: ["Build"] }]])("a key without Events isn't told that a hidden event is for %s when Required is refused", async (who, audience) => {
  const f = await fixture(), [first] = await f.rows();
  await f.t.run(ctx => ctx.db.patch(first._id, audience));
  const sessionId = await f.open(first._id);
  const refusals = async (scopes: Partial<AssistantScopes>) => {
    const { token } = await f.newKey(scopes);
    return [(await f.run(token, "attendance.setRequired", { sessionIds: [sessionId], required: true })).body.error!.message, (await f.run(token, SET, { eventId: first._id, required: true, scope: "this" })).body.error!.message];
  };
  const hidden = "“Team meeting” can't be Required. A Coach can see why in Venom Status. Nothing was changed.";
  expect(await refusals({ attendance: "write" })).toEqual([`${hidden} Leave it out and try again.`, hidden]);
  for (const message of await refusals(FULL)) expect(message).toContain(`is for ${who}.`);
});

describe("countsRequired on a new event or series", () => {
  const event = { permissionRequired: false, firstRequired: false, name: "Synthetic build", type: "Team", startsAt: NOW + 24 * HOUR_MS, endsAt: NOW + 26 * HOUR_MS, location: "onsite", feeCents: 0, allowWithdrawal: true, audience: "everyone", required: false, requestKey: "synthetic-request-1" };
  const meetings = { name: "Synthetic build", weekdays: ["Monday"], startDate: "2026-11-16", startTime: "18:00", durationMinutes: 61, meetingCount: 2, location: "onsite", allowWithdrawal: true, audience: "everyone", required: false, requestKey: "synthetic-request-2" };
  const made = (f: Fixture) => f.t.run(async ctx => (await ctx.db.query("events").take(50)).filter(row => row.name === "Synthetic build").map(row => row.countsRequired));
  it.each<[string, Record<string, unknown>, boolean[]]>([["events.create", event, [true]], ["events.createSeries", meetings, [true, true]]])("%s: states the choice, and is refused without See and change on Attendance", async (operation, args, saved) => {
    const f = await fixture();
    for (const scopes of [{ events: "write" }, { events: "write", attendance: "read" }] as const) {
      const { token } = await f.newKey(scopes);
      for (const dryRun of [true, false]) expect(await f.run(token, operation, { ...args, countsRequired: true }, dryRun)).toMatchObject({ status: 403, body: { error: { code: "forbidden", message: expect.stringContaining("nothing was created") } } });
    }
    const { token, keyId } = await f.newKey({ events: "write", attendance: "write" }, "all");
    const lines = async (extra: object) => (await f.run(token, operation, { ...args, ...extra }, true)).body.previewLines!.filter(line => line.startsWith("Attendance:"));
    expect([await lines({ countsRequired: true }), await lines({ countsRequired: false }), await lines({})]).toEqual([["Attendance: Required. It counts toward required attendance for every student."], ["Attendance: Not required. It doesn't count toward required attendance."], []]);
    // On the card without opening Show details, and not to be mistaken for required signup.
    const note = async (extra: object) => (await f.run(token, operation, { ...args, ...extra }, true)).body.previewNote![0];
    const these = operation === "events.create" ? "This meeting" : "These meetings", s = operation === "events.create" ? "s" : "", dont = operation === "events.create" ? "doesn't" : "don't";
    expect(await note({ countsRequired: true })).toMatch(new RegExp(`^${these} count${s} toward required attendance and the 80% goal\\. Optional signup`));
    expect(await note({ countsRequired: false })).toMatch(new RegExp(`^${these} ${dont} count toward required attendance or the 80% goal\\. Optional signup`));
    expect(await note({})).toMatch(/^Optional signup/);
    // 61 minutes says nothing about the length; 60 does, and only for Required.
    const planned = (minutes: number) => operation === "events.create" ? { endsAt: event.startsAt + minutes * 60_000 } : { durationMinutes: minutes };
    const short = operation === "events.create" ? SHORT_ONE : SHORT_BOTH;
    expect(await note({ countsRequired: true, ...planned(60) })).toMatch(new RegExp(`80% goal\\. ${short} Optional signup`));
    for (const extra of [{ countsRequired: true, ...planned(61) }, { countsRequired: false, ...planned(60) }]) expect(await note(extra)).not.toContain("1 hour or less");
    // Attendance access taken away before the Coach approves: nothing is created.
    const asked = (await f.run(token, operation, { ...args, countsRequired: true })).body;
    await f.coach.mutation(updateKey, { keyId, scopes: { ...emptyAssistantScopes(), events: "write" } });
    expect((await f.coach.mutation(approve, { requestId: asked.requestId! })).status).toBe("failed");
    expect(await made(f)).toEqual([]);
    const direct = await f.newKey({ events: "write", attendance: "write" });
    expect((await f.run(direct.token, operation, { ...args, countsRequired: true })).body.status).toBe("done");
    await f.drain();
    expect(await made(f)).toEqual(saved);
  });
});
