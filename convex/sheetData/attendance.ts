import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery, type QueryCtx } from "../_generated/server";
import { studentTotalsReady, studentTotalsRow } from "../lib/attendanceTotals";
import { attendanceNamespace, reportAggregate, studentAttendanceNamespace, studentBuildMinutesNamespace } from "../lib/reportAggregates";
import { kickoffBoundaryForCompetitionYear } from "../lib/seasonCalendar";
import { weekStartKey } from "../lib/sheetAttendance";
import type { SheetLoader } from "../lib/sheetKinds";
import { teamReportAttendanceGate } from "../lib/teamReportAttendance";
import type { Data } from "../sheetKinds/attendance";

/** What the Reports card should say when the file keeps its last numbers. */
export const ATTENDANCE_NOT_READY = "Attendance is updating, so its spreadsheet kept the last numbers. Try again in a few minutes.";

/** Students per page from the per-student totals: each reads its own totals row and a few counters, however many sessions it attended. */
const TOTALS_STUDENTS_PER_PAGE = 25;
/** A few students per page while the totals are not filled yet: each reads up to 1,000 summaries plus their session states. */
const STUDENTS_PER_PAGE = 4;
const SUMMARIES_PER_STUDENT = 1000;
const heldValidator = v.object({ required: v.number(), other: v.number(), outreach: v.number() });
const pageArgs = { seasonId: v.id("seasons"), cursor: v.union(v.string(), v.null()) };
const pageResult = v.object({
  rows: v.array(v.object({ name: v.string(), subteam: v.string(), required: v.number(), other: v.number(), outreach: v.number(), buildMinutes: v.number(), totalMs: v.number(), weeks: v.array(v.object({ week: v.string(), ms: v.number() })) })),
  isDone: v.boolean(), cursor: v.union(v.string(), v.null()),
});

/**
 * Whether the season's attendance reports are ready (same gate as the app), the meetings held in each group, whether the per-student totals are
 * filled, and a stamp of the newest report change. Whatever changes a closed meeting's numbers sets its report state's updatedAt; clock taps at an
 * open meeting write no report state.
 */
export const gate = internalQuery({
  args: { seasonId: v.id("seasons") },
  returns: v.object({ ready: v.boolean(), held: heldValidator, totals: v.boolean(), stamp: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const season = await ctx.db.get(args.seasonId);
    if (!season) throw new ConvexError("This season no longer exists.");
    const state = (await teamReportAttendanceGate(ctx, season._id, season.year)).state;
    const held = async (category: "Required" | "Other" | "Outreach") => await reportAggregate.count(ctx, { namespace: attendanceNamespace(season._id, "held", category) });
    const latest = await ctx.db.query("timeclockSessionReportStates").withIndex("by_seasonId_and_updatedAt", q => q.eq("seasonId", season._id)).order("desc").first();
    const stamp = latest ? `${latest._id}:${latest.reportGeneration}:${latest.updatedAt}` : null;
    // Same rule as the app's breakdown: only updating or failed reports withhold counts.
    return { ready: state !== "updating" && state !== "failed", held: { required: await held("Required"), other: await held("Other"), outreach: await held("Outreach") }, totals: await studentTotalsReady(ctx), stamp };
  },
});

/** One page of active students: the app's counters for each, plus the clocked time that `hours` returns. Both pages below use it, so only the source of the hours differs. */
async function activeStudents(ctx: QueryCtx, seasonId: Id<"seasons">, cursor: string | null, numItems: number, hours: (student: Doc<"students">) => Promise<Pick<Data["students"][number], "totalMs" | "weeks">>) {
  const season = await ctx.db.get(seasonId);
  if (!season) throw new ConvexError("This season no longer exists.");
  // Build hours are the app's: whole minutes at Build-day sessions from kickoff on (zero while kickoff is not verified).
  const kickoff = kickoffBoundaryForCompetitionYear(season.year);
  const page = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", seasonId).eq("active", true)).paginate({ numItems, cursor });
  const rows = await Promise.all(page.page.map(async student => {
    const attended = async (category: "Required" | "Other" | "Outreach") => await reportAggregate.count(ctx, { namespace: studentAttendanceNamespace(seasonId, student._id, category) });
    const { totalMs, weeks } = await hours(student);
    const buildMinutes = kickoff.state === "verified" ? await reportAggregate.sum(ctx, { namespace: studentBuildMinutesNamespace(seasonId, student._id), bounds: { lower: { key: kickoff.kickoffAt, inclusive: true } } }) : 0;
    return { name: student.legalName || student.preferredName, subteam: student.subteam, required: await attended("Required"), other: await attended("Other"), outreach: await attended("Outreach"), buildMinutes, totalMs, weeks: [...weeks] };
  }));
  return { rows, isDone: page.isDone, cursor: page.isDone ? null : page.continueCursor };
}

/** Clocked time from the per-student totals: reads grow with the students, not with their sessions. */
export const studentTotalsPage = internalQuery({
  args: pageArgs, returns: pageResult,
  handler: async (ctx, args) => await activeStudents(ctx, args.seasonId, args.cursor, TOTALS_STUDENTS_PER_PAGE, async student => {
    const totals = await studentTotalsRow(ctx, args.seasonId, student._id);
    return { totalMs: totals?.totalMs ?? 0, weeks: totals?.weeks ?? [] };
  }),
});

/** Clocked time summed from each student's summaries: used only until the per-student totals are filled. */
export const studentPage = internalQuery({
  args: pageArgs, returns: pageResult,
  handler: async (ctx, args) => await activeStudents(ctx, args.seasonId, args.cursor, STUDENTS_PER_PAGE, async student => {
    const summaries = await ctx.db.query("timeclockAttendanceSummaries").withIndex("by_studentId_and_scheduledStart", q => q.eq("studentId", student._id)).take(SUMMARIES_PER_STUDENT + 1);
    if (summaries.length > SUMMARIES_PER_STUDENT) throw new Error("Too many attendance records for one student");
    const weeks = new Map<string, number>();
    let totalMs = 0;
    for (const row of summaries) {
      if (row.seasonId !== args.seasonId || row.sessionState !== "closed" || row.needsReview || !(row.totalMs > 0)) continue;
      // Only current summaries of held sessions count, as in the app's meeting list.
      const report = await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId", q => q.eq("sessionId", row.sessionId)).unique();
      if (!report || report.state !== "ready" || report.sessionState !== "closed" || report.needsReview || report.reportGeneration !== row.reportGeneration) continue;
      totalMs += row.totalMs;
      const week = weekStartKey(row.scheduledStart);
      weeks.set(week, (weeks.get(week) ?? 0) + row.totalMs);
    }
    return { totalMs, weeks: [...weeks].map(([week, ms]) => ({ week, ms })) };
  }),
});

type GateResult = { ready: boolean; held: Data["held"]; totals: boolean; stamp: string | null };
type StudentPage = { rows: Data["students"][number][]; isDone: boolean; cursor: string | null };

/** Active students' attendance. Throws (so the file keeps its last numbers) while the season's attendance reports are updating or failed, or when one changed during the load. */
export const load: SheetLoader<Data> = async (ctx, args) => {
  const before: GateResult = await ctx.runQuery(internal.sheetData.attendance.gate, { seasonId: args.seasonId });
  if (!before.ready) throw new ConvexError(ATTENDANCE_NOT_READY);
  const students: Data["students"][number][] = [];
  let cursor: string | null = null;
  const pageQuery = before.totals ? internal.sheetData.attendance.studentTotalsPage : internal.sheetData.attendance.studentPage;
  for (let page = 0; ; page++) {
    if (page >= 200) throw new Error("Too many students to read");
    const result: StudentPage = await ctx.runQuery(pageQuery, { seasonId: args.seasonId, cursor });
    students.push(...result.rows);
    if (result.isDone) break;
    cursor = result.cursor;
  }
  // The numbers come from several queries, so check no report started updating or changed meanwhile.
  const after: GateResult = await ctx.runQuery(internal.sheetData.attendance.gate, { seasonId: args.seasonId });
  if (!after.ready || JSON.stringify(after.held) !== JSON.stringify(before.held) || after.stamp !== before.stamp) throw new ConvexError(ATTENDANCE_NOT_READY);
  return { held: before.held, students };
};
