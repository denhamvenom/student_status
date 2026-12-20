import type { MutationCtx } from "../_generated/server";

/** Fixed number of digest documents; a check reads at most this many to learn every recorded payment. */
export const ZEFFY_DIGEST_BUCKETS = 64;
/** Convex arrays hold at most 8192 values. A full bucket just stops taking entries, so those payments go back to the per-payment check. */
const MAX_ENTRIES = 8000;

export type DigestEntry = { paymentId: string; amountCents: number; campaignId: string };

export function zeffyDigestBucket(paymentId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < paymentId.length; i++) { hash ^= paymentId.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash % ZEFFY_DIGEST_BUCKETS;
}

async function bucketDoc(ctx: MutationCtx, paymentId: string) {
  return ctx.db.query("zeffyPaymentDigests").withIndex("by_bucket", q => q.eq("bucket", zeffyDigestBucket(paymentId))).unique();
}

/** Call only right after a zeffyPayments row is confirmed with these values and its payment review item is cleared. */
export async function digestRecord(ctx: MutationCtx, entry: DigestEntry) {
  const doc = await bucketDoc(ctx, entry.paymentId);
  const clean = { paymentId: entry.paymentId, amountCents: entry.amountCents, campaignId: entry.campaignId };
  if (!doc) { await ctx.db.insert("zeffyPaymentDigests", { bucket: zeffyDigestBucket(entry.paymentId), entries: [clean] }); return; }
  const prior = doc.entries.find(e => e.paymentId === entry.paymentId);
  if (prior && prior.amountCents === clean.amountCents && prior.campaignId === clean.campaignId) return;
  const others = doc.entries.filter(e => e.paymentId !== entry.paymentId);
  if (others.length >= MAX_ENTRIES) { if (prior) await ctx.db.patch(doc._id, { entries: others }); return; }
  await ctx.db.patch(doc._id, { entries: [...others, clean] });
}

/** Drops a payment from the digest so every later check hands it to applyPayment again (used whenever it gets a review item). */
export async function digestForget(ctx: MutationCtx, paymentId: string) {
  const doc = await bucketDoc(ctx, paymentId);
  if (!doc || !doc.entries.some(e => e.paymentId === paymentId)) return;
  await ctx.db.patch(doc._id, { entries: doc.entries.filter(e => e.paymentId !== paymentId) });
}
