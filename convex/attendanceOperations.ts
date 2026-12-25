import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator, type PaginationOptions } from "convex/server";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { activeSeason, requireRole, viewer, type AppUser } from "./lib/access";

// Coach workspace selectors only; clock commands remain in the separate app.

// The student list is team-sized, so it is read whole and fails closed above 500.
// It is a separate query so a long meeting list can never block it (and vice versa).
export const students = query({
  args: {},
  returns: v.array(v.object({ studentId: v.id("students"), name: v.string(), active: v.boolean() })),
  handler: async ctx => {
    requireRole(await viewer(ctx), "coach");
    const season = await activeSeason(ctx);
    const rows = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(501);
    if (rows.length > 500) throw new ConvexError("Too many students to list here. Review attendance from each student's record instead.");
    return rows.map(s => ({ studentId: s._id, name: s.legalName, active: s.active })).sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** One meeting as the list shows it, with its event's title. */
export async function sessionRow(ctx: QueryCtx, s: Doc<"timeclockSessions">) {
  return { sessionId: s._id, title: (await ctx.db.get(s.occurrenceId))?.title ?? "Unavailable event", state: s.state, scheduledStart: s.scheduledStart, scheduledEnd: s.scheduledEnd, effectiveEnd: s.effectiveEnd, needsReview: s.needsReview };
}

// Meetings of the active season, newest first, one page at a time. Titles are looked up only for the page returned.
export async function sessionsFor(ctx: QueryCtx, actor: AppUser, paginationOpts: PaginationOptions) {
  requireRole(actor, "coach");
  const season = await activeSeason(ctx);
  const result = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id)).order("desc").paginate(paginationOpts);
  return { ...result, page: await Promise.all(result.page.map(s => sessionRow(ctx, s))) };
}

export const sessions = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({ sessionId: v.id("timeclockSessions"), title: v.string(), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), needsReview: v.boolean() })),
  handler: async (ctx, args) => await sessionsFor(ctx, await viewer(ctx), args.paginationOpts),
});
