import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { canonicalZeffyUrl } from "./zeffy";

/**
 * The value stored in students.fundraiserLinkKey for a fundraiser link: the canonical Zeffy page address, "" for a
 * link that is not a Zeffy fundraising page, and undefined when there is no link. Every writer of fundraiserUrl must
 * store this beside it so the by_fundraiserLinkKey_and_fundraiserUrl index finds a page's student without a scan.
 */
export function zeffyLinkKey(url: string | undefined): string | undefined {
  return url === undefined ? undefined : canonicalZeffyUrl(url) ?? "";
}

/** Per-transaction memo so a batch reads the not-yet-keyed linked students and the active season once, not once per payment. */
export type LinkCache = { legacy?: Doc<"students">[]; season?: Doc<"seasons"> };

/**
 * Students whose saved link was written before fundraiserLinkKey existed: they have a link but no key. Only those rows
 * are read (never students without a link), and the list shrinks as links are saved again. No backfill is required.
 */
async function legacyLinked(ctx: QueryCtx | MutationCtx, cache: LinkCache) {
  if (!cache.legacy) {
    const rows: Doc<"students">[] = [];
    for await (const student of ctx.db.query("students").withIndex("by_fundraiserLinkKey_and_fundraiserUrl", q => q.eq("fundraiserLinkKey", undefined).gte("fundraiserUrl", ""))) rows.push(student);
    cache.legacy = rows;
  }
  return cache.legacy;
}

/**
 * Students (any season) whose fundraiser link points at this canonical Zeffy page, the same set the old full-table
 * filter `canonicalZeffyUrl(s.fundraiserUrl) === canonical` produced. Callers only need "none, one, or more than one",
 * so at most two keyed rows are read.
 */
export async function studentsLinkedTo(ctx: QueryCtx | MutationCtx, canonical: string, cache: LinkCache): Promise<Doc<"students">[]> {
  const keyed = await ctx.db.query("students").withIndex("by_fundraiserLinkKey_and_fundraiserUrl", q => q.eq("fundraiserLinkKey", canonical)).take(2);
  const legacy = (await legacyLinked(ctx, cache)).filter(student => canonicalZeffyUrl(student.fundraiserUrl ?? "") === canonical);
  return [...keyed, ...legacy];
}
