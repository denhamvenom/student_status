import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { activeSeason, audit, ownStudent, requireRole, studentAccess, viewer, type AppUser } from "./lib/access";
import { eventFollowingGroups, followMeetingGroups } from "./lib/createEventCore";
import { invalidateAttendanceSession, outreachForSession, requiredForSession } from "./lib/attendanceReports";
import { AUDIENCE_GROUPS } from "./lib/eventAudienceRules";
import { chosenGroups, countsFor, currentGroups, heldSubteamMeetings, meetingFor, studentGroups } from "./lib/subteamAttendance";
import { tooShortForSubteams } from "./lib/timeclock";
import { requireTimeclockSeasonWritable } from "./lib/timeclockTransition";

/** Attendance at the meetings held for each subteam, CAD and Leadership. The rules are in lib/subteamAttendance.ts. */

const MAX_STUDENTS = 500;
/** "updating": some meetings are left out until their totals are ready. "failed": some are left out until a Coach fixes them. */
const stateValidator = v.union(v.literal("ready"), v.literal("updating"), v.literal("failed"));
/** `percentage` is null when no meeting has been held for the group while the student was in it. `current`: in the group today. */
const counts = { attended: v.number(), held: v.number(), percentage: v.union(v.number(), v.null()), current: v.boolean() };
const TOO_MANY_MEETINGS = "This season has too many subteam meetings to count here. Ask the app administrator for help.";

/** One student's line for each group they are in, or were in when a meeting was held for it. Same access as "My attendance". */
export const student = query({
  args: { studentId: v.optional(v.id("students")) },
  returns: v.object({ state: stateValidator, groups: v.array(v.object({ group: v.string(), ...counts })) }),
  handler: async (ctx, args) => {
    const user = await viewer(ctx);
    requireRole(user, "student", "parent", "coach");
    const studentId = args.studentId ?? (user.role === "student" ? (await ownStudent(ctx, user))._id : null);
    if (!studentId) throw new ConvexError("Choose a student to see their attendance.");
    const row = await studentAccess(ctx, user, studentId);
    const report = await heldSubteamMeetings(ctx, row.seasonId);
    if (!report) throw new ConvexError(TOO_MANY_MEETINGS);
    const now = studentGroups(row);
    const groups = AUDIENCE_GROUPS.map(group => ({ group: group as string, ...countsFor(report.meetings, row._id, group), current: now.includes(group) }));
    return { state: report.state, groups: groups.filter(line => line.current || line.held > 0) };
  },
});

/** Every group with its members: the active students in it today, and those who were in it when a meeting was held for it. */
export const overview = query({
  args: {},
  returns: v.object({ state: stateValidator, groups: v.array(v.object({ group: v.string(), held: v.number(), members: v.array(v.object({ studentId: v.id("students"), name: v.string(), ...counts })) })) }),
  handler: async ctx => {
    requireRole(await viewer(ctx), "coach");
    const season = await activeSeason(ctx);
    const students = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).take(MAX_STUDENTS + 1);
    if (students.length > MAX_STUDENTS) throw new ConvexError("Too many students to list here. Review attendance from each student's record instead.");
    const report = await heldSubteamMeetings(ctx, season._id);
    if (!report) throw new ConvexError(TOO_MANY_MEETINGS);
    const rows = students.map(row => ({ studentId: row._id, name: row.legalName, groups: studentGroups(row) })).sort((a, b) => a.name.localeCompare(b.name));
    return {
      state: report.state,
      groups: AUDIENCE_GROUPS.map(group => ({
        group, held: report.meetings.filter(meeting => meeting.groups.includes(group)).length,
        members: rows.map(row => ({ studentId: row.studentId, name: row.name, ...countsFor(report.meetings, row.studentId, group), current: row.groups.includes(group) })).filter(member => member.current || member.held > 0),
      })),
    };
  },
});

/** Whether a meeting would count as Required if it was for these groups (none: the whole team). Only its groups change. */
export async function requiredWith(ctx: QueryCtx, session: Doc<"timeclockSessions">, occurrence: Doc<"timeclockOccurrences"> | null, subteams: string[] | undefined, season?: Doc<"seasons">) {
  return await requiredForSession(ctx, { ...session, subteams }, outreachForSession(session, occurrence?.title ?? ""), season);
}

/** The season's opened meetings, newest first, each with who it was for. */
export const meetings = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({
    sessionId: v.id("timeclockSessions"), title: v.string(), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), needsReview: v.boolean(),
    forWhom: v.union(v.literal("everyone"), v.literal("subteams"), v.literal("students"), v.literal("mentorsOnly")), subteams: v.array(v.string()),
    /** False for a canceled meeting, and for one with no record of who was in each group when it opened. */
    canChooseSubteams: v.boolean(),
    /** Whether it counts as Required now, and whether it would if it was for the whole team. */
    required: v.boolean(), requiredIfWholeTeam: v.boolean(),
    /** Ran (or, still open, is planned to run) too short to count toward subteam attendance. */
    short: v.boolean(),
    /** The meeting has an event of this season in Venom Status, whether or not a correction moves who sees it. */
    hasEvent: v.optional(v.literal(true)),
    /** Changing who it was for also changes its event in Venom Status (eventFollowingGroups). Left out when it does not. */
    eventFollows: v.optional(v.literal(true)),
  })),
  handler: async (ctx, args) => {
    requireRole(await viewer(ctx), "coach");
    const season = await activeSeason(ctx);
    const result = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_scheduledStart", q => q.eq("seasonId", season._id)).order("desc").paginate(args.paginationOpts);
    return { ...result, page: await Promise.all(result.page.map(async session => {
      const occurrence = await ctx.db.get(session.occurrenceId);
      const required = (subteams: string[] | undefined) => requiredWith(ctx, session, occurrence, subteams, season);
      const event = occurrence?.eventId ? await ctx.db.get(occurrence.eventId) : null;
      return {
        sessionId: session._id, title: occurrence?.title ?? "Unavailable event", state: session.state, scheduledStart: session.scheduledStart, scheduledEnd: session.scheduledEnd, needsReview: session.needsReview,
        ...await meetingFor(ctx, session, occurrence), canChooseSubteams: session.state !== "cancelled" && session.subteamRosterId !== undefined,
        required: await required(session.subteams), requiredIfWholeTeam: await required([]), short: tooShortForSubteams(session),
        ...(event?.seasonId === season._id ? { hasEvent: true as const } : {}),
        ...(await eventFollowingGroups(ctx, occurrence) ? { eventFollows: true as const } : {}),
      };
    })) };
  },
});

const CHANGED_MEANWHILE = "changed after you opened this. Nothing was changed. Choose Cancel, then Change again to see how it is now.";

/**
 * Corrects who an opened meeting was for, as this actor (the signed-in viewer, or an assistant key's Coach); no subteams means the
 * whole team. Clock times, the Required mark and the record of who was in each group when it opened stay as they are.
 * The event of a meeting started on VenomTime follows, while nobody has changed it (followMeetingGroups). The expected
 * values are what the person was shown: if either is different now, nothing is changed, so nobody undoes another Coach's change.
 */
export async function setMeetingSubteamsFor(ctx: MutationCtx, actor: AppUser, args: { sessionId: Id<"timeclockSessions">; subteams: string[]; expectedSubteams?: string[]; expectedRequired?: boolean }): Promise<{ changed: boolean; subteams: string[] }> {
  requireRole(actor, "coach");
  const season = await activeSeason(ctx);
  await requireTimeclockSeasonWritable(ctx, season._id);
  const subteams = chosenGroups(args.subteams);
  if (!subteams) throw new ConvexError("One of those subteams isn't on the list, so nothing was changed. Reload the page and choose again.");
  const session = await ctx.db.get(args.sessionId);
  if (!session || session.seasonId !== season._id) throw new ConvexError("That meeting isn't in this season, so nothing was changed. Reload the page and choose again.");
  if (session.state === "cancelled") throw new ConvexError("That meeting was canceled, so it never counts. Nothing was changed.");
  const before = currentGroups(session.subteams ?? []);
  if (before.join() === subteams.join()) return { changed: false, subteams };
  const occurrence = await ctx.db.get(session.occurrenceId), required = await requiredWith(ctx, session, occurrence, session.subteams, season);
  if (args.expectedSubteams && currentGroups(args.expectedSubteams).join() !== (await meetingFor(ctx, session, occurrence)).subteams.join()) throw new ConvexError(`Who this meeting was for ${CHANGED_MEANWHILE}`);
  if (args.expectedRequired !== undefined && args.expectedRequired !== required) throw new ConvexError(`Whether this meeting is Required ${CHANGED_MEANWHILE}`);
  if (subteams.length && !session.subteamRosterId) throw new ConvexError("Venom Status has no record of who was in each subteam when that meeting was opened, so it can't count for a subteam. Nothing was changed. Choose another meeting.");
  await ctx.db.patch(session._id, { subteams: subteams.length ? subteams : undefined });
  // Works out again who attended, and whether the meeting is Required.
  await invalidateAttendanceSession(ctx, session._id);
  await audit(ctx, actor, "timeclockSession", session._id, "setMeetingSubteams", { subteams: before, required }, { subteams, required: await requiredWith(ctx, session, occurrence, subteams, season) });
  await followMeetingGroups(ctx, actor, occurrence, subteams);
  return { changed: true, subteams };
}

export const setMeetingSubteams = mutation({
  args: { sessionId: v.id("timeclockSessions"), subteams: v.array(v.string()), expectedSubteams: v.optional(v.array(v.string())), expectedRequired: v.optional(v.boolean()) },
  returns: v.object({ changed: v.boolean(), subteams: v.array(v.string()) }),
  handler: async (ctx, args) => await setMeetingSubteamsFor(ctx, await viewer(ctx), args),
});
