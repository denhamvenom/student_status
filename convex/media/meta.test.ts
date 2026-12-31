import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetaConfig } from "../lib/metaConfig";
import { mapMetaError, MetaFailure, metaRead, withPageToken, type MetaFetch, type MetaRead } from "./meta";

// The wrapper around graph.facebook.com (IMPLEMENTATION.md 5.2). Nothing here reaches a network; every value is made up.
const config: MetaConfig = { pageId: "111111111111111", igUserId: "22222222222222222", token: "FAKE-token-not-a-real-meta-token", appSecret: "fake-app-secret-0000000000" };
const PAGE_TOKEN = "FAKE-page-token-not-a-real-one";
const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
const fetching = (respond: () => Response | Promise<Response>) => vi.fn<MetaFetch>(async () => respond());
const failureOf = async (promise: Promise<unknown>): Promise<MetaFailure> => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(MetaFailure);
  return error as MetaFailure;
};
const page: MetaRead = { kind: "page", id: config.pageId };
afterEach(() => { vi.restoreAllMocks(); });

describe("a call to Meta", () => {
  it("sends the token in the header only, with its proof, follows no redirect and can be stopped", async () => {
    const fetchFn = fetching(() => answer({ id: config.pageId, name: "Made-up Page" }));
    await metaRead(config, config.token, page, { fetchFn });
    const [address, init] = fetchFn.mock.calls[0];
    const url = new URL(address);
    expect(`${url.origin}${url.pathname}`).toBe(`https://graph.facebook.com/v26.0/${config.pageId}`);
    expect([...url.searchParams.keys()].sort()).toEqual(["appsecret_proof", "fields"]);
    expect(url.searchParams.get("fields")).toBe("id,name");
    expect(url.searchParams.get("appsecret_proof")).toBe(createHmac("sha256", config.appSecret).update(config.token).digest("hex"));
    expect(address).not.toContain(config.token);
    expect(address).not.toContain(config.appSecret);
    expect(init?.headers).toEqual({ Authorization: `Bearer ${config.token}` });
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["an ID with a path in it", { kind: "page", id: "1/../me" }],
    ["an ID that is an address", { kind: "page", id: "https://example.invalid" }],
    ["a kind it does not know", { kind: "anything", id: "1" }],
  ])("refuses %s without calling", async (_what, read) => {
    const fetchFn = fetching(() => answer({}));
    expect((await failureOf(metaRead(config, config.token, read as MetaRead, { fetchFn }))).code).toBe("unknown");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([301, 302, 307])("does not follow a %i redirect", async status => {
    const fetchFn = fetching(() => new Response(null, { status, headers: { location: "https://example.invalid/steal" } }));
    expect((await failureOf(metaRead(config, config.token, page, { fetchFn }))).code).toBe("unknown");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("gives up after its time limit", async () => {
    let signal: AbortSignal | undefined;
    const fetchFn = vi.fn<MetaFetch>((_url, init) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => undefined); });
    const failure = await failureOf(metaRead(config, config.token, page, { fetchFn, timeLimitMs: 5 }));
    expect(failure).toMatchObject({ code: "network", retryable: true });
    expect(signal?.aborted).toBe(true);
  });

  it.each([
    ["is not JSON", () => answer("<html>no</html>")],
    ["is not an object", () => answer("[1]")],
    ["is empty", () => new Response(null, { status: 200 })],
    ["says it is far too long", () => answer({ id: "1" }, 200, { "content-length": "1000000" })],
    ["is far too long", () => answer({ name: "x".repeat(70_000) })],
  ])("calls an answer that %s unknown", async (_what, respond) => {
    expect((await failureOf(metaRead(config, config.token, page, { fetchFn: fetching(respond) }))).code).toBe("unknown");
  });

  it("calls a failure to connect network", async () => {
    const fetchFn = vi.fn<MetaFetch>(async () => { throw new TypeError("fetch failed"); });
    expect(await failureOf(metaRead(config, config.token, page, { fetchFn }))).toMatchObject({ code: "network", retryable: true });
  });

  it("keeps only the mapped code and Meta’s numbers", async () => {
    const fetchFn = fetching(() => answer({ error: { message: "made-up words", type: "OAuthException", code: 190, error_subcode: 463, fbtrace_id: "trace" } }, 400));
    const failure = await failureOf(metaRead(config, config.token, page, { fetchFn }));
    expect(failure).toMatchObject({ code: "auth", metaCode: 190, metaSubcode: 463, retryable: false });
    expect(failure.cause).toBeUndefined();
    expect(failure.message).toBe("Meta call failed: auth");
  });

  it("reads an error answered with a success status", async () => {
    expect((await failureOf(metaRead(config, config.token, page, { fetchFn: fetching(() => answer({ error: { code: 10 } })) }))).code).toBe("permission");
  });
});

describe("Meta’s error codes", () => {
  it.each([
    [190, undefined, 400, "auth"], [102, undefined, 400, "auth"],
    [3, undefined, 400, "permission"], [10, undefined, 403, "permission"], [200, undefined, 403, "permission"], [299, undefined, 403, "permission"],
    [4, undefined, 400, "rate_limited"], [17, undefined, 400, "rate_limited"], [32, undefined, 400, "rate_limited"], [613, undefined, 400, "rate_limited"],
    [80001, undefined, 400, "rate_limited"], [80002, undefined, 400, "rate_limited"], [9, 2207042, 400, "rate_limited"], [undefined, undefined, 429, "rate_limited"],
    [100, 2207004, 400, "media_spec"], [100, 2207005, 400, "media_spec"], [100, 2207009, 400, "media_spec"], [100, 2207010, 400, "media_spec"], [100, 2207026, 400, "media_spec"],
    [341, undefined, 400, "rate_limited"], [100, 2207001, 400, "server"], [100, 2207003, 400, "server"], [100, 2207050, 400, "permission"], [100, 2207051, 400, "permission"], [100, 2207057, 400, "media_spec"],
    [1, undefined, 500, "server"], [2, undefined, 500, "server"], [undefined, undefined, 503, "server"],
    [100, 33, 400, "unknown"], [368, undefined, 400, "unknown"], [300, undefined, 400, "unknown"], [undefined, undefined, 401, "unknown"], [undefined, undefined, 404, "unknown"],
  ] as const)("code %s, subcode %s, status %i is %s", (code, subcode, status, mapped) => {
    expect(mapMetaError(code, subcode, status)).toBe(mapped);
  });
});

describe("the Page token", () => {
  const tokenAnswer = () => answer({ id: config.pageId, access_token: PAGE_TOKEN });

  it("is read with the system user token and handed over", async () => {
    const fetchFn = fetching(tokenAnswer);
    const seen: string[] = [];
    await expect(withPageToken(config, async token => { seen.push(token); return "posted"; }, { fetchFn })).resolves.toBe("posted");
    expect(seen).toEqual([PAGE_TOKEN]);
    expect(new URL(fetchFn.mock.calls[0][0]).searchParams.get("fields")).toBe("id,access_token");
    expect(fetchFn.mock.calls[0][1]?.headers).toEqual({ Authorization: `Bearer ${config.token}` });
  });

  it("signs a call made with it with its own proof", async () => {
    const fetchFn = fetching(tokenAnswer);
    await withPageToken(config, token => metaRead(config, token, page, { fetchFn: fetching(() => answer({})) }), { fetchFn });
    const second = fetching(() => answer({}));
    await withPageToken(config, token => metaRead(config, token, page, { fetchFn: second }), { fetchFn });
    expect(new URL(second.mock.calls[0][0]).searchParams.get("appsecret_proof")).toBe(createHmac("sha256", config.appSecret).update(PAGE_TOKEN).digest("hex"));
    expect(second.mock.calls[0][0]).not.toContain(PAGE_TOKEN);
  });

  it.each([
    ["no token", { id: config.pageId }],
    ["another Page", { id: "9", access_token: PAGE_TOKEN }],
  ])("is refused when the answer has %s", async (_what, body) => {
    const use = vi.fn(async () => null);
    expect((await failureOf(withPageToken(config, use, { fetchFn: fetching(() => answer(body)) }))).code).toBe("unknown");
    expect(use).not.toHaveBeenCalled();
  });

  it("does not let an error that holds it out", async () => {
    const failure = await failureOf(withPageToken(config, async token => { throw new Error(`could not post with ${token}`); }, { fetchFn: fetching(tokenAnswer) }));
    expect(`${failure.message} ${failure.stack} ${JSON.stringify(failure)}`).not.toContain(PAGE_TOKEN);
    expect(failure.cause).toBeUndefined();
  });
});
