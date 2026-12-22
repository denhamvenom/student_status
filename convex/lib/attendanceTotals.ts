import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { weekStartKey } from "./sheetAttendance";

/**
 * Per-student clocked time (attendanceStudentTotals): the Attendance spreadsheet's "All clocked hours" and weekly hours, kept by the
 * attendance projection instead of being summed from every summary at each spreadsheet update.
 *
 * A summary counts when its session is closed and reviewed and it has clocked time: the rule the spreadsheet applied to each summary. The
 * spreadsheet also required the session's report to be ready and of the same generation. It is only built while no session of the season is
 * pending or failed, and every generation projects every member again (intervals and corrections are never deleted, a closed session never
 * reopens), so both rules give the same sum whenever the spreadsheet is built.
 *
 * Why the fill can overlap live projections: a projection writes the summary and the totals row in one transaction, and the fill reads all of
 * a student's summaries and replaces the row in one transaction. Whichever commits second sees the other's write, so once the fill has passed
 * a student that row equals the sum of the summaries, and every later projection keeps it so. Rows it has not reached yet can be partial;
 * nothing reads them until the fill is complete.
 */
type SummaryFields = Pick<Doc<"timeclockAttendanceSummaries">, "seasonId" | "studentId" | "scheduledStart" | "sessionState" | "needsReview" | "totalMs">;
export type StudentTotals = { totalMs: number; weeks: { week: string; ms: number }[] };

/** Students per fill step. Each reads its own summaries (one per attended session of its season). */
export const TOTALS_FILL_STUDENTS = 4;
/** A fill with no step for this long has stopped. Nothing restarts it at that moment: the next scheduled spreadsheet update (5 AM or 6 PM) after that does. */
export const TOTALS_FILL_STALLED_MS = 60 * 60_000;
/** How often the finished totals are compared with the summaries again. */
export const TOTALS_RECHECK_MS = 7 * 86_400_000;

function clockedContribution(row: SummaryFields | null): { week: string; ms: number } | null {
  if (!row || row.sessionState !== "closed" || row.needsReview || !(row.totalMs > 0)) return null;
  return { week: weekStartKey(row.scheduledStart), ms: row.totalMs };
}

/** Weeks oldest first; a week with no time is dropped, as the spreadsheet never listed one. */
const sortedWeeks = (weeks: Map<string, number>) => [...weeks].filter(([, ms]) => ms > 0).sort(([a], [b]) => a < b ? -1 : 1).map(([week, ms]) => ({ week, ms }));

export function totalsOf(rows: readonly SummaryFields[]): StudentTotals {
  const weeks = new Map<string, number>();
  let totalMs = 0;
  for (const row of rows) {
    const part = clockedContribution(row);
    if (!part) continue;
    totalMs += part.ms;
    weeks.set(part.week, (weeks.get(part.week) ?? 0) + part.ms);
  }
  return { totalMs, weeks: sortedWeeks(weeks) };
}

export async function studentTotalsRow(ctx: QueryCtx, seasonId: Id<"seasons">, studentId: Id<"students">) {
  return await ctx.db.query("attendanceStudentTotals").withIndex("by_seasonId_and_studentId", q => q.eq("seasonId", seasonId).eq("studentId", studentId)).unique();
}

/**
 * Moves one summary's share from its previous to its new value, in the transaction that writes the summary (projectAttendanceMember).
 * A summary is keyed by session and student and neither a session nor a student ever changes season, so both values belong to one row.
 */
export async function updateStudentTotals(ctx: MutationCtx, previous: SummaryFields | null, next: SummaryFields) {
  const before = clockedContribution(previous), after = clockedContribution(next);
  if (before?.week === after?.week && before?.ms === after?.ms) return;
  const row = await studentTotalsRow(ctx, next.seasonId, next.studentId);
  const weeks = new Map((row?.weeks ?? []).map(entry => [entry.week, entry.ms]));
  if (before) weeks.set(before.week, (weeks.get(before.week) ?? 0) - before.ms);
  if (after) weeks.set(after.week, (weeks.get(after.week) ?? 0) + after.ms);
  // Below zero only on a row the fill has not reached yet; the fill replaces it.
  const totals = { totalMs: Math.max(0, (row?.totalMs ?? 0) - (before?.ms ?? 0) + (after?.ms ?? 0)), weeks: sortedWeeks(weeks) };
  if (row) await ctx.db.patch(row._id, totals);
  else await ctx.db.insert("attendanceStudentTotals", { seasonId: next.seasonId, studentId: next.studentId, ...totals });
}

/** Sets one student's totals to the sum of their summaries. True when the stored totals were different. */
export async function rebuildStudentTotals(ctx: MutationCtx, student: Pick<Doc<"students">, "_id" | "seasonId">): Promise<boolean> {
  const summaries: SummaryFields[] = [];
  // Bounded by the sessions of one season: a student row belongs to one season.
  for await (const row of ctx.db.query("timeclockAttendanceSummaries").withIndex("by_studentId_and_scheduledStart", q => q.eq("studentId", student._id))) if (row.seasonId === student.seasonId) summaries.push(row);
  const totals = totalsOf(summaries);
  const stored = await studentTotalsRow(ctx, student.seasonId, student._id);
  const same = (stored?.totalMs ?? 0) === totals.totalMs && JSON.stringify((stored?.weeks ?? []).map(entry => [entry.week, entry.ms])) === JSON.stringify(totals.weeks.map(entry => [entry.week, entry.ms]));
  if (same) return false;
  if (stored) await ctx.db.patch(stored._id, totals);
  else await ctx.db.insert("attendanceStudentTotals", { seasonId: student.seasonId, studentId: student._id, ...totals });
  return true;
}

export async function totalsFill(ctx: QueryCtx) {
  return await ctx.db.query("attendanceStudentTotalsBackfills").withIndex("by_key", q => q.eq("key", "v1")).unique();
}

/** True once every student has been filled. A re-check of finished totals ("checking") keeps them in use: each of its steps only corrects rows. */
export async function studentTotalsReady(ctx: QueryCtx): Promise<boolean> {
  const state = (await totalsFill(ctx))?.state;
  return state === "complete" || state === "checking";
}

/**
 * Starts the fill from the first student. "running": the spreadsheet sums the summaries itself until it is done. "checking": the totals stay in
 * use. An older chain stops at its next step, because the stored cursor no longer matches the one it was scheduled with.
 */
export async function startStudentTotals(ctx: MutationCtx, state: "running" | "checking") {
  const existing = await totalsFill(ctx);
  const fields = { state, cursor: null, processed: 0, corrected: 0, updatedAt: Date.now() };
  if (existing) await ctx.db.patch(existing._id, fields);
  else await ctx.db.insert("attendanceStudentTotalsBackfills", { key: "v1", ...fields });
  await ctx.scheduler.runAfter(0, internal.attendanceReportMaintenance.continueStudentTotals, { expectedCursor: null });
}

/** Called by each scheduled spreadsheet update: fills the totals the first time, restarts a fill that stopped, and re-checks them weekly. One read otherwise. */
export async function ensureStudentTotals(ctx: MutationCtx) {
  const fill = await totalsFill(ctx);
  if (!fill) return await startStudentTotals(ctx, "running");
  const age = Date.now() - fill.updatedAt;
  if (fill.state === "complete" ? age >= TOTALS_RECHECK_MS : age >= TOTALS_FILL_STALLED_MS) await startStudentTotals(ctx, fill.state === "running" ? "running" : "checking");
}
