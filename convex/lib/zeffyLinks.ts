import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { canonicalZeffyUrl } from "./zeffy";

/**
 * The value stored in students.fundraiserLinkKey for a fundraiser link: the canonical Zeffy page address, "" for a
 * link that is not a Zeffy fundraising page, and undefined when there is no link. Every writer of fundraiserUrl must
 * store this beside it so the by_fundraiserLinkKey_and_fundraiserUrl index finds a page's student without a scan.
 * If canonicalZeffyUrl's rules ever change, every stored key is stale: clear fundraiserLinkKey on linked students
 * (keyLegacyLinks then re-keys them in bounded batches on the next checks) in the same release.
 */
export function zeffyLinkKey(url: string | undefined): string | undefined {
  return url === undefined ? undefined : canonicalZeffyUrl(url) ?? "";
}

/** Per-transaction memo so a batch reads the not-yet-keyed linked students and the active season once, not once per payment. */
export type LinkCache = { legacy?: Doc<"students">[]; season?: Doc<"seasons"> };

/** Most unkeyed linked students one transaction will read. The Zeffy check keys them first (keyLegacyLinks), so
 * normally there are none; above this the lookup fails safe (the payment goes to review), like the old student cap. */
export const LEGACY_LINK_LIMIT = 500;
/** Unkeyed linked students keyed per keyLegacyLinks call. */
export const KEY_BATCH = 200;

/** Students (any season) with a link but no key, i.e. saved before fundraiserLinkKey existed. */
export function unkeyedLinked(ctx: QueryCtx | MutationCtx) {
  return ctx.db.query("students").withIndex("by_fundraiserLinkKey_and_fundraiserUrl", q => q.eq("fundraiserLinkKey", undefined).gte("fundraiserUrl", ""));
}

async function legacyLinked(ctx: QueryCtx | MutationCtx, cache: LinkCache) {
  if (!cache.legacy) {
    const rows = await unkeyedLinked(ctx).take(LEGACY_LINK_LIMIT + 1);
    if (rows.length > LEGACY_LINK_LIMIT) throw new Error("Student matching exceeds the safe record limit.");
    cache.legacy = rows;
  }
  return cache.legacy;
}

/** Keys up to KEY_BATCH unkeyed linked students from their saved link (idempotent; touches only fundraiserLinkKey). */
export async function keyUnkeyedLinks(ctx: MutationCtx): Promise<{ keyed: number; more: boolean }> {
  const rows = await unkeyedLinked(ctx).take(KEY_BATCH + 1);
  const batch = rows.slice(0, KEY_BATCH);
  for (const student of batch) await ctx.db.patch(student._id, { fundraiserLinkKey: zeffyLinkKey(student.fundraiserUrl) });
  return { keyed: batch.length, more: rows.length > KEY_BATCH };
}

/**
 * Students (any season) whose fundraiser link points at this canonical Zeffy page, the same set the old full-table
 * filter `canonicalZeffyUrl(s.fundraiserUrl) === canonical` produced. Callers only need "none, one, or more than one",
 * so at most two keyed rows are read.
 *
 * `ambiguous` is true when a row is keyed to this page but its saved fundraiserUrl no longer gives this address (a
 * writer changed the link without the key). Such a row stays in `students` and the caller must not credit anyone for
 * the page: dropping the row could hide a real second owner, since at most two keyed rows are read.
 */
export async function studentsLinkedTo(ctx: QueryCtx | MutationCtx, canonical: string, cache: LinkCache): Promise<{ students: Doc<"students">[]; ambiguous: boolean }> {
  const keyed = await ctx.db.query("students").withIndex("by_fundraiserLinkKey_and_fundraiserUrl", q => q.eq("fundraiserLinkKey", canonical)).take(2);
  const ambiguous = keyed.some(student => canonicalZeffyUrl(student.fundraiserUrl ?? "") !== canonical);
  const legacy = (await legacyLinked(ctx, cache)).filter(student => canonicalZeffyUrl(student.fundraiserUrl ?? "") === canonical);
  return { students: [...keyed, ...legacy], ambiguous };
}
