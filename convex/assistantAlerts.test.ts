/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import type { Id } from "./_generated/dataModel";
import {
  ASSISTANT_ALERT_QUIET_DAYS, ASSISTANT_ALERT_READS_PER_DAY, ASSISTANT_ALERT_REFUSALS_PER_HOUR, ASSISTANT_ALERT_REQUESTS_PER_DAY, DAY_MS,
  type AssistantAlertKind, type AssistantConfirmationMode, type AssistantScopes,
} from "../shared/assistant-keys";
import { emptyAssistantScopes } from "../shared/assistant-keys";
import { ASSISTANT_PAUSE_READS, ASSISTANT_PAUSE_REFUSALS, tripsFor } from "./lib/assistantAlerts";
import { assistantRefs } from "./lib/assistantRefs";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string; prefix: string; expiresAt: number }>("assistantKeys:createKey");
const pauseKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:pauseKey");
const resumeKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:resumeKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: "approved" | "failed" | "expired"; failureMessage: string | null }>("assistantKeys:approvePendingRequest");
const deny = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, null>("assistantKeys:denyPendingRequest");
const listPending = makeFunctionReference<"query", { now: number }, { requestId: Id<"assistantRequests">; keyPaused: boolean }[]>("assistantKeys:listPendingRequests");
const listKeys = makeFunctionReference<"query", { now: number }, { keyId: Id<"assistantKeys">; pausedAt: number | null; pausedBy: string | null; pausedReason: string | null }[]>("assistantKeys:listKeys");
const otherCoachesKeys = makeFunctionReference<"query", { now: number }, { keyId: Id<"assistantKeys">; pausedAt: number | null }[]>("assistantKeys:otherCoachesKeys");
const keyActivity = makeFunctionReference<"query", { keyId: Id<"assistantKeys">; now: number }, { kind: "request" | "alert"; message?: string; alertKind?: AssistantAlertKind; autoPaused?: boolean }[]>("assistantKeys:keyActivity");

beforeEach(() => { vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true"); });
afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const people = await t.run(async ctx => {
    const out: Record<string, { user: Id<"users">; app: Id<"appUsers"> }> = {};
    for (const [key, role] of [["coach", "coach"], ["coach2", "coach"], ["mentor", "mentor"]] as const) {
      const email = `${key}@example.invalid`;
      const user = await ctx.db.insert("users", { email });
      const app = await ctx.db.insert("appUsers", { authUserId: user, email, name: `Synthetic ${key}`, role, active: true, travelLead: false, financialEdit: false });
      out[key] = { user, app };
    }
    await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: out.coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: out.coach.app, updatedAt: 0 });
    return out;
  });
  const as = (who: string) => t.withIdentity({ subject: `${people[who].user}|session` });
  const newKey = (scopes: Partial<AssistantScopes> = { roster: "read", announcements: "write" }, mode: AssistantConfirmationMode = "all") =>
    as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode: mode, expiry: "30d" });
  const call = async (token: string, method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await t.fetch(`/assistant/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { error?: { code: string; message: string; nextStep: string } } };
  };
  const notices = (who = "coach") => t.run(ctx => ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", people[who].app)).take(50));
  const alerts = (keyId: Id<"assistantKeys">) => t.run(ctx => ctx.db.query("assistantAlerts").withIndex("by_keyId_and_createdAt", q => q.eq("keyId", keyId)).take(50));
  const addReads = (keyId: Id<"assistantKeys">, count: number, at = Date.now() - 60_000) => t.run(async ctx => {
    for (let i = 0; i < count; i += 1) await ctx.db.insert("audit", { actorId: people.coach.app, entity: "assistantKeys", entityId: keyId, action: "assistantRead", at });
  });
  const addRequests = (keyId: Id<"assistantKeys">, count: number, status: "pending" | "denied" | "done") => t.run(async ctx => {
    const now = Date.now();
    for (let i = 0; i < count; i += 1) await ctx.db.insert("assistantRequests", { keyId, coachId: people.coach.app, operation: "announcements.create", argsJson: "{}", preview: "Synthetic", status, createdAt: now - 1000, expiresAt: now + DAY_MS });
  });
  const useRecently = (keyId: Id<"assistantKeys">) => t.run(ctx => ctx.db.patch(keyId, { lastUsedAt: Date.now() - 1000 }));
  const check = (keyId: Id<"assistantKeys">) => t.mutation(assistantRefs.checkKeyUsage, { keyId });
  const readKey = (keyId: Id<"assistantKeys">) => t.run(ctx => ctx.db.get(keyId));
  return { t, people, as, newKey, call, notices, alerts, addReads, addRequests, useRecently, check, readKey };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const announce = { body: "Synthetic message", pin: false };

describe("assistant keys: pause", () => {
  it.each<[string, "GET" | "POST", string, unknown]>([
    ["whoami", "GET", "/whoami", undefined],
    ["operations", "GET", "/operations", undefined],
    ["a read", "POST", "/run", { operation: "roster.list", args: {} }],
    ["a change", "POST", "/run", { operation: "announcements.create", args: announce }],
    ["a preview", "POST", "/run", { operation: "announcements.create", args: announce, dryRun: true }],
    ["a request status", "GET", "/requests/anything", undefined],
  ])("refuses %s while the key is paused, and works again after Resume", async (_label, method, path, body) => {
    const f = await fixture();
    const key = await f.newKey();
    await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
    const refused = await f.call(key.token, method, path, body);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: "paused", message: "This key is paused.", nextStep: "A Coach can resume it on Admin → Assistant keys." });
    await f.as("coach").mutation(resumeKey, { keyId: key.keyId });
    expect((await f.call(key.token, "GET", "/whoami")).status).toBe(200);
  });

  it("leaves waiting requests in place but cannot approve them while paused, and the Coach is told why", async () => {
    const f = await fixture();
    const key = await f.newKey();
    const pending = await f.call(key.token, "POST", "/run", { operation: "announcements.create", args: announce });
    const requestId = pending.body.requestId as Id<"assistantRequests">;
    await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
    expect(await f.as("coach").query(listPending, { now: Date.now() })).toMatchObject([{ requestId, keyPaused: true }]);
    await expect(f.as("coach").mutation(approve, { requestId })).rejects.toThrow(/This assistant key is paused.*Resume the key/);
    expect((await f.t.run(ctx => ctx.db.get(requestId)))?.status).toBe("pending");
    expect(await f.t.run(ctx => ctx.db.query("teamAnnouncements").take(1))).toHaveLength(0);
    await f.as("coach").mutation(resumeKey, { keyId: key.keyId });
    expect(await f.as("coach").query(listPending, { now: Date.now() })).toMatchObject([{ requestId, keyPaused: false }]);
    expect(await f.as("coach").mutation(approve, { requestId })).toEqual({ status: "approved", failureMessage: null });
    expect(await f.t.run(ctx => ctx.db.query("teamAnnouncements").take(2))).toHaveLength(1);
  });

  it("lets a Coach deny a request while its key is paused", async () => {
    const f = await fixture();
    const key = await f.newKey();
    const requestId = (await f.call(key.token, "POST", "/run", { operation: "announcements.create", args: announce })).body.requestId as Id<"assistantRequests">;
    await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
    await f.as("coach").mutation(deny, { requestId });
    expect((await f.t.run(ctx => ctx.db.get(requestId)))?.status).toBe("denied");
  });

  it.each<[string, string, boolean]>([
    ["the owning Coach", "coach", true],
    ["another Coach", "coach2", true],
    ["a Mentor", "mentor", false],
  ])("%s pausing and resuming: allowed is %s", async (_label, who, allowed) => {
    const f = await fixture();
    const key = await f.newKey();
    if (!allowed) {
      await expect(f.as(who).mutation(pauseKey, { keyId: key.keyId })).rejects.toThrow();
      expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
      await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
      await expect(f.as(who).mutation(resumeKey, { keyId: key.keyId })).rejects.toThrow();
      expect((await f.readKey(key.keyId))?.pausedAt).toBeDefined();
      return;
    }
    await f.as(who).mutation(pauseKey, { keyId: key.keyId });
    expect(await f.readKey(key.keyId)).toMatchObject({ pausedBy: f.people[who].app });
    await f.as(who).mutation(resumeKey, { keyId: key.keyId });
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
    const audits = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(10));
    expect(audits.map(row => row.action)).toEqual(expect.arrayContaining(["pauseAssistantKey", "resumeAssistantKey"]));
    // The owner is told only when someone else paused or resumed the key.
    const told = (await f.notices("coach")).filter(notice => /paused|resumed/.test(notice.title));
    expect(told).toHaveLength(who === "coach" ? 0 : 2);
  });

  it("shows another Coach's key as paused to every Coach, with who paused it", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.as("coach2").mutation(pauseKey, { keyId: key.keyId });
    expect(await f.as("coach").query(listKeys, { now: Date.now() })).toMatchObject([{ keyId: key.keyId, pausedBy: "Synthetic coach2", pausedReason: null }]);
    expect(await f.as("coach2").query(otherCoachesKeys, { now: Date.now() })).toMatchObject([{ keyId: key.keyId, pausedAt: expect.any(Number) }]);
  });
});

describe("assistant keys: unusual-use alerts", () => {
  it("has the owner's thresholds", () => {
    expect([ASSISTANT_ALERT_READS_PER_DAY, ASSISTANT_ALERT_REFUSALS_PER_HOUR, ASSISTANT_ALERT_QUIET_DAYS, ASSISTANT_ALERT_REQUESTS_PER_DAY, ASSISTANT_PAUSE_READS, ASSISTANT_PAUSE_REFUSALS]).toEqual([500, 20, 14, 15, 1500, 60]);
    expect(tripsFor({ reads: 499, refusals: 19, requests: 14 })).toEqual([]);
  });

  it.each<[string, AssistantAlertKind, (f: Fixture, keyId: Id<"assistantKeys">, below: boolean) => Promise<unknown>, RegExp]>([
    ["reads", "manyReads", (f, id, below) => f.addReads(id, ASSISTANT_ALERT_READS_PER_DAY - (below ? 1 : 0)), /made 500 reads in the last day/],
    ["pending requests", "manyRequests", (f, id, below) => f.addRequests(id, ASSISTANT_ALERT_REQUESTS_PER_DAY - (below ? 1 : 0), "pending"), /asked for approval 15 times/],
    ["refusals", "refusals", (f, id, below) => f.t.run(ctx => ctx.db.patch(id, { refusalHour: Math.floor(Date.now() / 3_600_000) * 3_600_000, refusalCount: ASSISTANT_ALERT_REFUSALS_PER_HOUR - (below ? 1 : 0) })), /was refused 20 times in the last hour/],
  ])("%s: nothing just below the level; one alert at it, even when the check runs again", async (_label, kind, use, text) => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await use(f, key.keyId, true);
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toHaveLength(0);
    expect(await f.notices()).toHaveLength(0);

    await f.t.run(async ctx => { for (const row of await ctx.db.query("audit").take(2000)) await ctx.db.delete(row._id); for (const row of await ctx.db.query("assistantRequests").take(100)) await ctx.db.delete(row._id); });
    await use(f, key.keyId, false);
    await f.check(key.keyId);
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toMatchObject([{ kind, autoPaused: false }]);
    const told = await f.notices();
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Unusual assistant key use", category: "staff", url: "/assistant-keys" });
    expect(told[0].body).toMatch(text);
    expect(told[0].body).not.toContain("Synthetic Student");
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
    // Alerts show in the key's Recent activity.
    expect(await f.as("coach").query(keyActivity, { keyId: key.keyId, now: Date.now() })).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "alert", alertKind: kind })]));
  });

  it("tells again the next day", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.addReads(key.keyId, ASSISTANT_ALERT_READS_PER_DAY);
    await f.check(key.keyId);
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantAlerts").take(5)) await ctx.db.patch(row._id, { createdAt: Date.now() - DAY_MS - 1000 }); });
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toHaveLength(2);
  });

  it("does not count requests made right away, reads older than a day, or a revoked key", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.addRequests(key.keyId, ASSISTANT_ALERT_REQUESTS_PER_DAY, "done");
    await f.addReads(key.keyId, ASSISTANT_ALERT_READS_PER_DAY + 10, Date.now() - 2 * DAY_MS);
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toHaveLength(0);
    await f.addRequests(key.keyId, ASSISTANT_ALERT_REQUESTS_PER_DAY, "pending");
    await f.t.run(ctx => ctx.db.patch(key.keyId, { revokedAt: Date.now() }));
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toHaveLength(0);
  });

  it("counts refused calls through the HTTP API, not each as a row", async () => {
    const f = await fixture();
    const key = await f.newKey({ announcements: "write" });
    for (let i = 0; i < ASSISTANT_ALERT_REFUSALS_PER_HOUR; i += 1) expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(403);
    // An unknown key is refused before any key is found, so there is nothing to count it against.
    expect((await f.call(`vsk_${"0".repeat(64)}`, "POST", "/run", { operation: "roster.list" })).status).toBe(401);
    // Only the key's creation is in its audit trail: no row per refusal.
    expect((await f.readKey(key.keyId))?.refusalCount).toBe(ASSISTANT_ALERT_REFUSALS_PER_HOUR);
    expect(await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(5))).toHaveLength(1);
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toMatchObject([{ kind: "refusals" }]);
  });

  it.each<[number, boolean]>([[ASSISTANT_ALERT_QUIET_DAYS - 1, false], [ASSISTANT_ALERT_QUIET_DAYS, true], [40, true]])("first use after %s quiet days alerts: %s", async (days, alerted) => {
    const f = await fixture();
    const key = await f.newKey();
    await f.t.run(ctx => ctx.db.patch(key.keyId, { lastUsedAt: Date.now() - days * DAY_MS - 1000 }));
    expect((await f.call(key.token, "GET", "/whoami")).status).toBe(200);
    expect((await f.call(key.token, "GET", "/whoami")).status).toBe(200);
    const rows = await f.alerts(key.keyId);
    expect(rows.map(row => row.kind)).toEqual(alerted ? ["afterQuiet"] : []);
    if (alerted) {
      const told = await f.notices();
      expect(told).toHaveLength(1);
      expect(told[0].body).toContain(`after ${days} days without use`);
    }
  });

  it("pauses the key and says why when use is severe, and resuming does not pause it again for the same use", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.addReads(key.keyId, ASSISTANT_PAUSE_READS);
    await f.check(key.keyId);
    expect(await f.readKey(key.keyId)).toMatchObject({ pausedAt: expect.any(Number), pausedReason: "It made 1500 reads in the last day." });
    expect((await f.readKey(key.keyId))?.pausedBy).toBeUndefined();
    expect(await f.alerts(key.keyId)).toMatchObject([{ kind: "manyReads", autoPaused: true }]);
    const told = await f.notices();
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Assistant key paused" });
    expect(told[0].body).toMatch(/^We paused your assistant key “Laptop” because it made 1500 reads in the last day\./);
    const refused = await f.call(key.token, "GET", "/whoami");
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe("paused");
    expect(await f.as("coach").query(listKeys, { now: Date.now() })).toMatchObject([{ pausedBy: null, pausedReason: "It made 1500 reads in the last day." }]);
    const audits = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(5000));
    expect(audits.filter(row => row.action === "autoPauseAssistantKey")).toHaveLength(1);

    await f.as("coach2").mutation(resumeKey, { keyId: key.keyId });
    await f.check(key.keyId);
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
    expect((await f.call(key.token, "GET", "/whoami")).status).toBe(200);
  });

  it("pauses on severe refusals too", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.t.run(ctx => ctx.db.patch(key.keyId, { refusalHour: Math.floor(Date.now() / 3_600_000) * 3_600_000, refusalCount: ASSISTANT_PAUSE_REFUSALS }));
    await f.check(key.keyId);
    expect(await f.readKey(key.keyId)).toMatchObject({ pausedAt: expect.any(Number), pausedReason: "It was refused 60 times in the last hour." });
    expect((await f.notices())[0].body).toContain("because it was refused 60 times in the last hour");
  });

  it("does nothing while assistant keys are turned off", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.addReads(key.keyId, ASSISTANT_PAUSE_READS);
    vi.stubEnv("ASSISTANT_KEYS_ENABLED", "false");
    await f.t.mutation(assistantRefs.checkUnusualUse, {});
    await f.check(key.keyId);
    expect(await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").take(5))).toHaveLength(0);
    expect(await f.alerts(key.keyId)).toHaveLength(0);
    expect(await f.notices()).toHaveLength(0);
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
  });

  it("the hourly job checks only working keys used in the last day", async () => {
    const f = await fixture();
    const recent = await f.newKey();
    const idle = await f.newKey();
    const paused = await f.newKey();
    await f.t.run(async ctx => {
      await ctx.db.patch(recent.keyId, { lastUsedAt: Date.now() - 1000 });
      await ctx.db.patch(idle.keyId, { lastUsedAt: Date.now() - 2 * DAY_MS });
      await ctx.db.patch(paused.keyId, { lastUsedAt: Date.now() - 1000, pausedAt: Date.now() });
    });
    await f.t.mutation(assistantRefs.checkUnusualUse, {});
    const scheduled = await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").take(10));
    expect(scheduled).toHaveLength(1);
    expect(JSON.stringify(scheduled[0].args)).toContain(recent.keyId);
  });

  it("pauses a key at once when its reads in the last day reach the pause level, without waiting for the hourly check", async () => {
    const f = await fixture();
    const key = await f.newKey();
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    // 1,499 reads already counted (some earlier today); the next real read is the 1,500th.
    await f.t.run(ctx => ctx.db.patch(key.keyId, { readHours: [{ hour: hour - 5 * 3_600_000, count: 1_000 }, { hour, count: ASSISTANT_PAUSE_READS - 1_001 }] }));
    expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(200);
    expect(await f.readKey(key.keyId)).toMatchObject({ pausedAt: expect.any(Number), pausedReason: "It made 1500 reads in the last day." });
    expect((await f.readKey(key.keyId))?.pausedBy).toBeUndefined();
    expect(await f.alerts(key.keyId)).toMatchObject([{ kind: "manyReads", autoPaused: true }]);
    expect((await f.notices())[0]).toMatchObject({ title: "Assistant key paused" });
    expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(403);
    // The hourly check finds it already paused and adds nothing.
    await f.check(key.keyId);
    expect(await f.alerts(key.keyId)).toHaveLength(1);
    expect(await f.notices()).toHaveLength(1);
  });

  it("does not count reads older than a day, and resuming starts the count again", async () => {
    const f = await fixture();
    const key = await f.newKey();
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    await f.t.run(ctx => ctx.db.patch(key.keyId, { readHours: [{ hour: hour - 25 * 3_600_000, count: ASSISTANT_PAUSE_READS }] }));
    expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(200);
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
    expect((await f.readKey(key.keyId))?.readHours).toEqual([{ hour, count: 1 }]);
    await f.t.run(ctx => ctx.db.patch(key.keyId, { readHours: [{ hour, count: ASSISTANT_PAUSE_READS - 1 }] }));
    await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} });
    await f.as("coach2").mutation(resumeKey, { keyId: key.keyId });
    expect((await f.readKey(key.keyId))?.readHours).toBeUndefined();
    expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(200);
    expect((await f.readKey(key.keyId))?.pausedAt).toBeUndefined();
  });

  it("pauses a key at once when its refusals in the hour reach the pause level", async () => {
    const f = await fixture();
    const key = await f.newKey({ announcements: "write" });
    await f.t.run(ctx => ctx.db.patch(key.keyId, { refusalHour: Math.floor(Date.now() / 3_600_000) * 3_600_000, refusalCount: ASSISTANT_PAUSE_REFUSALS - 1 }));
    expect((await f.call(key.token, "POST", "/run", { operation: "roster.list", args: {} })).status).toBe(403);
    expect(await f.readKey(key.keyId)).toMatchObject({ pausedAt: expect.any(Number), pausedReason: "It was refused 60 times in the last hour." });
    expect(await f.alerts(key.keyId)).toMatchObject([{ kind: "refusals", autoPaused: true }]);
    expect((await f.notices())[0].body).toContain("because it was refused 60 times in the last hour");
  });

  it("records an automatic pause as Venom Status, not as the Coach", async () => {
    const f = await fixture();
    const key = await f.newKey();
    await f.useRecently(key.keyId);
    await f.addReads(key.keyId, ASSISTANT_PAUSE_READS);
    await f.check(key.keyId);
    const rows = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(5000));
    const auto = rows.filter(row => row.action === "autoPauseAssistantKey");
    expect(auto).toHaveLength(1);
    expect(auto[0].reason).toBe("Paused automatically by Venom Status");
    expect(JSON.parse(auto[0].afterJson!)).toMatchObject({ by: "Venom Status", automatic: true });
    // A Coach's own pause keeps its own action and no system marker.
    await f.as("coach2").mutation(resumeKey, { keyId: key.keyId });
    await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
    const after = await f.t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", key.keyId)).take(5000));
    expect(after.find(row => row.action === "pauseAssistantKey")?.reason).toBeUndefined();
  });

  it("the hourly job still finds a recently used key when more than 500 earlier-expiring keys exist", async () => {
    const f = await fixture();
    const recent = await f.newKey();
    await f.t.run(async ctx => {
      const base = await ctx.db.get(recent.keyId);
      const { _id, _creationTime, ...fields } = base!;
      void _id; void _creationTime;
      await ctx.db.patch(recent.keyId, { lastUsedAt: Date.now() - 1000 });
      // Unused keys that expire sooner than the recent one: the old expiry-ordered scan took the first 500 of these and stopped.
      for (let i = 0; i < 501; i += 1) await ctx.db.insert("assistantKeys", { ...fields, tokenHash: `unused-${i}`, expiresAt: fields.expiresAt - 1_000_000 + i });
    });
    await f.t.mutation(assistantRefs.checkUnusualUse, {});
    const scheduled = await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").take(10));
    expect(scheduled).toHaveLength(1);
    expect(JSON.stringify(scheduled[0].args)).toContain(recent.keyId);
  });
});
