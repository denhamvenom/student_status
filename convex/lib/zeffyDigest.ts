import type { MutationCtx } from "../_generated/server";

/** Fixed number of digest documents; a check reads at most this many to learn every recorded payment. */
export const ZEFFY_DIGEST_BUCKETS = 64;
/**
 * Limits that keep one digest document well inside Convex's 8192-value array and 1 MiB document limits. A payment that
 * does not fit (full bucket, or an unusually long id) is simply not added, so it keeps going through the per-payment
 * check every run; it is never dropped.
 */
const MAX_ENTRIES = 8000;
const MAX_BUCKET_BYTES = 768 * 1024;
const MAX_ID_LENGTH = 256;
const encoder = new TextEncoder();
/** Upper estimate of one entry's stored size: both strings in UTF-8 plus field names, the number and overhead. */
function entryBytes(e: DigestEntry) { return encoder.encode(e.paymentId).length + encoder.encode(e.campaignId).length + 64; }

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
  if (clean.paymentId.length > MAX_ID_LENGTH || clean.campaignId.length > MAX_ID_LENGTH) { if (doc) await digestForget(ctx, entry.paymentId); return; }
  if (!doc) { await ctx.db.insert("zeffyPaymentDigests", { bucket: zeffyDigestBucket(entry.paymentId), entries: [clean] }); return; }
  const prior = doc.entries.find(e => e.paymentId === entry.paymentId);
  if (prior && prior.amountCents === clean.amountCents && prior.campaignId === clean.campaignId) return;
  const others = doc.entries.filter(e => e.paymentId !== entry.paymentId);
  if (others.length >= MAX_ENTRIES || others.reduce((sum, e) => sum + entryBytes(e), entryBytes(clean)) > MAX_BUCKET_BYTES) { if (prior) await ctx.db.patch(doc._id, { entries: others }); return; }
  await ctx.db.patch(doc._id, { entries: [...others, clean] });
}

/** Drops a payment from the digest so every later check hands it to applyPayment again (used whenever it gets a review item). */
export async function digestForget(ctx: MutationCtx, paymentId: string) {
  const doc = await bucketDoc(ctx, paymentId);
  if (!doc || !doc.entries.some(e => e.paymentId === paymentId)) return;
  await ctx.db.patch(doc._id, { entries: doc.entries.filter(e => e.paymentId !== paymentId) });
}
