import { env, internalAction, action, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { normalizeCalendarEvent } from "./lib/calendarNormalize";
import { chicagoMidnight } from "./lib/calendarDates";
import { hashId, serviceToken } from "./lib/calendarAuth";
import { MAX_UNREADABLE_ENTRIES } from "./calendarState";
import { googleFetch, reconcileLinkedNow, reconcileOneNow, seriesNoticeCollector } from "./eventCalendar";
import { v } from "convex/values";

const RECONCILE_BATCH_LIMIT = 1_000;

async function refreshCalendar(ctx: ActionCtx): Promise<"refreshed" | "skipped" | "failed"> {
    const calendarId = env.TIMECLOCK_CALENDAR_ID;
    const email = env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL;
    const privateKey = env.TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY;
    if (!calendarId || !email || !privateKey) return "failed";
    const now = Date.now();
    const state = await ctx.runMutation(internal.calendarState.begin, { calendarIdHash: await hashId(calendarId), now });
    if (!state) return "skipped";
    // Series meetings changed by this sync (e.g. a Google "all events" edit) get one notice per series, sent at the end.
    const notices = seriesNoticeCollector();
    // Entries skipped because they can't be read. Google sends an entry again only once it changes, so the ones skipped by
    // earlier runs stay listed until a later version of them is read; a full refresh sees every entry and starts afresh.
    const unreadable = new Set(state.unreadableEntries);
    if (!state.syncToken) unreadable.clear();
    try {
      const token = await serviceToken(email, privateKey);
      let pageToken: string | undefined;
      let syncToken: string | undefined;
      let attemptedFullRetry = false;
      let priorToken = state.syncToken;
      let pages = 0;
      while (true) {
        const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
        url.searchParams.set("singleEvents", "true");
        url.searchParams.set("showDeleted", "true");
        url.searchParams.set("maxResults", "2500");
        if (priorToken) url.searchParams.set("syncToken", priorToken);
        else url.searchParams.set("timeMin", new Date(now - 60 * 86_400_000).toISOString());
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const response = await googleFetch(url, { headers: { authorization: `Bearer ${token}` } });
        if (response.status === 410 && priorToken && !attemptedFullRetry) {
          priorToken = undefined; pageToken = undefined; attemptedFullRetry = true; pages = 0; unreadable.clear(); continue;
        }
        if (!response.ok) throw new Error(`Calendar events request failed (${response.status})`);
        const data: unknown = await response.json();
        if (!data || typeof data !== "object") throw new Error("Calendar events response was invalid");
        const payload = data as { items?: unknown; nextPageToken?: unknown; nextSyncToken?: unknown };
        const items = payload.items === undefined ? [] : payload.items;
        if (!Array.isArray(items)) throw new Error("Calendar events list was invalid");
        for (const item of items) {
          if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Calendar event was invalid");
          // Without an id nobody can tell which entry this is, so the page itself is broken.
          const id = (item as Record<string, unknown>).id;
          if (typeof id !== "string" || !id) throw new Error("Calendar event was invalid");
          const event = normalizeCalendarEvent(item as Record<string, unknown>, now, state.generation);
          if (!event) {
            unreadable.add(id);
            // Only a full refresh looks for missing entries.
            if (!priorToken) await ctx.runMutation(internal.timeclock.keepUnreadableOccurrence, { sourceKey: id, generation: state.generation });
            continue;
          }
          unreadable.delete(id);
          await ctx.runMutation(internal.timeclock.applyCalendarOccurrence, event);
          if (event.cancelled && event.providerUpdatedAt === undefined) await reconcileOneNow(ctx, event.sourceKey, notices);
          else notices.add(await ctx.runMutation(internal.eventCalendar.applyObserved, { deferSeriesNotice: true, eventId: event.sourceKey, title: event.title, location: typeof (item as Record<string, unknown>).location === "string" ? (item as Record<string, unknown>).location as string : "", start: event.scheduledStart ?? (event.allDayStartDate ? chicagoMidnight(event.allDayStartDate) : undefined), end: event.scheduledEnd ?? (event.allDayEndDate ? chicagoMidnight(event.allDayEndDate) : undefined), allDay: event.allDay, allDayStartDate: event.allDayStartDate, allDayEndDate: event.allDayEndDate, recurring: !!event.recurringEventId, cancelled: event.cancelled, etag: event.providerVersion, providerUpdatedAt: event.providerUpdatedAt, description: typeof (item as Record<string, unknown>).description === "string" ? (item as Record<string, unknown>).description as string : "" }));
        }
        pageToken = typeof payload.nextPageToken === "string" ? payload.nextPageToken : undefined;
        syncToken = typeof payload.nextSyncToken === "string" ? payload.nextSyncToken : undefined;
        if (++pages > 20) throw new Error("Calendar sync exceeded its page limit");
        if (!pageToken) break;
      }
      if (!syncToken) throw new Error("Calendar did not return a sync token");
      if (!state.syncToken || attemptedFullRetry) {
        // Reconciliation reads only the active season's open calendar rows (100 per batch). The cap is a guard against
        // a stuck cursor, far above a season's rows (a full sync itself stops at 20 pages of 2,500 items).
        // The first batch pins the season; a season change between batches ends this refresh as superseded.
        let cursor: string | null = null;
        let seasonId: Id<"seasons"> | undefined;
        for (let batch = 0; batch < RECONCILE_BATCH_LIMIT; batch++) {
          const progress: { continueCursor: string | null; isDone: boolean; seasonId: Id<"seasons"> } = await ctx.runMutation(internal.timeclock.reconcileCalendarGeneration, { generation: state.generation, cursor, windowStart: now - 60 * 86_400_000, seasonId });
          if (progress.isDone) break;
          if (!progress.continueCursor || batch === RECONCILE_BATCH_LIMIT - 1) throw new Error("Calendar reconciliation exceeded its batch limit");
          cursor = progress.continueCursor;
          seasonId = progress.seasonId;
        }
        await reconcileLinkedNow(ctx, notices, unreadable);
      }
      await notices.flush(ctx);
      // Cut here too: a flood of them would be more than one Convex argument can hold.
      await ctx.runMutation(internal.calendarState.finish, { generation: state.generation, now: Date.now(), syncToken, unreadableEntries: [...unreadable].slice(0, MAX_UNREADABLE_ENTRIES) });
      return "refreshed";
    } catch (error) {
      const message = error instanceof Error && /^(Calendar (?:token request failed|events request failed|events response was invalid|events list was invalid|event was invalid|did not return a sync token|sync exceeded its page limit|reconciliation exceeded its batch limit))/.test(error.message)
        ? error.message : "Calendar authentication or synchronization failed";
      // Changes applied before the failure are saved; their series still get their one notice.
      await notices.flush(ctx);
      await ctx.runMutation(internal.calendarState.finish, { generation: state.generation, now: Date.now(), error: message });
      return "failed";
    }
}

/** VenomTime's own rows for the events coming up (timeclock.alignUpcomingEvents). After the refresh, whatever became of it. */
async function alignUpcoming(ctx: ActionCtx) {
  try {
    const from = Date.now();
    let cursor: string | null = null;
    // 50 events per batch; the cap only guards a stuck cursor.
    for (let batch = 0; batch < 40; batch++) {
      const page: { cursor: string; isDone: boolean } = await ctx.runMutation(internal.timeclock.alignUpcomingEvents, { from, cursor });
      if (page.isDone) return;
      cursor = page.cursor;
    }
  } catch (error) { console.error("Upcoming events could not be checked for VenomTime.", error instanceof Error ? error.message : "unknown error"); }
}

export const refresh = internalAction({
  args: {}, returns: v.null(),
  handler: async ctx => {
    try { await refreshCalendar(ctx); } finally { await alignUpcoming(ctx); }
    return null;
  },
});

export const refreshNow = action({
  args: {}, returns: v.object({ status: v.union(v.literal("refreshed"), v.literal("skipped"), v.literal("failed")) }),
  handler: async ctx => {
    await ctx.runQuery(internal.calendarState.requireOperator, {});
    try { return { status: await refreshCalendar(ctx) }; }
    catch { return { status: "failed" as const }; }
    finally { await alignUpcoming(ctx); }
  },
});
