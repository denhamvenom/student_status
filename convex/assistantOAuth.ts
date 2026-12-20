import { RateLimiter, MINUTE, HOUR } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  ASSISTANT_CONNECT_APPS, ASSISTANT_CONNECT_COACH_ONLY, ASSISTANT_CONNECT_REQUEST_TTL_MS, ASSISTANT_CONNECTION_DEFAULT_LIFETIME, ASSISTANT_KEYS_PATH, ASSISTANT_LIFETIME_DAYS,
  DAY_MS, emptyAssistantScopes,
} from "../shared/assistant-keys";
import { audit, viewer, type AppUser } from "./lib/access";
import { assistantLifetimeValidator, assistantModeValidator, assistantScopesOutValidator, assistantScopesValidator } from "./lib/assistantKeyValidators";
import { ASSISTANT_KEYS_OFF, assistantError, assistantKeysEnabled } from "./lib/assistantOpKit";
import { newToken, tokenHash } from "./lib/invitationIdentity";
import { notifyUsers } from "./lib/notify";
import { admitKey, authorizedKeyValidator, cleanName, cleanScopes, denyWaitingRequests, liveKey, requireRoomForKey } from "./assistantKeys";
import { assistantRefs } from "./lib/assistantRefs";

/**
 * Connected apps: the OAuth 2.1 authorization server behind the Claude custom connector (owner decisions, December 3,
 * 2026). HTTP endpoints are in convex/assistantOAuthHttp.ts; the contract for the /connect screen is in
 * shared/assistant-keys.ts (CONNECTED APPS). A connection is an assistantKeys row with source "connector", so every key
 * rule (scopes, approval, pause, alerts, revoke, renew, Recent activity, the server switch) applies unchanged.
 *
 * Everything secret (request ids, codes, access and refresh values) is stored as SHA-256 only.
 */

type Key = Doc<"assistantKeys">;

export const CONNECT_CODE_TTL_MS = 60 * 1000;
export const CONNECT_ACCESS_TTL_MS = HOUR;
/** Registered clients nobody connected are removed after this long. */
export const CONNECT_UNUSED_CLIENT_MS = 7 * DAY_MS;
/** Most registered-but-unused clients at once; a new registration beyond this removes the oldest unused one. */
export const CONNECT_UNUSED_CLIENT_CAP = 100;
/**
 * A used refresh value sent again this soon after its first use, while its replacement is still unused, is treated as a
 * retry (the answer was lost on the way), not as a copy: the unused replacement is voided and a fresh pair is issued.
 */
export const REFRESH_RETRY_GRACE_MS = 60 * 1000;
export const ACCESS_PREFIX = "vsa_";
export const REFRESH_PREFIX = "vsr_";
const CLEANUP_BATCH = 200;
const STATE_MAX = 1000;
const SCOPE_MAX = 200;
const CLIENT_NAME_MAX = 100;

/**
 * Limits for the unauthenticated sign-in endpoints, chosen so outsiders can't use them up for real sign-ins: registration
 * per deployment per hour; /authorize per registered app; /token counts only guesses (unknown apps, codes or values).
 */
const limiter = new RateLimiter(components.rateLimiter, {
  connectorRegister: { kind: "fixed window", rate: 20, period: HOUR },
  connectorAuthorize: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
  connectorTokenMiss: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
});

/** An OAuth error for the HTTP layer: `error` is the RFC 6749 code; `description` is plain words; retryAfterMs means 429. */
const oauthError = v.object({ ok: v.literal(false), error: v.string(), description: v.string(), retryAfterMs: v.optional(v.number()) });
type OAuthError = { ok: false; error: string; description: string; retryAfterMs?: number };
const fail = (error: string, description: string): OAuthError => ({ ok: false, error, description });

/** A failed guess at /token: counted toward the miss limit; past it the answer is a 429 (invalid_request with Retry-After). */
async function missed(ctx: MutationCtx, error: string, description: string): Promise<OAuthError> {
  const limit = await limiter.limit(ctx, "connectorTokenMiss", {});
  if (!limit.ok) return { ok: false, error: "invalid_request", description: "Too many failed sign-in attempts. Try again in a minute.", retryAfterMs: limit.retryAfter };
  return fail(error, description);
}

export const ALLOWED_REDIRECT_URIS = Object.keys(ASSISTANT_CONNECT_APPS);

/** RFC 7636 S256: BASE64URL(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The resource a request names, compared with this deployment's MCP URL: scheme and host case-insensitively, one
 * trailing slash ignored (MCP authorization spec). A missing resource means this MCP URL, the only resource here.
 */
export function sameResource(given: string | null | undefined, expected: string) {
  if (given === null || given === undefined || given === "") return true;
  try {
    const a = new URL(given);
    const b = new URL(expected);
    const path = (url: URL) => url.pathname.replace(/\/$/, "");
    return a.origin.toLowerCase() === b.origin.toLowerCase() && path(a) === path(b) && !a.search && !a.hash;
  } catch { return false; }
}

async function clientById(ctx: QueryCtx | MutationCtx, clientId: string) {
  if (!clientId || clientId.length > 100) return null;
  return await ctx.db.query("assistantOAuthClients").withIndex("by_clientId", q => q.eq("clientId", clientId)).unique();
}

// ---------- Registration (RFC 7591) ----------

export const registerClient = internalMutation({
  args: { clientName: v.union(v.string(), v.null()), redirectUris: v.array(v.string()) },
  returns: v.union(oauthError, v.object({ ok: v.literal(true), clientId: v.string(), createdAt: v.number(), redirectUris: v.array(v.string()), clientName: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    if (!assistantKeysEnabled()) return fail("temporarily_unavailable", ASSISTANT_KEYS_OFF);
    if (args.redirectUris.length === 0 || args.redirectUris.length > 5) return fail("invalid_redirect_uri", "Send one redirect address.");
    const unknown = args.redirectUris.find(uri => !ALLOWED_REDIRECT_URIS.includes(uri));
    if (unknown !== undefined) return fail("invalid_redirect_uri", `Venom Status only connects to these apps: ${ALLOWED_REDIRECT_URIS.join(", ")}.`);
    const limit = await limiter.limit(ctx, "connectorRegister", {});
    if (!limit.ok) return { ...fail("temporarily_unavailable", "Too many apps tried to register in the last hour. Try again later."), retryAfterMs: limit.retryAfter };
    const now = Date.now();
    // At the cap, the oldest app nobody connected makes room, so registrations can't be blocked by filling the table.
    const unused = await ctx.db.query("assistantOAuthClients").withIndex("by_usedAt_and_createdAt", q => q.eq("usedAt", undefined)).take(CONNECT_UNUSED_CLIENT_CAP);
    if (unused.length >= CONNECT_UNUSED_CLIENT_CAP) await ctx.db.delete(unused[0]._id);
    const clientId = `vsc_${newToken().slice(0, 32)}`;
    const clientName = args.clientName ? args.clientName.trim().slice(0, CLIENT_NAME_MAX) || null : null;
    const redirectUris = [...new Set(args.redirectUris)];
    await ctx.db.insert("assistantOAuthClients", { clientId, redirectUris, createdAt: now, ...(clientName ? { clientName } : {}) });
    return { ok: true as const, clientId, createdAt: now, redirectUris, clientName };
  },
});

// ---------- Authorization request ----------

/**
 * Checks an /authorize request and stores it for the Coach. "badClient": the client or its redirect address is unknown,
 * so the HTTP layer must not redirect. "redirectError": tell the app through its (verified) redirect address.
 */
export const startConsent = internalMutation({
  args: {
    clientId: v.string(), redirectUri: v.string(), responseType: v.union(v.string(), v.null()), codeChallenge: v.union(v.string(), v.null()), codeChallengeMethod: v.union(v.string(), v.null()),
    state: v.union(v.string(), v.null()), resource: v.union(v.string(), v.null()), scope: v.union(v.string(), v.null()), expectedResource: v.string(), issuer: v.string(),
  },
  returns: v.union(
    v.object({ kind: v.literal("badClient"), description: v.string() }),
    v.object({ kind: v.literal("redirectError"), error: v.string(), description: v.string() }),
    v.object({ kind: v.literal("ok"), requestId: v.string() }),
  ),
  handler: async (ctx, args) => {
    const client = await clientById(ctx, args.clientId);
    if (!client) return { kind: "badClient" as const, description: "This app isn't registered with Venom Status. Remove the connector in Claude and add it again." };
    if (!client.redirectUris.includes(args.redirectUri) || !ALLOWED_REDIRECT_URIS.includes(args.redirectUri)) return { kind: "badClient" as const, description: "This app's return address doesn't match the one it registered." };
    const bad = (error: string, description: string) => ({ kind: "redirectError" as const, error, description });
    if (!assistantKeysEnabled()) return bad("temporarily_unavailable", ASSISTANT_KEYS_OFF);
    if (args.responseType !== "code") return bad("unsupported_response_type", "Only response_type=code is supported.");
    if (args.codeChallengeMethod !== "S256" || !args.codeChallenge || !CHALLENGE_PATTERN.test(args.codeChallenge)) return bad("invalid_request", "A PKCE code_challenge with code_challenge_method=S256 is required.");
    if (args.state !== null && args.state.length > STATE_MAX) return bad("invalid_request", "state is too long.");
    if (args.scope !== null && args.scope.length > SCOPE_MAX) return bad("invalid_scope", "scope is too long.");
    if (!sameResource(args.resource, args.expectedResource)) return bad("invalid_target", "This sign-in is for a different server.");
    const limit = await limiter.limit(ctx, "connectorAuthorize", { key: client.clientId });
    if (!limit.ok) return bad("temporarily_unavailable", "Too many sign-ins were started in the last minute. Try again in a minute.");
    const now = Date.now();
    const requestId = newToken();
    await ctx.db.insert("assistantConsentRequests", {
      requestHash: await tokenHash(requestId), clientId: client.clientId, redirectUri: args.redirectUri, codeChallenge: args.codeChallenge, resource: args.expectedResource,
      createdAt: now, expiresAt: now + ASSISTANT_CONNECT_REQUEST_TTL_MS, issuer: args.issuer, ...(args.state !== null ? { state: args.state } : {}), ...(args.scope ? { scope: args.scope } : {}),
    });
    return { kind: "ok" as const, requestId };
  },
});

// ---------- The /connect screen (public; Coach only) ----------

async function consentByRequest(ctx: QueryCtx | MutationCtx, request: string) {
  if (!/^[0-9a-f]{64}$/.test(request)) return null;
  const hash = await tokenHash(request);
  return await ctx.db.query("assistantConsentRequests").withIndex("by_requestHash", q => q.eq("requestHash", hash)).unique();
}

function appFor(redirectUri: string) {
  return ASSISTANT_CONNECT_APPS[redirectUri] ?? { appName: "An app", host: new URL(redirectUri).host };
}

const CONNECT_OFF_MESSAGE = "Connecting apps is turned off for this Venom Status site.";
const EXPIRED_MESSAGE = "This request ran out of time or was already answered. Nothing was connected.";

/** Builds the redirect back to the app with these parameters, its state exactly as sent, and `iss` (RFC 9207). */
function redirectTo(consent: Doc<"assistantConsentRequests">, params: Record<string, string>) {
  const url = new URL(consent.redirectUri);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  if (consent.state !== undefined) url.searchParams.set("state", consent.state);
  if (consent.issuer !== undefined) url.searchParams.set("iss", consent.issuer);
  return url.toString();
}

const connectView = v.union(
  v.object({
    state: v.literal("ready"), appName: v.string(), appHost: v.string(), expiresAt: v.number(),
    defaults: v.object({ name: v.string(), lifetime: assistantLifetimeValidator, confirmationMode: assistantModeValidator, scopes: assistantScopesOutValidator }),
  }),
  v.object({ state: v.union(v.literal("notCoach"), v.literal("expired"), v.literal("notFound"), v.literal("turnedOff")), message: v.string() }),
);

/** What the /connect screen shows for ?request=<id>. `now` is the browser's clock and only decides "expired". */
export const getConnectRequest = query({
  args: { request: v.string(), now: v.number() }, returns: connectView,
  handler: async (ctx, args) => {
    const person = await viewer(ctx);
    if (person.role !== "coach") return { state: "notCoach" as const, message: ASSISTANT_CONNECT_COACH_ONLY };
    if (!assistantKeysEnabled()) return { state: "turnedOff" as const, message: CONNECT_OFF_MESSAGE };
    const consent = await consentByRequest(ctx, args.request);
    if (!consent) return { state: "notFound" as const, message: EXPIRED_MESSAGE };
    if (consent.expiresAt <= args.now) return { state: "expired" as const, message: EXPIRED_MESSAGE };
    const app = appFor(consent.redirectUri);
    return {
      state: "ready" as const, appName: app.appName, appHost: app.host, expiresAt: consent.expiresAt,
      defaults: { name: app.appName, lifetime: ASSISTANT_CONNECTION_DEFAULT_LIFETIME, confirmationMode: "all" as const, scopes: emptyAssistantScopes() },
    };
  },
});

async function coachForConsent(ctx: MutationCtx): Promise<AppUser> {
  const person = await viewer(ctx);
  if (person.role !== "coach") throw new ConvexError(ASSISTANT_CONNECT_COACH_ONLY);
  return person;
}

async function liveConsent(ctx: MutationCtx, request: string, now: number) {
  const consent = await consentByRequest(ctx, request);
  if (!consent || consent.expiresAt <= now) throw new ConvexError(EXPIRED_MESSAGE);
  return consent;
}

/**
 * Connects the app: creates the connection (an assistantKeys row with source "connector") and a one-time code, and
 * returns the address that sends the browser back to the app. The Coach is told.
 */
export const approveConnectRequest = mutation({
  args: { request: v.string(), name: v.string(), scopes: assistantScopesValidator, confirmationMode: assistantModeValidator, lifetime: assistantLifetimeValidator },
  returns: v.object({ redirectUrl: v.string(), keyId: v.id("assistantKeys"), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const coach = await coachForConsent(ctx);
    if (!assistantKeysEnabled()) throw new ConvexError(CONNECT_OFF_MESSAGE);
    const now = Date.now();
    const consent = await liveConsent(ctx, args.request, now);
    const name = cleanName(args.name);
    const scopes = cleanScopes(args.scopes);
    await requireRoomForKey(ctx, coach, now);
    const client = await clientById(ctx, consent.clientId);
    if (!client) throw new ConvexError(EXPIRED_MESSAGE);
    const app = appFor(consent.redirectUri);
    const expiresAt = now + ASSISTANT_LIFETIME_DAYS[args.lifetime] * DAY_MS;
    const keyId = await ctx.db.insert("assistantKeys", {
      coachId: coach._id, name, prefix: app.host, source: "connector", connectorClientId: client.clientId, scopes, confirmationMode: args.confirmationMode, createdAt: now, expiresAt,
    });
    const code = newToken();
    await ctx.db.insert("assistantOAuthCodes", { codeHash: await tokenHash(code), keyId, clientId: client.clientId, redirectUri: consent.redirectUri, codeChallenge: consent.codeChallenge, resource: consent.resource, createdAt: now, expiresAt: now + CONNECT_CODE_TTL_MS });
    if (client.usedAt === undefined) await ctx.db.patch(client._id, { usedAt: now });
    await ctx.db.delete(consent._id);
    await audit(ctx, coach, "assistantKeys", keyId, "connectAssistantApp", null, { name, app: app.host, scopes, confirmationMode: args.confirmationMode, expiresAt });
    await notifyUsers(ctx, { userIds: [coach._id], title: `${app.appName} was connected to Venom Status`, body: `“${name}” can now help in Venom Status as you. Pause or revoke it on Admin → Assistant keys.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
    return { redirectUrl: redirectTo(consent, { code }), keyId, expiresAt };
  },
});

/** Says no: nothing is connected, and the browser goes back to the app with access_denied. */
export const denyConnectRequest = mutation({
  args: { request: v.string() }, returns: v.object({ redirectUrl: v.string() }),
  handler: async (ctx, args) => {
    await coachForConsent(ctx);
    const consent = await liveConsent(ctx, args.request, Date.now());
    await ctx.db.delete(consent._id);
    return { redirectUrl: redirectTo(consent, { error: "access_denied", error_description: "The Coach didn't connect this app." }) };
  },
});

// ---------- Token endpoint ----------

const tokenSet = v.object({ ok: v.literal(true), accessToken: v.string(), refreshToken: v.string(), expiresIn: v.number() });

/** Whether the connection may get new access: not revoked or expired, and its Coach still an active Coach. A paused connection may (its calls are refused one by one). */
async function grantUsable(ctx: MutationCtx, key: Key | null, now: number) {
  if (!key || key.source !== "connector" || key.revokedAt !== undefined || key.expiresAt <= now) return false;
  const coach = await ctx.db.get(key.coachId);
  return !!coach && coach.active && coach.role === "coach";
}

async function issueTokens(ctx: MutationCtx, key: Key, clientId: string, resource: string, now: number) {
  const accessToken = `${ACCESS_PREFIX}${newToken()}`;
  const refreshToken = `${REFRESH_PREFIX}${newToken()}`;
  const accessExpiresAt = Math.min(now + CONNECT_ACCESS_TTL_MS, key.expiresAt);
  const accessId = await ctx.db.insert("assistantOAuthTokens", { kind: "access", tokenHash: await tokenHash(accessToken), keyId: key._id, clientId, resource, createdAt: now, expiresAt: accessExpiresAt });
  const refreshId = await ctx.db.insert("assistantOAuthTokens", { kind: "refresh", tokenHash: await tokenHash(refreshToken), keyId: key._id, clientId, resource, createdAt: now, expiresAt: key.expiresAt, accessId });
  return { tokens: { ok: true as const, accessToken, refreshToken, expiresIn: Math.max(1, Math.floor((accessExpiresAt - now) / 1000)) }, refreshId };
}

/**
 * The retry grace: a used refresh value sent again within REFRESH_RETRY_GRACE_MS of its first use, while the value that
 * replaced it is still unused. Voids that unused replacement (and the access issued with it). Anything else is reuse.
 */
async function voidUnusedReplacement(ctx: MutationCtx, row: Doc<"assistantOAuthTokens">, now: number) {
  if (row.usedAt === undefined || now - row.usedAt > REFRESH_RETRY_GRACE_MS || row.replacedBy === undefined) return false;
  const replacement = await ctx.db.get(row.replacedBy);
  if (!replacement || replacement.kind !== "refresh" || replacement.usedAt !== undefined) return false;
  if (replacement.accessId !== undefined && await ctx.db.get(replacement.accessId)) await ctx.db.delete(replacement.accessId);
  await ctx.db.delete(replacement._id);
  return true;
}

/**
 * Ends a connection at once because a one-time code or an old renewal was used again (it may have been copied). The
 * Coach is told; waiting requests are denied. The caller still gets invalid_grant, and this mutation commits.
 */
async function revokeForReuse(ctx: MutationCtx, keyId: Id<"assistantKeys">, what: "code" | "refresh", now: number) {
  const key = await ctx.db.get(keyId);
  if (!key || key.revokedAt !== undefined) return;
  await ctx.db.patch(key._id, { revokedAt: now });
  const coach = await ctx.db.get(key.coachId);
  if (!coach) return;
  const waiting = await denyWaitingRequests(ctx, key._id, coach._id, now);
  await audit(ctx, coach, "assistantKeys", key._id, "revokeAssistantAppAfterReuse", null, { revokedAt: now, reused: what, deniedRequests: waiting.length });
  await notifyUsers(ctx, { userIds: [coach._id], title: "Connected app disconnected", body: `Venom Status disconnected “${key.name}” because an old sign-in for it was used again, which can mean someone else copied it. Connect it again from Claude if you still use it.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
}

export const exchangeCode = internalMutation({
  args: { code: v.string(), clientId: v.string(), redirectUri: v.string(), codeVerifier: v.string(), resource: v.union(v.string(), v.null()), expectedResource: v.string() },
  returns: v.union(oauthError, tokenSet),
  handler: async (ctx, args) => {
    if (!assistantKeysEnabled()) return fail("invalid_grant", ASSISTANT_KEYS_OFF);
    const now = Date.now();
    if (!await clientById(ctx, args.clientId)) return await missed(ctx, "invalid_client", "This app isn't registered with Venom Status.");
    const codeHash = /^[0-9a-f]{64}$/.test(args.code) ? await tokenHash(args.code) : null;
    const row = codeHash ? await ctx.db.query("assistantOAuthCodes").withIndex("by_codeHash", q => q.eq("codeHash", codeHash)).unique() : null;
    if (!row) return await missed(ctx, "invalid_grant", "This sign-in code isn't valid.");
    if (row.usedAt !== undefined) {
      await revokeForReuse(ctx, row.keyId, "code", now);
      return fail("invalid_grant", "This sign-in code was already used.");
    }
    // A code that fails any check is removed, so it can't be tried again.
    const refuse = async (error: string, description: string) => { await ctx.db.delete(row._id); return fail(error, description); };
    if (row.expiresAt <= now) return await refuse("invalid_grant", "This sign-in code expired.");
    if (row.clientId !== args.clientId || row.redirectUri !== args.redirectUri) return await refuse("invalid_grant", "This sign-in code was issued to a different app or address.");
    if (!sameResource(args.resource, row.resource) || !sameResource(row.resource, args.expectedResource)) return await refuse("invalid_target", "This sign-in is for a different server.");
    if (!VERIFIER_PATTERN.test(args.codeVerifier) || await pkceChallenge(args.codeVerifier) !== row.codeChallenge) return await refuse("invalid_grant", "The code_verifier doesn't match.");
    await ctx.db.patch(row._id, { usedAt: now });
    const key = await ctx.db.get(row.keyId);
    if (!key || !await grantUsable(ctx, key, now)) return fail("invalid_grant", "This connection no longer works.");
    return (await issueTokens(ctx, key, row.clientId, row.resource, now)).tokens;
  },
});

export const refreshGrant = internalMutation({
  args: { refreshToken: v.string(), clientId: v.string(), resource: v.union(v.string(), v.null()), expectedResource: v.string() },
  returns: v.union(oauthError, tokenSet),
  handler: async (ctx, args) => {
    if (!assistantKeysEnabled()) return fail("invalid_grant", ASSISTANT_KEYS_OFF);
    const now = Date.now();
    if (!await clientById(ctx, args.clientId)) return await missed(ctx, "invalid_client", "This app isn't registered with Venom Status.");
    const valid = args.refreshToken.startsWith(REFRESH_PREFIX) && /^[0-9a-f]{64}$/.test(args.refreshToken.slice(REFRESH_PREFIX.length));
    const hash = valid ? await tokenHash(args.refreshToken) : null;
    const row = hash ? await ctx.db.query("assistantOAuthTokens").withIndex("by_tokenHash", q => q.eq("tokenHash", hash)).unique() : null;
    if (!row || row.kind !== "refresh") return await missed(ctx, "invalid_grant", "This sign-in renewal isn't valid.");
    if (row.clientId !== args.clientId) return fail("invalid_grant", "This sign-in renewal belongs to a different app.");
    if (row.expiresAt <= now) return fail("invalid_grant", "This sign-in renewal expired. Connect it again.");
    if (!sameResource(args.resource, row.resource) || !sameResource(row.resource, args.expectedResource)) return fail("invalid_target", "This sign-in is for a different server.");
    if (row.usedAt !== undefined && !await voidUnusedReplacement(ctx, row, now)) {
      await revokeForReuse(ctx, row.keyId, "refresh", now);
      return fail("invalid_grant", "This sign-in renewal was already used.");
    }
    const key = await ctx.db.get(row.keyId);
    if (!key || !await grantUsable(ctx, key, now)) return fail("invalid_grant", "This connection was revoked or expired. Connect it again.");
    // A retry within the grace keeps its first-use time, so the grace never stretches.
    if (row.usedAt === undefined) await ctx.db.patch(row._id, { usedAt: now });
    await ctx.db.patch(key._id, { lastRefreshAt: now });
    const issued = await issueTokens(ctx, key, row.clientId, row.resource, now);
    await ctx.db.patch(row._id, { replacedBy: issued.refreshId });
    return issued.tokens;
  },
});

/**
 * RFC 7009: revoking either value disconnects the app (the connection is revoked, as if a Coach pressed Revoke). Unknown
 * values are ignored, as the RFC requires.
 */
export const revokeToken = internalMutation({
  args: { token: v.string(), clientId: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const hash = /^vs[ar]_[0-9a-f]{64}$/.test(args.token) ? await tokenHash(args.token) : null;
    const row = hash ? await ctx.db.query("assistantOAuthTokens").withIndex("by_tokenHash", q => q.eq("tokenHash", hash)).unique() : null;
    if (!row || (args.clientId !== null && row.clientId !== args.clientId)) return null;
    const key = await ctx.db.get(row.keyId);
    if (!key || key.revokedAt !== undefined) return null;
    const now = Date.now();
    await ctx.db.patch(key._id, { revokedAt: now });
    const coach = await ctx.db.get(key.coachId);
    if (coach) {
      const waiting = await denyWaitingRequests(ctx, key._id, coach._id, now);
      await audit(ctx, coach, "assistantKeys", key._id, "disconnectAssistantApp", null, { revokedAt: now, deniedRequests: waiting.length });
      await notifyUsers(ctx, { userIds: [coach._id], title: "Connected app disconnected", body: `Claude disconnected “${key.name}” from Venom Status, for example because you removed it in Claude. Connect it again from Claude if you still use it.`, url: ASSISTANT_KEYS_PATH, category: "staff" });
    }
    return null;
  },
});

// ---------- MCP calls ----------

export const CONNECTION_SIGNED_OUT = "This connection isn't signed in to Venom Status.";

/** Step 1 of every MCP call made with a connection's access value (vsa_). Unknown, expired or other-server values are a 401. */
export const authorizeAccess = internalMutation({
  args: { tokenHash: v.string(), expectedResource: v.string() },
  returns: authorizedKeyValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    if (!assistantKeysEnabled()) throw assistantError("disabled", ASSISTANT_KEYS_OFF, "Ask the person who set up Venom Status to turn assistant keys on. Nothing was changed.");
    const row = await ctx.db.query("assistantOAuthTokens").withIndex("by_tokenHash", q => q.eq("tokenHash", args.tokenHash)).unique();
    // One fixed answer for every 401, so a caller never learns a connection's name or why it stopped working.
    const signedOut = () => assistantError("unauthorized", CONNECTION_SIGNED_OUT, "Claude signs in again on its own. If it can't, reconnect Venom Status in Claude.");
    if (!row || row.kind !== "access" || row.expiresAt <= now || !sameResource(row.resource, args.expectedResource)) throw signedOut();
    let live: Awaited<ReturnType<typeof liveKey>>;
    try {
      live = await liveKey(ctx, await ctx.db.get(row.keyId), now);
    } catch (error) {
      if (error instanceof ConvexError && (error.data as { code?: unknown } | null)?.code === "unauthorized") throw signedOut();
      throw error;
    }
    return await admitKey(ctx, live.key, live.coach, now);
  },
});

// ---------- Cleanup (cron) ----------

/** Hourly: removes expired sign-in requests, codes and access/renewal values (keeping those of working connections), and clients nobody connected within 7 days. */
export const cleanupConnections = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    const now = Date.now();
    const consents = await ctx.db.query("assistantConsentRequests").withIndex("by_expiresAt", q => q.lte("expiresAt", now)).take(CLEANUP_BATCH);
    for (const row of consents) await ctx.db.delete(row._id);
    const codes = await ctx.db.query("assistantOAuthCodes").withIndex("by_expiresAt", q => q.lte("expiresAt", now)).take(CLEANUP_BATCH);
    for (const row of codes) await ctx.db.delete(row._id);
    const tokens = await ctx.db.query("assistantOAuthTokens").withIndex("by_expiresAt", q => q.lte("expiresAt", now)).take(CLEANUP_BATCH);
    for (const row of tokens) {
      if (row.kind === "refresh") {
        // A renewed connection still needs its refresh rows (the current one, and used ones to catch reuse): they are kept
        // and carried to the connection's expiry, as renewKey does, so they leave this expired range.
        const key = await ctx.db.get(row.keyId);
        if (key && key.revokedAt === undefined && key.expiresAt > now) { await ctx.db.patch(row._id, { expiresAt: key.expiresAt }); continue; }
      }
      await ctx.db.delete(row._id);
    }
    const clients = await ctx.db.query("assistantOAuthClients").withIndex("by_usedAt_and_createdAt", q => q.eq("usedAt", undefined).lte("createdAt", now - CONNECT_UNUSED_CLIENT_MS)).take(CLEANUP_BATCH);
    for (const row of clients) await ctx.db.delete(row._id);
    if ([consents, codes, tokens, clients].some(rows => rows.length === CLEANUP_BATCH)) await ctx.scheduler.runAfter(0, assistantRefs.cleanupConnections, {});
    return null;
  },
});
