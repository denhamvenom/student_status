// The health of the team's Meta accounts (Venom Media, IMPLEMENTATION.md 5.2 and 3.5): whether the Facebook Page and the Instagram account can be
// reached, checked once a day and when an Admin asks. Only a mapped status is kept. `media/meta.ts` does the talking.

import { RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import { action, env, internalAction, internalMutation, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { developerSignInEnabled } from "../lib/developerSignIn";
import { requireMediaRole } from "../lib/mediaAccess";
import { metaCodeValidator, postPlatformValidator, socialStatusValidator, type MetaCode, type PostPlatform } from "../lib/mediaValidators";
import { loadMetaConfig, publishingAllowed, type MetaConfig } from "../lib/metaConfig";
import { MetaFailure, metaRead, type MetaDeps } from "./meta";
import { notifyAccountInvalid } from "./notifications";

const PLATFORMS: readonly PostPlatform[] = ["facebook", "instagram"];
const HOUR_MS = 3_600_000;
const limiter = new RateLimiter(components.rateLimiter, { mediaMetaRechecks: { kind: "fixed window", rate: 10, period: HOUR_MS } });
/** Only these mean the account itself stopped working. Anything else may pass, and keeps the last status. */
const INVALIDATING: ReadonlySet<MetaCode> = new Set<MetaCode>(["auth", "permission"]);

const metaSetup = () => loadMetaConfig(env, { developerSignIn: developerSignInEnabled() });
const idOf = (config: MetaConfig, platform: PostPlatform) => (platform === "facebook" ? config.pageId : config.igUserId);
const rowOf = (ctx: QueryCtx, platform: PostPlatform) => ctx.db.query("socialAccounts").withIndex("by_platform", q => q.eq("platform", platform)).unique();
/** The stored result for the account that is set now. A row about another ID counts as not checked. */
async function currentRow(ctx: QueryCtx, config: MetaConfig, platform: PostPlatform) {
  const row = await rowOf(ctx, platform);
  return row?.externalId === idOf(config, platform) ? row : null;
}

/**
 * Whether this deployment may publish to a platform now: Meta set up, this is the publishing deployment, and the last check did not find the
 * account refused. M9 asks this when it claims a target and again before each publish call.
 */
export async function platformMayPublish(ctx: QueryCtx, platform: PostPlatform): Promise<boolean> {
  const config = await metaSetup();
  if (!config || !publishingAllowed(env, config)) return false;
  return (await currentRow(ctx, config, platform))?.status !== "invalid";
}

// ---------- The check ----------

type Found = { displayName: string; handle?: string };

/** A name Meta gave, only if it reads as one and does not repeat a secret back. */
function nameFrom(value: unknown, pattern: RegExp, config: MetaConfig): string {
  if (typeof value !== "string" || !pattern.test(value) || value.includes(config.token) || value.includes(config.appSecret)) throw new MetaFailure("unknown");
  return value;
}
const PAGE_NAME = /^[^\p{Cc}]{1,200}$/u;
const USERNAME = /^[A-Za-z0-9._]{1,30}$/;

export async function checkAccount(config: MetaConfig, platform: PostPlatform, deps: MetaDeps = {}): Promise<Found> {
  const id = idOf(config, platform);
  const answer = await metaRead(config, config.token, { kind: platform === "facebook" ? "page" : "instagram", id }, deps);
  if (answer.id !== id) throw new MetaFailure("unknown");
  if (platform === "facebook") return { displayName: nameFrom(answer.name, PAGE_NAME, config) };
  const username = nameFrom(answer.username, USERNAME, config);
  const limit = await metaRead(config, config.token, { kind: "publishingLimit", id }, deps);
  if (!Array.isArray(limit.data)) throw new MetaFailure("unknown");
  return { displayName: username, handle: username };
}

const resultValidator = v.union(
  v.object({ ok: v.literal(true), displayName: v.string(), handle: v.optional(v.string()) }),
  v.object({ ok: v.literal(false), code: metaCodeValidator }),
);

/** Writes what one check found. `checkedAt` is when it started: a check that started before the stored one is dropped. */
export const save = internalMutation({
  args: { platform: postPlatformValidator, externalId: v.string(), checkedAt: v.number(), result: resultValidator },
  returns: v.null(),
  handler: async (ctx, { platform, externalId, checkedAt, result }) => {
    const row = await rowOf(ctx, platform);
    if (row && row.lastCheckedAt > checkedAt) return null;
    const same = row?.externalId === externalId ? row : null;
    const status: Infer<typeof socialStatusValidator> = result.ok ? "ok" : INVALIDATING.has(result.code) ? "invalid" : same?.status ?? "unconfigured";
    const names = result.ok ? { displayName: result.displayName, handle: result.handle } : { displayName: same?.displayName ?? "", handle: same?.handle };
    const next = { platform, externalId, ...names, status, lastCheckedAt: checkedAt, lastErrorCode: result.ok ? undefined : result.code };
    if (row) await ctx.db.replace(row._id, next);
    else await ctx.db.insert("socialAccounts", next);
    // Told once, when it turns: staying invalid says nothing, and working again then turning tells again.
    if (status === "invalid" && same?.status !== "invalid") await notifyAccountInvalid(ctx, platform);
    return null;
  },
});

/** Meta is no longer set up here: the stored results stop counting. */
export const markUnconfigured = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    for (const platform of PLATFORMS) {
      const row = await rowOf(ctx, platform);
      if (row) await ctx.db.patch(row._id, { status: "unconfigured", lastErrorCode: undefined, lastCheckedAt: Date.now() });
    }
    return null;
  },
});

/** Each platform on its own, so that one failing does not hide the other. */
async function checkBoth(ctx: ActionCtx, config: MetaConfig): Promise<void> {
  const checkedAt = Date.now();
  await Promise.all(PLATFORMS.map(async platform => {
    let result: Infer<typeof resultValidator>;
    try {
      result = { ok: true, ...await checkAccount(config, platform) };
    } catch (error) {
      result = { ok: false, code: error instanceof MetaFailure ? error.code : "unknown" };
    }
    await ctx.runMutation(internal.media.metaAccounts.save, { platform, externalId: idOf(config, platform), checkedAt, result });
  }));
}

/** The daily cron. Does nothing while Meta is not set up. */
export const dailyCheck = internalAction({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const config = await metaSetup();
    if (config) await checkBoth(ctx, config);
    return null;
  },
});

/** Admins only, at most 10 an hour each. Throws unless both hold. */
export const claimRecheck = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const { user } = await requireMediaRole(ctx, "admin");
    if (!(await limiter.limit(ctx, "mediaMetaRechecks", { key: user._id })).ok) throw new ConvexError("You’ve checked 10 times in the last hour. Try again later.");
    return null;
  },
});

/** "Check now" on Settings. Returns nothing: the screen reads the result from `status`, which updates by itself. */
export const recheck = action({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    await ctx.runMutation(internal.media.metaAccounts.claimRecheck, {});
    const config = await metaSetup();
    if (config) await checkBoth(ctx, config);
    else await ctx.runMutation(internal.media.metaAccounts.markUnconfigured, {});
    return null;
  },
});

// ---------- What Settings shows ----------

const accountView = v.object({
  platform: postPlatformValidator,
  state: v.union(v.literal("working"), v.literal("attention"), v.literal("not_set_up"), v.literal("not_checked"), v.literal("check_failed")),
  name: v.union(v.string(), v.null()),
  handle: v.union(v.string(), v.null()),
  checkedAt: v.union(v.number(), v.null()),
  /** Why the last check failed. Admins only. */
  reason: v.union(metaCodeValidator, v.null()),
});

/** Reviewers and Admins. No IDs, tokens or addresses; the reason and whether publishing is on are for Admins. */
export const status = query({
  args: {},
  returns: v.object({ accounts: v.array(accountView), publishingOn: v.union(v.boolean(), v.null()) }),
  handler: async ctx => {
    const { role } = await requireMediaRole(ctx, "reviewer");
    const admin = role === "admin";
    const config = await metaSetup();
    const accounts = await Promise.all(PLATFORMS.map(async (platform): Promise<Infer<typeof accountView>> => {
      const row = config ? await currentRow(ctx, config, platform) : null;
      const state = !config ? "not_set_up" : !row ? "not_checked" : row.status === "invalid" ? "attention" : row.lastErrorCode ? "check_failed" : row.status === "ok" ? "working" : "not_checked";
      return { platform, state, name: row?.displayName || null, handle: row?.handle ?? null, checkedAt: state === "not_checked" ? null : row?.lastCheckedAt ?? null, reason: admin ? row?.lastErrorCode ?? null : null };
    }));
    return { accounts, publishingOn: admin ? publishingAllowed(env, config) : null };
  },
});
