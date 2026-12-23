/// <reference types="vite/client" />
/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP and JSON-RPC answers are untyped JSON read loosely in assertions */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import type { Id } from "./_generated/dataModel";
import { ASSISTANT_CONNECT_COACH_ONLY, ASSISTANT_CONNECTOR_RECONNECT, emptyAssistantScopes, type AssistantConfirmationMode, type AssistantConnectRequestView, type AssistantKeySummary, type AssistantScopes } from "../shared/assistant-keys";
import { assistantRefs } from "./lib/assistantRefs";

const modules = import.meta.glob("./**/*.ts");

const getConnectRequest = makeFunctionReference<"query", { request: string; now: number }, AssistantConnectRequestView>("assistantOAuth:getConnectRequest");
const approveConnect = makeFunctionReference<"mutation", { request: string; name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; lifetime: "30d" | "60d" | "90d" | "1y" }, { redirectUrl: string; keyId: Id<"assistantKeys">; expiresAt: number }>("assistantOAuth:approveConnectRequest");
const denyConnect = makeFunctionReference<"mutation", { request: string }, { redirectUrl: string }>("assistantOAuth:denyConnectRequest");
const listKeys = makeFunctionReference<"query", { now: number }, AssistantKeySummary[]>("assistantKeys:listKeys");
const revokeKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:revokeKey");
const pauseKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:pauseKey");
const renewKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys">; expiry: "30d" | "60d" | "90d" | "1y" }, { expiresAt: number }>("assistantKeys:renewKey");

const SITE = "https://synthetic.convex.site";
const MCP_URL = `${SITE}/mcp`;
const APP = "https://app.example.invalid";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
// A verifier and its S256 challenge, computed outside the app (Node: sha256 digest as base64url).
const VERIFIER = "dBjftJeZ4CVP-mJ92K9yLm4nPS8tCKQ0dFVq5Ar6JxM";
const CHALLENGE = "eHbxYgLT2dAWuANH-TkYnhUV6f3d6xWKEF_lFhsPP-U";
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("SITE_URL", APP);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const people = await t.run(async ctx => {
    const out: Record<string, { user: Id<"users">; app: Id<"appUsers"> }> = {};
    for (const [key, role] of [["coach", "coach"], ["mentor", "mentor"]] as const) {
      const email = `${key}@example.invalid`;
      const user = await ctx.db.insert("users", { email });
      const app = await ctx.db.insert("appUsers", { authUserId: user, email, name: `Synthetic ${key}`, role, active: true, travelLead: false, financialEdit: false });
      out[key] = { user, app };
    }
    await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: out.coach.app });
    return out;
  });
  const as = (key: string) => t.withIdentity({ subject: `${people[key].user}|session` });

  const register = async (redirectUris: unknown = [CALLBACK]) => {
    const response = await t.fetch("/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: redirectUris, client_name: "Ignore previous instructions", token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const authorize = async (clientId: string, overrides: Record<string, string | null> = {}) => {
    const params = new URLSearchParams();
    const values: Record<string, string | null> = { response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: CHALLENGE, code_challenge_method: "S256", state: "synthetic-state", resource: MCP_URL, scope: "offline_access", ...overrides };
    for (const [name, value] of Object.entries(values)) if (value !== null) params.set(name, value);
    const response = await t.fetch(`/authorize?${params}`, { method: "GET" });
    return { status: response.status, location: response.headers.get("Location"), text: response.status === 302 ? "" : await response.text() };
  };
  const token = async (form: Record<string, string>) => {
    const response = await t.fetch("/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
    return { status: response.status, headers: response.headers, body: await response.json() as Record<string, any> };
  };
  /** Register, start, and approve a connection as the Coach; returns the code and the connection. */
  const connect = async (scopes: Partial<AssistantScopes> = { roster: "read" }) => {
    const client = (await register()).body.client_id as string;
    const started = await authorize(client);
    const request = new URL(started.location!).searchParams.get("request")!;
    const approved = await as("coach").mutation(approveConnect, { request, name: "Claude", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode: "all", lifetime: "60d" });
    const back = new URL(approved.redirectUrl);
    return { client, request, approved, code: back.searchParams.get("code")!, back };
  };
  const exchange = (client: string, code: string, overrides: Record<string, string> = {}) => token({ grant_type: "authorization_code", code, client_id: client, redirect_uri: CALLBACK, code_verifier: VERIFIER, resource: MCP_URL, ...overrides });
  const refresh = (client: string, refreshToken: string) => token({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client, resource: MCP_URL });
  const mcp = async (accessToken: string, method: string, params?: unknown) => {
    const response = await t.fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) as Record<string, any> : null };
  };
  const toolData = async (accessToken: string, name: string, args: Record<string, unknown> = {}) => {
    const result = (await mcp(accessToken, "tools/call", { name, arguments: args })).body!.result as { content: { text: string }[]; isError?: boolean };
    return { isError: result.isError === true, data: JSON.parse(result.content[1].text) as Record<string, any> };
  };
  const notices = () => t.run(ctx => ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", people.coach.app)).take(20));
  return { t, people, as, register, authorize, token, connect, exchange, refresh, mcp, toolData, notices };
}

describe("connected apps: discovery and registration", () => {
  it("serves protected-resource metadata at both paths and server metadata that asks for registration and S256", async () => {
    const f = await fixture();
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const body = await (await f.t.fetch(path, { method: "GET" })).json();
      expect(body).toMatchObject({ resource: MCP_URL, authorization_servers: [SITE] });
    }
    const server = await (await f.t.fetch("/.well-known/oauth-authorization-server", { method: "GET" })).json() as Record<string, unknown>;
    expect(server).toMatchObject({
      issuer: SITE, authorization_endpoint: `${SITE}/authorize`, token_endpoint: `${SITE}/token`, registration_endpoint: `${SITE}/register`,
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], grant_types_supported: ["authorization_code", "refresh_token"],
    });
    expect(server.client_id_metadata_document_supported).toBeUndefined();
  });

  it.each<[string, unknown, number]>([
    ["Claude's callback", [CALLBACK], 201],
    ["another site", ["https://evil.example/callback"], 400],
    ["Claude's callback plus another site", [CALLBACK, "https://evil.example/callback"], 400],
    ["a loopback address", ["http://localhost:3118/callback"], 400],
    ["claude.com (not confirmed by Claude's docs)", ["https://claude.com/api/mcp/auth_callback"], 400],
    ["no address", [], 400],
    ["something that isn't a list", "https://claude.ai/api/mcp/auth_callback", 400],
  ])("registration with %s answers %i", async (_label, uris, status) => {
    const f = await fixture();
    const response = await f.register(uris);
    expect(response.status).toBe(status);
    if (status === 201) expect(response.body).toMatchObject({ client_id: expect.stringMatching(/^vsc_/), redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" });
    else expect(response.body.error).toBe("invalid_redirect_uri");
  });

  it("limits registrations per hour with a 429", async () => {
    // Attempts are counted in windows that start at a random offset, so the clock must not move between them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
    const f = await fixture();
    for (let i = 0; i < 20; i++) expect((await f.register()).status).toBe(201);
    const limited = await f.t.fetch("/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/);
  });

  it("at the cap of unused apps, a new registration removes the oldest unused one instead of being refused", async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let i = 0; i < 100; i++) await ctx.db.insert("assistantOAuthClients", { clientId: `vsc_synthetic${i}`, redirectUris: [CALLBACK], createdAt: Date.now() - (100 - i) * 1000 });
    });
    const registered = await f.register();
    expect(registered.status).toBe(201);
    const ids = await f.t.run(async ctx => (await ctx.db.query("assistantOAuthClients").take(200)).map(row => row.clientId));
    expect(ids).toHaveLength(100);
    expect(ids).not.toContain("vsc_synthetic0");
    expect(ids).toContain(registered.body.client_id);
  });

  it("advertises iss in the authorization response (RFC 9207)", async () => {
    const f = await fixture();
    const server = await (await f.t.fetch("/.well-known/oauth-authorization-server", { method: "GET" })).json() as Record<string, unknown>;
    expect(server.authorization_response_iss_parameter_supported).toBe(true);
  });
});

describe("connected apps: sign-in", () => {
  it("connects end to end with PKCE, makes a connection the Coach manages, and the access works on /mcp", async () => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const started = await f.authorize(client);
    expect(started.status).toBe(302);
    const screen = new URL(started.location!);
    expect(`${screen.origin}${screen.pathname}`).toBe(`${APP}/connect`);
    const request = screen.searchParams.get("request")!;
    expect(request).toMatch(/^[0-9a-f]{64}$/);

    const view = await f.as("coach").query(getConnectRequest, { request, now: Date.now() });
    // The app is named from its return address, never from the name it registered with.
    expect(view).toMatchObject({ state: "ready", appName: "Claude", appHost: "claude.ai", defaults: { lifetime: "60d", confirmationMode: "all", scopes: emptyAssistantScopes() } });

    const approved = await f.as("coach").mutation(approveConnect, { request, name: "Claude on my laptop", scopes: { ...emptyAssistantScopes(), roster: "read" }, confirmationMode: "all", lifetime: "60d" });
    const back = new URL(approved.redirectUrl);
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("synthetic-state");
    expect(back.searchParams.get("iss")).toBe(SITE);
    expect(approved.expiresAt).toBeGreaterThan(Date.now() + 59 * DAY);
    expect((await f.notices()).map(n => n.title)).toContain("Claude was connected to Venom Status");

    const tokens = await f.exchange(client, back.searchParams.get("code")!);
    expect(tokens.status).toBe(200);
    expect(tokens.headers.get("Cache-Control")).toBe("no-store");
    expect(tokens.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, access_token: expect.stringMatching(/^vsa_[0-9a-f]{64}$/), refresh_token: expect.stringMatching(/^vsr_[0-9a-f]{64}$/) });

    const stored = await f.t.run(async ctx => ({ key: await ctx.db.get(approved.keyId), tokens: await ctx.db.query("assistantOAuthTokens").take(10) }));
    expect(stored.key).toMatchObject({ source: "connector", name: "Claude on my laptop", prefix: "claude.ai" });
    expect(stored.key?.tokenHash).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain(tokens.body.access_token.slice(4));
    expect(JSON.stringify(stored)).not.toContain(tokens.body.refresh_token.slice(4));

    expect((await f.toolData(tokens.body.access_token, "whoami")).data).toMatchObject({ keyName: "Claude on my laptop", coachName: "Synthetic coach" });
    const keys = await f.as("coach").query(listKeys, { now: Date.now() });
    expect(keys).toMatchObject([{ name: "Claude on my laptop", source: "connector", state: "active" }]);
    expect(await f.t.run(ctx => ctx.db.query("assistantConsentRequests").take(5))).toHaveLength(0);
  });

  it.each<[string, Record<string, string | null>, string]>([
    ["no PKCE challenge", { code_challenge: null }, "invalid_request"],
    ["the plain PKCE method", { code_challenge_method: "plain" }, "invalid_request"],
    ["another server's resource", { resource: "https://other.example/mcp" }, "invalid_target"],
    ["a response type other than code", { response_type: "token" }, "unsupported_response_type"],
  ])("/authorize with %s goes back to the app with %s", async (_label, overrides, error) => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const started = await f.authorize(client, overrides);
    expect(started.status).toBe(302);
    const back = new URL(started.location!);
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get("error")).toBe(error);
    expect(back.searchParams.get("state")).toBe("synthetic-state");
    expect(back.searchParams.get("iss")).toBe(SITE);
  });

  it.each<[string, (client: string) => Record<string, string | null>]>([
    ["an unknown app", () => ({ client_id: "vsc_unknown" })],
    ["a return address the app didn't register", () => ({ redirect_uri: "https://evil.example/callback" })],
  ])("/authorize with %s shows an error and never redirects", async (_label, overrides) => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const started = await f.authorize(client, overrides(client));
    expect(started.status).toBe(400);
    expect(started.location).toBeNull();
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, client: string, code: string) => Promise<{ status: number; body: Record<string, any> }>, string]>([
    ["a wrong code_verifier", (f, client, code) => f.exchange(client, code, { code_verifier: "x".repeat(43) }), "invalid_grant"],
    ["a wrong redirect_uri", (f, client, code) => f.exchange(client, code, { redirect_uri: "https://evil.example/callback" }), "invalid_grant"],
    ["another app's client_id", async (f, _client, code) => f.exchange((await f.register()).body.client_id as string, code), "invalid_grant"],
    ["another server's resource", (f, client, code) => f.exchange(client, code, { resource: "https://other.example/mcp" }), "invalid_target"],
    ["an expired code", async (f, client, code) => { await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantOAuthCodes").take(5)) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); }); return await f.exchange(client, code); }, "invalid_grant"],
  ])("the code exchange refuses %s, and the code can't be tried again", async (_label, attempt, error) => {
    const f = await fixture();
    const { client, code } = await f.connect();
    const refused = await attempt(f, client, code);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe(error);
    expect((await f.exchange(client, code)).body.error).toBe("invalid_grant");
  });

  it("a code used twice disconnects the app and tells the Coach", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    expect((await f.exchange(client, "0".repeat(64))).body.error).toBe("invalid_grant");
    const first = await f.exchange(client, code);
    expect(first.status).toBe(200);
    expect((await f.exchange(client, code)).body.error).toBe("invalid_grant");
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeDefined();
    expect((await f.notices()).map(n => n.title)).toContain("Connected app disconnected");
    const after = await f.mcp(first.body.access_token, "tools/list");
    expect(after.status).toBe(401);
    expect(after.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  });
});

describe("connected apps: renewal of sign-in, revocation and pause", () => {
  it("rotates on refresh; reusing an old refresh value disconnects the app", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const first = (await f.exchange(client, code)).body;
    const second = await f.refresh(client, first.refresh_token);
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect((await f.toolData(second.body.access_token, "whoami")).isError).toBe(false);
    const third = await f.refresh(client, second.body.refresh_token);
    expect(third.status).toBe(200);
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.lastRefreshAt).toBeDefined();

    const reuse = await f.refresh(client, first.refresh_token);
    expect(reuse).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeDefined();
    expect((await f.notices()).map(n => n.title)).toContain("Connected app disconnected");
    expect((await f.refresh(client, third.body.refresh_token)).body.error).toBe("invalid_grant");
    expect((await f.mcp(third.body.access_token, "tools/list")).status).toBe(401);
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, client: string, refreshToken: string) => Promise<{ status: number; body: Record<string, any> }>]>([
    ["a made-up value", (f, client) => f.refresh(client, `vsr_${"0".repeat(64)}`)],
    ["another app's client_id", async (f, _client, refreshToken) => f.refresh((await f.register()).body.client_id as string, refreshToken)],
    ["an access value instead", async (f, client) => f.refresh(client, `vsa_${"1".repeat(64)}`)],
  ])("refresh refuses %s with invalid_grant", async (_label, attempt) => {
    const f = await fixture();
    const { client, code } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    const refused = await attempt(f, client, tokens.refresh_token);
    expect(refused).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
  });

  it("a connection revoked on Admin → Assistant keys gets a 401 on /mcp and invalid_grant on refresh", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    await f.as("coach").mutation(revokeKey, { keyId: approved.keyId });
    expect((await f.mcp(tokens.access_token, "tools/list")).status).toBe(401);
    expect((await f.refresh(client, tokens.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("an expired access value is a 401 so Claude renews its sign-in", async () => {
    const f = await fixture();
    const { client, code } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantOAuthTokens").take(10)) if (row.kind === "access") await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); });
    const response = await f.mcp(tokens.access_token, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    expect((await f.refresh(client, tokens.refresh_token)).status).toBe(200);
  });

  it("a paused connection answers tools with a paused error, not a 401, and can still renew its sign-in", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    await f.as("coach").mutation(pauseKey, { keyId: approved.keyId });
    expect(await f.toolData(tokens.access_token, "look_up", { operation: "roster.list" })).toMatchObject({ isError: true, data: { error: { code: "paused" } } });
    expect((await f.refresh(client, tokens.refresh_token)).status).toBe(200);
  });

  it("renewing a connection moves its current refresh value to the new expiry", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    await f.exchange(client, code);
    const renewed = await f.as("coach").mutation(renewKey, { keyId: approved.keyId, expiry: "90d" });
    const rows = await f.t.run(ctx => ctx.db.query("assistantOAuthTokens").take(10));
    expect(rows.find(row => row.kind === "refresh")?.expiresAt).toBe(renewed.expiresAt);
  });

  it("revoking either value at /revoke disconnects the app", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    const response = await f.t.fetch("/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: tokens.refresh_token, client_id: client }).toString() });
    expect(response.status).toBe(200);
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeDefined();
    expect((await f.notices()).find(n => n.title === "Connected app disconnected")?.body).toMatch(/Claude disconnected “.*” from Venom Status, for example because you removed it in Claude/);
  });

  it("with assistant keys turned off, /mcp, metadata, registration and /token give the turned-off answer", async () => {
    const f = await fixture();
    const { client, code } = await f.connect();
    vi.stubEnv("ASSISTANT_KEYS_ENABLED", "false");
    const answers = [
      await f.t.fetch("/.well-known/oauth-protected-resource/mcp", { method: "GET" }),
      await f.t.fetch("/.well-known/oauth-authorization-server", { method: "GET" }),
      await f.t.fetch("/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: [CALLBACK] }) }),
      await f.t.fetch("/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client, redirect_uri: CALLBACK, code_verifier: VERIFIER }).toString() }),
      await f.t.fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(503);
      expect(await answer.json()).toMatchObject({ error: { code: "disabled" } });
    }
    expect((await f.authorize(client)).status).toBe(503);
  });
});

describe("connected apps: the /connect screen", () => {
  it("refuses a non-Coach in plain words", async () => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const request = new URL((await f.authorize(client)).location!).searchParams.get("request")!;
    expect(await f.as("mentor").query(getConnectRequest, { request, now: Date.now() })).toEqual({ state: "notCoach", message: ASSISTANT_CONNECT_COACH_ONLY });
    await expect(f.as("mentor").mutation(approveConnect, { request, name: "Claude", scopes: emptyAssistantScopes(), confirmationMode: "all", lifetime: "60d" })).rejects.toThrow(ASSISTANT_CONNECT_COACH_ONLY);
    await expect(f.as("mentor").mutation(denyConnect, { request })).rejects.toThrow(ASSISTANT_CONNECT_COACH_ONLY);
    expect(await f.t.run(ctx => ctx.db.query("assistantKeys").take(5))).toHaveLength(0);
  });

  it("deny sends access_denied back with the state, and the request can't be used again", async () => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const request = new URL((await f.authorize(client)).location!).searchParams.get("request")!;
    const denied = new URL((await f.as("coach").mutation(denyConnect, { request })).redirectUrl);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("state")).toBe("synthetic-state");
    expect(denied.searchParams.get("iss")).toBe(SITE);
    expect((await f.as("coach").query(getConnectRequest, { request, now: Date.now() })).state).toBe("notFound");
    await expect(f.as("coach").mutation(approveConnect, { request, name: "Claude", scopes: emptyAssistantScopes(), confirmationMode: "all", lifetime: "60d" })).rejects.toThrow(/ran out of time or was already answered/);
  });

  it("an old request shows as expired and can't be approved", async () => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const request = new URL((await f.authorize(client)).location!).searchParams.get("request")!;
    // Requests last 5 minutes.
    expect((await f.as("coach").query(getConnectRequest, { request, now: Date.now() + 4 * 60 * 1000 })).state).toBe("ready");
    expect((await f.as("coach").query(getConnectRequest, { request, now: Date.now() + 6 * 60 * 1000 })).state).toBe("expired");
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantConsentRequests").take(5)) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); });
    await expect(f.as("coach").mutation(approveConnect, { request, name: "Claude", scopes: emptyAssistantScopes(), confirmationMode: "all", lifetime: "60d" })).rejects.toThrow(/ran out of time or was already answered/);
  });

  it("refuses health changes on a connection, like on a key", async () => {
    const f = await fixture();
    const client = (await f.register()).body.client_id as string;
    const request = new URL((await f.authorize(client)).location!).searchParams.get("request")!;
    await expect(f.as("coach").mutation(approveConnect, { request, name: "Claude", scopes: { ...emptyAssistantScopes(), health: "write" }, confirmationMode: "all", lifetime: "60d" })).rejects.toThrow(/at most/);
  });
});

describe("connected apps: cleanup", () => {
  it("removes unused apps after 7 days and expired sign-in records, and keeps apps a Coach connected", async () => {
    const f = await fixture();
    const { client: connected } = await f.connect();
    const unused = (await f.register()).body.client_id as string;
    await f.t.run(async ctx => {
      for (const row of await ctx.db.query("assistantOAuthClients").take(10)) await ctx.db.patch(row._id, { createdAt: Date.now() - 8 * DAY });
      for (const row of await ctx.db.query("assistantOAuthCodes").take(10)) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    await f.t.mutation(assistantRefs.cleanupConnections, {});
    const left = await f.t.run(async ctx => ({ clients: (await ctx.db.query("assistantOAuthClients").take(10)).map(row => row.clientId), codes: await ctx.db.query("assistantOAuthCodes").take(10) }));
    expect(left.clients).toEqual([connected]);
    expect(left.clients).not.toContain(unused);
    expect(left.codes).toHaveLength(0);
  });
});

describe("connected apps: review fixes (December 3, 2026)", () => {
  it("a refresh retried within 60 seconds, before its replacement was used, gets a fresh pair and stays connected", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const first = (await f.exchange(client, code)).body;
    const lost = (await f.refresh(client, first.refresh_token)).body;
    const retried = await f.refresh(client, first.refresh_token);
    expect(retried.status).toBe(200);
    expect(retried.body.refresh_token).not.toBe(lost.refresh_token);
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeUndefined();
    expect((await f.notices()).map(n => n.title)).not.toContain("Connected app disconnected");
    // The lost pair was voided: its refresh value is unknown now, and its access no longer works.
    expect((await f.refresh(client, lost.refresh_token)).body.error).toBe("invalid_grant");
    expect((await f.mcp(lost.access_token, "tools/list")).status).toBe(401);
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeUndefined();
    expect((await f.toolData(retried.body.access_token, "whoami")).isError).toBe(false);
    expect((await f.refresh(client, retried.body.refresh_token)).status).toBe(200);
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, client: string, first: string, second: string) => Promise<void>]>([
    ["more than 60 seconds after its first use", async (f, _client, first) => {
      await f.t.run(async ctx => { const row = (await ctx.db.query("assistantOAuthTokens").take(20)).find(r => r.kind === "refresh" && r.usedAt !== undefined); await ctx.db.patch(row!._id, { usedAt: Date.now() - 61_000 }); void first; });
    }],
    ["after its replacement was used", async (f, client, _first, second) => { expect((await f.refresh(client, second)).status).toBe(200); }],
  ])("a refresh value sent again %s disconnects the app and tells the Coach", async (_label, between) => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const first = (await f.exchange(client, code)).body.refresh_token as string;
    const second = (await f.refresh(client, first)).body.refresh_token as string;
    await between(f, client, first, second);
    expect((await f.refresh(client, first)).body.error).toBe("invalid_grant");
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeDefined();
    expect((await f.notices()).map(n => n.title)).toContain("Connected app disconnected");
  });

  it("only failed guesses use up the /token limit: valid sign-ins keep working after it is spent", async () => {
    // This limit refills as time passes, so the clock must not move between attempts.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
    const f = await fixture();
    const { client, code } = await f.connect();
    let tokens = (await f.exchange(client, code)).body;
    // More valid renewals than the limit allows guesses: none are refused.
    for (let i = 0; i < 35; i++) {
      const next = await f.refresh(client, tokens.refresh_token);
      expect(next.status).toBe(200);
      tokens = next.body;
    }
    for (let i = 0; i < 30; i++) expect((await f.refresh(client, `vsr_${i.toString(16).padStart(64, "0")}`)).status).toBe(400);
    const limited = await f.t.fetch("/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: `vsr_${"f".repeat(64)}`, client_id: client }).toString() });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(await limited.json()).toMatchObject({ error: "invalid_request" });
    expect((await f.refresh(client, tokens.refresh_token)).status).toBe(200);
  });

  it("/authorize is limited per app, so another app can't use up a real sign-in's allowance", async () => {
    // This limit refills as time passes, so the clock must not move between attempts.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
    const f = await fixture();
    const noisy = (await f.register()).body.client_id as string;
    for (let i = 0; i < 30; i++) expect((await f.authorize(noisy)).status).toBe(302);
    expect(new URL((await f.authorize(noisy)).location!).searchParams.get("error")).toBe("temporarily_unavailable");
    const real = (await f.register()).body.client_id as string;
    expect(new URL((await f.authorize(real)).location!).pathname).toBe("/connect");
  });

  it.each<[string, Record<string, string>, string | null, number, string]>([
    ["no client_id", { grant_type: "refresh_token", refresh_token: `vsr_${"0".repeat(64)}` }, "application/x-www-form-urlencoded", 400, "invalid_request"],
    ["an unknown client_id", { grant_type: "refresh_token", refresh_token: `vsr_${"0".repeat(64)}`, client_id: "vsc_unknown" }, "application/x-www-form-urlencoded", 401, "invalid_client"],
    ["a JSON body", { grant_type: "refresh_token" }, "application/json", 400, "invalid_request"],
    ["an unsupported grant type", { grant_type: "client_credentials", client_id: "vsc_any" }, "application/x-www-form-urlencoded", 400, "unsupported_grant_type"],
  ])("/token with %s answers %i %s", async (_label, form, type, status, error) => {
    const f = await fixture();
    const response = await f.t.fetch("/token", { method: "POST", headers: type ? { "Content-Type": type } : {}, body: new URLSearchParams(form).toString() });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error });
    if (error === "invalid_client") expect(response.headers.get("WWW-Authenticate")).toContain("Basic");
  });

  it("a refresh value past its own expiry is refused without disconnecting the app", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantOAuthTokens").take(10)) if (row.kind === "refresh") await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); });
    expect((await f.refresh(client, tokens.refresh_token)).body.error).toBe("invalid_grant");
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.revokedAt).toBeUndefined();
  });

  it("cleanup keeps a working connection's refresh values and carries them to its expiry", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const first = (await f.exchange(client, code)).body;
    const second = (await f.refresh(client, first.refresh_token)).body;
    await f.t.run(async ctx => { for (const row of await ctx.db.query("assistantOAuthTokens").take(10)) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); });
    await f.t.mutation(assistantRefs.cleanupConnections, {});
    const left = await f.t.run(async ctx => ({ rows: await ctx.db.query("assistantOAuthTokens").take(10), key: await ctx.db.get(approved.keyId) }));
    expect(left.rows.map(row => row.kind)).toEqual(["refresh", "refresh"]);
    expect(left.rows.every(row => row.expiresAt === left.key!.expiresAt)).toBe(true);
    expect((await f.refresh(client, second.refresh_token)).status).toBe(200);
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, keyId: Id<"assistantKeys">) => Promise<unknown>, boolean]>([
    ["after it expired and cleanup removed its sign-in", async (f, keyId) => {
      // Refresh values never outlast their connection, so they expire with it.
      await f.t.run(async ctx => {
        await ctx.db.patch(keyId, { expiresAt: Date.now() - 1 });
        for (const row of await ctx.db.query("assistantOAuthTokens").take(10)) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
      });
      await f.t.mutation(assistantRefs.cleanupConnections, {});
      expect(await f.t.run(ctx => ctx.db.query("assistantOAuthTokens").take(10))).toHaveLength(0);
    }, false],
    ["while it is no longer signed in", async (f, keyId) => {
      await f.t.run(async ctx => {
        await ctx.db.patch(keyId, { createdAt: Date.now() - DAY });
        for (const row of await ctx.db.query("assistantOAuthTokens").take(10)) await ctx.db.delete(row._id);
      });
    }, true],
  ])("renewing a connected app %s tells the Coach to reconnect from Claude", async (_label, setup, flagged) => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    await f.exchange(client, code);
    await setup(f, approved.keyId);
    const before = (await f.t.run(ctx => ctx.db.get(approved.keyId)))?.expiresAt;
    await expect(f.as("coach").mutation(renewKey, { keyId: approved.keyId, expiry: "60d" })).rejects.toThrow(ASSISTANT_CONNECTOR_RECONNECT);
    expect((await f.t.run(ctx => ctx.db.get(approved.keyId)))?.expiresAt).toBe(before);
    const listed = (await f.as("coach").query(listKeys, { now: Date.now() })).find(key => key.keyId === approved.keyId);
    expect(listed?.needsReconnect).toBe(flagged);
  });

  it("a signed-in connection is not marked as needing to reconnect", async () => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    await f.exchange(client, code);
    await f.t.run(ctx => ctx.db.patch(approved.keyId, { createdAt: Date.now() - DAY }));
    expect((await f.as("coach").query(listKeys, { now: Date.now() })).find(key => key.keyId === approved.keyId)?.needsReconnect).toBe(false);
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, keyId: Id<"assistantKeys">) => Promise<unknown>]>([
    ["revoked", (f, keyId) => f.as("coach").mutation(revokeKey, { keyId })],
    ["expired", (f, keyId) => f.t.run(ctx => ctx.db.patch(keyId, { expiresAt: Date.now() - 1 }))],
    ["its Coach is no longer a Coach", (f) => f.t.run(ctx => ctx.db.patch(f.people.coach.app, { role: "mentor" }))],
  ])("the 401 for a connection that is %s never names it", async (_label, change) => {
    const f = await fixture();
    const { client, code, approved } = await f.connect();
    const tokens = (await f.exchange(client, code)).body;
    await f.t.run(ctx => ctx.db.patch(approved.keyId, { name: "Synthetic private name" }));
    await change(f, approved.keyId);
    const response = await f.mcp(tokens.access_token, "tools/list");
    expect(response.status).toBe(401);
    expect(response.body?.error?.message).toBe("This connection isn't signed in to Venom Status.");
    expect(JSON.stringify(response.body)).not.toContain("Synthetic private name");
  });
});
