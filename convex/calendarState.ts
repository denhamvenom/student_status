import { publicErrorMessage } from './lib/publicErrors';
import { savedPublicError, publicErrorResult } from './lib/publicErrors';
import { env, internalMutation, internalQuery, query } from "./_generated/server";
import { v } from "convex/values";
import { activeSeason, timeclockOperator } from "./lib/access";
import { timeclockTransitionLocked } from "./lib/timeclockTransition";

import { calendarSyncStale } from "./lib/calendarSchedule";

export const requireOperator = internalQuery({
  args: {}, returns: v.null(),
  handler: async ctx => {
    await timeclockOperator(ctx);
    return null;
  },
});

const stateResult = v.union(v.null(), v.object({ syncToken: v.optional(v.string()), generation: v.number(), unreadableEntries: v.optional(v.array(v.string())) }));

/** Entry ids kept while they can't be read. The count stops here; a full refresh starts the list again. */
export const MAX_UNREADABLE_ENTRIES = 50;

export const begin = internalMutation({
  args: { calendarIdHash: v.string(), now: v.number() }, returns: stateResult,
  handler: async (ctx, args) => {
    if (await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return null;
    const existing = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    if (existing && existing.calendarIdHash !== args.calendarIdHash) {
      await ctx.db.patch(existing._id, { lastError: savedPublicError(null, "Calendar source changed; review required before synchronization"), lastAttemptAt: args.now });
      return null;
    }
    if (existing && existing.lastAttemptAt && args.now - existing.lastAttemptAt < 50_000) return null;
    const generation = (existing?.generation ?? 0) + 1;
    if (existing) {
      await ctx.db.patch(existing._id, { generation, lastAttemptAt: args.now });
      return { syncToken: existing.syncToken, generation, unreadableEntries: existing.unreadableEntries };
    }
    await ctx.db.insert("timeclockCalendarSync", { key: "team", calendarIdHash: args.calendarIdHash, timezone: "America/Chicago", generation, lastAttemptAt: args.now });
    return { generation };
  },
});

export const finish = internalMutation({
  args: { generation: v.number(), now: v.number(), syncToken: v.optional(v.string()), error: v.optional(v.string()), unreadableEntries: v.optional(v.array(v.string())) }, returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    if (!row || row.generation !== args.generation) return null;
    if (await timeclockTransitionLocked(ctx, (await activeSeason(ctx))._id)) return null;
    const unreadable = (args.unreadableEntries ?? []).slice(0, MAX_UNREADABLE_ENTRIES);
    // Skipped entries are not an error: the rest is up to date. A failure keeps the ones already known.
    await ctx.db.patch(row._id, args.error
      ? { lastError: args.error }
      : { lastSuccessAt: args.now, lastError: undefined, unreadableEntries: unreadable.length ? unreadable : undefined, syncToken: args.syncToken });
    return null;
  },
});

export const status = query({
  args: { now: v.number() },
  returns: v.object({ configured: v.boolean(), lastSuccessAt: v.union(v.number(), v.null()), lastAttemptAt: v.union(v.number(), v.null()), stale: v.boolean(), error: v.union(v.string(), v.null()), skippedEntries: v.optional(v.number()) }),
  handler: async (ctx, args) => {
    await timeclockOperator(ctx);
    const row = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    const configured = !!(env.TIMECLOCK_CALENDAR_ID && env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL && env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY);
    const skipped = row?.unreadableEntries?.length;
    return publicErrorResult({ configured, lastSuccessAt: row?.lastSuccessAt ?? null, lastAttemptAt: row?.lastAttemptAt ?? null, stale: calendarSyncStale({ now: args.now, configured, lastSuccessAt: row?.lastSuccessAt, error: row?.lastError }), error:publicErrorMessage(row?.lastError) ?? null, ...(skipped ? { skippedEntries: skipped } : {}) });
  },
});
