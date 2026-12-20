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

/** Invitations stamped per `stampInviteEnds` run: each one reads its event once, so a run stays far below the read limits. */
export const STAMP_BATCH = 100;
/** What an invitation whose event no longer exists is stamped with: long past, so Mentor Home's "has not ended" read never returns it and it leaves the unstamped set. */
export const GONE_EVENT_ENDS_AT = 0;

/**
 * Stamps up to STAMP_BATCH invitations that have no `eventEndsAt` yet (rows from before the field existed whose event has already
 * ended, which `syncMentorInviteEnds` never reaches). Reads them through `by_eventEndsAt` (undefined sorts first), each from its
 * event's `endsAt`; an invitation whose event is gone gets GONE_EVENT_ENDS_AT. Returns how many it stamped and whether the batch
 * was full (more may remain).
 */
export async function stampUnstampedInviteEnds(ctx: MutationCtx): Promise<{ stamped: number; full: boolean }> {
  const rows = await ctx.db.query("eventMentorInvites").withIndex("by_eventEndsAt", q => q.eq("eventEndsAt", undefined)).take(STAMP_BATCH);
  const endsAt = new Map<Doc<"eventMentorInvites">["eventId"], number>();
  for (const row of rows) {
    if (!endsAt.has(row.eventId)) endsAt.set(row.eventId, (await ctx.db.get(row.eventId))?.endsAt ?? GONE_EVENT_ENDS_AT);
    await ctx.db.patch(row._id, { eventEndsAt: endsAt.get(row.eventId)! });
  }
  return { stamped: rows.length, full: rows.length === STAMP_BATCH };
}
