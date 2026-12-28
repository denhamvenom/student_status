/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest as convexTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import crons from "./crons";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const calendarId = "synthetic-calendar@example.invalid";
const accountEmail = "service@example.invalid";
const priorEnv = {
  id: process.env.TIMECLOCK_CALENDAR_ID,
  email: process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL,
  key: process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (priorEnv.id === undefined) delete process.env.TIMECLOCK_CALENDAR_ID; else process.env.TIMECLOCK_CALENDAR_ID = priorEnv.id;
  if (priorEnv.email === undefined) delete process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL; else process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL = priorEnv.email;
  if (priorEnv.key === undefined) delete process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY; else process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY = priorEnv.key;
});

async function syntheticPrivateKey() {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const base64 = btoa(String.fromCharCode(...bytes));
  return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
}

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "coach@example.invalid", name: "Synthetic Coach" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, email: "coach@example.invalid", name: "Synthetic Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const seasonId = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "synthetic", createdBy: coach });
    return { coach, auth, seasonId };
  });
  return { t, ids };
}

describe("Calendar refresh", () => {
  it("retries a 410 with full sync, reconciles missing occurrences, and stores the new token", async () => {
    process.env.TIMECLOCK_CALENDAR_ID = calendarId;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL = accountEmail;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY = await syntheticPrivateKey();
    const f = await fixture();
    const now = Date.now();
    const ids = await f.t.run(async ctx => {
      const staleId = await ctx.db.insert("timeclockOccurrences", { seasonId: f.ids.seasonId, source: "calendar", sourceKey: "removed-instance", title: "Removed", allDay: false, scheduledStart: now - 1000, scheduledEnd: now + 3_600_000, cancelled: false, observedAt: now - 60_000, revision: 1, needsReview: false, lastSeenGeneration: 1 });
      const staleSessionId = await ctx.db.insert("timeclockSessions", { occurrenceId: staleId, seasonId: f.ids.seasonId, state: "open", scheduledStart: now - 1000, scheduledEnd: now + 3_600_000, effectiveEnd: now + 3_600_000, extensionMs: 0, revision: 1, openedAt: now - 1000, openedBy: f.ids.coach, needsReview: false });
      return { staleId, staleSessionId };
    });
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(calendarId)))).map(x => x.toString(16).padStart(2, "0")).join("");
    await f.t.mutation(internal.calendarState.begin, { calendarIdHash: hash, now: now - 120_000 });
    await f.t.run(async ctx => {
      const row = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
      await ctx.db.patch(row!._id, { syncToken: "expired-token" });
    });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "synthetic-token" }), { status: 200 });
      calls.push(url.toString());
      if (url.searchParams.get("syncToken") === "expired-token") return new Response("{}", { status: 410 });
      return new Response(JSON.stringify({ items: [{ id: "new-instance", summary: "New event", status: "confirmed", start: { dateTime: new Date(now + 3_600_000).toISOString() }, end: { dateTime: new Date(now + 7_200_000).toISOString() }, updated: new Date(now).toISOString() }], nextSyncToken: "fresh-token" }), { status: 200 });
    });
    await f.t.action(internal.calendar.refresh, {});
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]).searchParams.get("syncToken")).toBe("expired-token");
    expect(new URL(calls[1]).searchParams.has("syncToken")).toBe(false);
    const result = await f.t.run(async ctx => ({
      sync: await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique(),
      stale: await ctx.db.get(ids.staleId), session: await ctx.db.get(ids.staleSessionId),
      fresh: await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "calendar").eq("sourceKey", "new-instance")).unique(),
    }));
    expect(result.sync?.syncToken).toBe("fresh-token");
    expect(result.sync?.lastError).toBeUndefined();
    expect(result.stale?.cancelled).toBe(true);
    expect(result.session?.state).toBe("open");
    expect(result.fresh?.cancelled).toBe(false);
  });

  it("fences stale generations from ingestion and reconciliation", async () => {
    const f = await fixture();
    const first = await f.t.mutation(internal.calendarState.begin, { calendarIdHash: "synthetic-hash", now: 100_000 });
    const second = await f.t.mutation(internal.calendarState.begin, { calendarIdHash: "synthetic-hash", now: 160_001 });
    expect(first?.generation).toBe(1);
    expect(second?.generation).toBe(2);
    const event = { sourceKey: "instance", title: "Synthetic", allDay: false, scheduledStart: Date.now() + 3_600_000, scheduledEnd: Date.now() + 7_200_000, cancelled: false, observedAt: Date.now() };
    await expect(f.t.mutation(internal.timeclock.applyCalendarOccurrence, { ...event, generation: 1 })).rejects.toThrow("superseded");
    await expect(f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation: 1, cursor: null, windowStart: 0 })).rejects.toThrow("superseded");
    await f.t.mutation(internal.timeclock.applyCalendarOccurrence, { ...event, generation: 2 });
    const row = await f.t.run(ctx => ctx.db.query("timeclockOccurrences").withIndex("by_source_and_sourceKey", q => q.eq("source", "calendar").eq("sourceKey", "instance")).unique());
    expect(row?.lastSeenGeneration).toBe(2);
  });
  it("allows only active Coach/Mentor manual refreshes and reports a missing configuration", async () => {
    const f = await fixture();
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    delete process.env.TIMECLOCK_CALENDAR_ID;
    const coach = f.t.withIdentity({ subject: `${f.ids.auth}|test` });
    await expect(f.t.action(api.calendar.refreshNow, {})).rejects.toThrow();
    expect(await coach.action(api.calendar.refreshNow, {})).toEqual({ status: "failed" });
    for (const role of ["student", "parent"] as const) {
      await f.t.run(ctx => ctx.db.patch(f.ids.coach, { role }));
      await expect(coach.action(api.calendar.refreshNow, {})).rejects.toThrow("permission");
    }
    await f.t.run(ctx => ctx.db.patch(f.ids.coach, { role: "mentor", active: false }));
    await expect(coach.action(api.calendar.refreshNow, {})).rejects.toThrow();
    await f.t.run(ctx => ctx.db.patch(f.ids.coach, { active: true }));
    expect(await coach.action(api.calendar.refreshNow, {})).toEqual({ status: "failed" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports manual success, throttles duplicate calls, and reports failure without diagnostics", async () => {
    process.env.TIMECLOCK_CALENDAR_ID = calendarId;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL = accountEmail;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY = await syntheticPrivateKey();
    const f = await fixture();
    const coach = f.t.withIdentity({ subject: `${f.ids.auth}|test` });
    let fail = false;
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (fail) throw new Error("private internal failure detail");
      if (new URL(String(input)).origin === "https://oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "synthetic-token" }));
      return new Response(JSON.stringify({ items: [], nextSyncToken: "synthetic-next" }));
    });
    vi.stubGlobal("fetch", fetchSpy);
    expect(await coach.action(api.calendar.refreshNow, {})).toEqual({ status: "refreshed" });
    const calls = fetchSpy.mock.calls.length;
    expect(await coach.action(api.calendar.refreshNow, {})).toEqual({ status: "skipped" });
    expect(fetchSpy).toHaveBeenCalledTimes(calls);
    await f.t.run(async ctx => {
      const state = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
      await ctx.db.patch(state!._id, { lastAttemptAt: Date.now() - 50_001 });
    });
    fail = true;
    expect(await coach.action(api.calendar.refreshNow, {})).toEqual({ status: "failed" });
    const status = await coach.query(api.calendarState.status, { now: Date.now() });
    expect(status.stale).toBe(true);
    expect(JSON.stringify(status)).not.toContain("private internal");
  });

  /** Refreshes against a stubbed Google whose next answer is `page`; each run comes 15 minutes after the last. */
  async function refresher() {
    process.env.TIMECLOCK_CALENDAR_ID = calendarId;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL = accountEmail;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY = await syntheticPrivateKey();
    const f = await fixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked: URL[] = [];
    let answer: { items: unknown[]; nextSyncToken?: string } = { items: [] };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "synthetic-token" }));
      asked.push(url);
      return new Response(JSON.stringify(answer));
    });
    const run = async (items: unknown[], nextSyncToken?: string) => {
      vi.setSystemTime(Date.now() + 15 * 60_000);
      answer = { items, nextSyncToken };
      await f.t.action(internal.calendar.refresh, {});
      return await f.t.run(async ctx => ({
        sync: (await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique())!,
        rows: Object.fromEntries((await ctx.db.query("timeclockOccurrences").take(20)).map(row => [row.sourceKey, row])),
      }));
    };
    const status = () => f.t.withIdentity({ subject: `${f.ids.auth}|test` }).query(api.calendarState.status, { now: Date.now() });
    return { f, run, status, asked };
  }
  const day = 86_400_000, base = Date.now();
  const entry = (id: string, over: Record<string, unknown> = {}) => ({ id, summary: `Synthetic ${id}`, status: "confirmed", start: { dateTime: new Date(base + day).toISOString() }, end: { dateTime: new Date(base + day + 3_600_000).toISOString() }, ...over });
  const UNREADABLE: [string, Record<string, unknown>][] = [
    ["a blank title", { summary: "  " }], ["no time", { start: undefined, end: undefined }], ["an end before its start", { end: { dateTime: new Date(base).toISOString() } }],
    ["a date long ago", { start: { date: "0001-01-01" }, end: { date: "0001-01-02" } }], ["a date after 2100", { start: { date: "2101-01-01" }, end: { date: "2101-01-02" } }], ["a time long ago", { start: { dateTime: "1026-11-10T17:00:00Z" } }],
  ];

  it.each(UNREADABLE)("skips and reports an entry with %s, in a full and an incremental refresh, until it is fixed", async (_name, broken) => {
    const { run, status, asked } = await refresher();
    await run([entry("steady"), entry("bad")], "token-1");
    // Incremental: the rest still goes on, and the token is saved.
    let after = await run([entry("bad", { ...broken, description: "Synthetic private text" }), entry("new")], "token-2");
    expect(asked.at(-1)!.searchParams.get("syncToken")).toBe("token-1");
    expect(after.sync).toMatchObject({ syncToken: "token-2", lastSuccessAt: Date.now(), unreadableEntries: ["bad"] });
    expect(after.rows.new.cancelled).toBe(false);
    expect(after.rows.bad).toMatchObject({ title: "Synthetic bad", cancelled: false, revision: 1 });
    // Still counted after a run with nothing new, without the entry's text, and never as a failed update.
    after = await run([], "token-3");
    expect(after.sync.lastError).toBeUndefined();
    const shown = await status();
    expect(shown).toMatchObject({ stale: false, lastSuccessAt: Date.now(), error: null, skippedEntries: 1 });
    expect(JSON.stringify(shown)).not.toMatch(/Synthetic|private/);
    // Fixed in Google.
    after = await run([entry("bad")], "token-4");
    expect(after.sync.unreadableEntries).toBeUndefined();
    const fixed = await status();
    expect(fixed).toMatchObject({ stale: false, error: null });
    expect(fixed).not.toHaveProperty("skippedEntries");
  });

  it("a linked event whose entry has a date long ago doesn't stop a full refresh", async () => {
    const { f, run } = await refresher();
    const eventId = await f.t.run(async ctx => {
      const id = await ctx.db.insert("events", { seasonId: f.ids.seasonId, name: "Synthetic linked event", type: "Team", startsAt: base + day, endsAt: base + 2 * day, destination: "Synthetic", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: false, permissionRequired: false, firstRequired: false, archived: false, calendarEventId: "bad", calendarChoice: "link", calendarSyncState: "synced", calendarRevision: 0, calendarActorId: f.ids.coach });
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: "bad", eventId: id });
      return id;
    });
    // The full list leaves the entry out, so it is read on its own.
    const list = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => String(input).endsWith("/events/bad") ? new Response(JSON.stringify(entry("bad", { start: { date: "0001-01-01" }, end: { date: "0001-01-02" } }))) : await list(input));
    expect((await run([], "token-1")).sync).toMatchObject({ syncToken: "token-1", lastSuccessAt: Date.now() });
    expect(await f.t.run(ctx => ctx.db.get(eventId))).toMatchObject({ startsAt: base + day, calendarSyncState: "synced" });
  });

  it("keeps 50 of a flood of unreadable entries, and still succeeds", async () => {
    const { run, status } = await refresher();
    await run([], "token-1");
    const { sync } = await run(Array.from({ length: 8_200 }, (_, i) => entry(`bad${i}`, { summary: " " })), "token-2");
    expect(sync).toMatchObject({ syncToken: "token-2", lastSuccessAt: Date.now() });
    expect(await status()).toMatchObject({ stale: false, skippedEntries: 50 });
  });

  it("is scheduled every 15 minutes, never on the quarter hour, when meetings end", () => {
    const { schedule } = (crons as unknown as { crons: Record<string, { schedule: { type: string; cron: string } }> }).crons["refresh team calendar"];
    expect(schedule).toEqual({ type: "cron", cron: "10,25,40,55 * * * *" });
  });

  it("a failed refresh is stale and keeps the skipped entries for the next success", async () => {
    const { run, status } = await refresher();
    await run([entry("bad", { summary: " " })], "token-1");
    const succeededAt = Date.now();
    // Google leaves out the sync token, so the run fails.
    const failed = await run([entry("other", { summary: " " })], undefined);
    expect(failed.sync).toMatchObject({ syncToken: "token-1", unreadableEntries: ["bad"] });
    expect(await status()).toMatchObject({ stale: true, lastSuccessAt: succeededAt, error: expect.any(String), skippedEntries: 1 });
    await run([], "token-2");
    expect(await status()).toMatchObject({ stale: false, lastSuccessAt: Date.now(), error: null, skippedEntries: 1 });
  });

  it.each(UNREADABLE)("a full refresh keeps the occurrence of an entry with %s and cancels only what is missing", async (_name, broken) => {
    const { f, run } = await refresher();
    await run([entry("bad"), entry("gone")], "token-1");
    await f.t.run(async ctx => { await ctx.db.patch((await ctx.db.query("timeclockCalendarSync").first())!._id, { syncToken: undefined, unreadableEntries: ["long-gone"] }); });
    const { sync, rows } = await run([entry("bad", broken)], "token-2");
    expect(rows.bad).toMatchObject({ title: "Synthetic bad", cancelled: false, revision: 1 });
    expect(rows.gone.cancelled).toBe(true);
    expect(sync).toMatchObject({ syncToken: "token-2", unreadableEntries: ["bad"] });
  });

  it("does not rename a linked event to an unreadable entry's blank title", async () => {
    const { f, run } = await refresher();
    const eventId = await f.t.run(async ctx => {
      const id = await ctx.db.insert("events", { seasonId: f.ids.seasonId, name: "Synthetic linked event", type: "Team", startsAt: base + day, endsAt: base + day + 3_600_000, destination: "Synthetic", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: false, permissionRequired: false, firstRequired: false, archived: false, calendarEventId: "bad", calendarChoice: "link", calendarSyncState: "synced", calendarRevision: 0, calendarActorId: f.ids.coach });
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: "bad", eventId: id });
      return id;
    });
    expect((await run([entry("bad", { summary: " " })], "token-1")).sync.syncToken).toBe("token-1");
    expect(await f.t.run(ctx => ctx.db.get(eventId))).toMatchObject({ name: "Synthetic linked event", calendarSyncState: "synced" });
  });

  it.each<[string, unknown[], string | undefined]>([["an entry without an id", [entry("new"), { summary: "Synthetic" }], "token-2"], ["no sync token", [entry("new")], undefined]])("a broken page (%s) fails the refresh and keeps the old token", async (_name, items, token) => {
    const { run } = await refresher();
    await run([], "token-1");
    const { sync } = await run(items, token);
    expect(sync.syncToken).toBe("token-1");
    expect(sync.lastError).toBeDefined();
  });

  it("full refresh with three seasons of history reconciles only the active season and still cancels its missing meetings", async () => {
    process.env.TIMECLOCK_CALENDAR_ID = calendarId;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL = accountEmail;
    process.env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY = await syntheticPrivateKey();
    const f = await fixture();
    const now = Date.now(), hour = 3_600_000, day = 86_400_000, perSeason = 2_000;
    const occurrence = (seasonId: Id<"seasons">, sourceKey: string, scheduledStart: number, scheduledEnd: number) => ({ seasonId, source: "calendar" as const, sourceKey, title: "Synthetic meeting", allDay: false, scheduledStart, scheduledEnd, cancelled: false, observedAt: now - day, revision: 1, needsReview: false, lastSeenGeneration: 0 });
    const linkedEvent = (seasonId: Id<"seasons">, calendarEventId: string, archived: boolean) => ({ seasonId, name: "Synthetic linked event", type: "Team" as const, startsAt: now + day, endsAt: now + day + hour, destination: "Synthetic", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open" as const, allowWithdrawal: false, permissionRequired: false, firstRequired: false, archived, calendarEventId, calendarChoice: "link" as const, calendarSyncState: "synced" as const, calendarEtag: `etag-${calendarEventId}`, calendarRevision: 0, calendarActorId: f.ids.coach });
    // Two earlier seasons: 2,000 calendar rows each (inside the 60-day window, never seen by this sync) and 1,500 claims.
    const oldSeasons = await f.t.run(async ctx => [
      await ctx.db.insert("seasons", { name: "Synthetic old A", year: 2024, status: "archived", startsAt: 0, permissionVersion: "synthetic", createdBy: f.ids.coach }),
      await ctx.db.insert("seasons", { name: "Synthetic old B", year: 2025, status: "archived", startsAt: 0, permissionVersion: "synthetic", createdBy: f.ids.coach }),
    ]);
    for (const [index, seasonId] of oldSeasons.entries()) {
      for (let chunk = 0; chunk < perSeason; chunk += 500) await f.t.run(async ctx => {
        for (let row = chunk; row < chunk + 500; row++) await ctx.db.insert("timeclockOccurrences", occurrence(seasonId, `old${index}x${row}`, now + hour, now + 2 * hour));
      });
    }
    for (let chunk = 0; chunk < 1_500; chunk += 500) await f.t.run(async ctx => {
      for (let row = chunk; row < chunk + 500; row++) {
        const calendarEventId = `oldclaim${row}`;
        const eventId = await ctx.db.insert("events", linkedEvent(oldSeasons[row % 2], calendarEventId, true));
        await ctx.db.insert("eventCalendarClaims", { calendarEventId, eventId });
      }
    });
    // Active season: 2,000 rows. Most ended before the window; four in the window cover each reconcile outcome.
    const active = f.ids.seasonId;
    for (let chunk = 0; chunk < perSeason - 4; chunk += 500) await f.t.run(async ctx => {
      for (let row = chunk; row < Math.min(chunk + 500, perSeason - 4); row++) await ctx.db.insert("timeclockOccurrences", occurrence(active, `past${row}`, now - 90 * day, now - 90 * day + hour));
    });
    const ids = await f.t.run(async ctx => {
      const missing = await ctx.db.insert("timeclockOccurrences", occurrence(active, "missing", now + day, now + day + hour));
      const kept = await ctx.db.insert("timeclockOccurrences", occurrence(active, "kept", now + day, now + day + hour));
      const running = await ctx.db.insert("timeclockOccurrences", occurrence(active, "running", now - hour, now + hour));
      const ended = await ctx.db.insert("timeclockOccurrences", occurrence(active, "ended", now - 3 * hour, now - 2 * hour));
      const session = (occurrenceId: Id<"timeclockOccurrences">, start: number, end: number) => ({ occurrenceId, seasonId: active, state: "open" as const, scheduledStart: start, scheduledEnd: end, effectiveEnd: end, extensionMs: 0, revision: 1, openedAt: start, openedBy: f.ids.coach, needsReview: false });
      const runningSession = await ctx.db.insert("timeclockSessions", session(running, now - hour, now + hour));
      const endedSession = await ctx.db.insert("timeclockSessions", session(ended, now - 3 * hour, now - 2 * hour));
      const goneEvent = await ctx.db.insert("events", linkedEvent(active, "activegone", false));
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: "activegone", eventId: goneEvent });
      const archivedEvent = await ctx.db.insert("events", linkedEvent(active, "activearchived", true));
      await ctx.db.insert("eventCalendarClaims", { calendarEventId: "activearchived", eventId: archivedEvent });
      return { missing, kept, running, ended, runningSession, endedSession, goneEvent };
    });
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.origin === "https://oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "synthetic-token" }), { status: 200 });
      const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
      if (id === "events") return new Response(JSON.stringify({ items: [{ id: "kept", summary: "Synthetic meeting", status: "confirmed", start: { dateTime: new Date(now + day).toISOString() }, end: { dateTime: new Date(now + day + hour).toISOString() }, updated: new Date(now).toISOString() }], nextSyncToken: "fresh-token" }), { status: 200 });
      fetched.push(id);
      if (id === "activearchived") return new Response(JSON.stringify({ id, etag: "etag-activearchived", status: "confirmed", summary: "Synthetic linked event", start: { dateTime: new Date(now + day).toISOString() }, end: { dateTime: new Date(now + day + hour).toISOString() }, updated: new Date(now).toISOString() }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    await f.t.action(internal.calendar.refresh, {});

    const result = await f.t.run(async ctx => ({
      sync: await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique(),
      missing: await ctx.db.get(ids.missing), kept: await ctx.db.get(ids.kept), running: await ctx.db.get(ids.running), ended: await ctx.db.get(ids.ended),
      runningSession: await ctx.db.get(ids.runningSession), endedSession: await ctx.db.get(ids.endedSession), goneEvent: await ctx.db.get(ids.goneEvent),
      oldCancelled: (await Promise.all(oldSeasons.map(seasonId => ctx.db.query("timeclockOccurrences").withIndex("by_source_and_seasonId_and_cancelled", q => q.eq("source", "calendar").eq("seasonId", seasonId).eq("cancelled", true)).take(1)))).flat(),
      pastCancelled: await ctx.db.query("timeclockOccurrences").withIndex("by_source_and_seasonId_and_cancelled", q => q.eq("source", "calendar").eq("seasonId", active).eq("cancelled", true)).take(10),
    }));
    expect(result.sync?.lastError).toBeUndefined();
    expect(result.sync?.syncToken).toBe("fresh-token");
    // A current-season meeting missing from Google is cancelled for review; a meeting Google still lists is kept.
    expect(result.missing).toMatchObject({ cancelled: true, needsReview: true, revision: 2 });
    expect(result.kept?.cancelled).toBe(false);
    // A running session stays open; one past its own end closes at that end.
    expect(result.runningSession).toMatchObject({ state: "open", effectiveEnd: now + hour, needsReview: false });
    expect(result.endedSession).toMatchObject({ state: "closed", closeReason: "effective_end", closedAt: now - 2 * hour });
    expect(result.running?.cancelled).toBe(true);
    expect(result.ended?.cancelled).toBe(true);
    // Rows before the window and every earlier season are left alone.
    expect(result.pastCancelled.map(row => row.sourceKey).sort()).toEqual(["ended", "missing", "running"]);
    expect(result.oldCancelled).toEqual([]);
    // Only the active season's linked events are fetched from Google (archived ones too); a deleted entry is applied.
    expect(fetched.sort()).toEqual(["activearchived", "activegone"]);
    expect(result.goneEvent?.cancelled).toBe(true);

    // Read cost of a whole reconcile pass is the active season's open rows, not the 6,000 rows stored.
    const state = await f.t.mutation(internal.calendarState.begin, { calendarIdHash: result.sync!.calendarIdHash, now: Date.now() + 60_000 });
    let cursor: string | null = null, batches = 0, documentsRead = 0;
    for (;;) {
      const step: { progress: { continueCursor: string | null; isDone: boolean }; read: number } = await f.t.run(async ctx => {
        const progress = await ctx.runMutation(internal.timeclock.reconcileCalendarGeneration, { generation: state!.generation, cursor, windowStart: now - 60 * day });
        return { progress, read: (await ctx.meta.getTransactionMetrics()).documentsRead.used };
      });
      batches++; documentsRead += step.read;
      if (step.progress.isDone) break;
      cursor = step.progress.continueCursor;
    }
    expect(batches).toBeLessThanOrEqual(21);
    expect(documentsRead).toBeLessThan(perSeason + 4 * batches + 10);
  }, 120_000);

  it("stops reconciliation as superseded when the active season changes between batches", async () => {
    const f = await fixture();
    const now = Date.now(), day = 86_400_000;
    const row = (seasonId: Id<"seasons">, sourceKey: string, end: number) => ({ seasonId, source: "calendar" as const, sourceKey, title: "Synthetic meeting", allDay: false, scheduledStart: end - 3_600_000, scheduledEnd: end, cancelled: false, observedAt: now - day, revision: 1, needsReview: false, lastSeenGeneration: 0 });
    // 150 rows that ended before the window: the first batch reads 100 and leaves a cursor.
    await f.t.run(async ctx => { for (let index = 0; index < 150; index++) await ctx.db.insert("timeclockOccurrences", row(f.ids.seasonId, `old${index}`, now - 90 * day)); });
    const state = await f.t.mutation(internal.calendarState.begin, { calendarIdHash: "synthetic-hash", now });
    const first = await f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation: state!.generation, cursor: null, windowStart: now - 60 * day });
    expect(first).toMatchObject({ isDone: false, seasonId: f.ids.seasonId });
    // A new season becomes active with an upcoming meeting this sync never saw.
    const fresh = await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.seasonId, { status: "archived" });
      const seasonId = await ctx.db.insert("seasons", { name: "Synthetic next", year: 2027, status: "active", startsAt: now, permissionVersion: "synthetic", createdBy: f.ids.coach });
      return await ctx.db.insert("timeclockOccurrences", row(seasonId, "next-season", now + day));
    });
    await expect(f.t.mutation(internal.timeclock.reconcileCalendarGeneration, { generation: state!.generation, cursor: first.continueCursor, windowStart: now - 60 * day, seasonId: first.seasonId })).rejects.toThrow("superseded");
    expect((await f.t.run(ctx => ctx.db.get(fresh)))?.cancelled).toBe(false);
  });

});
