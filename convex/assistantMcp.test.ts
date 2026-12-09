/// <reference types="vite/client" />
/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP and JSON-RPC answers are untyped JSON read loosely in assertions */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference } from "convex/server";
import schema from "./schema";
import { createTest } from "../testUtils";
import type { Id } from "./_generated/dataModel";
import { ASSISTANT_UNTRUSTED_NOTICE, emptyAssistantScopes, type AssistantConfirmationMode, type AssistantScopes } from "../shared/assistant-keys";

const modules = import.meta.glob("./**/*.ts");

const createKey = makeFunctionReference<"mutation", { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; expiry: "30d" | "90d" | "1y" }, { keyId: Id<"assistantKeys">; token: string }>("assistantKeys:createKey");
const pauseKey = makeFunctionReference<"mutation", { keyId: Id<"assistantKeys"> }, null>("assistantKeys:pauseKey");
const approve = makeFunctionReference<"mutation", { requestId: Id<"assistantRequests"> }, { status: string; failureMessage: string | null }>("assistantKeys:approvePendingRequest");

const SITE = "https://synthetic.convex.site";
const DAY = 24 * 60 * 60 * 1000;
type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

beforeEach(() => {
  vi.stubEnv("ASSISTANT_KEYS_ENABLED", "true");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("SITE_URL", "https://app.example.invalid");
});
afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const t = createTest(schema, modules);
  rateLimiter.register(t);
  const ids = await t.run(async ctx => {
    const people: Record<string, { user: Id<"users">; app: Id<"appUsers"> }> = {};
    for (const [key, role] of [["coach", "coach"], ["mentor", "mentor"], ["student", "student"]] as const) {
      const email = `${key}@example.invalid`;
      const user = await ctx.db.insert("users", { email });
      const app = await ctx.db.insert("appUsers", { authUserId: user, email, name: `Synthetic ${key}`, role, active: true, travelLead: false, financialEdit: false });
      people[key] = { user, app };
    }
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, permissionVersion: "DRAFT", createdBy: people.coach.app });
    await ctx.db.insert("familyLinkSeasonBackfill", { key: "team", state: "complete", phase: "verify", cursor: null, scanned: 0, unresolved: 0, generation: 1, startedBy: people.coach.app, updatedAt: 0 });
    const student = await ctx.db.insert("students", { seasonId: season, userId: people.student.app, legalName: "Synthetic Student", preferredName: "Student", email: "student@example.invalid", subteam: "Build", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "reported", text: "Synthetic allergy" }, medications: { state: "none" } });
    await ctx.db.insert("events", { seasonId: season, name: "Synthetic Outreach", type: "Outreach", startsAt: Date.now() + 10 * DAY, endsAt: Date.now() + 11 * DAY, destination: "Test", travel: "", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
    return { people, student };
  });
  const as = (key: string) => t.withIdentity({ subject: `${ids.people[key].user}|session` });
  const newKey = (scopes: Partial<AssistantScopes>, confirmationMode: AssistantConfirmationMode = "sensitive") => as("coach").mutation(createKey, { name: "Laptop", scopes: { ...emptyAssistantScopes(), ...scopes }, confirmationMode, expiry: "30d" });
  const post = async (token: string | null, body: unknown, headers: Record<string, string> = {}) => {
    const response = await t.fetch("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) as Record<string, any> : null };
  };
  const rpc = (token: string | null, method: string, params?: unknown, headers?: Record<string, string>) => post(token, { jsonrpc: "2.0", id: 7, method, ...(params === undefined ? {} : { params }) }, headers);
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const response = await rpc(token, "tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const result = response.body!.result as ToolResult;
    // Every result, including errors, starts with the untrusted-data notice and keeps the typed data in its own block.
    expect(result.content[0]).toEqual({ type: "text", text: ASSISTANT_UNTRUSTED_NOTICE });
    expect(result.content).toHaveLength(2);
    return { isError: result.isError === true, data: JSON.parse(result.content[1].text) as Record<string, any> };
  };
  const firstState = () => t.run(ctx => ctx.db.query("firstRegistrationStates").withIndex("by_studentId", q => q.eq("studentId", ids.student)).unique());
  return { t, ids, as, newKey, post, rpc, tool, firstState };
}

describe("MCP endpoint: handshake and transport", () => {
  // 2025-03-26 (which allowed batches) is no longer offered; a client asking for it gets the latest version instead.
  it.each([["2025-06-18", "2025-06-18"], ["2025-11-25", "2025-11-25"], ["2025-03-26", "2025-11-25"], ["1999-01-01", "2025-11-25"]])("initialize asked for %s answers %s", async (asked, expected) => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    const response = await f.rpc(key.token, "initialize", { protocolVersion: asked, capabilities: {}, clientInfo: { name: "synthetic", version: "1" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("Mcp-Session-Id")).toBeNull();
    expect(response.body).toMatchObject({ jsonrpc: "2.0", id: 7, result: { protocolVersion: expected, capabilities: { tools: {} }, serverInfo: { name: "venom-status" } } });
  });

  it("tells Claude, in plain words and with no address or id, that reports are kept in the team's shared Google Drive", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    const instructions = (await f.rpc(key.token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "synthetic", version: "1" } })).body!.result.instructions as string;
    expect(instructions).toContain("Team reports (attendance, money sheets and others) are also kept in the team's shared Google Drive. If you have a Google Drive connector, use it for a whole report rather than many look-ups; those files are updated on a schedule, so use look_up when you need the latest numbers. Otherwise use the team-wide lists (fees.whoOwes, permissions.missing, health.incomplete).");
    expect(instructions).toContain("keep paging until nextCursor is null");
    expect(instructions).toContain("Only roster.list and fundraisers.list take search.");
    expect(instructions).toContain("the Coach can remove it on Money → Fundraisers.");
    expect(instructions).not.toMatch(/https?:|docs\.google|drive\.google|[A-Za-z0-9_-]{25,}/);
  });

  it("accepts notifications with 202, answers ping, and lists the six split tools with their hints", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    const note = await f.post(key.token, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(note).toMatchObject({ status: 202, body: null });
    expect((await f.rpc(key.token, "ping")).body).toMatchObject({ id: 7, result: {} });
    const tools = (await f.rpc(key.token, "tools/list")).body!.result.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(tools.map(tool => tool.name)).toEqual(["whoami", "list_operations", "look_up", "preview_change", "make_change", "check_request"]);
    for (const tool of tools) expect(tool.name.length).toBeLessThanOrEqual(64);
    const hints = Object.fromEntries(tools.map(tool => [tool.name, tool.annotations]));
    expect(hints.look_up).toMatchObject({ readOnlyHint: true });
    expect(hints.preview_change).toMatchObject({ readOnlyHint: true });
    expect(hints.make_change).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it.each<[string, (f: Awaited<ReturnType<typeof fixture>>, token: string) => Promise<{ status: number; body: Record<string, any> | null }>, number, number | null]>([
    ["GET", async (f) => { const r = await f.t.fetch("/mcp", { method: "GET" }); return { status: r.status, body: null }; }, 405, null],
    ["DELETE", async (f) => { const r = await f.t.fetch("/mcp", { method: "DELETE" }); return { status: r.status, body: null }; }, 405, null],
    ["a foreign Origin", (f, token) => f.rpc(token, "ping", undefined, { Origin: "https://evil.example" }), 403, -32000],
    ["an unsupported MCP-Protocol-Version", (f, token) => f.rpc(token, "ping", undefined, { "MCP-Protocol-Version": "1999-01-01" }), 400, -32600],
    ["MCP-Protocol-Version 2025-03-26", (f, token) => f.rpc(token, "ping", undefined, { "MCP-Protocol-Version": "2025-03-26" }), 400, -32600],
    ["a body that isn't JSON", (f, token) => f.post(token, "{nope"), 400, -32700],
    ["a batch", (f, token) => f.post(token, [{ jsonrpc: "2.0", id: 1, method: "ping" }]), 400, -32600],
    ["an unknown method", (f, token) => f.rpc(token, "resources/list"), 200, -32601],
    ["an unknown tool", (f, token) => f.rpc(token, "tools/call", { name: "delete_everything", arguments: {} }), 200, -32602],
  ])("refuses %s", async (_label, send, status, code) => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    const response = await send(f, key.token);
    expect(response.status).toBe(status);
    if (code !== null) expect(response.body?.error?.code).toBe(code);
  });

  it("allows Claude's own origin", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    expect((await f.rpc(key.token, "ping", undefined, { Origin: "https://claude.ai", "MCP-Protocol-Version": "2025-06-18" })).status).toBe(200);
  });

  it.each([["no sign-in", null], ["something that isn't a key", "not-a-key"], ["an unknown key", `vsk_${"0".repeat(64)}`], ["an unknown connection", `vsa_${"0".repeat(64)}`]])("answers %s with a 401 that points to the sign-in details", async (_label, token) => {
    const f = await fixture();
    const response = await f.rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "1" } });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(`Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("gives the turned-off answer when assistant keys are off", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    vi.stubEnv("ASSISTANT_KEYS_ENABLED", "false");
    const response = await f.rpc(key.token, "tools/list");
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ error: { code: "disabled", message: "Assistant keys are turned off on this Venom Status deployment." } });
  });
});

describe("MCP endpoint: tools", () => {
  it("whoami, list_operations and look_up return typed data after the notice", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read", first: "write" });
    expect(await f.tool(key.token, "whoami")).toMatchObject({ isError: false, data: { keyName: "Laptop", coachName: "Synthetic coach", scopes: { roster: "read", first: "write" } } });
    const all = await f.tool(key.token, "list_operations");
    expect(all.data.operations.map((op: { category: string }) => op.category)).toEqual(expect.arrayContaining(["roster", "first"]));
    const first = await f.tool(key.token, "list_operations", { category: "first" });
    expect(first.data.operations.length).toBeGreaterThan(0);
    expect(first.data.operations.every((op: { category: string }) => op.category === "first")).toBe(true);
    const roster = await f.tool(key.token, "look_up", { operation: "roster.list", args: {} });
    expect(roster.isError).toBe(false);
    expect(roster.data).toMatchObject({ status: "done", operation: "roster.list" });
    expect(JSON.stringify(roster.data)).toContain("Synthetic Student");
    // The read allow-list still applies: no health details or emails reach the connector.
    expect(JSON.stringify(roster.data)).not.toMatch(/Synthetic allergy|student@example\.invalid/);
  });

  it.each<[string, string, Record<string, unknown>, string]>([
    ["look_up refuses a change", "look_up", { operation: "first.verify", args: {} }, "bad_request"],
    ["preview_change refuses a read", "preview_change", { operation: "roster.list" }, "bad_request"],
    ["make_change refuses a read", "make_change", { operation: "roster.list" }, "bad_request"],
    ["look_up refuses an unknown operation", "look_up", { operation: "keys.create" }, "not_found"],
    ["look_up refuses an area the connection can't see", "look_up", { operation: "health.status", args: {} }, "forbidden"],
    ["check_request needs a request id", "check_request", {}, "bad_request"],
  ])("%s, as a tool error after the notice", async (_label, name, args, code) => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read", first: "write" });
    const result = await f.tool(key.token, name, args);
    expect(result).toMatchObject({ isError: true, data: { error: { code } } });
    // Messages name tools, not REST paths.
    expect(JSON.stringify(result.data)).not.toContain("/assistant/v1");
  });

  it("counts a refused tool call for the repeated-refusals alert", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    await f.tool(key.token, "look_up", { operation: "health.status", args: {} });
    expect((await f.t.run(ctx => ctx.db.get(key.keyId)))?.refusalCount).toBe(1);
  });

  it("previews without changing, asks the Coach, and check_request follows the answer", async () => {
    const f = await fixture();
    const key = await f.newKey({ first: "write" }, "all");
    const args = { studentId: f.ids.student, expectedRevision: 0, teamAccepted: true, consentRelease: true };
    const preview = await f.tool(key.token, "preview_change", { operation: "first.verify", args });
    expect(preview).toMatchObject({ isError: false, data: { status: "preview", needsApproval: true } });
    expect(preview.data.guidance).toMatch(/Nothing was changed/);
    expect((await f.firstState())?.status).not.toBe("verified");
    const pending = await f.tool(key.token, "make_change", { operation: "first.verify", args });
    expect(pending.data).toMatchObject({ status: "pending" });
    const requestId = pending.data.requestId as Id<"assistantRequests">;
    expect((await f.tool(key.token, "check_request", { request_id: requestId })).data).toMatchObject({ status: "pending", summary: expect.stringMatching(/waiting/) });
    expect(await f.as("coach").mutation(approve, { requestId })).toMatchObject({ status: "approved" });
    expect((await f.tool(key.token, "check_request", { request_id: requestId })).data).toMatchObject({ status: "approved", result: { revision: 1 } });
    expect((await f.firstState())?.status).toBe("verified");
  });

  it("under Approve in the assistant, make_change is done at once with a plain summary, and the tool text says to get a clear yes first", async () => {
    const f = await fixture();
    const key = await f.newKey({ first: "write", announcements: "write" }, "assistant");
    const tools = (await f.rpc(key.token, "tools/list")).body!.result.tools as { name: string; description: string; annotations: Record<string, boolean> }[];
    const change = tools.find(tool => tool.name === "make_change")!;
    expect(change.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(change.description).toMatch(/Approve in the assistant.*IMMEDIATELY.*clear yes in the chat/s);
    expect(tools.find(tool => tool.name === "whoami")!.description).toMatch(/confirmationMode.*assistant.*clear yes/s);
    expect((await f.tool(key.token, "whoami", {})).data).toMatchObject({ confirmationMode: "assistant" });
    const args = { studentId: f.ids.student, expectedRevision: 0, teamAccepted: true, consentRelease: true };
    const preview = await f.tool(key.token, "preview_change", { operation: "first.verify", args });
    expect(preview.data).toMatchObject({ status: "preview", needsApproval: false, guidance: expect.stringMatching(/immediately.*clear yes in the chat/) });
    const made = await f.tool(key.token, "make_change", { operation: "first.verify", args });
    expect(made).toMatchObject({ isError: false, data: { status: "done", operation: "first.verify", result: { revision: 1 }, summary: expect.stringMatching(/made right away/), guidance: expect.stringMatching(/nothing is waiting/) } });
    expect(made.data).not.toHaveProperty("requestId");
    expect((await f.firstState())?.status).toBe("verified");
    // A sensitive change is made right away too: this key's Coach already said yes in the chat.
    const posted = await f.tool(key.token, "make_change", { operation: "announcements.create", args: { body: "Synthetic message", pin: false } });
    expect(posted.data).toMatchObject({ status: "done" });
  });

  it("a paused key still completes the handshake but every tool answers that it is paused", async () => {
    const f = await fixture();
    const key = await f.newKey({ roster: "read" });
    await f.as("coach").mutation(pauseKey, { keyId: key.keyId });
    expect((await f.rpc(key.token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "1" } })).status).toBe(200);
    expect((await f.rpc(key.token, "tools/list")).status).toBe(200);
    expect(await f.tool(key.token, "look_up", { operation: "roster.list" })).toMatchObject({ isError: true, data: { error: { code: "paused", message: "This key is paused." } } });
  });
});
