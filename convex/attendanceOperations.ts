import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { query } from "./_generated/server";
import { activeSeason, requireRole, viewer } from "./lib/access";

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

// Meetings of the active season, newest first, one page at a time. Titles are looked up only for the page returned.
export const sessions = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({ sessionId: v.id("timeclockSessions"), title: v.string(), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), needsReview: v.boolean() })),
  handler: async (ctx, args) => {
    requireRole(await viewer(ctx), "coach");
    const season = await activeSeason(ctx);
    const result = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id)).order("desc").paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(result.page.map(async s => ({ sessionId: s._id, title: (await ctx.db.get(s.occurrenceId))?.title ?? "Unavailable event", state: s.state, scheduledStart: s.scheduledStart, scheduledEnd: s.scheduledEnd, effectiveEnd: s.effectiveEnd, needsReview: s.needsReview }))),
    };
  },
});

// Deprecated: kept unchanged for clients cached from the previous release; nothing in src calls it. Remove in a later PR.
export const workspace = query({
  args: {},
  returns: v.object({
    students: v.array(v.object({ studentId: v.id("students"), name: v.string(), active: v.boolean() })),
    sessions: v.array(v.object({ sessionId: v.id("timeclockSessions"), title: v.string(), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), needsReview: v.boolean() })),
  }),
  handler: async ctx => {
    requireRole(await viewer(ctx), "coach");
    const season = await activeSeason(ctx);
    const students = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(501);
    const sessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", season._id)).take(501);
    if (students.length > 500 || sessions.length > 500) throw new ConvexError("Too many students or meetings this season to list here. Review attendance from each student's record instead.");
    return {
      students: students.map(s => ({ studentId: s._id, name: s.legalName, active: s.active })).sort((a,b) => a.name.localeCompare(b.name)),
      sessions: await Promise.all(sessions.sort((a,b) => b.scheduledStart-a.scheduledStart).map(async s => ({ sessionId: s._id, title: (await ctx.db.get(s.occurrenceId))?.title ?? "Unavailable event", state: s.state, scheduledStart: s.scheduledStart, scheduledEnd: s.scheduledEnd, effectiveEnd: s.effectiveEnd, needsReview: s.needsReview }))),
    };
  },
});
