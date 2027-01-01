import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator, type PaginationOptions } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { activeSeason, audit, requireRole, viewer, type AppUser } from "./lib/access";
import { quoted } from "./lib/assistantOpKit";
import { invalidateAttendanceSession, outreachForSession, requiredForSession } from "./lib/attendanceReports";
import { heldRefusal, refusalSentence, takeSessionsFromUnfinishedJobs, type Shown } from "./lib/requiredChoice";
import { eventForOccurrence } from "./lib/timeclockReads";
import { requireTimeclockSeasonWritable } from "./lib/timeclockTransition";

// Coach workspace: selectors and marking meetings Required; clock commands remain in the separate app.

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

/**
 * One meeting as the list shows it, with its event's title and whether it counts as Required or Outreach. `oneWay`: it counts as
 * Required, and once marked Not required it couldn't be marked Required again. `neverRequired`: it can't be marked Required.
 */
export async function sessionRow(ctx: QueryCtx, s: Doc<"timeclockSessions">, season?: Doc<"seasons">) {
  const occurrence = await ctx.db.get(s.occurrenceId), title = occurrence?.title;
  const outreach = outreachForSession(s, title ?? "");
  const required = await requiredForSession(ctx, s, outreach, season);
  const neverRequired = !!occurrence && heldRefusal(await eventForOccurrence(ctx, occurrence), s, outreach) !== null;
  return { sessionId: s._id, title: title ?? "Unavailable event", state: s.state, scheduledStart: s.scheduledStart, scheduledEnd: s.scheduledEnd, effectiveEnd: s.effectiveEnd, needsReview: s.needsReview, required, outreach, oneWay: required && neverRequired, neverRequired };
}

// Meetings of the active season, newest first, one page at a time. Titles are looked up only for the page returned.
export async function sessionsFor(ctx: QueryCtx, actor: AppUser, paginationOpts: PaginationOptions) {
  requireRole(actor, "coach");
  const season = await activeSeason(ctx);
  const result = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id)).order("desc").paginate(paginationOpts);
  return { ...result, page: await Promise.all(result.page.map(s => sessionRow(ctx, s, season))) };
}

export const sessions = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({ sessionId: v.id("timeclockSessions"), title: v.string(), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), needsReview: v.boolean(), required: v.boolean(), outreach: v.boolean(), oneWay: v.boolean(), neverRequired: v.boolean() })),
  handler: async (ctx, args) => await sessionsFor(ctx, await viewer(ctx), args.paginationOpts),
});

// Each meeting changed makes up to 8 calls into the totals component. Seven meetings (56) stay under the 60 a recount step
// makes (STUDENTS_PER_STEP in attendanceReportMaintenance.ts) and well within Convex's 4,096 queries per transaction.
export const MAX_REQUIRED_CHANGES = 7;

/**
 * Mark meetings Required or not Required as this actor (the signed-in viewer, or an assistant key's Coach). Every meeting is
 * checked before any is written. Only the override changes: clock times and the meeting's revision stay as they are.
 * `shownAs`: what a refusal may say of a meeting, for a key that may not see its event.
 */
export async function setRequiredFor(ctx: MutationCtx, actor: AppUser, args: RequiredChange, shownAs?: ShownAs): Promise<{ changedSessionIds: Id<"timeclockSessions">[] }> {
  const result = await changeRequired(ctx, actor, args, shownAs);
  await takeSessionsFromUnfinishedJobs(ctx, (await activeSeason(ctx))._id, args.sessionIds);
  return result;
}

type RequiredChange = { sessionIds: Id<"timeclockSessions">[]; required: boolean };
type ShownAs = (title: string, sessionId: Id<"timeclockSessions">) => Promise<Shown>;

/** setRequiredFor without ending an unfinished job's claim on these meetings: for the job itself (requiredMeetings.ts). */
export async function changeRequired(ctx: MutationCtx, actor: AppUser, args: RequiredChange, shownAs: ShownAs = async title => ({ name: title, hidden: false })): Promise<{ changedSessionIds: Id<"timeclockSessions">[] }> {
  requireRole(actor, "coach");
  const sessionIds = [...new Set(args.sessionIds)];
  if (sessionIds.length === 0) throw new ConvexError("No meeting was chosen. Choose at least one meeting, then try again.");
  if (sessionIds.length > MAX_REQUIRED_CHANGES) throw new ConvexError(`Too many meetings were chosen at once. Choose up to ${MAX_REQUIRED_CHANGES}, then do the rest after.`);
  const season = await activeSeason(ctx);
  await requireTimeclockSeasonWritable(ctx, season._id);
  const changes: Id<"timeclockSessions">[] = [];
  for (const sessionId of sessionIds) {
    const session = await ctx.db.get(sessionId);
    if (!session || session.seasonId !== season._id) throw new ConvexError("One of those meetings isn't in this season, so nothing was changed. Reload the page and choose again.");
    const occurrence = await ctx.db.get(session.occurrenceId), title = occurrence?.title;
    if (!occurrence || title === undefined) throw new ConvexError('The meeting shown as "Unavailable event" has lost its event details, so nothing was changed. Leave it out and try again.');
    if (session.state === "cancelled") throw new ConvexError(`${quoted((await shownAs(title, sessionId)).name)} was canceled, so it never counts. Nothing was changed. Leave it out and try again.`);
    const outreach = outreachForSession(session, title);
    if (args.required && outreach) throw new ConvexError(`${quoted((await shownAs(title, sessionId)).name)} is an Outreach meeting, and Outreach is never Required. Nothing was changed. Leave it out and try again. If it isn't really Outreach, unmark Outreach on its event first.`);
    if (await requiredForSession(ctx, session, outreach, season) === args.required) continue;
    const refusal = args.required ? heldRefusal(await eventForOccurrence(ctx, occurrence), session, outreach) : null;
    if (refusal) throw new ConvexError(`${refusalSentence(await shownAs(title, sessionId), refusal)} Nothing was changed. Leave it out and try again.`);
    changes.push(sessionId);
  }
  for (const sessionId of changes) {
    await ctx.db.patch(sessionId, { requiredOverride: args.required });
    await invalidateAttendanceSession(ctx, sessionId);
    await audit(ctx, actor, "timeclockSession", sessionId, "setRequired", { required: !args.required }, { required: args.required });
  }
  return { changedSessionIds: changes };
}

export const setRequired = mutation({
  args: { sessionIds: v.array(v.id("timeclockSessions")), required: v.boolean() },
  returns: v.object({ changedSessionIds: v.array(v.id("timeclockSessions")) }),
  handler: async (ctx, args) => await setRequiredFor(ctx, await viewer(ctx), args),
});
