import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { assertNoOverlap, classifiedTime, wasAtSubteamMeeting } from "./timeclock";
import { requiredFromSchedule, verifiedKickoffAt } from "./requiredMeetingDay";
import { updateSessionAggregate, updateStudentAttendanceAggregate, type AttendanceWeekday } from "./reportAggregates";
import { isSubteamMeeting } from "./subteamAttendance";
import { updateStudentTotals } from "./attendanceTotals";

export const outreachFromTitle = (title: string) => /outreach/i.test(title);
export const outreachForSession = (session: Doc<"timeclockSessions">, title: string) => session.outreachOverride ?? outreachFromTitle(title);

/** The Required weekday rule lives in requiredMeetingDay.ts, shared with the app's Team Calendar defaults. */
export { requiredFromSchedule };
/** Outreach and a meeting for certain subteams are never Required; then a Coach's requiredOverride wins. A caller that already read the meeting's season can pass it; any other season is ignored. */
export async function requiredForSession(ctx: QueryCtx | MutationCtx, session: Doc<"timeclockSessions">, outreach: boolean, season?: Doc<"seasons">): Promise<boolean> {
  if (outreach || isSubteamMeeting(session)) return false;
  if (session.requiredOverride !== undefined) return session.requiredOverride;
  const own = season?._id === session.seasonId ? season : await ctx.db.get(session.seasonId);
  return requiredFromSchedule(session.scheduledStart, outreach, verifiedKickoffAt(own ? own.year : null));
}

export function buildDayFromTitle(title: string, scheduledStart: number): "weekday" | "saturday" | "sunday" | null {
  if (!/build/i.test(title)) return null;
  const day = new Intl.DateTimeFormat("en-US", {timeZone:"America/Chicago",weekday:"long"}).format(scheduledStart);
  return day === "Saturday" ? "saturday" : day === "Sunday" ? "sunday" : "weekday";
}

/** The Build day an opened meeting counts as: by its name, unless a later rename left it as it counted (buildOverride). */
export const buildDayForSession = (session: Doc<"timeclockSessions">, title: string) =>
  buildDayFromTitle(session.buildOverride === undefined ? title : session.buildOverride ? "Build" : "", session.scheduledStart);

export function attendanceWeekday(at: number): AttendanceWeekday {
  const day = new Intl.DateTimeFormat("en-US",{timeZone:"America/Chicago",weekday:"long"}).format(at);
  return day === "Tuesday" || day === "Thursday" ? day : "other";
}

export function correctedIntervals(session: Doc<"timeclockSessions">, originals: Doc<"timeclockIntervals">[], corrections: Doc<"timeclockCorrections">[], asOf: number) {
  // asOf limits elapsed time, not history: the latest audited corrections apply.
  const latest = new Map<string, Doc<"timeclockCorrections">>();
  for (const correction of corrections) { const key = correction.originalIntervalId ?? correction.targetCorrectionId; if(key) latest.set(key,correction); }
  const rows = [...originals.map(row=>({id:row._id as string,inAt:row.inAt,outAt:row.outAt ?? (session.state === "open" ? Math.min(asOf,session.effectiveEnd) : session.closedAt ?? session.effectiveEnd)})),...corrections.filter(c=>c.kind === "add" && c.inAt !== undefined && c.outAt !== undefined).map(c=>({id:c._id as string,inAt:c.inAt!,outAt:c.outAt!}))];
  const result=rows.flatMap(row=>{const correction=latest.get(row.id);if(correction?.kind === "void") return [];const inAt=correction?.kind === "replace" ? correction.inAt : row.inAt;const outAt=correction?.kind === "replace" ? correction.outAt : row.outAt;if(inAt === undefined || outAt === undefined) throw new Error("Attendance correction is incomplete.");return Math.min(outAt,asOf)>inAt ? [{inAt,outAt:Math.min(outAt,asOf)}] : []});
  assertNoOverlap(result);return result;
}

async function evidenceWithVisits(ctx: QueryCtx | MutationCtx, session: Doc<"timeclockSessions">, studentId: Id<"students">, asOf: number) {
  const originals=await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId",q=>q.eq("sessionId",session._id).eq("studentId",studentId)).take(501);
  const corrections=await ctx.db.query("timeclockCorrections").withIndex("by_sessionId_and_studentId",q=>q.eq("sessionId",session._id).eq("studentId",studentId)).take(501);
  if(originals.length>500 || corrections.length>500) throw new Error("Attendance history exceeds the supported review limit.");
  const visits=correctedIntervals(session,originals,corrections,asOf);
  const math=classifiedTime(visits,session.scheduledStart,session.scheduledEnd,session.effectiveEnd);
  return {visits,evidence:{...math,updatedAt:Math.max(session.openedAt,session.closedAt??0,...originals.flatMap(i=>[i.inAt,i.outAt??0]),...corrections.map(c=>c.at))}};
}
export const attendanceEvidence=async(ctx:QueryCtx|MutationCtx,session:Doc<"timeclockSessions">,studentId:Id<"students">,asOf:number)=>(await evidenceWithVisits(ctx,session,studentId,asOf)).evidence;

/** Coalesce each transaction's session changes through the caller; never publish stale finalized totals. */
export async function invalidateAttendanceSession(ctx: MutationCtx, sessionId: Id<"timeclockSessions">) {
  const session=await ctx.db.get(sessionId);if(!session) return;
  const previous=await ctx.db.query("timeclockSessionReportStates").withIndex("by_sessionId",q=>q.eq("sessionId",sessionId)).unique();
  const reportGeneration=(previous?.reportGeneration??0)+1;
  const occurrence=await ctx.db.get(session.occurrenceId);if(!occurrence)throw new Error("Attendance source event is unavailable.");
  const outreach=outreachForSession(session,occurrence.title);
  const buildDay=buildDayForSession(session,occurrence.title);
  const fields={build:buildDay!==null,required:await requiredForSession(ctx,session,outreach),buildDay,outreach,occurrenceTitle:occurrence.title,sessionId,seasonId:session.seasonId,scheduledStart:session.scheduledStart,weekday:attendanceWeekday(session.scheduledStart),sessionState:session.state,needsReview:session.needsReview,sessionRevision:session.revision,reportGeneration,state:session.state === "open" ? "ready" as const : "rebuilding" as const,phase:"originals" as const,cursor:null,processed:0,updatedAt:Date.now(),lastError:undefined,qualifiedStudentIds:undefined};
  const id=previous?previous._id:await ctx.db.insert("timeclockSessionReportStates",fields);
  if(previous) await ctx.db.patch(id,fields);
  const next=await ctx.db.get(id);if(!next) throw new Error("Attendance report state unavailable.");
  await updateSessionAggregate(ctx,previous,next);
  if(session.state !== "open") await ctx.scheduler.runAfter(0,internal.attendanceReportMaintenance.continueSession,{sessionId,expectedGeneration:reportGeneration,expectedSessionRevision:session.revision,expectedPhase:"originals",expectedCursor:null});
}

/**
 * For clock taps (D-6, owner 2026-12-18): an open session's report state holds no value a tap changes, and no
 * report reads it until the session closes (open meetings are shown from their intervals), so a tap on an open
 * session writes nothing here. Closing the session invalidates and re-projects it (closeSession). A tap that
 * touches a session that is no longer open still invalidates it, as before.
 */
export async function invalidateAttendanceSessionAfterTap(ctx: MutationCtx, sessionId: Id<"timeclockSessions">) {
  const session=await ctx.db.get(sessionId);
  if(!session||session.state==="open")return;
  await invalidateAttendanceSession(ctx,sessionId);
}

export async function discoverReportMember(ctx:MutationCtx,sessionId:Id<"timeclockSessions">,studentId:Id<"students">,reportGeneration:number) {
  const previous=await ctx.db.query("timeclockAttendanceReportMembers").withIndex("by_sessionId_and_studentId",q=>q.eq("sessionId",sessionId).eq("studentId",studentId)).unique();
  if(previous?.reportGeneration===reportGeneration)return;
  if(previous)await ctx.db.patch(previous._id,{reportGeneration,projectedGeneration:undefined});
  else await ctx.db.insert("timeclockAttendanceReportMembers",{sessionId,studentId,reportGeneration});
}

/** What every student's summary of one session shares, so a page of students reads the event and the season once. */
export type SessionReportFacts = { required: boolean; buildDay: ReturnType<typeof buildDayFromTitle>; outreach: boolean; occurrenceTitle: string };
export async function sessionReportFacts(ctx:QueryCtx|MutationCtx,session:Doc<"timeclockSessions">):Promise<SessionReportFacts> {
  const occurrence=await ctx.db.get(session.occurrenceId);if(!occurrence)throw new Error("Attendance source event is unavailable.");
  const outreach=outreachForSession(session,occurrence.title);
  return {required:await requiredForSession(ctx,session,outreach),buildDay:buildDayForSession(session,occurrence.title),outreach,occurrenceTitle:occurrence.title};
}

/** `facts` must come from the same transaction as `session`: a title or season read earlier could already be out of date. Returns whether the student was there by the subteam rule, which only a subteam meeting uses. */
export async function projectAttendanceMember(ctx:MutationCtx,session:Doc<"timeclockSessions">,facts:SessionReportFacts,studentId:Id<"students">,generation:number):Promise<boolean> {
  if(session.state === "open")throw new Error("Open attendance is provisional.");
  const {evidence,visits}=await evidenceWithVisits(ctx,session,studentId,Number.MAX_SAFE_INTEGER);
  const previous=await ctx.db.query("timeclockAttendanceSummaries").withIndex("by_sessionId_and_studentId",q=>q.eq("sessionId",session._id).eq("studentId",studentId)).unique();
  const fields={...facts,sessionId:session._id,studentId,seasonId:session.seasonId,scheduledStart:session.scheduledStart,weekday:attendanceWeekday(session.scheduledStart),...evidence,sessionRevision:session.revision,reportGeneration:generation,sessionState:session.state,needsReview:session.needsReview,version:1 as const};
  const id=previous?previous._id:await ctx.db.insert("timeclockAttendanceSummaries",fields);
  if(previous)await ctx.db.patch(id,fields);
  const next=await ctx.db.get(id);if(!next)throw new Error("Attendance projection unavailable.");
  await updateStudentAttendanceAggregate(ctx,previous,next);
  await updateStudentTotals(ctx,previous,next);
  return wasAtSubteamMeeting(visits,session);
}

/** A new draft season with no sessions has complete empty coverage at activation. */
export async function initializeEmptyAttendanceSeason(ctx: MutationCtx, seasonId: Id<"seasons">) {
  const season=await ctx.db.get(seasonId);
  if(season?.status!=="draft")throw new Error("Attendance initialization requires a draft target season.");
  const existing=await ctx.db.query("attendanceReportBackfills").withIndex("by_seasonId",q=>q.eq("seasonId",seasonId)).unique();
  if(existing){if(existing.state!=="complete")throw new Error("Finish target attendance coverage before activation.");return;}
  const session=await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state",q=>q.eq("seasonId",seasonId)).first();
  if(session)throw new Error("Target attendance sessions require coverage review before activation.");
  await ctx.db.insert("attendanceReportBackfills",{seasonId,state:"complete",cursor:null,processed:0,updatedAt:Date.now()});
}
