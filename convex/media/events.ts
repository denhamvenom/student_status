import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { mentorEvent } from "../lib/access";
import { resolveAudience } from "../lib/eventAudienceRules";
import { mentorEventValidator } from "../lib/eventProjection";
import { requireMediaRole } from "../lib/mediaAccess";
import { postTitle } from "../lib/mediaPost";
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

/** The copy the author last sent for review, whatever has happened to the post since. */
export const latestSend = (ctx: QueryCtx, postId: Id<"posts">) =>
  ctx.db.query("postReviews").withIndex("by_postId_and_decision_and_at", q => q.eq("postId", postId).eq("decision", "submitted")).order("desc").first();

/**
 * The one rule for a post about an event the reader may not see (M7, the stricter choice): they do not get the post at all. Both the event on the post
 * now and the one in the copy last sent count, and a Student is refused an event that is gone. It says nothing about roles or about who wrote the post:
 * a caller that lets the author through does that itself.
 */
export async function maySeePostEvents(ctx: QueryCtx, user: Doc<"appUsers">, post: Doc<"posts">): Promise<boolean> {
  if (user.role !== "student") return true;
  const kept = await latestSend(ctx, post._id);
  for (const eventId of new Set([post.eventId, kept?.snapshot.event?.eventId])) {
    if (!eventId) continue;
    const event = await ctx.db.get(eventId);
    if (!event || !canSeeEvent(user, event)) return false;
  }
  return true;
}

/** What the post is called without the event's words. */
export const titleWithoutEvent = (post: Doc<"posts">) => postTitle({ type: post.type, platforms: post.platforms, caption: post.caption, facebookCaption: post.facebookCaption ?? null, values: {} });

/** The stored title may be made of the event's name, date or place, so for someone who may not see the event it is worked out again without them. */
export async function titleFor(ctx: QueryCtx, user: Doc<"appUsers">, post: Doc<"posts">): Promise<string> {
  const event = post.eventId ? await ctx.db.get(post.eventId) : null;
  return (post.eventId && !event && user.role === "student") || (event && !canSeeEvent(user, event)) ? titleWithoutEvent(post) : post.title;
}

/** How long before the range an event that reaches into it may have started. */
const LONGEST_EVENT_MS = 31 * DAY_MS;

/** This season's events that touch [from, to) and that this person may see, by start time. `full` is true when some may be left out. */
export async function eventsBetween(ctx: QueryCtx, user: Doc<"appUsers">, from: number, to: number) {
  const seasonId = await activeSeasonId(ctx);
  if (!seasonId) return { events: [], full: false };
  const rows = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => q.eq("seasonId", seasonId).eq("archived", false).gte("startsAt", from - LONGEST_EVENT_MS).lt("startsAt", to)).take(MAX_EVENTS);
  return {
    events: rows.filter(event => !event.cancelled && (event.startsAt >= from || event.endsAt > from) && canSeeEvent(user, event)).map(event => ({ ...mentorEvent(event), allDay: isAllDay(event) })),
    full: rows.length === MAX_EVENTS,
  };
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
