import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  ASSISTANT_ALERT_PAUSE_MULTIPLIER, ASSISTANT_ALERT_QUIET_DAYS, ASSISTANT_ALERT_READS_PER_DAY, ASSISTANT_ALERT_REFUSALS_PER_HOUR, ASSISTANT_ALERT_REQUESTS_PER_DAY, ASSISTANT_KEYS_PATH, DAY_MS,
  type AssistantAlertKind,
} from "../../shared/assistant-keys";
import { audit } from "./access";
import { notifyUsers } from "./notify";

/**
 * Unusual-use alerts for assistant keys (owner decision, December 3, 2026). Everything here is cheap and bounded: reads are
 * counted from the key's own audit rows (stopping at the window's start), requests from the key's own request rows, and
 * refusals from one counter on the key row. Alert text never names students.
 */

type Key = Doc<"assistantKeys">;
const HOUR_MS = 60 * 60 * 1000;

/** What a key did recently. */
export type UsageStats = { reads: number; refusals: number; requests: number };
export type AlertTrip = { kind: AssistantAlertKind; count: number; severe: boolean };

/** Reads or refusals at this many times the alert level pause the key (the refusals level is per hour). */
export const ASSISTANT_PAUSE_READS = ASSISTANT_ALERT_READS_PER_DAY * ASSISTANT_ALERT_PAUSE_MULTIPLIER;
export const ASSISTANT_PAUSE_REFUSALS = ASSISTANT_ALERT_REFUSALS_PER_HOUR * ASSISTANT_ALERT_PAUSE_MULTIPLIER;
/** Most request rows looked at for one key (well above the alert level). */
const REQUEST_SCAN = 100;

/** Which alerts this much use trips. Pure. A level is tripped when the count reaches it ("500 reads" trips at 500). */
export function tripsFor(stats: UsageStats): AlertTrip[] {
  const trips: AlertTrip[] = [];
  if (stats.reads >= ASSISTANT_ALERT_READS_PER_DAY) trips.push({ kind: "manyReads", count: stats.reads, severe: stats.reads >= ASSISTANT_PAUSE_READS });
  if (stats.refusals >= ASSISTANT_ALERT_REFUSALS_PER_HOUR) trips.push({ kind: "refusals", count: stats.refusals, severe: stats.refusals >= ASSISTANT_PAUSE_REFUSALS });
  if (stats.requests >= ASSISTANT_ALERT_REQUESTS_PER_DAY) trips.push({ kind: "manyRequests", count: stats.requests, severe: false });
  return trips;
}

const times = (n: number) => (n === 1 ? "1 time" : `${n} times`);

/** The sentence shown in the key's Recent activity. */
export function alertActivityText(kind: AssistantAlertKind, count: number, autoPaused: boolean): string {
  const paused = autoPaused ? " Venom Status paused the key." : "";
  switch (kind) {
    case "manyReads": return `Unusually many reads: ${count} in the last day.${paused}`;
    case "refusals": return `Repeated refusals: ${count} refused calls in the last hour.${paused}`;
    case "afterQuiet": return `Used again after ${count} days without use.`;
    case "manyRequests": return `Unusually many requests for approval: ${count} in the last day.`;
  }
}

function notification(kind: AssistantAlertKind, count: number, keyName: string, autoPaused: boolean): { title: string; body: string } {
  const next = "Pause or revoke it on Admin → Assistant keys if this wasn’t you.";
  if (autoPaused) {
    const because = kind === "manyReads" ? `it made ${count} reads in the last day` : `it was refused ${times(count)} in the last hour`;
    return { title: "Assistant key paused", body: `We paused your assistant key “${keyName}” because ${because}. It won’t work until a Coach resumes it on Admin → Assistant keys.` };
  }
  switch (kind) {
    case "manyReads": return { title: "Unusual assistant key use", body: `Your assistant key “${keyName}” made ${count} reads in the last day. ${next}` };
    case "refusals": return { title: "Unusual assistant key use", body: `Your assistant key “${keyName}” was refused ${times(count)} in the last hour. It may be set up wrong, or someone else may have it. ${next}` };
    case "afterQuiet": return { title: "Unusual assistant key use", body: `Your assistant key “${keyName}” was used today after ${count} days without use. ${next}` };
    case "manyRequests": return { title: "Unusual assistant key use", body: `Your assistant key “${keyName}” asked for approval ${count} times in the last day. Review the requests on Admin → Assistant keys.` };
  }
}

/** Reads the key made since `since`, counted from its audit rows newest first, stopping at the window's start (and at the pause level). */
async function countReads(ctx: MutationCtx, keyId: Id<"assistantKeys">, since: number) {
  let reads = 0;
  const rows = ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "assistantKeys").eq("entityId", keyId)).order("desc");
  for await (const row of rows) {
    if (row.at < since) break;
    if (row.action === "assistantRead") reads += 1;
    if (reads >= ASSISTANT_PAUSE_READS) break;
  }
  return reads;
}

/** Requests sent for approval since `since` (changes made right away are not counted). */
async function countRequests(ctx: MutationCtx, keyId: Id<"assistantKeys">, since: number) {
  const rows = await ctx.db.query("assistantRequests").withIndex("by_keyId_and_createdAt", q => q.eq("keyId", keyId).gte("createdAt", since)).order("desc").take(REQUEST_SCAN);
  return rows.filter(row => row.status !== "done").length;
}

/** Refusals in the current or the previous clock hour: the counter holds one hour at a time, so the hourly check never misses a full one. */
function recentRefusals(key: Key, now: number) {
  return key.refusalHour !== undefined && key.refusalHour >= now - 2 * HOUR_MS ? key.refusalCount ?? 0 : 0;
}

export async function usageStats(ctx: MutationCtx, key: Key, now: number): Promise<UsageStats> {
  const since = Math.max(now - DAY_MS, key.usageCheckedFrom ?? 0);
  return { reads: await countReads(ctx, key._id, since), refusals: recentRefusals(key, now), requests: await countRequests(ctx, key._id, since) };
}

/**
 * Tells the owning Coach, once per key per kind per day, and records the alert for the key's Recent activity. A severe trip
 * (`pause`) also pauses the key, and is always recorded and told, because it is a new event.
 */
export async function raiseAlert(ctx: MutationCtx, key: Key, coach: Doc<"appUsers">, trip: AlertTrip, now: number, pause: boolean) {
  if (!pause) {
    const recent = await ctx.db.query("assistantAlerts").withIndex("by_keyId_and_kind_and_createdAt", q => q.eq("keyId", key._id).eq("kind", trip.kind).gte("createdAt", now - DAY_MS)).first();
    if (recent) return false;
  }
  await ctx.db.insert("assistantAlerts", { keyId: key._id, coachId: coach._id, kind: trip.kind, message: alertActivityText(trip.kind, trip.count, pause), autoPaused: pause, createdAt: now });
  if (pause) {
    const reason = trip.kind === "manyReads" ? `It made ${trip.count} reads in the last day.` : `It was refused ${times(trip.count)} in the last hour.`;
    await ctx.db.patch(key._id, { pausedAt: now, pausedBy: undefined, pausedReason: reason });
    // A system action: the audit table needs an actor, so the owning Coach is recorded, but the distinct action, the "by" and the reason say Venom Status did it.
    await audit(ctx, coach, "assistantKeys", key._id, "autoPauseAssistantKey", null, { pausedAt: now, automatic: true, by: "Venom Status", reason, kind: trip.kind, count: trip.count }, "Paused automatically by Venom Status");
  }
  const text = notification(trip.kind, trip.count, key.name, pause);
  // Lock-screen text: the key's name and a count only, never student names.
  await notifyUsers(ctx, { userIds: [coach._id], title: text.title, body: text.body, url: ASSISTANT_KEYS_PATH, category: "staff", urgent: pause });
  return true;
}

/** The key and its Coach, if the key can still be checked: working, not paused, owned by an active Coach. */
export async function checkableKey(ctx: MutationCtx, keyId: Id<"assistantKeys">, now: number) {
  const key = await ctx.db.get(keyId);
  if (!key || key.revokedAt !== undefined || key.pausedAt !== undefined || key.expiresAt <= now) return null;
  const coach = await ctx.db.get(key.coachId);
  if (!coach?.active || coach.role !== "coach") return null;
  return { key, coach };
}

/** One key's hourly check: counts its recent use and raises whatever alerts it tripped. A severe trip pauses the key and is the only alert then told. */
export async function checkKeyUsage(ctx: MutationCtx, keyId: Id<"assistantKeys">, now: number) {
  const found = await checkableKey(ctx, keyId, now);
  if (!found) return;
  const trips = tripsFor(await usageStats(ctx, found.key, now));
  const pausing = trips.find(trip => trip.severe);
  if (pausing) { await raiseAlert(ctx, found.key, found.coach, pausing, now, true); return; }
  for (const trip of trips) await raiseAlert(ctx, found.key, found.coach, trip, now, false);
}

/** A first use after a long quiet period. Called with the key as it was before this use refreshed lastUsedAt. */
export async function noteUseAfterQuiet(ctx: MutationCtx, key: Key, coach: Doc<"appUsers">, now: number) {
  const days = Math.floor((now - (key.lastUsedAt ?? key.createdAt)) / DAY_MS);
  if (days < ASSISTANT_ALERT_QUIET_DAYS) return;
  await raiseAlert(ctx, key, coach, { kind: "afterQuiet", count: days, severe: false }, now, false);
}

/**
 * Counts one refused call (401, 403 or 422) in the key's hourly counter (one patch, no row per refusal). At the pause
 * level in one hour the key is paused right away, the same way the hourly check pauses it.
 */
export async function countRefusal(ctx: MutationCtx, keyId: Id<"assistantKeys">, now: number) {
  const key = await ctx.db.get(keyId);
  if (!key) return;
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const count = key.refusalHour === hour ? (key.refusalCount ?? 0) + 1 : 1;
  await ctx.db.patch(key._id, { refusalHour: hour, refusalCount: count });
  if (count < ASSISTANT_PAUSE_REFUSALS) return;
  const found = await checkableKey(ctx, keyId, now);
  if (found) await raiseAlert(ctx, found.key, found.coach, { kind: "refusals", count, severe: true }, now, true);
}

/**
 * Counts one read in the key's per-hour counters and, when the last 24 hours reach the pause level, pauses the key right
 * away (same pause, notice and audit as the hourly check). Bounded: one patch and at most 25 small entries.
 */
export async function countRead(ctx: MutationCtx, key: Key, coach: Doc<"appUsers">, now: number) {
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const kept = (key.readHours ?? []).filter(entry => entry.hour + HOUR_MS > now - DAY_MS && entry.hour !== hour);
  const current = (key.readHours ?? []).find(entry => entry.hour === hour)?.count ?? 0;
  const readHours = [...kept, { hour, count: current + 1 }];
  await ctx.db.patch(key._id, { readHours });
  const reads = readHours.reduce((sum, entry) => sum + entry.count, 0);
  if (reads >= ASSISTANT_PAUSE_READS && key.pausedAt === undefined) await raiseAlert(ctx, key, coach, { kind: "manyReads", count: reads, severe: true }, now, true);
}
