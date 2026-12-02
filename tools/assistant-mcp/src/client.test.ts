import { describe, expect, test } from "bun:test";
import { AssistantApiError, callApi, describeApiError, readConfig, redactKey } from "./client.ts";

const KEY = `vsk_${"a1".repeat(32)}`;
const config = { baseUrl: "https://example-team.convex.site", key: KEY };

describe("configuration", () => {
  test("accepts a complete configuration and trims a trailing slash", () => {
    const result = readConfig({ VENOM_STATUS_URL: "https://example-team.convex.site/", VENOM_STATUS_ASSISTANT_KEY: KEY });
    expect(result).toEqual({ ok: true, config: { baseUrl: "https://example-team.convex.site", key: KEY } });
  });
  test.each([
    [{}, "VENOM_STATUS_URL"],
    [{ VENOM_STATUS_URL: "https://example-team.convex.site" }, "VENOM_STATUS_ASSISTANT_KEY"],
    [{ VENOM_STATUS_URL: "https://example-team.convex.site", VENOM_STATUS_ASSISTANT_KEY: "vsk_short" }, "doesn't look like"],
    [{ VENOM_STATUS_URL: "http://example-team.convex.site", VENOM_STATUS_ASSISTANT_KEY: KEY }, "https://"],
  ])("explains what to fix: %j", (env, expected) => {
    const result = readConfig(env);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(expected);
  });
});

describe("errors", () => {
  test("passes the server's message and next step through", () => {
    expect(describeApiError(403, { error: { code: "forbidden", message: "The key can't change Fees.", nextStep: "Ask the Coach to change its access." } }))
      .toBe("The key can't change Fees. Next step: Ask the Coach to change its access.");
  });
  test("tells the assistant how long to wait when rate limited", () => {
    expect(describeApiError(429, { error: { code: "rate_limited", message: "Too many requests.", nextStep: "Wait.", retryAfterMs: 4200 } })).toContain("about 5 seconds");
  });
  test("never lets the key appear in an error", async () => {
    const leaky = (async () => new Response(JSON.stringify({ error: { message: `Bad key ${KEY}`, nextStep: "Check it." } }), { status: 401 })) as unknown as typeof fetch;
    const error = await callApi(config, "GET", "/whoami", undefined, leaky).catch(cause => cause);
    expect(error).toBeInstanceOf(AssistantApiError);
    expect((error as Error).message).not.toContain(KEY);
    expect(redactKey(`x ${KEY} y`)).not.toContain(KEY);
  });
  test("says what happened when Venom Status can't be reached", async () => {
    const offline = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const error = await callApi(config, "GET", "/whoami", undefined, offline).catch(cause => cause);
    expect((error as Error).message).toContain("Couldn't reach Venom Status");
    expect((error as Error).message).not.toContain(KEY);
  });
});
