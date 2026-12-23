import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { action, env, internalAction, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { canonicalZeffyUrl, isZeffySlot, paymentSafety, type ZeffyCampaign, type ZeffyPayment } from "./lib/zeffy";

const API = "https://api.zeffy.com/api/v1";
const MAX_PAGES = 100;
const MAX_ITEMS = 10_000;
const requireCoachRef = makeFunctionReference<"query">("zeffy:requireCoach");
const snapshotRef = makeFunctionReference<"query">("zeffy:snapshot");
const beginRef = makeFunctionReference<"mutation">("zeffy:begin");
const finishRef = makeFunctionReference<"mutation">("zeffy:finish");
const applyRef = makeFunctionReference<"mutation">("zeffy:applyPayment");
const missingRef = makeFunctionReference<"mutation">("zeffy:missingCampaign");
const paymentFailureRef = makeFunctionReference<"mutation">("zeffy:paymentFailure");
const captureCampaignsRef = makeFunctionReference<"mutation">("zeffy:captureCampaigns");
const applyPaymentsRef = makeFunctionReference<"mutation">("zeffy:applyPayments");
const activeLinksPageRef = makeFunctionReference<"query">("zeffy:activeLinksPage");
const linkedStudentsRef = makeFunctionReference<"query">("zeffy:linkedStudents");
const digestPageRef = makeFunctionReference<"query">("zeffy:digestPage");
const hasUnkeyedLinksRef = makeFunctionReference<"query">("zeffy:hasUnkeyedLinks");
const keyLegacyLinksRef = makeFunctionReference<"mutation">("zeffy:keyLegacyLinks");
const MAX_DB_PAGES = 1000;
const MAX_KEY_BATCHES = 50;
const CAPTURE_BATCH = 100;
const APPLY_BATCH = 50;
const lookupRef = makeFunctionReference<"query">("zeffy:lookup");
const scheduledActorRef = makeFunctionReference<"query">("zeffy:scheduledActor");
type StudentRow = { id: Id<"students">; seasonId: Id<"seasons">; name: string; url: string | null; revision: number; active: boolean };
type MappingRow = { campaignId: string; canonicalUrl: string; studentId: Id<"students">; seasonId: Id<"seasons"> };
type Snapshot = { activeSeasonId: Id<"seasons">; seasonStartsAt: number; studentsByUrl: Map<string, { students: StudentRow[]; ambiguous: boolean }>; mappings: MappingRow[]; payments: Array<{ paymentId: string; amountCents: number; campaignId: string }> };
type Recorded = Map<string, { amountCents: number; campaignId: string }>;
/** The parts of an action context the sync uses; exported for tests that measure a whole run inside one transaction. */
export type SyncCtx = Pick<ActionCtx, "runQuery" | "runMutation">;

function chunks<T>(items: T[], size: number): T[][] { const out: T[][] = []; for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size)); return out; }

async function allPages<T>(ctx: SyncCtx, ref: typeof digestPageRef, numItems: number): Promise<T[]> {
  const out: T[] = []; let cursor: string | null = null;
  for (let guard = 0; guard < MAX_DB_PAGES; guard++) {
    const page = await ctx.runQuery(ref, { paginationOpts: { numItems, cursor } }) as { page: T[]; isDone: boolean; continueCursor: string };
    out.push(...page.page);
    if (page.isDone) return out;
    cursor = page.continueCursor;
  }
  // Never treat a partial list as complete; the run ends as failed through the normal handling.
  throw new Error("Saved Zeffy data did not finish paging within the page limit.");
}

/** Every recorded payment's id, amount and page, read from the bucketed digest (at most 64 documents). */
async function loadRecorded(ctx: SyncCtx): Promise<Recorded> {
  const recorded: Recorded = new Map();
  for (const bucket of await allPages<Array<{ paymentId: string; amountCents: number; campaignId: string }>>(ctx, digestPageRef, 16)) for (const e of bucket) recorded.set(e.paymentId, { amountCents: e.amountCents, campaignId: e.campaignId });
  return recorded;
}

/** Reads the season, the students linked to the fetched pages (by index), and only the payment records and page links that the fetched Zeffy data refers to. */
async function loadSnapshot(ctx: SyncCtx, campaigns: ZeffyCampaign[], payments: ZeffyPayment[]): Promise<Snapshot> {
  const season = await ctx.runQuery(snapshotRef, {}) as { activeSeasonId: Id<"seasons">; seasonStartsAt: number };
  const mappings = new Map<string, MappingRow>(); const known: Snapshot["payments"] = []; const studentsByUrl = new Map<string, { students: StudentRow[]; ambiguous: boolean }>();
  const urls = [...new Set(campaigns.map(c => canonicalZeffyUrl(c.url)).filter((u): u is string => !!u))];
  for (const chunk of chunks(urls, 100)) for (const row of await ctx.runQuery(linkedStudentsRef, { canonicalUrls: chunk }) as Array<{ canonicalUrl: string; students: StudentRow[]; ambiguous: boolean }>) studentsByUrl.set(row.canonicalUrl, { students: row.students, ambiguous: row.ambiguous });
  // Recorded payments with no open review item are in the digest; only the rest are looked up one by one.
  const recorded = await loadRecorded(ctx);
  for (const payment of payments) { const r = recorded.get(payment.id); if (r) known.push({ paymentId: payment.id, ...r }); }
  const campaignIds = [...new Set([...campaigns.map(c => c.id), ...payments.map(p => p.campaign_id)])];
  const paymentIds = payments.filter(p => !recorded.has(p.id)).map(p => p.id);
  const batches = Math.max(Math.ceil(paymentIds.length / 200), Math.ceil(campaignIds.length / 100), Math.ceil(urls.length / 100));
  const idChunks = chunks(paymentIds, 200), campaignChunks = chunks(campaignIds, 100), urlChunks = chunks(urls, 100);
  for (let i = 0; i < batches; i++) {
    const found = await ctx.runQuery(lookupRef, { paymentIds: idChunks[i] ?? [], campaignIds: campaignChunks[i] ?? [], canonicalUrls: urlChunks[i] ?? [] }) as { payments: Snapshot["payments"]; mappings: MappingRow[] };
    known.push(...found.payments); for (const m of found.mappings) mappings.set(m.campaignId, m);
  }
  return { ...season, studentsByUrl, mappings: [...mappings.values()], payments: known };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Zeffy sent a reply the app couldn't read. Nothing was added. Try Check now again later.");
  return value as Record<string, unknown>;
}

function parseCampaign(value: unknown): ZeffyCampaign {
  const raw = object(value);
  if (typeof raw.id !== "string" || typeof raw.url !== "string" || typeof raw.title !== "string" || typeof raw.category !== "string" || typeof raw.currency !== "string") throw new Error("Zeffy sent a fundraising page the app couldn't read. Nothing was added. Try Check now again later.");
  return { id: raw.id, url: raw.url, title: raw.title, category: raw.category, currency: raw.currency };
}

function parsePayment(value: unknown): ZeffyPayment {
  const raw = object(value);
  if (typeof raw.id !== "string" || typeof raw.created !== "number" || typeof raw.amount !== "number" || typeof raw.currency !== "string" || typeof raw.status !== "string" || typeof raw.type !== "string" || typeof raw.refund_status !== "string" || !Array.isArray(raw.refunds) || typeof raw.campaign_id !== "string" || typeof raw.campaign_type !== "string" || typeof raw.campaign_category !== "string" || !Array.isArray(raw.items)) throw new Error("Zeffy sent a payment the app couldn't read. Nothing was added. Try Check now again later.");
  const items = raw.items.map(value => { const item = object(value); if (typeof item.type !== "string" || typeof item.amount !== "number" || typeof item.currency !== "string") throw new Error("Zeffy sent a payment the app couldn't read. Nothing was added. Try Check now again later."); return { type: item.type, amount: item.amount, currency: item.currency }; });
  return { id: raw.id, created: raw.created, amount: raw.amount, currency: raw.currency, status: raw.status, type: raw.type, refund_status: raw.refund_status, refund_count: raw.refunds.length, has_dispute: raw.dispute !== null, campaign_id: raw.campaign_id, campaign_type: raw.campaign_type, campaign_category: raw.campaign_category, items };
}

async function listAll(path: "campaigns" | "payments"): Promise<unknown[]> {
  const key = env.ZEFFY_API_KEY;
  if (!key) throw new Error("Zeffy isn't connected yet. Ask whoever manages the app to add the Zeffy API key.");
  const all: unknown[] = []; let cursor: string | null = null; const seen = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${API}/${path}`); url.searchParams.set("limit", "100"); if (cursor) url.searchParams.set("starting_after", cursor);
    const response = await fetch(url, { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
    if (!response.ok) throw new Error(`Zeffy didn't respond (${response.status}). Nothing was added. Try Check now again later.`);
    const body = object(await response.json());
    if (body.object !== "list" || !Array.isArray(body.data) || typeof body.has_more !== "boolean" || !(body.next_cursor === null || typeof body.next_cursor === "string")) throw new Error(`Zeffy sent an incomplete list. Nothing was added. Try Check now again later.`);
    if (all.length + body.data.length > MAX_ITEMS) throw new Error(`Zeffy has more records than one check can handle. Nothing was added. Ask whoever manages the app for help.`);
    all.push(...body.data);
    if (!body.has_more) { if (body.next_cursor !== null) throw new Error(`Zeffy sent an incomplete list. Nothing was added. Try Check now again later.`); return all; }
    if (!body.next_cursor || seen.has(body.next_cursor)) throw new Error(`Zeffy sent an incomplete list. Nothing was added. Try Check now again later.`);
    seen.add(body.next_cursor); cursor = body.next_cursor;
  }
  throw new Error(`Zeffy has more records than one check can handle. Nothing was added. Ask whoever manages the app for help.`);
}

/** Every Zeffy campaign and payment, parsed and checked for duplicates. Exported for tests. */
export async function fetchData(): Promise<{ campaigns: ZeffyCampaign[]; payments: ZeffyPayment[] }> {
  const campaigns = (await listAll("campaigns")).map(parseCampaign);
  const payments = (await listAll("payments")).map(parsePayment);
  const ids = new Set<string>();
  for (const campaign of campaigns) { if (ids.has(campaign.id)) throw new Error("Zeffy listed the same fundraising page twice. Nothing was added. Try Check now again later."); ids.add(campaign.id); }
  const paymentIds = new Set<string>();
  for (const payment of payments) { if (paymentIds.has(payment.id)) throw new Error("Zeffy listed the same payment twice. Nothing was added. Try Check now again later."); paymentIds.add(payment.id); }
  return { campaigns, payments };
}

export const preview = action({ args: {}, returns: v.object({ safeToRun: v.boolean(), campaigns: v.array(v.object({ campaignId: v.string(), url: v.string(), title: v.string(), studentId: v.optional(v.id("students")), studentName: v.optional(v.string()), seasonName: v.optional(v.string()), status: v.string() })), paymentCount: v.number(), eligibleCount: v.number(), reviewCount: v.number(), exceptions: v.array(v.object({ code: v.string(), message: v.string(), campaignId: v.optional(v.string()), paymentId: v.optional(v.string()) })), rows: v.array(v.object({ paymentId: v.string(), studentName: v.optional(v.string()), amountCents: v.number(), outcome: v.union(v.literal("eligible"), v.literal("unchanged"), v.literal("review")), message: v.optional(v.string()) })) }), handler: async ctx => {
  await ctx.runQuery(requireCoachRef, {});
  const { campaigns, payments } = await fetchData();
  const snapshot = await loadSnapshot(ctx, campaigns, payments);
  const byId = new Map(campaigns.map(campaign => [campaign.id, campaign]));
  const byPayment = new Map(snapshot.payments.map(payment => [payment.paymentId, payment]));
  const paymentCampaigns = new Set(payments.map(payment => payment.campaign_id));
  const pendingCampaigns = new Set(payments.filter(payment => !byPayment.has(payment.id)).map(payment => payment.campaign_id));
  const exceptions: Array<{ code: string; message: string; campaignId?: string; paymentId?: string }> = [];
  const resolved = new Map<string, { status: string; studentId?: Id<"students">; studentName?: string; unlinked: boolean }>();
  for (const campaign of campaigns) {
    const canonical = canonicalZeffyUrl(campaign.url);
    const found = canonical ? snapshot.studentsByUrl.get(canonical) : undefined;
    const matches = found?.students ?? [];
    const mapping = snapshot.mappings.find(m => m.campaignId === campaign.id);
    const conflict = snapshot.mappings.some(m => m.canonicalUrl === canonical && m.campaignId !== campaign.id);
    const valid = canonical && campaign.category === "PeerToPeerCampaign" && campaign.currency.toLowerCase() === "usd" && !found?.ambiguous && matches.length === 1 && matches[0].active && matches[0].seasonId === snapshot.activeSeasonId && !conflict && (!mapping || mapping.studentId === matches[0].id && mapping.seasonId === matches[0].seasonId && mapping.canonicalUrl === canonical);
    const status = valid ? "matched" : "review";
    const unlinked = !matches.length && !mapping && !conflict;
    resolved.set(campaign.id, { status, studentId: valid ? matches[0].id : undefined, studentName: valid ? matches[0].name : undefined, unlinked });
    if (unlinked && campaign.category === "PeerToPeerCampaign" && pendingCampaigns.has(campaign.id)) exceptions.push({ code: "unlinkedPage", message: `${campaign.title.trim() ? `"${campaign.title.trim().slice(0, 100)}"` : "A fundraising page"} is a peer-to-peer fundraising page in Zeffy that isn't connected to a student. Check in Zeffy whose page it is, then paste its address into that student's link under Student fundraiser links on this page. Donations to it aren't credited until then.`, campaignId: campaign.id });
    if (!valid && !unlinked && (matches.length || mapping || paymentCampaigns.has(campaign.id))) exceptions.push({ code: "linkConflict", message: "This fundraising page isn't linked to exactly one current student. Fix the fundraiser link.", campaignId: campaign.id });
  }
  const rows = payments.map(payment => {
    const campaign = byId.get(payment.campaign_id); const match = resolved.get(payment.campaign_id); const safety = paymentSafety(payment);
    const oldSeason = !!snapshot.mappings.find(m => m.campaignId === payment.campaign_id && m.seasonId !== snapshot.activeSeasonId);
    const posted = byPayment.get(payment.id);
    const changed = !!posted && (posted.amountCents !== payment.amount || posted.campaignId !== payment.campaign_id);
    const skipped = !posted && !!campaign && !!match?.unlinked;
    const outcome = posted ? safety || changed ? "review" as const : "unchanged" as const : skipped || safety === "notSucceeded" ? "unchanged" as const : !campaign || match?.status !== "matched" || safety || oldSeason ? "review" as const : "eligible" as const;
    const message = outcome === "review" ? changed ? "This payment was already credited but changed in Zeffy. Review it." : oldSeason ? "Prior-season donation needs review." : safety ? "Payment needs review in Zeffy." : "Campaign link needs review." : skipped ? campaign?.category === "PeerToPeerCampaign" ? `${campaign?.title.trim() ? `"${campaign.title.trim().slice(0, 100)}"` : "This page"} isn't connected to a student, so no credit will be added. Link it under Student fundraiser links.` : "Team form or other page, not a peer-to-peer fundraising page. Skipped; no review needed." : safety === "notSucceeded" ? "Payment has not succeeded; no credit will be posted." : undefined;
    if (outcome === "review") exceptions.push({ code: changed ? "paymentChanged" : oldSeason ? "oldSeason" : safety ?? "linkConflict", message: message!, campaignId: payment.campaign_id, paymentId: payment.id });
    return { paymentId: payment.id, studentName: match?.studentName, amountCents: payment.amount, outcome, message };
  });
  return { safeToRun: true, campaigns: campaigns.map(c => ({ campaignId: c.id, url: c.url, title: c.title, studentId: resolved.get(c.id)?.studentId, studentName: resolved.get(c.id)?.studentName, status: resolved.get(c.id)?.status ?? "review" })), paymentCount: payments.length, eligibleCount: rows.filter(r => r.outcome === "eligible").length, reviewCount: rows.filter(r => r.outcome === "review").length, exceptions, rows };
} });

/**
 * One Zeffy check. Zeffy still sends every payment, but a payment already recorded with the same amount and page and no
 * refund, dispute or other warning is counted unchanged without a database call (D-5). Everything else goes to
 * applyPayments in batches; that mutation re-checks each payment by id, so a stale or missing digest only costs reads.
 */
export async function sync(ctx: SyncCtx, actorId: Id<"appUsers">, loadZeffy: typeof fetchData = fetchData): Promise<{ started: boolean; reason?: string }> {
  const runId = await ctx.runMutation(beginRef, { actorId }) as Id<"zeffyRuns"> | null;
  if (!runId) return { started: false, reason: "Zeffy checks are off, not set up, or already running." };
  const totals = { credited: 0, unchanged: 0, review: 0 };
  try {
    const { campaigns, payments } = await loadZeffy();
    // Links saved before fundraiserLinkKey existed are keyed here, a bounded batch per transaction, so matching below
    // reads by index. Normally this is only the first check after the release.
    if (await ctx.runQuery(hasUnkeyedLinksRef, {})) for (let i = 0; i < MAX_KEY_BATCHES; i++) if (!(await ctx.runMutation(keyLegacyLinksRef, { runId }) as { more: boolean }).more) break;
    const currentLinks = new Set(await allPages<string>(ctx, activeLinksPageRef, 200));
    const toCapture = campaigns.filter(campaign => currentLinks.has(canonicalZeffyUrl(campaign.url) ?? ""));
    for (const chunk of chunks(toCapture, CAPTURE_BATCH)) await ctx.runMutation(captureCampaignsRef, { runId, campaigns: chunk });
    const recorded = await loadRecorded(ctx);
    const byId = new Map(campaigns.map(c => [c.id, c]));
    const pending: Array<{ campaign?: ZeffyCampaign; payment: ZeffyPayment }> = [];
    for (const payment of payments) {
      const campaign = byId.get(payment.campaign_id); const known = recorded.get(payment.id);
      if (campaign && known && known.amountCents === payment.amount && known.campaignId === payment.campaign_id && !paymentSafety(payment)) { totals.unchanged++; continue; }
      pending.push({ campaign, payment });
    }
    for (const chunk of chunks(pending, APPLY_BATCH)) {
      let outcomes: Array<keyof typeof totals> | null = null;
      try { outcomes = await ctx.runMutation(applyPaymentsRef, { runId, items: chunk }) as Array<keyof typeof totals>; } catch { outcomes = null; }
      if (outcomes) { for (const outcome of outcomes) totals[outcome]++; continue; }
      // The batch rolled back as a whole; redo it one payment at a time so only the failing payment is held for review.
      for (const { campaign, payment } of chunk) {
        if (!campaign) { await ctx.runMutation(missingRef, { runId, campaignId: payment.campaign_id, paymentId: payment.id }); totals.review++; continue; }
        try {
          const result = await ctx.runMutation(applyRef, { runId, campaign, payment }) as keyof typeof totals;
          totals[result]++;
        } catch {
          await ctx.runMutation(paymentFailureRef, { runId, campaignId: campaign.id, paymentId: payment.id });
          totals.review++;
        }
      }
    }
    await ctx.runMutation(finishRef, { runId, ...totals });
    return { started: true, reason: undefined };
  } catch (error) {
    const message = error instanceof Error && /^Zeffy /.test(error.message) ? error.message : "The Zeffy check stopped. Review Zeffy settings, then use Check now.";
    await ctx.runMutation(finishRef, { runId, ...totals, error: message });
    return { started: true, reason: message };
  }
}

async function actorForRun(ctx: ActionCtx): Promise<Id<"appUsers">> { return ctx.runQuery(requireCoachRef, {}) as Promise<Id<"appUsers">>; }

export const run = action({ args: {}, returns: v.object({ started: v.boolean(), reason: v.optional(v.string()) }), handler: async ctx => sync(ctx, await actorForRun(ctx)) });

export const scheduledRun = internalAction({ args: {}, returns: v.null(), handler: async ctx => {
  if (!isZeffySlot(Date.now())) return null;
  const actor = await ctx.runQuery(scheduledActorRef, {}) as Id<"appUsers"> | null;
  if (actor) await sync(ctx, actor);
  return null;
} });
