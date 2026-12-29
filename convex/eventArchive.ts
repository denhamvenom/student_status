import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator, type PaginationOptions } from "convex/server";
import { internalMutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewer, isCoachOrTravelLead } from "./lib/access";
import { alignEventOccurrence } from "./timeclock";
import { stampUnstampedInviteEnds, syncMentorInviteEnds } from "./lib/mentorInviteEnds";

/** Mutate only event visibility. Participation, requirements and money remain intact. */
export const sweep = internalMutation({
  args: {}, returns: v.number(),
  handler: async ctx => {
    const now = Date.now();
    // Repair events archived before a schedule change moved their end into the future.
    const early = await ctx.db.query("events").withIndex("by_archived_and_endsAt", q => q.eq("archived", true).gt("endsAt", now)).take(100);
    for (const event of early) {
      await ctx.db.patch(event._id, { archived: false });
      await alignEventOccurrence(ctx, event._id);
    }
    const rows = await ctx.db.query("events").withIndex("by_archived_and_endsAt", q => q.eq("archived", false).lte("endsAt", now)).take(100);
    for (const event of rows) await ctx.db.patch(event._id, { archived: true });
    if (rows.length === 100) await ctx.scheduler.runAfter(0, internal.eventArchive.sweep, {});
    // Invitations from before eventEndsAt existed, for events already over, are stamped here by a self-repeating batch. Idle cost: one indexed probe.
    if (await ctx.db.query("eventMentorInvites").withIndex("by_eventEndsAt", q => q.eq("eventEndsAt", undefined)).first()) await ctx.scheduler.runAfter(0, internal.eventArchive.stampInviteEnds, {});
    return rows.length;
  },
});

/**
 * Fills in `eventEndsAt` on invitations that never got it (efficiency P2-2), 100 per run, and schedules itself again while a batch is
 * full. Started by the hourly `sweep` only when an unstamped invitation exists, so no manual production run is needed. An invitation
 * whose event no longer exists is stamped 0 (long past): it stops counting as unstamped and Mentor Home never reads it.
 */
export const stampInviteEnds = internalMutation({
  args: {}, returns: v.number(),
  handler: async ctx => {
    const { stamped, full } = await stampUnstampedInviteEnds(ctx);
    if (full) await ctx.scheduler.runAfter(0, internal.eventArchive.stampInviteEnds, {});
    return stamped;
  },
});

export const atEnd = internalMutation({
  args: { eventId: v.id("events"), endsAt: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    // A Calendar change can leave an earlier scheduled callback behind.
    if (event && !event.archived && event.endsAt === args.endsAt && event.endsAt <= Date.now()) {
      await ctx.db.patch(event._id, { archived: true });
      // Invitations from before eventEndsAt existed leave Mentor Home's "not stamped" read once their event has ended.
      await syncMentorInviteEnds(ctx, event);
    }
    return null;
  },
});

export async function scheduleEventArchive(ctx: MutationCtx, eventId: Id<"events">) {
  const event = await ctx.db.get(eventId);
  if (!event) return;
  // Every writer of an event's end calls this, so the invitations' copy of it (eventEndsAt) is brought up to date here, even for a past event.
  // Worst case: a series "edit future" calls this for up to 200 occurrences, each reading and patching up to 250 invitations (50,000 rows). Real series are about 40 occurrences x 30 invitations.
  await syncMentorInviteEnds(ctx, event);
  if (event.archived) {
    // A schedule change can move a past event's end into the future: it is current again.
    if (event.endsAt <= Date.now()) return;
    await ctx.db.patch(event._id, { archived: false });
  }
  await ctx.scheduler.runAt(Math.max(Date.now(), event.endsAt), internal.eventArchive.atEnd, { eventId, endsAt: event.endsAt });
}

function staff(user: Awaited<ReturnType<typeof viewer>>) {
  if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can open Past events.");
}

export const page = query({
  args: { paginationOpts: paginationOptsValidator }, returns: paginationResultValidator(schema.doc("events").extend({ seasonName: v.string() })),
  handler: async (ctx, args) => await archivePageFor(ctx, await viewer(ctx), args),
});

/** A page of Past events for this actor (the signed-in viewer, or an assistant key's Coach). */
export async function archivePageFor(ctx: QueryCtx, user: Doc<"appUsers">, args: { paginationOpts: PaginationOptions }) {
  staff(user);
  const result = await ctx.db.query("events").withIndex("by_archived_and_endsAt", q => q.eq("archived", true)).order("desc").paginate(args.paginationOpts);
  const page = await Promise.all(result.page.map(async event => ({ ...event, seasonName: (await ctx.db.get(event.seasonId))?.name ?? "Prior season" })));
  return { ...result, page };
}

const participant = v.object({ studentId: v.id("students"), name: v.string(), status: v.union(v.literal("pending"), v.literal("confirmed"), v.literal("waitlist"), v.literal("withdrawn")) });
export const detail = query({
  args: { eventId: v.id("events"), paginationOpts: paginationOptsValidator },
  returns: v.object({ event: schema.doc("events"), seasonName: v.string(), requirements: v.array(schema.doc("requirements")), participants: paginationResultValidator(participant) }),
  handler: async (ctx, args) => await archiveDetailFor(ctx, await viewer(ctx), args),
});

/** One past event with a page of who was signed up, for this actor (the signed-in viewer, or an assistant key's Coach). */
export async function archiveDetailFor(ctx: QueryCtx, user: Doc<"appUsers">, args: { eventId: Id<"events">; paginationOpts: PaginationOptions }) {
  staff(user);
  const event = await ctx.db.get(args.eventId);
  if (!event || !event.archived) throw new ConvexError("This event isn't in Past events. Reload to see the list.");
  const requirements = await ctx.db.query("requirements").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(100);
  const rows = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).paginate(args.paginationOpts);
  const page = await Promise.all(rows.page.map(async row => {
    const student = await ctx.db.get(row.studentId);
    return { studentId: row.studentId, name: student?.legalName || student?.preferredName || "Former student", status: row.status };
  }));
  return { event, seasonName: (await ctx.db.get(event.seasonId))?.name ?? "Prior season", requirements, participants: { ...rows, page } };
}
