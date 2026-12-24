import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { mentorEvent } from "../lib/access";
import { resolveAudience } from "../lib/eventAudienceRules";
import { mentorEventValidator } from "../lib/eventProjection";
import { requireMediaRole } from "../lib/mediaAccess";
import { DAY_MS } from "../lib/mediaUpload";

// The events a post can be about (IMPLEMENTATION.md 3.5). Only what a Mentor sees of an event: no fees, travel, sign-ups or notes.

const EVENTS_BACK_MS = 60 * DAY_MS;
/** Far above one season of meetings and events. */
const MAX_EVENTS = 500;

/** Venom Status never shows a Mentors-only event to a Student, so a Student who writes posts does not see one here either. */
export const canSeeEvent = (user: Doc<"appUsers">, event: Doc<"events">) => user.role !== "student" || resolveAudience(event).kind !== "mentorsOnly";

const activeSeasonId = async (ctx: QueryCtx) => (await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique())?._id ?? null;

/** Calendar sync keeps the dates of an all-day event and stores its start as Central midnight. */
export const isAllDay = (event: Doc<"events">) => event.calendarAllDayStartDate !== undefined && event.calendarAllDayEndDate !== undefined;

/** The event if this person's post may be about it now: in the active season, not archived or canceled, and theirs to see. Else null, whatever the reason. */
export async function eventForPost(ctx: QueryCtx, user: Doc<"appUsers">, eventId: Id<"events">): Promise<Doc<"events"> | null> {
  const event = await ctx.db.get(eventId);
  return event && !event.archived && !event.cancelled && event.seasonId === await activeSeasonId(ctx) && canSeeEvent(user, event) ? event : null;
}

/** This season's events by start time, from 60 days before `now`. A query does not read the clock, so the screen passes the time. */
export const forMedia = query({
  args: { now: v.number() },
  returns: v.array(mentorEventValidator.extend({ allDay: v.boolean() })),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    if (!Number.isFinite(args.now)) throw new ConvexError("Events could not load. Reload the page and try again.");
    const seasonId = await activeSeasonId(ctx);
    if (!seasonId) return [];
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => q.eq("seasonId", seasonId).eq("archived", false).gte("startsAt", args.now - EVENTS_BACK_MS)).take(MAX_EVENTS);
    return events.filter(event => !event.cancelled && canSeeEvent(user, event)).map(event => ({ ...mentorEvent(event), allDay: isAllDay(event) }));
  },
});
