import { v } from 'convex/values';
import { query, type QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { activeSeason, viewer, requireRole, isCoachOrTravelLead, type AppUser } from "./lib/access";

/** At most this many events per `waitingSignupsForEvents` request (the same 100 as volunteerStaff.eventCounts). */
const WAITING_SIGNUPS_MAX_EVENTS = 100;
const WAITING_CAP = 100;

/**
 * @deprecated Kept for open copies of the app that still ask once per event card. New code uses `waitingSignupsForEvents`, which
 * answers for up to 100 events in one request. Remove in a later release.
 */
export const waitingSignups = query({
  args: { eventId: v.id('events') }, returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async (ctx, { eventId }) => {
    const actor = await viewer(ctx); const season = await activeSeason(ctx);
    if (!isCoachOrTravelLead(actor)) throw new ConvexError('Only a Coach or Travel Lead can see this summary.');
    const event = await ctx.db.get(eventId);
    if (!event || event.archived || event.seasonId !== season._id) throw new ConvexError('This event is no longer active. Reload to see current events.');
    const rows = await ctx.db.query('participants').withIndex('by_eventId_and_status', q => q.eq('eventId', eventId).eq('status', 'pending')).take(101);
    return { count: Math.min(rows.length, 100), more: rows.length > 100 };
  },
});

/**
 * Pending sign-ups for up to 100 events at once, for the staff Events list. Same rules as `waitingSignups`: only a Coach or Travel
 * Lead may ask (anyone else gets the same refusal), and the count stops at 100 with `more` true. Only events with someone waiting
 * are returned; an event that is archived, missing or from another season is left out instead of failing the whole request.
 */
export const waitingSignupsForEvents = query({
  args: { eventIds: v.array(v.id('events')) },
  returns: v.array(v.object({ eventId: v.id('events'), count: v.number(), more: v.boolean() })),
  handler: async (ctx, { eventIds }) => {
    const actor = await viewer(ctx); const season = await activeSeason(ctx);
    if (!isCoachOrTravelLead(actor)) throw new ConvexError('Only a Coach or Travel Lead can see this summary.');
    const unique = [...new Set(eventIds)];
    if (unique.length > WAITING_SIGNUPS_MAX_EVENTS) throw new ConvexError(`Ask for at most ${WAITING_SIGNUPS_MAX_EVENTS} events at a time.`);
    const rows = await Promise.all(unique.map(async eventId => {
      const event = await ctx.db.get(eventId);
      if (!event || event.archived || event.seasonId !== season._id) return null;
      const pending = await ctx.db.query('participants').withIndex('by_eventId_and_status', q => q.eq('eventId', eventId).eq('status', 'pending')).take(WAITING_CAP + 1);
      return pending.length ? { eventId, count: Math.min(pending.length, WAITING_CAP), more: pending.length > WAITING_CAP } : null;
    }));
    return rows.filter(row => row !== null);
  },
});

export const profileCorrections = query({
  args: {}, returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async ctx => {
    requireRole(await viewer(ctx), 'coach'); const season = await activeSeason(ctx);
    const rows = await ctx.db.query('profileCorrectionRequests').withIndex('by_seasonId_and_status', q => q.eq('seasonId', season._id).eq('status', 'pending')).take(101);
    const active = await Promise.all(rows.map(async row => { const student = await ctx.db.get(row.studentId); return !!student?.active && student.seasonId === season._id; }));
    return { count: active.filter(Boolean).length, more: rows.length > 100 };
  },
});

export const healthStatus = query({
  args: { studentId: v.id('students') }, returns: v.union(v.literal('confirmed'), v.literal('entered'), v.literal('missing')),
  handler: async (ctx, { studentId }) => healthStatusFor(ctx, await viewer(ctx), studentId),
});

/** Whether a student's health information is confirmed, entered or missing (never the details), for this actor. */
export async function healthStatusFor(ctx: QueryCtx, actor: AppUser, studentId: Id<'students'>) {
    requireRole(actor, 'coach'); const season = await activeSeason(ctx);
    const student = await ctx.db.get(studentId);
    if (!student || student.seasonId !== season._id) throw new ConvexError('This student is no longer in the current season. Reload to see the latest.');
    if (student.consentProfileV2 && student.consentProfileV2CompletedAt !== undefined && student.consentProfileV2ConfirmedBy !== undefined) return 'confirmed' as const;
    const draft = await ctx.db.query('setupDrafts').withIndex('by_studentId', q => q.eq('studentId', studentId)).unique();
    const draftEntered = draft?.seasonId === season._id && (draft.allergies !== undefined || draft.prescriptions !== undefined || draft.insurance !== undefined || draft.physician !== undefined);
    return draftEntered || student.consentProfileV2 !== undefined || student.allergies.state !== 'unknown' || student.medications.state !== 'unknown' ? 'entered' as const : 'missing' as const;
}
import { ConvexError } from "convex/values";
