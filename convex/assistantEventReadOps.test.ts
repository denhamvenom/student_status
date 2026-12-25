/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes, type StoredAssistantScopes } from "../shared/assistant-keys";
import { hideAnswerContacts, hideContacts } from "./lib/assistantContactMask";

const modules = import.meta.glob("./**/*.ts");
const createKey = makeFunctionReference<"mutation", { name: string; scopes: StoredAssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");

const HOUR = 3_600_000, DAY = 24 * HOUR;
const PRIVATE = ["555-0100", "555-0199", "guardian@example.invalid", "avery.student@example.invalid", "Synthetic peanut allergy"];
const NOTE = "Phone numbers and emails typed by people are shown as [hidden]. Some other long numbers may be hidden too.";
const PAST_REFUSAL ="This event is no longer active. It may have moved to Past events. Reload to see current events.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
  vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/**
 * Synthetic team. The current event has Avery (confirmed), Blake (pending), Casey (waitlist), Drew (confirmed but inactive) and
 * Emery (withdrawn). Past events: two from this season and one from an earlier season.
 */
async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const now = Date.now();
  const ids = await t.run(async ctx => {
    const user = await ctx.db.insert("users", { email: "coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: user, email: "coach@example.invalid", name: "Synthetic Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach });
    const oldSeason = await ctx.db.insert("seasons", { name: "Synthetic 2025", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach });
    const student = async (name: string, active = true) => await ctx.db.insert("students", {
      seasonId: season, legalName: name, preferredName: name.split(" ")[0], email: `${name.replace(" ", ".").toLowerCase()}@example.invalid`, subteam: "Build", active, travelTeam: false, roomCategoryLocked: false,
      guardianPhone: "555-0100", guardianEmail: "guardian@example.invalid", emergencyPhone: "555-0199", allergies: { state: "reported", text: "Synthetic peanut allergy" }, medications: { state: "none" },
    });
    const avery = await student("Avery Student"), blake = await student("Blake Student"), casey = await student("Casey Student"), drew = await student("Drew Student", false), emery = await student("Emery Student");
    const event = async (name: string, startsInDays: number, over: Record<string, unknown> = {}, seasonId = season) => await ctx.db.insert("events", {
      seasonId, name, type: "Team", startsAt: now + startsInDays * DAY, endsAt: now + startsInDays * DAY + 8 * HOUR, destination: "Synthetic Hall", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open",
      allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over,
    });
    const join = async (eventId: Id<"events">, studentId: Id<"students">, status: "pending" | "confirmed" | "waitlist" | "withdrawn") => await ctx.db.insert("participants", { eventId, studentId, status, createdAt: now, updatedAt: now });

    const booth = await event("Booth Day", 5, { shiftsEnabled: true, minShiftsPerStudent: 2 });
    await join(booth, avery, "confirmed"); await join(booth, blake, "pending"); await join(booth, casey, "waitlist"); await join(booth, drew, "confirmed"); await join(booth, emery, "withdrawn");

    const question = async (order: number, kind: "shortText" | "singleChoice" | "yesNo" | "number" | "multiChoice", prompt: string, over: { options?: string[]; archived?: boolean } = {}) =>
      await ctx.db.insert("eventQuestions", { eventId: booth, order, kind, prompt, required: false, ...over });
    const note = await question(0, "shortText", "Anything we should know?"), ride = await question(1, "singleChoice", "How are you getting there?", { options: ["Bus", "Car"] });
    const lunch = await question(2, "yesNo", "Need lunch?"), guests = await question(3, "number", "How many guests?"), old = await question(4, "multiChoice", "Old question", { options: ["A", "B"], archived: true });
    const answer = async (studentId: Id<"students">, questionId: Id<"eventQuestions">, value: string | number | boolean | string[]) =>
      await ctx.db.insert("eventQuestionAnswers", { eventId: booth, studentId, questionId, value, answeredBy: coach, updatedAt: now });
    await answer(avery, note, "Team 8044 shirt, arriving 5:30 PM on 12/25/2026 with $1,250.00"); await answer(avery, ride, "Bus"); await answer(avery, lunch, true); await answer(avery, guests, 2); await answer(avery, old, ["A", "B"]);
    await answer(blake, note, "No"); await answer(drew, note, "Inactive answer"); await answer(emery, note, "Withdrawn answer");

    const shift = async (from: number, over: { label?: string; capacity?: number } = {}) => await ctx.db.insert("eventShifts", { eventId: booth, startsAt: now + 5 * DAY + from * HOUR, endsAt: now + 5 * DAY + (from + 2) * HOUR, ...over });
    const morning = await shift(0, { label: "Morning", capacity: 4 }), later = await shift(2);
    for (const [shiftId, studentId] of [[morning, avery], [later, avery], [morning, blake], [morning, drew]] as const) await ctx.db.insert("shiftSignups", { eventId: booth, shiftId, studentId, createdAt: now });

    const recent = await event("Recent Meeting", -1, { archived: true }), earlier = await event("Earlier Meeting", -10, { archived: true });
    const lastSeason = await event("Last Season Trip", -300, { archived: true }, oldSeason);
    await ctx.db.insert("requirements", { eventId: recent, key: "waiver", label: "Turn in waiver", instructions: "Email guardian@example.invalid", url: "https://example.invalid/waiver", dueAt: now - 2 * DAY });
    await ctx.db.insert("requirements", { eventId: recent, key: "info", label: "Bring water", kind: "info" });
    await join(recent, avery, "confirmed"); await join(recent, drew, "confirmed"); await join(recent, emery, "withdrawn");
    return { user, coach, avery, blake, casey, drew, emery, booth, recent, earlier, lastSeason, note, ride, lunch, guests, old };
  });
  const coach = t.withIdentity({ subject: `${ids.user}|session` });
  const newKey = async (scopes: Partial<AssistantScopes> = { events: "read" }) => (await coach.mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode: "all", expiry: "30d" })).token;
  const run = async (token: string, operation: string, args: Record<string, unknown> = {}) => {
    const response = await t.fetch("/assistant/v1/run", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ operation, args }) });
    return { status: response.status, body: await response.json() as { error?: { code: string; message: string }; result?: unknown } };
  };
  /** A read that must succeed. */
  const read = async <T,>(token: string, operation: string, args: Record<string, unknown> = {}) => {
    const { status, body } = await run(token, operation, args);
    expect(body.error).toBeUndefined();
    expect(status).toBe(200);
    return body.result as T;
  };
  return { t, now, ids, coach, newKey, run, read };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

type Answer = { questionId: string; answer: unknown };
type Answers = { event: Record<string, unknown>; questions: Record<string, unknown>[]; items: { studentId: string; name: string; status: string; answers: Answer[] }[]; nextCursor: string | null; note?: string };
type Shifts = { event: Record<string, unknown>; shifts: (Record<string, unknown> & { students: Record<string, unknown>[] })[]; needsShifts: Record<string, unknown>[]; shiftsEnabled: boolean };
type PastList = { items: (Record<string, unknown> & { eventId: string; name: string; seasonName: string })[]; nextCursor: string | null };
type PastGet = { event: Record<string, unknown>; requirements: Record<string, unknown>[]; items: { studentId: string; name: string; status: string }[]; nextCursor: string | null };

const keys = (value: object) => Object.keys(value).sort();
const byId = <T extends { studentId: string }>(rows: T[]) => [...rows].sort((a, b) => a.studentId.localeCompare(b.studentId));
const noPrivateText = (value: unknown) => { const text = JSON.stringify(value); for (const secret of PRIVATE) expect(text).not.toContain(secret); };
const PAST_EVENT_KEYS = ["allowWithdrawal", "assignmentScope", "audience", "audienceSubteams", "cancelled", "capacity", "destination", "endsAt", "endsAtLocal", "eventId", "feeCents", "isOutreach", "locationType", "meetingDate", "name", "overnight", "permissionRequired", "repeating", "required", "roomDeadline", "roomingEnabled", "seasonName", "seriesId", "signupClosesAt", "signupMode", "startsAt", "startsAtLocal", "type"];

/** Follows nextCursor to the end, one row per page. */
async function walk<T>(f: Fixture, token: string, operation: string, args: Record<string, unknown> = {}) {
  const rows: T[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 20; pages++) {
    const result: { items: T[]; nextCursor: string | null } = await f.read(token, operation, { ...args, limit: 1, ...(cursor ? { cursor } : {}) });
    expect(result.items.length).toBeLessThanOrEqual(1);
    rows.push(...result.items);
    cursor = result.nextCursor;
    if (cursor === null) return rows;
  }
  throw new Error("paging never ended");
}

describe("assistant event look-ups: access", () => {
  it.each(["events.signupAnswers", "events.shiftSignups", "events.pastList", "events.pastGet"])("%s is refused for a key without Events access", async operation => {
    const f = await fixture();
    const args = operation === "events.pastList" ? {} : { eventId: operation === "events.pastGet" ? f.ids.recent : f.ids.booth };
    for (const scopes of [{}, { roster: "write" as const, attendance: "read" as const }]) {
      const { status, body } = await f.run(await f.newKey(scopes), operation, args);
      expect(status).toBe(403);
      expect(body.error?.code).toBe("forbidden");
    }
  });

  it.each(["events.signupAnswers", "events.shiftSignups"])("%s refuses a past event and a missing event with the app's words", async operation => {
    const f = await fixture();
    const token = await f.newKey();
    const missing = await f.t.run(async ctx => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(f.ids.booth))!;
      const id = await ctx.db.insert("events", copy);
      await ctx.db.delete(id);
      return id;
    });
    for (const eventId of [f.ids.recent, f.ids.lastSeason, missing]) {
      const { status, body } = await f.run(token, operation, { eventId });
      expect(status).toBe(422);
      expect(body.error?.message).toBe(PAST_REFUSAL);
    }
  });

  it("events.pastGet refuses a current event", async () => {
    const f = await fixture();
    const { status, body } = await f.run(await f.newKey(), "events.pastGet", { eventId: f.ids.booth });
    expect(status).toBe(422);
    expect(body.error?.message).toBe("This event isn't in Past events. Reload to see the list.");
  });
});

describe("assistant event look-ups: signup answers", () => {
  it("shows what the Coach's answers table shows, field by field, without withdrawn or inactive students", async () => {
    const f = await fixture();
    const result = await f.read<Answers>(await f.newKey(), "events.signupAnswers", { eventId: f.ids.booth });
    const app = await f.coach.query(api.eventQuestions.responses, { eventId: f.ids.booth });

    expect(keys(result)).toEqual(["event", "items", "nextCursor", "questions"]);
    expect(result.event).toEqual({ eventId: f.ids.booth, name: "Booth Day" });
    for (const question of result.questions) expect(keys(question)).toEqual(["archived", "kind", "options", "question", "questionId", "required"]);
    expect(result.questions).toEqual(app.questions.map(q => ({ questionId: q.questionId, question: q.prompt, kind: q.kind, options: q.options, required: q.required, archived: q.archived })));
    expect(byId(result.items)).toEqual(byId(app.rows.map(row => ({ studentId: row.studentId, name: row.name, status: row.status, answers: row.answers.map(a => ({ questionId: a.questionId, answer: a.value })) }))));
    expect(result.items.map(item => item.name).sort()).toEqual(["Avery Student", "Blake Student", "Casey Student"]);
    expect(result.nextCursor).toBeNull();
    noPrivateText(result);
  });

  it("walks every signed-up student once, one signup a page", async () => {
    const f = await fixture();
    const rows = await walk<Answers["items"][number]>(f, await f.newKey(), "events.signupAnswers", { eventId: f.ids.booth });
    expect(rows.map(row => row.name).sort()).toEqual(["Avery Student", "Blake Student", "Casey Student"]);
  });

  it("hides phone numbers and emails in questions, options and answers, and says so", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.note, { prompt: "Text the Coach at (254) 555-0199 or guardian@example.invalid" });
      await ctx.db.patch(f.ids.ride, { options: ["Bus", "Call 254-555-0100"] });
      for (const row of await ctx.db.query("eventQuestionAnswers").withIndex("by_eventId_and_studentId", q => q.eq("eventId", f.ids.booth).eq("studentId", f.ids.avery)).take(10)) {
        if (row.questionId === f.ids.note) await ctx.db.patch(row._id, { value: "Mom: +1 254 555 0100, avery.student@example.invalid" });
        if (row.questionId === f.ids.ride) await ctx.db.patch(row._id, { value: "Call 254-555-0100" });
        if (row.questionId === f.ids.guests) await ctx.db.patch(row._id, { value: 2545550100 });
        if (row.questionId === f.ids.old) await ctx.db.patch(row._id, { value: ["A", "2545550100"] });
      }
    });
    const result = await f.read<Answers>(await f.newKey(), "events.signupAnswers", { eventId: f.ids.booth });
    expect(result.questions[0].question).toBe("Text the Coach at [hidden] or [hidden]");
    expect(result.questions[1].options).toEqual(["Bus", "Call [hidden]"]);
    const avery = result.items.find(item => item.studentId === f.ids.avery)!;
    expect(Object.fromEntries(avery.answers.map(a => [a.questionId, a.answer]))).toEqual({
      [f.ids.note]: "Mom: [hidden], [hidden]", [f.ids.ride]: "Call [hidden]", [f.ids.lunch]: true, [f.ids.guests]: "[hidden]", [f.ids.old]: ["A", "[hidden]"],
    });
    expect(result.note).toBe(NOTE);
    noPrivateText(result);
    expect(JSON.stringify(result)).not.toContain("2545550100");
  });
});

describe("contact mask", () => {
  it.each([
    "(254) 555-0100", "(254)555-0100", "254-555-0100", "254.555.0100", "254 555 0100", "254/555/0100", "+1 254 555 0100", "+1 (254) 555-0100", "1-254-555-0100", "+12545550100", "2545550100",
    "555-0100", "555 0100", "555.0100", "5550100", "+44 20 7946 0958", "5 5 5 0 1 0 0",
    "avery.synthetic@example.invalid", "first+tag@mail.example.co", "o'brien_2@example.org",
  ])("hides %s", contact => {
    expect(hideContacts(`Reach me: ${contact}.`)).toBe("Reach me: [hidden].");
  });

  it.each([
    ["12/25/2026 555-0100", "12/25/2026 [hidden]"], ["After 6:30 555 0100", "After 6:30 [hidden]"], ["2025-2026: 555.0100", "2025-2026: [hidden]"],
    ["Costs $20 - 555-0100", "Costs $[hidden]"], ["Costs $20, text 5550100", "Costs $20, text [hidden]"], ["01/23/45/67/89", "[hidden]"],
  ])("hides a number written beside a date, time or amount: %s", (text, shown) => {
    expect(hideContacts(text)).toBe(shown);
  });

  it.each([
    "2026-12-25", "2026/12/25", "2026.12.25", "12/25/2026", "12/25/26", "12.25.2026", "12-25-2026", "12/25-12/28", "12/25/2026 - 12/28/2026", "2026-12-25 10:00",
    "5:30 PM - 8:00 PM", "6:30-8:00", "2025-2026 season", "2025–2026", "In 2026", "Team 8044", "$1,250.00", "$1,234.56", "$2500000000", "$500-1000", "$500 - $1000",
    "Size 10-12, 32x34 or 8.5", "12 to 15 people", "Room 204, building 3", "Order 100234", "I'm @ the shop", "@coach",
  ])("leaves %s alone", text => {
    expect(hideContacts(text)).toBe(text);
  });

  // Not phone numbers, but long enough that they could be. Hiding them is the accepted price of never sending a phone number.
  it.each([
    ["Teams 254 118 1678", "Teams [hidden]"], ["Teams 8044 118 148", "Teams [hidden]"], ["part 217-2742", "part [hidden]"], ["500-1000 people", "[hidden] people"],
    ["Shirt sizes 8 10 12 14", "Shirt sizes [hidden]"], ["From 1800-2000", "From [hidden]"], ["Serial 12345678901234", "Serial [hidden]"],
  ])("also hides %s", (text, shown) => {
    expect(hideContacts(text)).toBe(shown);
  });

  it.each([
    [2545550100, "[hidden]"], [12545550100, "[hidden]"], [5550100, "[hidden]"], [2545550100.5, "[hidden]"], [8044, 8044], [100234, 100234], [2.5, 2.5], [-3, -3], [false, false],
  ])("treats the number or yes/no answer %s as %s", (value, shown) => {
    expect(hideAnswerContacts(value)).toBe(shown);
  });

  // Answers of 2,000 characters (the app's longest) that make a careless pattern retry from every position.
  it.each([
    ["digits and spaces", "1 ".repeat(1000), "[hidden] "], ["digits and hyphens", "1-".repeat(1000), "[hidden]-"], ["dotted words", "a.".repeat(1000), null],
    ["at signs", "a@".repeat(1000), null], ["brackets", "(".repeat(2000), null], ["amounts", "$1,".repeat(666), null], ["dates", "12/25 ".repeat(333), null],
  ])("handles a long answer of %s", (_name, text, shown) => {
    expect(hideAnswerContacts(text)).toBe(shown ?? text);
  });
});

describe("assistant event look-ups: shift signups", () => {
  it("shows the app's roster cut to the listed fields, without inactive students", async () => {
    const f = await fixture();
    const result = await f.read<Shifts>(await f.newKey(), "events.shiftSignups", { eventId: f.ids.booth });
    const app = await f.coach.query(api.eventShifts.roster, { eventId: f.ids.booth });

    expect(keys(result)).toEqual(["event", "needsShifts", "shifts", "shiftsEnabled"]);
    expect(result.event).toEqual({ eventId: f.ids.booth, name: "Booth Day" });
    expect(result.shiftsEnabled).toBe(true);
    for (const shift of result.shifts) {
      expect(keys(shift)).toEqual(["capacity", "endsAt", "endsAtLocal", "label", "shiftId", "startsAt", "startsAtLocal", "students"]);
      for (const student of shift.students) expect(keys(student)).toEqual(["name", "studentId"]);
    }
    expect(result.shifts.map(({ startsAtLocal: _s, endsAtLocal: _e, ...shift }) => shift)).toEqual(app.shifts.map(({ outsideEvent: _o, ...shift }) => shift));
    expect(result.needsShifts).toEqual(app.needsShifts);
    expect(result.shifts.map(shift => shift.students.map(student => student.name))).toEqual([["Avery Student", "Blake Student"], ["Avery Student"]]);
    expect(result.needsShifts).toEqual([{ studentId: f.ids.blake, name: "Blake Student", shiftCount: 1 }]);
    noPrivateText(result);
  });
});

describe("assistant event look-ups: labels staff typed", () => {
  it("hides contacts in shift labels and says so", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      const shift = (await ctx.db.query("eventShifts").withIndex("by_eventId_and_startsAt", q => q.eq("eventId", f.ids.booth)).take(1))[0];
      await ctx.db.patch(shift._id, { label: "Morning, call 555 0100" });
    });
    const result = await f.read<Shifts & { note?: string }>(await f.newKey(), "events.shiftSignups", { eventId: f.ids.booth });
    expect(result.shifts.map(shift => shift.label)).toEqual(["Morning, call [hidden]", null]);
    expect(result.note).toBe(NOTE);
  });

  it("hides contacts in requirement labels, and in the short names made from them", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      const add = async (key: string, label: string) => await ctx.db.insert("requirements", { eventId: f.ids.recent, key, label });
      await add("text-555-0100", "Text 555-0100"); await add("ask-guardian-example-inv", "Ask guardian@example.invalid");
      // A label edited after the short name was made can leave the number only in the short name.
      await add("call-254-555-0100", "Call the driver");
    });
    const result = await f.read<PastGet & { note?: string }>(await f.newKey(), "events.pastGet", { eventId: f.ids.recent });
    expect(result.requirements.slice(2).map(r => [r.key, r.label])).toEqual([["[hidden]", "Text [hidden]"], ["[hidden]", "Ask [hidden]"], ["call-[hidden]", "Call the driver"]]);
    expect(result.note).toBe(NOTE);
    noPrivateText(result);
    expect(JSON.stringify(result)).not.toContain("guardian");
  });
});

describe("assistant event look-ups: Past events", () => {
  it("lists what the Past events page lists, earlier seasons included, newest first", async () => {
    const f = await fixture();
    const result = await f.read<PastList>(await f.newKey(), "events.pastList");
    const app = await f.coach.query(api.eventArchive.page, { paginationOpts: { cursor: null, numItems: 25 } });

    expect(keys(result)).toEqual(["items", "nextCursor"]);
    for (const item of result.items) expect(keys(item)).toEqual(PAST_EVENT_KEYS);
    expect(result.items.map(item => [item.eventId, item.name, item.seasonName])).toEqual(app.page.map(event => [event._id, event.name, event.seasonName]));
    expect(result.items.map(item => [item.name, item.seasonName])).toEqual([["Recent Meeting", "Synthetic 2026"], ["Earlier Meeting", "Synthetic 2026"], ["Last Season Trip", "Synthetic 2025"]]);
    expect(result.nextCursor).toBeNull();
  });

  it("walks every past event once, one a page", async () => {
    const f = await fixture();
    const rows = await walk<PastList["items"][number]>(f, await f.newKey(), "events.pastList");
    expect(rows.map(row => row.eventId)).toEqual([f.ids.recent, f.ids.earlier, f.ids.lastSeason]);
  });

  it("shows one past event with its requirements and everyone signed up, without instructions or links", async () => {
    const f = await fixture();
    const result = await f.read<PastGet>(await f.newKey(), "events.pastGet", { eventId: f.ids.recent });
    const app = await f.coach.query(api.eventArchive.detail, { eventId: f.ids.recent, paginationOpts: { cursor: null, numItems: 25 } });

    expect(keys(result)).toEqual(["event", "items", "nextCursor", "requirements"]);
    expect(keys(result.event)).toEqual(PAST_EVENT_KEYS);
    expect(result.event).toMatchObject({ eventId: f.ids.recent, name: "Recent Meeting", seasonName: app.seasonName, startsAt: app.event.startsAt });
    for (const requirement of result.requirements) expect(keys(requirement)).toEqual(requirement.dueAt === null ? ["dueAt", "key", "kind", "label"] : ["dueAt", "dueAtLocal", "key", "kind", "label"]);
    expect(result.requirements.map(({ dueAtLocal: _d, ...requirement }) => requirement)).toEqual([
      { key: "waiver", label: "Turn in waiver", kind: "checkoff", dueAt: f.now - 2 * DAY }, { key: "info", label: "Bring water", kind: "info", dueAt: null },
    ]);
    // The app's Past events keep withdrawn and inactive students; so does the look-up.
    expect(result.items).toEqual(app.participants.page);
    expect(result.items.map(item => [item.name, item.status])).toEqual([["Avery Student", "confirmed"], ["Drew Student", "confirmed"], ["Emery Student", "withdrawn"]]);
    expect(JSON.stringify(result)).not.toContain("example.invalid");
    noPrivateText(result);
  });

  it("walks every signup of a past event once, one a page", async () => {
    const f = await fixture();
    const rows = await walk<PastGet["items"][number]>(f, await f.newKey(), "events.pastGet", { eventId: f.ids.recent });
    expect(rows.map(row => row.studentId)).toEqual([f.ids.avery, f.ids.drew, f.ids.emery]);
  });
});
