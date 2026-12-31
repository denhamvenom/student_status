import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** After a student's Room type changes, every room group they are in this season needs a Coach's review. */
export async function markRoomCategoryReview(ctx: MutationCtx, studentId: Id<"students">, seasonId: Id<"seasons">) {
  for await (const membership of ctx.db.query("roomMemberships").withIndex("by_studentId", q => q.eq("studentId", studentId))) {
    if ((await ctx.db.get(membership.eventId))?.seasonId === seasonId) await ctx.db.patch(membership.groupId, { needsReview: true });
  }
}
