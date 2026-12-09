import { env, httpAction } from "./_generated/server";
import { ASSISTANT_CONNECT_PATH } from "../shared/assistant-keys";
import { ASSISTANT_KEYS_OFF, assistantKeysEnabled } from "./lib/assistantOpKit";
import { ASSISTANT_OFF_NEXT_STEP } from "./lib/assistantRun";
import { assistantRefs, type OAuthFailure, type OAuthTokens } from "./lib/assistantRefs";

/**
 * Connected-app sign-in over HTTP (OAuth 2.1 for the Claude custom connector; owner decisions December 3, 2026).
 * RFC 9728 protected-resource metadata, RFC 8414 server metadata, RFC 7591 registration (only the redirect addresses in
 * ASSISTANT_CONNECT_APPS), /authorize (S256 PKCE required) that hands the browser to the /connect screen, /token
 * (authorization_code and rotating refresh_token, form-encoded) and RFC 7009 /revoke. Database work is in
 * convex/assistantOAuth.ts. With ASSISTANT_KEYS_ENABLED off, every endpoint gives the turned-off answer.
 */

const MAX_BODY_CHARS = 10_000;
export const MCP_PATH = "/mcp";
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";

/** This deployment's HTTP origin (`*.convex.site`): the issuer, and the base of the MCP URL. */
export function siteOrigin(request: Request) {
  const configured = env.CONVEX_SITE_URL;
  return (configured ? new URL(configured) : new URL(request.url)).origin;
}
/** The MCP server URL exactly as a person enters it in Claude; also the protected resource's identifier. */
export const mcpUrl = (request: Request) => `${siteOrigin(request)}${MCP_PATH}`;
export const resourceMetadataUrl = (request: Request) => `${siteOrigin(request)}${PROTECTED_RESOURCE_PATH}${MCP_PATH}`;

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Pragma: "no-cache", ...extraHeaders } });
}
function text(status: number, body: string) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
/** The existing turned-off answer (the same body as the assistant API's 503). */
export function turnedOff() {
  return json(503, { error: { code: "disabled", message: ASSISTANT_KEYS_OFF, nextStep: ASSISTANT_OFF_NEXT_STEP } });
}
/**
 * RFC 6749 5.2 error answers: 400, or 401 with WWW-Authenticate for invalid_client. A rate limit is a 429 with Retry-After
 * (RFC 6749 has no rate-limit code, so /token says invalid_request).
 */
function oauthErrorResponse(failure: OAuthFailure) {
  if (failure.retryAfterMs !== undefined) {
    return json(429, { error: failure.error, error_description: failure.description }, { "Retry-After": String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000))) });
  }
  if (failure.error === "invalid_client") return json(401, { error: failure.error, error_description: failure.description }, { "WWW-Authenticate": 'Basic realm="Venom Status"' });
  return json(400, { error: failure.error, error_description: failure.description });
}

export const protectedResourceMetadata = httpAction(async (_ctx, request) => {
  if (!assistantKeysEnabled()) return turnedOff();
  return json(200, {
    resource: mcpUrl(request),
    authorization_servers: [siteOrigin(request)],
    bearer_methods_supported: ["header"],
    resource_name: "Venom Status",
  });
});

export const authorizationServerMetadata = httpAction(async (_ctx, request) => {
  if (!assistantKeysEnabled()) return turnedOff();
  const issuer = siteOrigin(request);
  return json(200, {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    revocation_endpoint: `${issuer}/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["offline_access"],
  });
});

export const register = httpAction(async (ctx, request) => {
  if (!assistantKeysEnabled()) return turnedOff();
  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return oauthErrorResponse({ ok: false, error: "invalid_client_metadata", description: "The registration is too large." });
    body = JSON.parse(raw);
  } catch {
    return oauthErrorResponse({ ok: false, error: "invalid_client_metadata", description: "Send the registration as a JSON object." });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return oauthErrorResponse({ ok: false, error: "invalid_client_metadata", description: "Send the registration as a JSON object." });
  const { redirect_uris: redirectUris, client_name: clientName } = body as Record<string, unknown>;
  if (!Array.isArray(redirectUris) || !redirectUris.every(uri => typeof uri === "string")) return oauthErrorResponse({ ok: false, error: "invalid_redirect_uri", description: "redirect_uris must be a list of addresses." });
  const result = await ctx.runMutation(assistantRefs.registerClient, { clientName: typeof clientName === "string" ? clientName : null, redirectUris: redirectUris as string[] });
  if (!result.ok) return oauthErrorResponse(result);
  return json(201, {
    client_id: result.clientId,
    client_id_issued_at: Math.floor(result.createdAt / 1000),
    redirect_uris: result.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...(result.clientName ? { client_name: result.clientName } : {}),
  });
});

export const authorize = httpAction(async (ctx, request) => {
  if (!assistantKeysEnabled()) return text(503, ASSISTANT_KEYS_OFF);
  const params = new URL(request.url).searchParams;
  const get = (name: string) => params.get(name);
  const clientId = get("client_id") ?? "";
  const redirectUri = get("redirect_uri") ?? "";
  const result = await ctx.runMutation(assistantRefs.startConsent, {
    clientId, redirectUri, responseType: get("response_type"), codeChallenge: get("code_challenge"), codeChallengeMethod: get("code_challenge_method"),
    state: get("state"), resource: get("resource"), scope: get("scope"), expectedResource: mcpUrl(request), issuer: siteOrigin(request),
  });
  // An unknown app or return address is never redirected to (it could be anyone's address).
  if (result.kind === "badClient") return text(400, result.description);
  if (result.kind === "redirectError") {
    const back = new URL(redirectUri);
    back.searchParams.set("error", result.error);
    back.searchParams.set("error_description", result.description);
    const state = get("state");
    if (state !== null) back.searchParams.set("state", state);
    back.searchParams.set("iss", siteOrigin(request));
    return new Response(null, { status: 302, headers: { Location: back.toString(), "Cache-Control": "no-store" } });
  }
  const site = env.SITE_URL;
  if (!site) return text(500, "Venom Status isn't set up to connect apps yet. Ask the person who set up Venom Status.");
  const screen = new URL(ASSISTANT_CONNECT_PATH, new URL(site).origin);
  screen.searchParams.set("request", result.requestId);
  return new Response(null, { status: 302, headers: { Location: screen.toString(), "Cache-Control": "no-store" } });
});

/** Reads a form-encoded body (RFC 6749 4.1.3); null when it isn't one. */
async function formBody(request: Request) {
  const type = (request.headers.get("Content-Type") ?? "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) return null;
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return null;
  return new URLSearchParams(raw);
}

/** A public client sends client_id in the body; accept it from HTTP Basic too, for clients that always send it there. */
function clientIdFrom(form: URLSearchParams, request: Request) {
  const fromBody = form.get("client_id");
  if (fromBody) return fromBody;
  const header = request.headers.get("Authorization") ?? "";
  if (!/^Basic /i.test(header)) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const id = decodeURIComponent(decoded.split(":")[0] ?? "");
    return id || null;
  } catch { return null; }
}

function tokenResponse(tokens: OAuthTokens) {
  return json(200, { access_token: tokens.accessToken, token_type: "Bearer", expires_in: tokens.expiresIn, refresh_token: tokens.refreshToken });
}

export const token = httpAction(async (ctx, request) => {
  if (!assistantKeysEnabled()) return turnedOff();
  const form = await formBody(request);
  if (!form) return oauthErrorResponse({ ok: false, error: "invalid_request", description: "Send the request as application/x-www-form-urlencoded." });
  const clientId = clientIdFrom(form, request);
  if (!clientId) return oauthErrorResponse({ ok: false, error: "invalid_request", description: "client_id is required." });
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    const code = form.get("code"); const redirectUri = form.get("redirect_uri"); const codeVerifier = form.get("code_verifier");
    if (!code || !redirectUri || !codeVerifier) return oauthErrorResponse({ ok: false, error: "invalid_request", description: "code, redirect_uri and code_verifier are required." });
    const result = await ctx.runMutation(assistantRefs.exchangeCode, { code, clientId, redirectUri, codeVerifier, resource: form.get("resource"), expectedResource: mcpUrl(request) });
    return result.ok ? tokenResponse(result) : oauthErrorResponse(result);
  }
  if (grantType === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) return oauthErrorResponse({ ok: false, error: "invalid_request", description: "refresh_token is required." });
    const result = await ctx.runMutation(assistantRefs.refreshGrant, { refreshToken, clientId, resource: form.get("resource"), expectedResource: mcpUrl(request) });
    return result.ok ? tokenResponse(result) : oauthErrorResponse(result);
  }
  return oauthErrorResponse({ ok: false, error: "unsupported_grant_type", description: "Only authorization_code and refresh_token are supported." });
});

export const revoke = httpAction(async (ctx, request) => {
  if (!assistantKeysEnabled()) return turnedOff();
  const form = await formBody(request);
  const value = form?.get("token");
  if (!form || !value) return oauthErrorResponse({ ok: false, error: "invalid_request", description: "token is required." });
  await ctx.runMutation(assistantRefs.revokeToken, { token: value, clientId: clientIdFrom(form, request) });
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
});
