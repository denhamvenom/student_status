/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import webpush from "web-push";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { createTest } from "../testUtils";
import schema from "./schema";
import { notifyUsers } from "./lib/notify";
import { nextQuietHoursEnd } from "./lib/quietHours";

// Every internal mutation run, with the documents it read, so a test can add up the cost of a whole fan-out.
const runs = vi.hoisted(() => [] as number[]);
vi.mock("./_generated/server", async importOriginal => {
  const actual = await importOriginal<typeof import("./_generated/server")>();
  type Definition = { handler: (ctx: MutationCtx, args: unknown) => Promise<unknown> };
  return {
    ...actual,
    internalMutation: (definition: Definition) => actual.internalMutation({
      ...definition,
      handler: async (ctx: MutationCtx, args: unknown) => {
        const result = await definition.handler(ctx, args);
        runs.push((await ctx.meta.getTransactionMetrics()).documentsRead.used);
        return result;
      },
    } as never),
  };
});
vi.mock("web-push", () => ({ default: { sendNotification: vi.fn() } }));
const network = vi.mocked(webpush.sendNotification);

const modules = import.meta.glob("./**/*.ts");
// Wednesday October 14, 2026 in the season that starts September 1: 10:00 AM (school hours, quiet) and 5:00 PM Central.
const QUIET_NOW = Date.parse("2026-10-14T15:00:00Z");
const OPEN_NOW = Date.parse("2026-10-14T22:00:00Z");
const base = { title: "Synthetic", body: "Synthetic body", url: "/events", category: "events" as const };
const endpointOf = (index: number) => `https://fcm.googleapis.com/fcm/send/${index}`;

async function fixture(people: number, devices = 0) {
  const t = createTest(schema, modules);
  const users = await t.run(async ctx => {
    const ids: Id<"appUsers">[] = [];
    for (let index = 0; index < people; index++) {
      const authUserId = await ctx.db.insert("users", { email: `p${index}@example.invalid` });
      ids.push(await ctx.db.insert("appUsers", { authUserId, email: `p${index}@example.invalid`, name: `Person ${index}`, role: "mentor", travelLead: false, financialEdit: false, active: true }));
      if (index < devices) await ctx.db.insert("pushSubscriptions", { userId: ids[index], endpoint: endpointOf(index), p256dh: "key", auth: "auth", deviceLabel: "Phone", createdAt: 1 });
    }
    return ids;
  });
  return {
    t, users,
    notify: (extra: Partial<Parameters<typeof notifyUsers>[1]> = {}) => t.run(ctx => notifyUsers(ctx, { ...base, userIds: users, ...extra })),
    finish: () => t.finishAllScheduledFunctions(vi.runAllTimers),
    rows: () => t.run(ctx => ctx.db.query("notifications").collect()),
    jobs: () => t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).map(job => job.name.replace(/\.js|:default/g, ""))),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const statusOf = async (f: Fixture, index: number) => (await f.rows()).filter(row => row.userId === f.users[index]).map(row => row.pushStatus);
const tally = (values: string[]) => values.reduce<Record<string, number>>((all, value) => ({ ...all, [value]: (all[value] ?? 0) + 1 }), {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(OPEN_NOW);
  vi.stubEnv("VAPID_PUBLIC_KEY", "k"); vi.stubEnv("VAPID_PRIVATE_KEY", "k"); vi.stubEnv("VAPID_SUBJECT", "mailto:a@example.invalid");
  network.mockReset().mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  runs.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("notification fan-out", () => {
  it("a 200-person announcement without devices is one transaction: 200 inbox rows and nothing scheduled", async () => {
    const f = await fixture(200);
    const announcementId = await f.t.run(async ctx => {
      const authUserId = await ctx.db.insert("users", { email: "coach@example.invalid" });
      const authorId = await ctx.db.insert("appUsers", { authUserId, email: "coach@example.invalid", name: "Coach", role: "coach", travelLead: false, financialEdit: false, active: true });
      const seasonId = await ctx.db.insert("seasons", { name: "Synthetic season", year: 2027, status: "active", startsAt: Date.parse("2026-09-01T05:00:00Z"), permissionVersion: "DRAFT", createdBy: authorId });
      return await ctx.db.insert("teamAnnouncements", { seasonId, audience: "staff", body: "Synthetic", authorId, authorRole: "coach", pinned: false, createdAt: OPEN_NOW, updatedAt: OPEN_NOW });
    });
    await f.t.mutation(internal.announcements.notifyAudience, { announcementId, urgent: false });
    await f.finish();
    expect(runs).toHaveLength(1);
    expect(await f.jobs()).toEqual([]);
    expect(tally((await f.rows()).map(row => row.pushStatus))).toEqual({ skipped: 200 });
  });

  it("200 people, 60 with a device: six scheduled functions, and every device gets one push", async () => {
    const f = await fixture(200, 60);
    await f.notify();
    await f.finish();
    expect(tally(await f.jobs())).toEqual({ "push:deliverBatch": 2, "pushNode:sendBatch": 2, "push:failIfStuckBatch": 2 });
    expect(new Set(network.mock.calls.map(([device]) => device.endpoint)).size).toBe(60);
    expect(network).toHaveBeenCalledTimes(60);
    expect(tally((await f.rows()).map(row => row.pushStatus))).toEqual({ sent: 60, skipped: 140 });
  });

  it("one delivery job stays far below the transaction limits when all 50 people have a full unread inbox", async () => {
    const f = await fixture(50, 50);
    await f.t.run(async ctx => {
      for (const userId of f.users) for (let index = 0; index < 100; index++) await ctx.db.insert("notifications", { ...base, userId, urgent: false, createdAt: index, pushStatus: "skipped" });
    });
    await f.notify();
    await f.finish();
    expect(Math.max(...runs)).toBeLessThan(16_384 / 2);
    expect(network).toHaveBeenCalledTimes(50);
    expect(JSON.parse(String(network.mock.calls[0][1])).badgeCount).toBe(99);
  });

  it("450 people each get exactly one inbox row, in chunks, and a repeated batch adds none", async () => {
    const f = await fixture(450);
    expect(await f.notify({ dedupeKey: "k" })).toHaveLength(200);
    await f.finish();
    expect(tally(await f.jobs())).toEqual({ "notifications:notifyBatch": 2 });
    await f.t.mutation(internal.notifications.notifyBatch, { ...base, userIds: f.users.slice(200), dedupeKey: "k" });
    await f.finish();
    const rows = await f.rows();
    expect(rows).toHaveLength(450);
    expect(new Set(rows.map(row => row.userId)).size).toBe(450);
  });

  it("in one batch, each person's outcome is their own", async () => {
    const f = await fixture(7, 7);
    const [, , deactivated, turnedOff, badData] = f.users;
    network.mockImplementation(async device => {
      if (device.endpoint === endpointOf(0)) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      if (device.endpoint === endpointOf(1)) throw new Error("Socket timeout");
      return { statusCode: 201, body: "", headers: {} };
    });
    await f.notify();
    await f.t.run(async ctx => {
      await ctx.db.patch(deactivated, { active: false });
      await ctx.db.insert("notificationPreferences", { userId: turnedOff, disabledCategories: ["events"], updatedAt: 1 });
      // Two preference rows can not happen in the app; the read throws, which must stay this person's problem.
      for (let copy = 0; copy < 2; copy++) await ctx.db.insert("notificationPreferences", { userId: badData, disabledCategories: [], updatedAt: 1 });
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await f.finish();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore(); warn.mockRestore();
    const statuses = [];
    for (const index of f.users.keys()) statuses.push(...await statusOf(f, index));
    expect(statuses).toEqual(["failed", "failed", "skipped", "skipped", "failed", "sent", "sent"]);
    const devices = await f.t.run(ctx => ctx.db.query("pushSubscriptions").collect());
    expect(devices.map(device => device.endpoint)).toEqual([1, 2, 3, 4, 5, 6].map(endpointOf)); // only the 410 device is removed
    expect(network).toHaveBeenCalledTimes(4);
  });

  it("a person with one dead and one working device is sent; a disallowed endpoint is removed and never called", async () => {
    const f = await fixture(1, 2);
    await f.t.run(async ctx => {
      for (const endpoint of [endpointOf(8), "https://169.254.169.254/x"]) await ctx.db.insert("pushSubscriptions", { userId: f.users[0], endpoint, p256dh: "key", auth: "auth", deviceLabel: "Phone", createdAt: 1 });
    });
    network.mockImplementation(async device => {
      if (device.endpoint === endpointOf(0)) throw Object.assign(new Error("Gone"), { statusCode: 404 });
      return { statusCode: 201, body: "", headers: {} };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await f.notify();
    await f.finish();
    warn.mockRestore();
    expect(await statusOf(f, 0)).toEqual(["sent"]);
    expect(network.mock.calls.map(([device]) => device.endpoint)).toEqual([endpointOf(0), endpointOf(8)]);
    expect((await f.t.run(ctx => ctx.db.query("pushSubscriptions").collect())).map(device => device.endpoint)).toEqual([endpointOf(8)]);
  });

  it("a send that never settles, or fails only after its limit, does not hold up the others", async () => {
    const f = await fixture(4, 4);
    network.mockImplementation(device => {
      if (device.endpoint === endpointOf(0)) return new Promise(() => {});
      // Too late to count: neither a dead device nor an unhandled rejection (Vitest fails the run on one).
      if (device.endpoint === endpointOf(1)) return new Promise((_, reject) => { setTimeout(() => reject(Object.assign(new Error("Gone"), { statusCode: 410 })), 20_000); });
      return Promise.resolve({ statusCode: 201, body: "", headers: {} });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await f.notify();
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(4), { timeout: 4_000 });
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["pending", "pending", "pending", "pending"]);
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(async () => expect((await f.rows()).map(row => row.pushStatus)).toEqual(["failed", "failed", "sent", "sent"]), { timeout: 4_000 });
    // Reported by the send itself, long before the 15-minute stuck check.
    expect(Date.now() - OPEN_NOW).toBeLessThan(60_000);
    await f.finish();
    warn.mockRestore();
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["failed", "failed", "sent", "sent"]);
    expect(await f.t.run(ctx => ctx.db.query("pushSubscriptions").collect())).toHaveLength(4);
  });

  it("rows whose send never reports end as failed after 15 minutes", async () => {
    const f = await fixture(2, 2);
    const ids = await f.notify();
    // Run the batch without its action: the send is scheduled but nothing reports back.
    await f.t.mutation(internal.push.deliverBatch, { notificationIds: ids });
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["pending", "pending"]);
    const stuck = await f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.includes("failIfStuckBatch")));
    expect(stuck.map(job => [job.scheduledTime - OPEN_NOW, job.args[0]])).toEqual([[15 * 60 * 1000, { notificationIds: ids }]]);
    await f.t.run(ctx => ctx.db.patch(ids[0], { pushStatus: "sent" }));
    await f.t.mutation(internal.push.failIfStuckBatch, { notificationIds: ids });
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["sent", "failed"]);
  });

  it("quiet hours: decided when they end, so a device added meanwhile is used and no device means skipped", async () => {
    vi.setSystemTime(QUIET_NOW);
    const f = await fixture(2);
    await f.notify();
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["deferred", "deferred"]);
    const [job] = await f.t.run(ctx => ctx.db.system.query("_scheduled_functions").collect());
    expect(job.scheduledTime).toBe(nextQuietHoursEnd(QUIET_NOW));
    await f.t.run(ctx => ctx.db.insert("pushSubscriptions", { userId: f.users[0], endpoint: endpointOf(0), p256dh: "key", auth: "auth", deviceLabel: "Phone", createdAt: 1 }));
    await f.finish();
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["sent", "skipped"]);
    expect(network).toHaveBeenCalledOnce();
  });

  it("jobs scheduled before the batch release still run with their old arguments", async () => {
    const f = await fixture(3, 3);
    const [delivered, sent, stuck] = await f.t.run(async ctx => {
      const ids: Id<"notifications">[] = [];
      for (const userId of f.users) ids.push(await ctx.db.insert("notifications", { ...base, userId, urgent: false, createdAt: OPEN_NOW, pushStatus: "deferred", deliverAfter: OPEN_NOW }));
      return ids;
    });
    await f.t.run(async ctx => {
      await ctx.scheduler.runAfter(0, internal.push.deliver, { notificationId: delivered });
      await ctx.scheduler.runAfter(0, internal.pushNode.send, { notificationId: sent, urgent: false, subscriptions: [{ endpoint: endpointOf(1), p256dh: "key", auth: "auth" }], payload: { ...base, tag: "events", badgeCount: 1, notificationId: sent } });
      await ctx.scheduler.runAfter(0, internal.push.failIfStuck, { notificationId: stuck });
    });
    await f.finish();
    expect((await f.rows()).map(row => row.pushStatus)).toEqual(["sent", "sent", "failed"]);
    // A send that was already running reports with the old functions.
    await f.t.mutation(internal.push.markPushed, { notificationId: stuck, succeededEndpoints: [endpointOf(2)] });
    await f.t.mutation(internal.push.removeSubscriptionByEndpoint, { endpoint: endpointOf(2) });
    expect((await f.rows())[2].pushStatus).toBe("sent");
    expect(await f.t.run(ctx => ctx.db.query("pushSubscriptions").collect())).toHaveLength(2);
  });

  it("the test notification reaches a person with a device", async () => {
    const f = await fixture(1, 1);
    const authUserId = await f.t.run(async ctx => (await ctx.db.get(f.users[0]))!.authUserId);
    const { default: rateLimiter } = await import("@convex-dev/rate-limiter/test");
    rateLimiter.register(f.t);
    await f.t.withIdentity({ subject: `${authUserId}|session` }).mutation(api.notifications.sendTestToMe, {});
    await f.finish();
    expect(await statusOf(f, 0)).toEqual(["sent"]);
  });
});
