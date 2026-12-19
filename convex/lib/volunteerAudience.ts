import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { eventVisibleToStudents } from "./eventAudience";

type Ctx = QueryCtx | MutationCtx;

/** The active students on this season's roster that an active Parent is linked to (empty when the account is not an active Parent). */
export async function currentStudentsOfParent(ctx: Ctx, userId: Id<"appUsers">, season: Doc<"seasons">): Promise<Doc<"students">[]> {
  const stored = await ctx.db.get(userId);
  if (!stored?.active || stored.role !== "parent") return [];
  const students: Doc<"students">[] = [];
  for (const link of await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", userId)).take(100)) {
    if (!link.active || link.seasonId !== undefined && link.seasonId !== season._id) continue;
    const student = await ctx.db.get(link.studentId);
    if (student?.active && student.seasonId === season._id && !students.some(row => row._id === student._id)) students.push(student);
  }
  return students;
}

/**
 * Whether an event's volunteer jobs are for this Parent: the event is not Mentors-only and it is for one of the Parent's students
 * by the same rule Home uses for the family event list: the event's audience includes the student, or the student already has a
 * participation row on it (so a student who signed up for a subteam event and then changed subteam keeps it). Whole-team events
 * reach every current Parent.
 */
export async function eventIsForParent(ctx: Ctx, event: Doc<"events">, students: Doc<"students">[]): Promise<boolean> {
  if (event.audienceKind === "mentorsOnly" || !students.length) return false;
  const onEvent = new Set<Id<"events">>();
  for (const student of students) {
    if (await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).first()) { onEvent.add(event._id); break; }
  }
  return await eventVisibleToStudents(ctx, event, students, onEvent);
}
