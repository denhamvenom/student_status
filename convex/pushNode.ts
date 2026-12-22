"use node";
import webpush from "web-push";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction, type ActionCtx } from "./_generated/server";
import { isAllowedPushEndpoint } from "./lib/pushEndpoint";
import { notificationCategoryValidator } from "./lib/notificationCategories";

const TTL_SECONDS = 24 * 60 * 60;
const MAX_PAYLOAD_BYTES = 3000;
const MAX_DEVICES = 10;

/** Network calls running at once in a batch. */
const SEND_CONCURRENCY = 20;
/** One silent push service must not hold up the rest: 50 people with 10 devices each stay under 5 minutes, half the action limit. */
const SEND_TIMEOUT_MS = 10_000;

const pushItem = v.object({
  notificationId: v.id("notifications"),
  urgent: v.boolean(),
  subscriptions: v.array(v.object({ endpoint: v.string(), p256dh: v.string(), auth: v.string() })),
  payload: v.object({ title: v.string(), body: v.string(), url: v.string(), category: notificationCategoryValidator, tag: v.string(), badgeCount: v.number(), notificationId: v.id("notifications") }),
});
type PushItem = Infer<typeof pushItem>;

/** Sends every item to its devices and reports once. A device, payload or person that fails never stops the others. */
async function sendItems(ctx: ActionCtx, items: PushItem[]) {
  const results = items.map(item => ({ notificationId: item.notificationId, succeededEndpoints: [] as string[] }));
  const deadEndpoints: string[] = [];
  const publicKey = env.VAPID_PUBLIC_KEY?.trim(), privateKey = env.VAPID_PRIVATE_KEY?.trim(), subject = env.VAPID_SUBJECT?.trim();
  const sends: (() => Promise<void>)[] = [];
  if (!publicKey || !privateKey || !subject) console.warn("Web Push is not configured; skipping send.");
  else items.forEach((item, index) => {
    const body = JSON.stringify(item.payload);
    if (Buffer.byteLength(body) > MAX_PAYLOAD_BYTES) {
      console.warn("Push payload too large; skipping send.");
      return;
    }
    for (const { endpoint, p256dh, auth } of item.subscriptions.slice(0, MAX_DEVICES)) {
      if (!isAllowedPushEndpoint(endpoint)) {
        console.warn("Removing a push subscription with a disallowed endpoint.");
        deadEndpoints.push(endpoint);
        continue;
      }
      sends.push(async () => {
        try {
          await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, body, {
            TTL: TTL_SECONDS, urgency: item.urgent ? "high" : "normal", timeout: SEND_TIMEOUT_MS, vapidDetails: { subject, publicKey, privateKey },
          });
          results[index].succeededEndpoints.push(endpoint);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) deadEndpoints.push(endpoint);
          else console.warn(`Web Push send failed${status ? ` with status ${status}` : ""}.`);
        }
      });
    }
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, sends.length) }, async () => { while (next < sends.length) await sends[next++](); }));
  await ctx.runMutation(internal.push.markPushedBatch, { results, deadEndpoints });
}

export const sendBatch = internalAction({
  args: { items: v.array(pushItem) }, returns: v.null(),
  handler: async (ctx, args) => {
    await sendItems(ctx, args.items);
    return null;
  },
});

/** One notification: the digest summary push (and jobs scheduled before the batch release of December 2026). */
export const send = internalAction({
  args: pushItem.fields, returns: v.null(),
  handler: async (ctx, args) => {
    await sendItems(ctx, [args]);
    return null;
  },
});
