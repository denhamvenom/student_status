/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { chicagoDate } from "./lib/calendarDates";
import { addDays, weekdayOf } from "./lib/seriesRecurrence";

// A series meeting that gets a Google exception with a later end (linkInstances) is archived at its new end by atEnd.
const modules = import.meta.glob("./**/*.ts");
afterEach(() => vi.useRealTimers());

const template = { type: "Team" as const, destination: "Lab", travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, allowWithdrawal: true, permissionRequired: false, firstRequired: false };

async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "ss-coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, name: "ss-coach", email: "ss-coach@example.invalid", role: "coach", travelLead: false, financialEdit: false, active: true });
    const parentAuth = await ctx.db.insert("users", { email: "ss-parent@example.invalid" });
    const parent = await ctx.db.insert("appUsers", { authUserId: parentAuth, name: "ss-parent", email: "ss-parent@example.invalid", role: "parent", travelLead: false, financialEdit: false, active: true });
    const season = await ctx.db.insert("seasons", { name: "Synthetic 2026–27", year: 2027, startsAt: Date.parse("2026-08-01T05:00:00Z"), status: "active", permissionVersion: "DRAFT", createdBy: coach });
    await ctx.db.insert("attendanceReportBackfills", { seasonId: season, state: "complete", cursor: null, processed: 0, updatedAt: 1 });
    return { auth, coach, parent, season };
  });
  const coach = t.withIdentity({ subject: `${ids.auth}|session` });
  const today = chicagoDate(Date.now());
  const startDate = addDays(today, 1);
  const rule = { startDate, weekdays: [weekdayOf(startDate)], intervalWeeks: 1, localStartTime: "18:00", durationMinutes: 120 };
  return { t, coach, rule, startDate };
}

describe("series Google exception moves a meeting end", () => {
  it("stays visible until the new end, then atEnd archives it with no sweep", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const f = await fixture();
    const { seriesId } = await f.coach.mutation(api.eventSeries.create, { name: "Series exception", ...template, audienceKind: "everyone", rule: f.rule, addToCalendar: false });
    await f.t.run(ctx => ctx.db.patch(seriesId, { calendarMasterId: "exmaster" }));
    const row = (await f.t.run(ctx => ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId)).first()))!;
    const newEnd = row.endsAt + 3_600_000;
    const instance = { id: "exmaster_1", key: row.seriesOccurrenceKey!, startsAt: row.startsAt, endsAt: newEnd, title: row.name, location: row.destination, etag: "e1", updatedAt: 1, cancelled: false };
    await f.t.mutation(internal.eventSeriesCalendar.linkInstances, { seriesId, instances: [instance], fromKey: f.startDate, toKey: addDays(f.startDate, 14), refreshEtags: false });
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ endsAt: newEnd, seriesDetached: true, archived: false });
    // Past the old end but before the new one: the stale callback does nothing.
    vi.setSystemTime(row.endsAt + 1000);
    await f.t.mutation(internal.eventArchive.atEnd, { eventId: row._id, endsAt: row.endsAt });
    expect((await f.t.run(ctx => ctx.db.get(row._id)))!.archived).toBe(false);
    vi.setSystemTime(newEnd + 1000);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await f.t.run(ctx => ctx.db.get(row._id)))!.archived).toBe(true);
  });
});
