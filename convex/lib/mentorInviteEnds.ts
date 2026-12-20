import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** An event has at most 200 Mentor invitations (MAX_MEETING_MENTORS); the margin only guards odd data. */
const MAX_EVENT_INVITES = 250;

/**
 * Keeps `eventMentorInvites.eventEndsAt` equal to the event's `endsAt` (efficiency P2-2): Mentor Home reads only the invitations
 * whose event has not ended, through `by_mentorUserId_and_status_and_eventEndsAt`. Called from `eventArchive.scheduleEventArchive`
 * (every writer of an event's end calls it) and when an event ends (`eventArchive.atEnd`); new invitations carry the value
 * from the start. Only rows that differ are written, so calling it again costs reads only. Rows from before the field existed
 * are filled in the first time one of those runs for their event.
 */
export async function syncMentorInviteEnds(ctx: MutationCtx, event: Pick<Doc<"events">, "_id" | "endsAt">): Promise<number> {
  const rows = await ctx.db.query("eventMentorInvites").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(MAX_EVENT_INVITES);
  let changed = 0;
  for (const row of rows) {
    if (row.eventEndsAt === event.endsAt) continue;
    await ctx.db.patch(row._id, { eventEndsAt: event.endsAt });
    changed++;
  }
  return changed;
}
