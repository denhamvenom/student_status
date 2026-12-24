import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { activeSeason, audit, maybeTimeclockOperator, timeclockOperator, viewer } from "./lib/access";
import { MAX_GROUP_SIZE } from "./lib/timeclock";

export const operatorStatus = query({
  args: {},
  returns: v.object({ allowed: v.boolean(), role: v.union(v.literal("coach"), v.literal("mentor"), v.null()) }),
  handler: async ctx => {
    const user = await maybeTimeclockOperator(ctx);
    const role = user?.role === "coach" || user?.role === "mentor" ? user.role : null;
    return { allowed: role !== null, role };
  },
});

export const list = query({
  args: {},
  returns: v.object({ students: v.array(v.object({ studentId: v.id("students"), displayName: v.string(), subteam: v.union(v.string(), v.null()), collision: v.boolean() })), unreviewedCount: v.number() }),
  handler: async ctx => {
    await timeclockOperator(ctx);
    const season = await activeSeason(ctx);
    const all = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(501);
    if (all.length > 500) throw new ConvexError("Roster exceeds the supported 500-record season; narrow the roster before operating.");
    const active = all.filter(s => s.active);
    const reviewed = active.filter(s => s.structuredNameReviewed && s.firstName?.trim() && s.lastName?.trim());
    reviewed.sort((a, b) => a.lastName!.localeCompare(b.lastName!, "en") || a.firstName!.localeCompare(b.firstName!, "en") || a._id.localeCompare(b._id));
    const display = (s: typeof reviewed[number]) => `${s.preferredName.trim() || s.firstName!.trim()} ${Array.from(s.lastName!.trim())[0]}.`;
    const key = (name: string) => name.toLocaleLowerCase("en");
    const counts = new Map<string, number>();
    for (const s of reviewed) counts.set(key(display(s)), (counts.get(key(display(s))) ?? 0) + 1);
    const distinguish = new Map<string, number>();
    for (const s of reviewed) { const k = key(`${display(s)}|${s.subteam.trim()}`); distinguish.set(k, (distinguish.get(k) ?? 0) + 1); }
    return {
      unreviewedCount: active.length - reviewed.length,
      students: reviewed.map(s => {
        const displayName = display(s);
        const duplicate = counts.get(key(displayName))! > 1;
        return { studentId: s._id, displayName, subteam: duplicate && s.subteam.trim() ? s.subteam.trim() : null, collision: duplicate && (!s.subteam.trim() || distinguish.get(key(`${displayName}|${s.subteam.trim()}`))! > 1) };
      }),
    };
  },
});

const clockActivityReturns = v.object({
  sessionId: v.id("timeclockSessions"),
  state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")),
  revision: v.number(),
  students: v.array(v.object({
    studentId: v.id("students"),
    status: v.union(v.literal("in"), v.literal("out"), v.literal("no_activity")),
    activeSessionId: v.union(v.id("timeclockSessions"), v.null()),
    activeIntervalId: v.union(v.id("timeclockIntervals"), v.null()),
    hasConflict: v.boolean(),
  })),
});

/** Open sessions checked for "in another event" flags. A season has a handful; the today view uses the same bound. */
const ACTIVITY_OPEN_SESSION_LIMIT = 100;

/**
 * Live clock status for the selected session, reading only activity instead of every season student.
 *
 * `students` lists only students with an original visit in the selected session or a consistent open visit in an
 * open session of the active season. A student who is not listed has status "no_activity", no active visit and no
 * conflict. Rows can include students that are not on the operator roster (inactive or unreviewed); the kiosk joins
 * rows to `timeclockRoster.list` by studentId and ignores the rest. Status follows the original clock visits;
 * Coach corrections change attendance summaries, not this.
 *
 * Cost: one document per student with a visit in the selected session (a descending skip scan reads only each
 * student's latest visit), one per student currently clocked in anywhere, plus the open sessions. It does not grow
 * with past sessions, repeated taps or roster size.
 */
export const clockActivity = query({
  args: { sessionId: v.id("timeclockSessions") },
  returns: clockActivityReturns,
  handler: async (ctx, args) => {
    await timeclockOperator(ctx);
    const season = await activeSeason(ctx);
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.seasonId !== season._id) throw new ConvexError("Timeclock session unavailable in active season.");
    // Latest original visit per student in the selected session. Each query skips to the next lower studentId, so
    // a student with many visits still costs one document.
    const latest = new Map<Id<"students">, Doc<"timeclockIntervals">>();
    let below: Id<"students"> | null = null;
    for (;;) {
      const bound: Id<"students"> | null = below;
      const visit: Doc<"timeclockIntervals"> | null = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_studentId", q => bound === null ? q.eq("sessionId", session._id) : q.eq("sessionId", session._id).lt("studentId", bound)).order("desc").first();
      if (!visit) break;
      latest.set(visit.studentId, visit);
      below = visit.studentId;
    }
    // Active visits come from the locks that point at open sessions in this season (clockGroup clears a lock when
    // its visit closes). The selected session is always checked; the bound only limits other-event flags.
    const others = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", season._id).eq("state", "open")).take(ACTIVITY_OPEN_SESSION_LIMIT);
    const openSessions = [...(session.state === "open" ? [session] : []), ...others.filter(s => s._id !== session._id)];
    const active = new Map<Id<"students">, { sessionId: Id<"timeclockSessions">; intervalId: Id<"timeclockIntervals"> }>();
    for (const open of openSessions) {
      // clockGroup's capacity check (EVENT_CAPACITY) keeps at most MAX_GROUP_SIZE open visits, and so locks, per session.
      const locks = await ctx.db.query("timeclockStudentLocks").withIndex("by_sessionId", q => q.eq("sessionId", open._id)).take(MAX_GROUP_SIZE);
      for (const lock of locks) {
        if (!lock.intervalId) continue;
        // The selected session's latest visit is usually the locked one; otherwise read the pointer itself.
        const known = open._id === session._id ? latest.get(lock.studentId) : undefined;
        const visit = known?._id === lock.intervalId ? known : await ctx.db.get(lock.intervalId);
        if (visit && visit.outAt === undefined && visit.studentId === lock.studentId && visit.sessionId === open._id) active.set(lock.studentId, { sessionId: open._id, intervalId: visit._id });
      }
    }
    const ids = [...new Set([...latest.keys(), ...active.keys()])].sort();
    const students = ids.map(studentId => {
      const current = active.get(studentId) ?? null;
      const inSelected = session.state === "open" && current?.sessionId === session._id;
      return { studentId, status: inSelected ? "in" as const : latest.has(studentId) ? "out" as const : "no_activity" as const, activeSessionId: current?.sessionId ?? null, activeIntervalId: current?.intervalId ?? null, hasConflict: current !== null && current.sessionId !== session._id };
    });
    return { sessionId: session._id, state: session.state, revision: session.revision, students };
  },
});

export const namesForReview = query({
  args: {},
  returns: v.array(v.object({ studentId: v.id("students"), legalName: v.string(), firstName: v.union(v.string(), v.null()), lastName: v.union(v.string(), v.null()), reviewed: v.boolean() })),
  handler: async ctx => {
    const user = await viewer(ctx);
    if (user.role !== "coach") throw new ConvexError("Name review is Coach-only.");
    const season = await activeSeason(ctx);
    const students = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(501);
    if (students.length > 500) throw new ConvexError("Name review exceeds the supported season size.");
    return students.filter(s => s.active).map(s => ({ studentId: s._id, legalName: s.legalName, firstName: s.firstName ?? null, lastName: s.lastName ?? null, reviewed: s.structuredNameReviewed ?? false }));
  },
});

export const reviewNames = mutation({
  args: { studentId: v.id("students"), firstName: v.string(), lastName: v.string(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx);
    if (actor.role !== "coach") throw new ConvexError("Name review is Coach-only.");
    const season = await activeSeason(ctx);
    const student = await ctx.db.get(args.studentId);
    if (!student?.active || student.seasonId !== season._id) throw new ConvexError("Student unavailable in active season.");
    const firstName = args.firstName.trim(), lastName = args.lastName.trim(), reason = args.reason.trim();
    if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100 || !reason || reason.length > 500) throw new ConvexError("Reviewed names and a short reason are required.");
    const after = { firstName, lastName, structuredNameReviewed: true, profileRevision: (student.profileRevision ?? 0) + 1 };
    await ctx.db.patch(student._id, after);
    await audit(ctx, actor, "students", student._id, "reviewStructuredName", { firstName: student.firstName ?? null, lastName: student.lastName ?? null, structuredNameReviewed: student.structuredNameReviewed ?? false }, after, reason);
    return null;
  },
});
