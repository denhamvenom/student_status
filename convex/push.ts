import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { viewer as requireViewer } from "./lib/access";
import { categoriesForUser } from "./lib/notificationCategories";
import { viewerOrNull } from "./lib/notify";
import { isAllowedPushEndpoint } from "./lib/pushEndpoint";

const MAX_SUBSCRIPTIONS_PER_USER = 10;
const MAX_ENDPOINT = 1000;
const MAX_KEY = 200;
const MAX_LABEL = 80;
const MAX_BADGE = 99;
// Statuses a queued send may still resolve; "digest" rows carry the summary push result.
const IN_FLIGHT = new Set<string>(["pending", "deferred", "digest"]);
const STUCK_CHECK_MS = 15 * 60 * 1000;

export function vapidConfigured() {
  return !!(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim() && env.VAPID_SUBJECT?.trim());
}

/** One notification's push, ready for the Node action; null when it needs no push (its row is then already final). */
async function preparePush(ctx: MutationCtx, notificationId: Id<"notifications">, configured: boolean) {
  const notification = await ctx.db.get(notificationId);
  if (!notification || (notification.pushStatus !== "pending" && notification.pushStatus !== "deferred")) return null;
  const skip = async () => { await ctx.db.patch(notification._id, { pushStatus: "skipped" }); return null; };
  if (!configured) return await skip();
  // The account or its preferences may have changed since this was queued (quiet hours defer up to a day).
  const user = await ctx.db.get(notification.userId);
  const prefs = user ? await ctx.db.query("notificationPreferences").withIndex("by_userId", q => q.eq("userId", user._id)).unique() : null;
  if (!user || !user.active || !categoriesForUser(user).includes(notification.category) || prefs?.disabledCategories.includes(notification.category)) return await skip();
  const subscriptions = await ctx.db.query("pushSubscriptions").withIndex("by_userId", q => q.eq("userId", notification.userId)).take(MAX_SUBSCRIPTIONS_PER_USER);
  if (!subscriptions.length) return await skip();
  const unread = await ctx.db.query("notifications").withIndex("by_userId_and_readAt", q => q.eq("userId", notification.userId).eq("readAt", undefined)).take(MAX_BADGE + 1);
  return {
    notificationId: notification._id,
    urgent: notification.urgent,
    subscriptions: subscriptions.map(({ endpoint, p256dh, auth }) => ({ endpoint, p256dh, auth })),
    payload: { title: notification.title, body: notification.body, url: notification.url, category: notification.category, tag: `${notification.category}-${notification._id}`, badgeCount: Math.min(unread.length, MAX_BADGE), notificationId: notification._id },
  };
}

/** Checks every notification again, then hands the network calls to one Node action, with one stuck check for the batch. */
async function deliverNotifications(ctx: MutationCtx, notificationIds: Id<"notifications">[]) {
  const configured = vapidConfigured();
  if (!configured) console.warn("Web Push is not configured (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT); notifications stay in the inbox only.");
  const items = [];
  for (const notificationId of new Set(notificationIds)) {
    try {
      const item = await preparePush(ctx, notificationId, configured);
      if (item) items.push(item);
    } catch (error) {
      // One person's bad data must not stop the others in the batch.
      console.error(`Push for notification ${notificationId} could not be prepared: ${error instanceof Error ? error.message : "unknown error"}`);
      await ctx.db.patch(notificationId, { pushStatus: "failed" });
    }
  }
  if (!items.length) return;
  await ctx.scheduler.runAfter(0, internal.pushNode.sendBatch, { items });
  await ctx.scheduler.runAfter(STUCK_CHECK_MS, internal.push.failIfStuckBatch, { notificationIds: items.map(item => item.notificationId) });
}

/** Push delivery for up to one batch of notifications (notifyUsers sizes the batch). */
export const deliverBatch = internalMutation({
  args: { notificationIds: v.array(v.id("notifications")) }, returns: v.null(),
  handler: async (ctx, args) => {
    await deliverNotifications(ctx, args.notificationIds);
    return null;
  },
});

/** Kept for jobs scheduled before the batch release of December 2026 (quiet hours hold them up to a day). New code uses deliverBatch. */
export const deliver = internalMutation({
  args: { notificationId: v.id("notifications") }, returns: v.null(),
  handler: async (ctx, args) => {
    await deliverNotifications(ctx, [args.notificationId]);
    return null;
  },
});

/**
 * Digest summary push: no new inbox row. `notificationId` is one of the user's digest inbox rows in this category;
 * it carries the push result (sent/failed) and the tap target. Returns false when nothing was scheduled.
 */
export async function scheduleSummaryPush(ctx: MutationCtx, args: { notificationId: Id<"notifications">; title: string; body: string; url: string }): Promise<boolean> {
  const notification = await ctx.db.get(args.notificationId);
  if (!notification) return false;
  const skip = async () => { if (notification.pushStatus === "digest") await ctx.db.patch(notification._id, { pushStatus: "skipped" }); return false; };
  if (!vapidConfigured()) return await skip();
  const user = await ctx.db.get(notification.userId);
  const prefs = user ? await ctx.db.query("notificationPreferences").withIndex("by_userId", q => q.eq("userId", user._id)).unique() : null;
  if (!user || !user.active || !categoriesForUser(user).includes(notification.category) || prefs?.disabledCategories.includes(notification.category)) return await skip();
  const subscriptions = await ctx.db.query("pushSubscriptions").withIndex("by_userId", q => q.eq("userId", user._id)).take(MAX_SUBSCRIPTIONS_PER_USER);
  if (!subscriptions.length) return await skip();
  const unread = await ctx.db.query("notifications").withIndex("by_userId_and_readAt", q => q.eq("userId", user._id).eq("readAt", undefined)).take(MAX_BADGE + 1);
  await ctx.scheduler.runAfter(0, internal.pushNode.send, {
    notificationId: notification._id,
    urgent: false,
    subscriptions: subscriptions.map(({ endpoint, p256dh, auth }) => ({ endpoint, p256dh, auth })),
    payload: { title: args.title, body: args.body, url: args.url, category: notification.category, tag: `${notification.category}-digest`, badgeCount: Math.min(unread.length, MAX_BADGE), notificationId: notification._id },
  });
  await ctx.scheduler.runAfter(STUCK_CHECK_MS, internal.push.failIfStuck, { notificationId: notification._id });
  return true;
}

const pushResult = { notificationId: v.id("notifications"), succeededEndpoints: v.array(v.string()) };

async function recordResult(ctx: MutationCtx, result: { notificationId: Id<"notifications">; succeededEndpoints: string[] }) {
  const now = Date.now();
  for (const endpoint of result.succeededEndpoints) {
    const subscription = await ctx.db.query("pushSubscriptions").withIndex("by_endpoint", q => q.eq("endpoint", endpoint)).first();
    if (subscription) await ctx.db.patch(subscription._id, { lastSuccessAt: now });
  }
  const notification = await ctx.db.get(result.notificationId);
  // Only an in-flight row (or a stuck-check "failed" whose send reported late) moves to a final state; never overwrite skipped/sent.
  if (notification && (IN_FLIGHT.has(notification.pushStatus) || (notification.pushStatus === "failed" && result.succeededEndpoints.length))) {
    await ctx.db.patch(notification._id, result.succeededEndpoints.length ? { pushStatus: "sent", pushedAt: now } : { pushStatus: "failed" });
  }
}

async function removeEndpoint(ctx: MutationCtx, endpoint: string) {
  for (const row of await ctx.db.query("pushSubscriptions").withIndex("by_endpoint", q => q.eq("endpoint", endpoint)).take(10)) await ctx.db.delete(row._id);
}

async function failStuck(ctx: MutationCtx, notificationId: Id<"notifications">) {
  const notification = await ctx.db.get(notificationId);
  if (notification && IN_FLIGHT.has(notification.pushStatus)) await ctx.db.patch(notification._id, { pushStatus: "failed" });
}

/** The outcome of one Node action: each notification's result, and the devices whose push service said they are gone. */
export const markPushedBatch = internalMutation({
  args: { results: v.array(v.object(pushResult)), deadEndpoints: v.array(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    for (const endpoint of args.deadEndpoints) await removeEndpoint(ctx, endpoint);
    for (const result of args.results) await recordResult(ctx, result);
    return null;
  },
});

/** Scheduled `STUCK_CHECK_MS` after a send was queued: rows whose send never reported back end honestly as failed. No re-send (a late success could double-notify). */
export const failIfStuckBatch = internalMutation({
  args: { notificationIds: v.array(v.id("notifications")) }, returns: v.null(),
  handler: async (ctx, args) => {
    for (const notificationId of args.notificationIds) await failStuck(ctx, notificationId);
    return null;
  },
});

/** The same stuck check for one digest summary push (and for jobs scheduled before the batch release of December 2026). */
export const failIfStuck = internalMutation({
  args: { notificationId: v.id("notifications") }, returns: v.null(),
  handler: async (ctx, args) => {
    await failStuck(ctx, args.notificationId);
    return null;
  },
});

/** Kept for sends that were already running at the batch release of December 2026. New code uses markPushedBatch. */
export const markPushed = internalMutation({
  args: pushResult, returns: v.null(),
  handler: async (ctx, args) => {
    await recordResult(ctx, args);
    return null;
  },
});

/** Kept for sends that were already running at the batch release of December 2026. New code uses markPushedBatch. */
export const removeSubscriptionByEndpoint = internalMutation({
  args: { endpoint: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    await removeEndpoint(ctx, args.endpoint);
    return null;
  },
});

export const getVapidPublicKey = query({
  args: {}, returns: v.union(v.string(), v.null()),
  handler: async ctx => {
    await requireViewer(ctx);
    return vapidConfigured() ? env.VAPID_PUBLIC_KEY!.trim() : null;
  },
});

export const saveSubscription = mutation({
  args: { endpoint: v.string(), p256dh: v.string(), auth: v.string(), deviceLabel: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const endpoint = args.endpoint.trim();
    const deviceLabel = args.deviceLabel.trim().slice(0, MAX_LABEL) || "This device";
    if (!isAllowedPushEndpoint(endpoint) || endpoint.length > MAX_ENDPOINT || !args.p256dh || args.p256dh.length > MAX_KEY || !args.auth || args.auth.length > MAX_KEY) throw new ConvexError("This device sent an invalid notification subscription. Turn notifications off and on again.");
    const existing = await ctx.db.query("pushSubscriptions").withIndex("by_endpoint", q => q.eq("endpoint", endpoint)).first();
    if (existing?.userId === user._id) {
      await ctx.db.patch(existing._id, { p256dh: args.p256dh, auth: args.auth, deviceLabel });
      return null;
    }
    // A new device, or a shared device moving to this account, counts toward this account's cap.
    const mine = await ctx.db.query("pushSubscriptions").withIndex("by_userId", q => q.eq("userId", user._id)).take(MAX_SUBSCRIPTIONS_PER_USER);
    if (mine.length >= MAX_SUBSCRIPTIONS_PER_USER) throw new ConvexError("This account already has the maximum number of notification devices. Remove one in Notification settings first.");
    if (existing) await ctx.db.patch(existing._id, { userId: user._id, p256dh: args.p256dh, auth: args.auth, deviceLabel, createdAt: Date.now(), lastSuccessAt: undefined });
    else await ctx.db.insert("pushSubscriptions", { userId: user._id, endpoint, p256dh: args.p256dh, auth: args.auth, deviceLabel, createdAt: Date.now() });
    return null;
  },
});

export const deleteSubscription = mutation({
  args: { endpoint: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const row = await ctx.db.query("pushSubscriptions").withIndex("by_endpoint", q => q.eq("endpoint", args.endpoint.trim())).first();
    if (row && row.userId === user._id) await ctx.db.delete(row._id);
    return null;
  },
});

export const deleteSubscriptionById = mutation({
  args: { subscriptionId: v.id("pushSubscriptions") }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const row = await ctx.db.get(args.subscriptionId);
    if (row && row.userId === user._id) await ctx.db.delete(row._id);
    return null;
  },
});

/** `currentEndpoint` only marks which row is this browser; the raw endpoint is never returned. */
export const listMySubscriptions = query({
  args: { currentEndpoint: v.optional(v.string()) },
  returns: v.array(v.object({ _id: v.id("pushSubscriptions"), deviceLabel: v.string(), createdAt: v.number(), lastSuccessAt: v.union(v.number(), v.null()), isThisDevice: v.boolean() })),
  handler: async (ctx, args) => {
    const user = await viewerOrNull(ctx);
    if (!user) return [];
    const rows = await ctx.db.query("pushSubscriptions").withIndex("by_userId", q => q.eq("userId", user._id)).take(MAX_SUBSCRIPTIONS_PER_USER);
    return rows.map(row => ({ _id: row._id, deviceLabel: row.deviceLabel, createdAt: row.createdAt, lastSuccessAt: row.lastSuccessAt ?? null, isThisDevice: args.currentEndpoint !== undefined && row.endpoint === args.currentEndpoint }));
  },
});
