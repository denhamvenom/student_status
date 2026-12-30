import { canonicalSubteam } from "../../src/lib/subteams";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { AUDIENCE_GROUPS, resolveAudience, studentMatchesSubteams, type AudienceEventFields, type AudienceKind, type AudienceStudent } from "./eventAudienceRules";
import { eventForOccurrence } from "./timeclockReads";

/**
 * Subteam attendance: for each group (five subteams, CAD, Leadership), the held meetings that were for it and who attended.
 *
 * Who was in each group is recorded when a meeting opens (timeclockSubteamRosters), in the one place that opens meetings, instead
 * of a dated history that every roster, set-up, import and season change would have to keep. Meetings share a record until
 * somebody's groups change. Meetings opened before this existed have no record and never count: past membership is not guessed.
 */

/** Active students read for one record. Above this a meeting still opens, without a record, so it can't count for a subteam. */
const MAX_ROSTER = 1000;
/** Meetings for subteams in one season; more is refused rather than cut short. */
export const MAX_SUBTEAM_MEETINGS = 1000;

/** Stored names as current groups, in the app's order. */
export function currentGroups(names: readonly string[]): string[] {
  const wanted = new Set(names.map(canonicalSubteam));
  return AUDIENCE_GROUPS.filter(group => wanted.has(group));
}

/** The groups a person chose, in the app's order without repeats (empty: the whole team), or null when a name isn't a group. */
export function chosenGroups(names: readonly string[]): string[] | null {
  return names.every(name => (AUDIENCE_GROUPS as readonly string[]).includes(name)) ? currentGroups(names) : null;
}

/** The groups an event is for, or undefined when it is not for certain subteams. */
export function eventGroups(event: Doc<"events"> | null): string[] | undefined {
  if (!event) return undefined;
  const audience = resolveAudience(event);
  const groups = audience.kind === "subteams" ? currentGroups(audience.subteams) : [];
  return groups.length ? groups : undefined;
}

export const studentGroups = (student: AudienceStudent): string[] => AUDIENCE_GROUPS.filter(group => studentMatchesSubteams(student, [group]));

/** Whether a meeting was for certain subteams. Such a meeting never counts in the team's required rate. */
export const isSubteamMeeting = (session: Pick<Doc<"timeclockSessions">, "subteams">) => !!session.subteams?.length;

/** The record of who is in each group now, for a meeting opening now. The last record is used again when nothing changed. */
export async function subteamRosterNow(ctx: MutationCtx, seasonId: Id<"seasons">): Promise<Id<"timeclockSubteamRosters"> | undefined> {
  const students = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", seasonId).eq("active", true)).take(MAX_ROSTER + 1);
  if (students.length > MAX_ROSTER) return undefined;
  const members = students.map(student => ({ studentId: student._id, groups: studentGroups(student) })).filter(member => member.groups.length)
    .sort((a, b) => a.studentId < b.studentId ? -1 : 1);
  const last = await ctx.db.query("timeclockSubteamRosters").withIndex("by_seasonId", q => q.eq("seasonId", seasonId)).order("desc").first();
  const same = last?.members.length === members.length && members.every((member, i) => member.studentId === last.members[i].studentId && member.groups.join() === last.members[i].groups.join());
  return last && same ? last._id : await ctx.db.insert("timeclockSubteamRosters", { seasonId, members });
}

/** For a finished attendance projection of a subteam meeting: everyone who attended by the `qualifies` rule, from any group. */
export async function qualifiedStudents(ctx: MutationCtx, session: Doc<"timeclockSessions">, reportGeneration: number): Promise<Id<"students">[] | undefined> {
  if (!isSubteamMeeting(session)) return undefined;
  const summaries = await ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId", q => q.eq("sessionId", session._id)).take(MAX_ROSTER + 1);
  if (summaries.length > MAX_ROSTER) throw new Error("Subteam attendance exceeds the supported meeting size.");
  return summaries.filter(row => row.reportGeneration === reportGeneration && row.qualifies).map(row => row.studentId);
}

type HeldMeeting = { groups: string[]; groupsOf: Map<Id<"students">, string[]>; attended: Set<Id<"students">> };
export type SubteamCounts = { attended: number; held: number; percentage: number | null };

/**
 * The season's held meetings for subteams: closed, not needing review, attendance totals ready. A meeting whose totals are being
 * worked out is left out until they are ready, and `state` says so.
 */
export async function heldSubteamMeetings(ctx: QueryCtx, seasonId: Id<"seasons">) {
  // Only meetings with groups are in this range, so the whole team's meetings are neither read nor re-run these queries.
  const sessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_subteams", q => q.eq("seasonId", seasonId).gt("subteams", undefined)).take(MAX_SUBTEAM_MEETINGS + 1);
  if (sessions.length > MAX_SUBTEAM_MEETINGS) return null;
  let state: "ready" | "updating" | "failed" = "ready";
  const rosters = new Map<Id<"timeclockSubteamRosters">, HeldMeeting["groupsOf"]>();
  const meetings: HeldMeeting[] = [];
  for (const session of sessions) {
    if (session.state !== "closed" || session.needsReview || !session.subteamRosterId) continue;
    const report = await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", session._id)).unique();
    if (report?.state !== "ready" || report.sessionState !== "closed" || !report.qualifiedStudentIds) {
      if (report?.state === "failed") state = "failed";
      else if (state !== "failed") state = "updating";
      continue;
    }
    let groupsOf = rosters.get(session.subteamRosterId);
    if (!groupsOf) {
      const roster = await ctx.db.get(session.subteamRosterId);
      groupsOf = new Map(roster?.members.map(member => [member.studentId, currentGroups(member.groups)]));
      rosters.set(session.subteamRosterId, groupsOf);
    }
    meetings.push({ groups: currentGroups(session.subteams ?? []), groupsOf, attended: new Set(report.qualifiedStudentIds) });
  }
  return { state, meetings };
}

/** One student's count for one group: only the group's meetings held while the student was in it. */
export function countsFor(meetings: HeldMeeting[], studentId: Id<"students">, group: string): SubteamCounts {
  const mine = meetings.filter(meeting => meeting.groups.includes(group) && meeting.groupsOf.get(studentId)?.includes(group));
  const attended = mine.filter(meeting => meeting.attended.has(studentId)).length;
  return { attended, held: mine.length, percentage: mine.length ? Math.round(attended / mine.length * 100) : null };
}

export type MeetingFor = { forWhom: AudienceKind; subteams: string[] };

/** Who an opened meeting was for: its own groups, else what its event says when that is only some people. */
export function whoFor(session: Pick<Doc<"timeclockSessions">, "subteams" | "subteamRosterId">, event: AudienceEventFields | null): MeetingFor {
  if (isSubteamMeeting(session)) return { forWhom: "subteams", subteams: currentGroups(session.subteams!) };
  const audience = event && resolveAudience(event);
  if (audience?.kind !== "subteams") return { forWhom: audience?.kind ?? "everyone", subteams: [] };
  // Opened with a record, it took its event's groups then, so having none means it opened for, or was corrected to, the whole
  // team, whatever its event says now. Without a record nobody could say, and its event is all there is to go by.
  return session.subteamRosterId ? { forWhom: "everyone", subteams: [] } : { forWhom: "subteams", subteams: currentGroups(audience.subteams) };
}

/** whoFor for a caller that hasn't read the meeting's event. */
export async function meetingFor(ctx: QueryCtx, session: Doc<"timeclockSessions">, occurrence: Doc<"timeclockOccurrences"> | null): Promise<MeetingFor> {
  return whoFor(session, occurrence && await eventForOccurrence(ctx, occurrence));
}
