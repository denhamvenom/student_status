/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { createTest } from "../testUtils";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { createFinancialAccount } from "./lib/financialSources";
import { KEY_BATCH, LEGACY_LINK_LIMIT, zeffyLinkKey } from "./lib/zeffyLinks";
import { ZEFFY_DIGEST_BUCKETS } from "./lib/zeffyDigest";
import { fetchData, sync, type SyncCtx } from "./zeffyActions";

const modules = import.meta.glob("./**/*.ts");
const importLinks = makeFunctionReference<"mutation">("fundraiserLinks:importLinks");
const applyPayments = makeFunctionReference<"mutation">("zeffy:applyPayments");
const keyLegacyLinks = makeFunctionReference<"mutation">("zeffy:keyLegacyLinks");
const SEASON_START = Date.UTC(2026, 8, 1);
const CREATED = Math.floor(Date.UTC(2026, 9, 1) / 1000);

type Campaign = { id: string; url: string; title: string; category: string; currency: string };
const page = (n: number | string): Campaign => ({ id: `camp-${n}`, url: `https://www.zeffy.com/fundraising/synthetic-${n}`, title: `Synthetic page ${n}`, category: "PeerToPeerCampaign", currency: "usd" });
const pay = (id: string, campaignId: string, extra: Record<string, unknown> = {}) => ({ id, created: CREATED, amount: 2500, currency: "usd", status: "succeeded", type: "online", refund_status: "none", refund_count: 0, has_dispute: false, campaign_id: campaignId, campaign_type: "donation_form", campaign_category: "peer_to_peer", items: [{ type: "donation", amount: (extra.amount as number | undefined) ?? 2500, currency: "usd" }], ...extra });
/** Zeffy's wire shape: refunds and dispute instead of the parsed counts. */
const wire = (p: ReturnType<typeof pay>) => { const { refund_count, has_dispute, ...rest } = p; return { ...rest, refunds: Array.from({ length: refund_count }, () => ({})), dispute: has_dispute ? {} : null }; };

/** Students get links as importLinks saves them now (keyed), or as older rows hold them (no key). */
async function fixture(opts: { students: number; keyed?: boolean; recordedPerStudent?: number }) {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const auth = await ctx.db.insert("users", { email: "inc-coach@example.invalid" });
    const coach = await ctx.db.insert("appUsers", { authUserId: auth, email: "inc-coach@example.invalid", name: "Coach", role: "coach", active: true, travelLead: false, financialEdit: false });
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: SEASON_START, permissionVersion: "DRAFT", createdBy: coach });
    const students: Id<"students">[] = [];
    for (let i = 0; i < opts.students; i++) {
      const url = page(i).url;
      const student = await ctx.db.insert("students", { seasonId: season, legalName: `Synthetic Student ${i}`, preferredName: `Synthetic ${i}`, email: `inc-${i}@example.invalid`, subteam: "A", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, fundraiserUrl: url, ...(opts.keyed === false ? {} : { fundraiserLinkKey: zeffyLinkKey(url) }), fundraiserLinkRevision: 1 });
      await createFinancialAccount(ctx, student, "ready");
      students.push(student);
      const recorded = opts.recordedPerStudent ?? 0;
      if (recorded) {
        await ctx.db.insert("zeffyCampaignMappings", { campaignId: page(i).id, canonicalUrl: url, studentId: student, seasonId: season, linkRevision: 1, firstSeenAt: 1, lastSeenAt: 1 });
        const entry = await ctx.db.insert("ledgerEntries", { zeffyPaymentId: `old-${i}-0`, studentId: student, kind: "fundraiser", amountCents: 2500, previousCents: 0, newCents: 2500, reason: "Zeffy donation", recordedBy: coach, recordedAt: 1, idempotencyKey: `zeffy:old-${i}-0` });
        for (let j = 0; j < recorded; j++) await ctx.db.insert("zeffyPayments", { paymentId: `old-${i}-${j}`, campaignId: page(i).id, studentId: student, seasonId: season, amountCents: 2500, occurredAt: CREATED * 1000, ledgerEntryId: entry, postedAt: 1 });
      }
    }
    await ctx.db.insert("zeffySettings", { key: "team", enabled: true, actorId: coach, updatedAt: Date.now() });
    return { auth, coach, season, students };
  });
  return { t, ids };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Zeffy answers with these campaigns and payments, split into pages of `size`. */
function stubZeffy(state: { campaigns: Campaign[]; payments: ReturnType<typeof pay>[] }, size = 100) {
  vi.stubEnv("ZEFFY_API_KEY", "synthetic-local-key");
  vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
    const url = new URL(input.toString());
    const all = url.pathname.endsWith("/campaigns") ? state.campaigns : state.payments.map(wire);
    const start = Number(url.searchParams.get("starting_after") ?? 0);
    const data = all.slice(start, start + size); const more = start + size < all.length;
    return { ok: true, json: async () => ({ object: "list", data, has_more: more, next_cursor: more ? String(start + size) : null }) };
  }));
}

/** Runs one whole check inside a single test transaction so every nested read is counted; also counts mutations. */
async function check(f: Fixture) {
  // convex-test refuses fetch inside a transaction, so the real Zeffy paging and parsing run first, outside it.
  const zeffy = await fetchData();
  const result = await f.t.run(async ctx => {
    let mutations = 0;
    const counting: SyncCtx = { runQuery: ((ref: never, args: never) => ctx.runQuery(ref, args)) as SyncCtx["runQuery"], runMutation: ((ref: never, args: never) => { mutations++; return ctx.runMutation(ref, args); }) as SyncCtx["runMutation"] };
    const outcome = await sync(counting, f.ids.coach, async () => zeffy);
    const metrics = await ctx.meta.getTransactionMetrics();
    const run = await ctx.db.query("zeffyRuns").order("desc").first();
    return { outcome, mutations, documentsRead: metrics.documentsRead.used, run };
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  return result;
}

const credits = (f: Fixture, paymentId: string) => f.t.run(async ctx => ({ records: (await ctx.db.query("zeffyPayments").withIndex("by_paymentId", q => q.eq("paymentId", paymentId)).take(3)).length, ledger: (await ctx.db.query("ledgerEntries").withIndex("by_idempotencyKey", q => q.eq("idempotencyKey", `zeffy:${paymentId}`)).take(3)).length }));
const exception = (f: Fixture, key: string) => f.t.run(ctx => ctx.db.query("zeffyExceptions").withIndex("by_key", q => q.eq("key", key)).unique());

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(Date.UTC(2026, 9, 15, 12)); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("incremental Zeffy check", () => {
  it("handles 1,800 recorded payments plus 5 new ones in at most 10 mutations, with the check's own reads under 500 and flat as history grows", async () => {
    const campaigns = Array.from({ length: 60 }, (_, i) => page(i));
    const history = (perStudent: number) => Array.from({ length: 60 }, (_, i) => Array.from({ length: perStudent }, (_, j) => pay(`old-${i}-${j}`, page(i).id))).flat();
    const measured: Record<string, { mutations: number; documentsRead: number }> = {};
    let big: Fixture | null = null;
    for (const perStudent of [1, 30]) {
      const f = await fixture({ students: 60, recordedPerStudent: perStudent });
      stubZeffy({ campaigns, payments: history(perStudent) });
      // First check after the release: the digest is empty, so each recorded payment is re-checked once (batched) and the digest fills.
      const warm = await check(f);
      expect(warm.run).toMatchObject({ state: "complete", credited: 0, unchanged: 60 * perStudent, review: 0 });
      measured[`warmUp${60 * perStudent}`] = warm;
      const idle = await check(f);
      expect(idle.run).toMatchObject({ state: "complete", credited: 0, unchanged: 60 * perStudent, review: 0 });
      measured[`noNew${60 * perStudent}`] = idle;
      big = f;
    }
    const f = big!;
    const one = [pay("new-single", page(3).id)];
    stubZeffy({ campaigns, payments: [...history(30), ...one] });
    measured.oneNew1800 = await check(f);
    const fresh = [0, 7, 19, 33, 59].map((s, n) => pay(`new-${n}`, page(s).id));
    stubZeffy({ campaigns, payments: [...history(30), ...one, ...fresh] });
    const five = await check(f);
    measured.fiveNew1800 = five;
    console.info("zeffy incremental read cost", Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, { mutations: v.mutations, documentsRead: v.documentsRead }])));
    expect(five.run).toMatchObject({ state: "complete", credited: 5, unchanged: 1801, review: 0 });
    expect(five.mutations).toBeLessThanOrEqual(10);
    // The check's own work (no new payments) stays under 500 documents; from 60 to 1,800 recorded payments it grows by at
    // most the fixed number of digest documents, not by the number of payments.
    expect(measured.noNew1800.documentsRead).toBeLessThan(500);
    expect(measured.noNew1800.documentsRead - measured.noNew60.documentsRead).toBeLessThanOrEqual(ZEFFY_DIGEST_BUCKETS);
    // Each new payment adds only its own credit (the unchanged money path, mostly allocateUnapplied), never a per-history cost.
    const perCredit = measured.oneNew1800.documentsRead - measured.noNew1800.documentsRead;
    expect(five.documentsRead - measured.noNew1800.documentsRead).toBeLessThanOrEqual(5 * perCredit);
    for (const p of [...one, ...fresh]) expect(await credits(f, p.id)).toEqual({ records: 1, ledger: 1 });
  }, 120_000);

  it.each([
    ["the same payment in two checks in a row", "sequential"],
    ["a second check that starts while one is running", "overlap"],
    ["a check after the digest is lost", "digestLost"],
    ["the same payment twice in one batch", "sameBatch"],
  ] as const)("credits once: %s", async (_label, mode) => {
    const f = await fixture({ students: 1 });
    const donation = pay("pay-once", page(0).id);
    stubZeffy({ campaigns: [page(0)], payments: [donation] });
    if (mode === "sameBatch") {
      const runId = await f.t.run(async ctx => { const id = await ctx.db.insert("zeffyRuns", { actorId: f.ids.coach, state: "running", startedAt: Date.now(), credited: 0, unchanged: 0, review: 0 }); const s = await ctx.db.query("zeffySettings").withIndex("by_key", q => q.eq("key", "team")).unique(); await ctx.db.patch(s!._id, { runningRunId: id }); return id; });
      expect(await f.t.mutation(applyPayments, { runId, items: [{ campaign: page(0), payment: donation }, { campaign: page(0), payment: donation }] })).toEqual(["credited", "unchanged"]);
    } else {
      expect((await check(f)).run).toMatchObject({ credited: 1 });
      if (mode === "overlap") {
        await f.t.run(async ctx => { const id = await ctx.db.insert("zeffyRuns", { actorId: f.ids.coach, state: "running", startedAt: Date.now(), credited: 0, unchanged: 0, review: 0 }); const s = await ctx.db.query("zeffySettings").withIndex("by_key", q => q.eq("key", "team")).unique(); await ctx.db.patch(s!._id, { runningRunId: id }); });
        expect((await check(f)).outcome).toMatchObject({ started: false });
      } else {
        if (mode === "digestLost") await f.t.run(async ctx => { for (const d of await ctx.db.query("zeffyPaymentDigests").take(100)) await ctx.db.delete(d._id); });
        const again = await check(f);
        expect(again.run).toMatchObject({ credited: 0, unchanged: 1, review: 0 });
      }
    }
    expect(await credits(f, donation.id)).toEqual({ records: 1, ledger: 1 });
  });

  it("sends changed and refunded payments to review every check, and stops once Zeffy is back to the recorded values", async () => {
    const f = await fixture({ students: 1 });
    const donation = pay("pay-watch", page(0).id);
    stubZeffy({ campaigns: [page(0)], payments: [donation] });
    expect((await check(f)).run).toMatchObject({ credited: 1 });
    const cases = [
      { zeffy: pay("pay-watch", page(0).id, { amount: 3000 }), code: "paymentChanged", message: "This payment was already credited but its details changed in Zeffy. Review it." },
      { zeffy: pay("pay-watch", page(0).id, { refund_status: "full", refund_count: 1 }), code: "refundOrDispute", message: "This donation was already credited and needs review in Zeffy." },
      { zeffy: pay("pay-watch", page(0).id, { has_dispute: true }), code: "refundOrDispute", message: "This donation was already credited and needs review in Zeffy." },
    ];
    for (const c of cases) {
      stubZeffy({ campaigns: [page(0)], payments: [c.zeffy] });
      for (let repeat = 0; repeat < 2; repeat++) expect((await check(f)).run).toMatchObject({ credited: 0, unchanged: 0, review: 1 });
      expect(await exception(f, "payment:pay-watch")).toMatchObject({ code: c.code, message: c.message });
    }
    stubZeffy({ campaigns: [page(0)], payments: [donation] });
    expect((await check(f)).run).toMatchObject({ credited: 0, unchanged: 1, review: 0 });
    expect(await exception(f, "payment:pay-watch")).toBeNull();
    const quiet = await check(f);
    expect(quiet.run).toMatchObject({ unchanged: 1 });
    expect(quiet.mutations).toBe(3);
    expect(await credits(f, donation.id)).toEqual({ records: 1, ledger: 1 });
  });

  it("keeps the unlinked-page rule: one notice per unlinked student page, team forms skipped, nothing credited", async () => {
    const f = await fixture({ students: 1 });
    const orphan = page("orphan"); const team = { ...page("team"), category: "DonationForm" };
    const payments = [pay("o1", orphan.id), pay("o2", orphan.id), pay("o3", orphan.id), pay("t1", team.id, { campaign_category: "donation_form" })];
    stubZeffy({ campaigns: [page(0), orphan, team], payments });
    for (let repeat = 0; repeat < 2; repeat++) expect((await check(f)).run).toMatchObject({ credited: 0, unchanged: 4, review: 0 });
    const items = await f.t.run(ctx => ctx.db.query("zeffyExceptions").take(10));
    expect(items.map(i => [i.key, i.code])).toEqual([[`campaign:${orphan.id}`, "unlinkedPage"]]);
    expect(items[0].message).toBe(`"${orphan.title}" is a peer-to-peer fundraising page in Zeffy that isn't connected to a student. Check in Zeffy whose page it is, then paste its address into that student's link under Student fundraiser links on this page. Donations to it aren't credited until then.`);
    expect(await f.t.run(ctx => ctx.db.query("zeffyPayments").take(5))).toHaveLength(0);
  });

  it.each([
    ["a link saved through the fundraiser link import (keyed)", "keyed", "credited"],
    ["a link saved before the key existed (no backfill)", "legacy", "credited"],
    ["a saved page mapping after the student's link moved away", "mapping", "linkConflict"],
    ["one keyed and one older student on the same page", "mixedDuplicate", "linkConflict"],
    ["an earlier season's student still holding the same link, both saved before keys", "oldSeasonDuplicate", "linkConflict"],
    ["a stored key that no longer matches the saved link (a writer skipped the key)", "staleKey", "linkConflict"],
  ] as const)("finds the page's student through %s", async (_label, mode, expected) => {
    const f = await fixture({ students: 1, keyed: mode === "keyed" || mode === "mixedDuplicate" || mode === "staleKey" });
    const coach = f.t.withIdentity({ subject: `${f.ids.auth}|session` });
    if (mode === "keyed") {
      // Re-save through the real import so the key comes from the writer, not the fixture.
      await f.t.run(ctx => ctx.db.patch(f.ids.students[0], { fundraiserUrl: undefined, fundraiserLinkKey: undefined }));
      await coach.mutation(importLinks, { rows: [{ studentId: f.ids.students[0], url: "https://www.zeffy.com/en-US/fundraising/synthetic-0?utm=x", expectedRevision: 1 }] });
      expect(await f.t.run(ctx => ctx.db.get(f.ids.students[0]))).toMatchObject({ fundraiserLinkKey: page(0).url });
    }
    if (mode === "mapping") {
      await f.t.run(async ctx => {
        await ctx.db.insert("zeffyCampaignMappings", { campaignId: page(0).id, canonicalUrl: page(0).url, studentId: f.ids.students[0], seasonId: f.ids.season, linkRevision: 1, firstSeenAt: 1, lastSeenAt: 1 });
        await ctx.db.patch(f.ids.students[0], { fundraiserUrl: page("moved").url });
      });
    }
    // The key still says page 0, but the saved link now points elsewhere: never credit page 0 to this student.
    if (mode === "staleKey") await f.t.run(ctx => ctx.db.patch(f.ids.students[0], { fundraiserUrl: page("moved").url }));
    if (mode === "oldSeasonDuplicate") await f.t.run(async ctx => {
      const earlier = await ctx.db.insert("seasons", { name: "Earlier", year: 2025, status: "archived", startsAt: Date.UTC(2025, 8, 1), permissionVersion: "DRAFT", createdBy: f.ids.coach });
      await ctx.db.insert("students", { seasonId: earlier, legalName: "Earlier Synthetic", preferredName: "Earlier", email: "inc-earlier@example.invalid", subteam: "A", active: false, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, fundraiserUrl: page(0).url });
    });
    if (mode === "mixedDuplicate") await f.t.run(ctx => ctx.db.insert("students", { seasonId: f.ids.season, legalName: "Second Synthetic", preferredName: "Second", email: "inc-second@example.invalid", subteam: "A", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, fundraiserUrl: page(0).url }));
    stubZeffy({ campaigns: [page(0)], payments: [pay("pay-owner", page(0).id)] });
    const result = await check(f);
    if (expected === "credited") {
      expect(result.run).toMatchObject({ credited: 1 });
      expect(await f.t.run(ctx => ctx.db.query("zeffyPayments").withIndex("by_paymentId", q => q.eq("paymentId", "pay-owner")).unique())).toMatchObject({ studentId: f.ids.students[0] });
    } else {
      expect(result.run).toMatchObject({ credited: 0, review: 1 });
      expect(await exception(f, "payment:pay-owner")).toMatchObject({ code: "linkConflict" });
    }
  });

  it("keys production-style links saved before the key existed on the first check, then meets the keyed numbers", async () => {
    const f = await fixture({ students: 60, keyed: false, recordedPerStudent: 30 });
    const campaigns = Array.from({ length: 60 }, (_, i) => page(i));
    const history = Array.from({ length: 60 }, (_, i) => Array.from({ length: 30 }, (_, j) => pay(`old-${i}-${j}`, page(i).id))).flat();
    const firstNew = [2, 11, 23, 41, 58].map((s, n) => pay(`first-${n}`, page(s).id));
    stubZeffy({ campaigns, payments: [...history, ...firstNew] });
    const first = await check(f);
    expect(first.run).toMatchObject({ state: "complete", credited: 5, unchanged: 1800, review: 0 });
    expect(await f.t.run(async ctx => (await ctx.db.query("students").take(100)).filter(s => s.fundraiserLinkKey === undefined).length)).toBe(0);
    const idle = await check(f);
    const secondNew = [0, 7, 19, 33, 59].map((s, n) => pay(`second-${n}`, page(s).id));
    stubZeffy({ campaigns, payments: [...history, ...firstNew, ...secondNew] });
    const five = await check(f);
    console.info("zeffy unkeyed production-style", { firstCheck: { mutations: first.mutations, documentsRead: first.documentsRead }, idle: { mutations: idle.mutations, documentsRead: idle.documentsRead }, fiveNew: { mutations: five.mutations, documentsRead: five.documentsRead } });
    expect(idle.run).toMatchObject({ credited: 0, unchanged: 1805 });
    expect(idle.documentsRead).toBeLessThan(500);
    expect(five.run).toMatchObject({ credited: 5, unchanged: 1805, review: 0 });
    expect(five.mutations).toBeLessThanOrEqual(4);
    for (const p of [...firstNew, ...secondNew]) expect(await credits(f, p.id)).toEqual({ records: 1, ledger: 1 });
  }, 120_000);

  it("keys old links in bounded batches and fails safe, never skips, when too many unkeyed links remain", async () => {
    const f = await fixture({ students: 1, keyed: false });
    await f.t.run(async ctx => { for (let i = 0; i < LEGACY_LINK_LIMIT; i++) await ctx.db.insert("students", { seasonId: f.ids.season, legalName: `Bulk ${i}`, preferredName: `Bulk ${i}`, email: `inc-bulk-${i}@example.invalid`, subteam: "A", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" }, fundraiserUrl: page(`bulk-${i}`).url }); });
    const runId = await f.t.run(async ctx => { const id = await ctx.db.insert("zeffyRuns", { actorId: f.ids.coach, state: "running", startedAt: Date.now(), credited: 0, unchanged: 0, review: 0 }); const s = await ctx.db.query("zeffySettings").withIndex("by_key", q => q.eq("key", "team")).unique(); await ctx.db.patch(s!._id, { runningRunId: id }); return id; });
    // 501 unkeyed links: the fallback refuses rather than matching against a cut list, so the payment is not credited.
    await expect(f.t.mutation(applyPayments, { runId, items: [{ campaign: page(0), payment: pay("pay-limit", page(0).id) }] })).rejects.toThrow("Student matching exceeds the safe record limit.");
    const calls = [];
    for (;;) {
      const call = await f.t.run(async ctx => { const result = await ctx.runMutation(keyLegacyLinks, { runId }); return { ...result, documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used }; });
      calls.push(call);
      if (!call.more) break;
    }
    expect(calls.map(c => c.keyed)).toEqual([KEY_BATCH, KEY_BATCH, LEGACY_LINK_LIMIT + 1 - 2 * KEY_BATCH]);
    // Each keyed student is read once by the index and once by its patch: bounded per transaction, whatever the total.
    for (const c of calls) expect(c.documentsRead).toBeLessThanOrEqual(2 * KEY_BATCH + 5);
    expect(await f.t.mutation(applyPayments, { runId, items: [{ campaign: page(0), payment: pay("pay-limit", page(0).id) }] })).toEqual(["credited"]);
  });

  it("credits a payment whose id is too long for the digest once, and keeps re-checking it instead of dropping it", async () => {
    const f = await fixture({ students: 1 });
    const long = pay(`pay-${"x".repeat(300)}`, page(0).id);
    stubZeffy({ campaigns: [page(0)], payments: [long] });
    expect((await check(f)).run).toMatchObject({ credited: 1 });
    const again = await check(f);
    expect(again.run).toMatchObject({ credited: 0, unchanged: 1, review: 0 });
    expect(again.mutations).toBe(4);
    expect(await credits(f, long.id)).toEqual({ records: 1, ledger: 1 });
  });

  it("processes more than one page of payments and more than one batch without stopping", async () => {
    const f = await fixture({ students: 2 });
    const payments = Array.from({ length: 230 }, (_, i) => pay(`multi-${i}`, page(i % 2).id));
    stubZeffy({ campaigns: [page(0), page(1)], payments }, 100);
    const result = await check(f);
    expect(result.outcome).toEqual({ started: true, reason: undefined });
    expect(result.run).toMatchObject({ state: "complete", credited: 230, unchanged: 0, review: 0 });
    expect(await f.t.run(ctx => ctx.db.query("zeffyPayments").take(300))).toHaveLength(230);
    const again = await check(f);
    expect(again.run).toMatchObject({ credited: 0, unchanged: 230 });
    expect(again.mutations).toBe(3);
  }, 60_000);
});
