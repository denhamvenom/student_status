/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.ts");
const DAY = 24 * 60 * 60 * 1000;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  const start = Date.now();
  vi.setSystemTime(start - 60 * DAY); // the account is created before the oldest record
  const coach = await t.run(async ctx => {
    const authUserId = await ctx.db.insert("users", { email: "coach@example.org", name: "Coach" });
    return ctx.db.insert("appUsers", { authUserId, email: "coach@example.org", name: "Coach", travelLead: false, role: "coach", financialEdit: false, active: true });
  });
  vi.setSystemTime(start);
  return { t, coach };
}
// Insert oldest first: convex-test never lets a creation time go backwards. Records get their creation time from the clock, so move the clock back to make an old one.
async function batchAt(t: Awaited<ReturnType<typeof setup>>["t"], coach: Awaited<ReturnType<typeof setup>>["coach"], daysAgo: number, label: string) {
  vi.setSystemTime(Date.now() - daysAgo * DAY);
  const id = await t.run(ctx => ctx.db.insert("adultInviteBatches", { createdBy: coach, createdAt: Date.now(), idempotencyKey: label, requestHash: label, createdCount: 0, skippedCount: 1, rows: [{ email: `${label}@example.org`, outcome: "skipped", reason: "Already has an account" }] }));
  vi.setSystemTime(Date.now() + daysAgo * DAY);
  return id;
}

describe("30-day cleanup of adult invitation upload records", () => {
  it("deletes records older than 30 days, keeps newer ones and leaves invitations alone", async () => {
    const { t, coach } = await setup();
    const old = await batchAt(t, coach, 31, "old");
    const fresh = await batchAt(t, coach, 29, "fresh");
    const invitation = await t.run(ctx => ctx.db.insert("adultInvitations", { email: "old@example.org", role: "mentor", travelLead: false, financialEdit: false, healthExport: false, tokenHash: "h", status: "pending", createdBy: coach, createdAt: Date.now(), expiresAt: Date.now() + DAY }));
    await t.mutation(internal.adultBulkInvites.purgeOldBatches, {});
    expect(await t.run(ctx => ctx.db.get(old))).toBeNull();
    expect(await t.run(ctx => ctx.db.get(fresh))).not.toBeNull();
    expect(await t.run(ctx => ctx.db.get(invitation))).not.toBeNull();
  });

  it("works through more than one page by rescheduling itself", async () => {
    const { t, coach } = await setup();
    for (let i = 0; i < 101; i++) await batchAt(t, coach, 40, `old${i}`);
    const fresh = await batchAt(t, coach, 1, "fresh");
    await t.mutation(internal.adultBulkInvites.purgeOldBatches, {});
    expect((await t.run(ctx => ctx.db.query("adultInviteBatches").take(300))).length).toBe(2); // one old record left, plus the new one
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run(ctx => ctx.db.query("adultInviteBatches").take(300));
    expect(left.map(row => row._id)).toEqual([fresh]);
  });
});
