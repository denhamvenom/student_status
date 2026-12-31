// The one place that talks to Meta (Venom Media, IMPLEMENTATION.md 5.1, 5.2). Internal only: nothing here is a Convex function, and no screen reaches it.
//
// - The caller names what to read; this file builds the host, version, path and query. There is no way to hand it a URL.
// - A token goes only in the `Authorization: Bearer` header, with `appsecret_proof` (HMAC-SHA256 of that token). No redirect is followed.
// - Every failure, exceptions included, becomes a `MetaFailure`: a mapped code, Meta's numeric code and subcode, and whether trying again can help.
//   Nothing Meta or `fetch` said is logged, kept, thrown on or attached as a `cause`.

import type { MetaCode } from "../lib/mediaValidators";
import type { MetaConfig } from "../lib/metaConfig";

export const META_API_VERSION = "v26.0";
const ORIGIN = "https://graph.facebook.com";
const TIME_LIMIT_MS = 10_000;
/** Far more than the few fields asked for here. */
const MAX_ANSWER_BYTES = 64 * 1024;

const RETRYABLE: ReadonlySet<MetaCode> = new Set<MetaCode>(["rate_limited", "network", "server", "processing_timeout"]);

export class MetaFailure extends Error {
  readonly retryable: boolean;
  constructor(readonly code: MetaCode, readonly metaCode?: number, readonly metaSubcode?: number) {
    super(`Meta call failed: ${code}`);
    this.name = "MetaFailure";
    this.retryable = RETRYABLE.has(code);
  }
}

// Source: Meta for Developers, "Graph API: Handling Errors" (general codes), "Rate Limits" (4, 17, 32, 613, 800xx) and "Instagram Platform: Error
// Codes" (publishing subcodes). Checked on 2026-12-31 against the Handling Errors and Instagram Error Codes pages: 341 and subcodes 2207001,
// 2207003, 2207050, 2207051 and 2207057. The other entries were written from those documents as known on that day. No entry has been checked
// against a live answer. A code that is not listed with certainty is "unknown", which changes no account's status. `processing_timeout` has no Meta code; M9 sets it when its own waiting runs out.
const BY_SUBCODE: ReadonlyMap<number, MetaCode> = new Map([
  [2207004, "media_spec"], // Instagram: picture too large
  [2207005, "media_spec"], // Instagram: picture format not supported
  [2207009, "media_spec"], // Instagram: aspect ratio not supported
  [2207010, "media_spec"], // Instagram: caption too long
  [2207026, "media_spec"], // Instagram: video format not supported
  // Instagram: the daily publishing limit is used up. It lasts until the next day, so M9 must not use its short retries for this one.
  [2207042, "rate_limited"],
  [2207001, "server"], // Instagram: server error
  [2207003, "server"], // Instagram: took too long to download the media
  [2207050, "permission"], // Instagram: the account is restricted
  [2207051, "permission"], // Instagram: the action is blocked
  [2207057, "media_spec"], // Instagram: the video's cover frame time is out of range
]);
const BY_CODE: ReadonlyMap<number, MetaCode> = new Map([
  [1, "server"], // unknown error, described as possibly temporary
  [2, "server"], // service temporarily unavailable
  [3, "permission"], // the app lacks the capability for this call
  [4, "rate_limited"], // app call limit
  [10, "permission"], // permission denied
  [17, "rate_limited"], // user call limit
  [32, "rate_limited"], // Page call limit
  [102, "auth"], // session is no longer valid
  [190, "auth"], // token expired, revoked or malformed
  [341, "rate_limited"], // application limit reached
  [613, "rate_limited"], // custom call limit
  [80001, "rate_limited"], // Pages business use case limit
  [80002, "rate_limited"], // Instagram business use case limit
]);

/** The mapped code for one of Meta's error answers. Codes 200 to 299 are the permission family. */
export function mapMetaError(code: number | undefined, subcode: number | undefined, httpStatus: number): MetaCode {
  const known = (subcode === undefined ? undefined : BY_SUBCODE.get(subcode)) ?? (code === undefined ? undefined : BY_CODE.get(code));
  if (known) return known;
  if (code !== undefined && code >= 200 && code <= 299) return "permission";
  if (httpStatus === 429) return "rate_limited";
  if (httpStatus >= 500) return "server";
  return "unknown";
}

export type MetaRead =
  | { kind: "page"; id: string }
  | { kind: "instagram"; id: string }
  | { kind: "publishingLimit"; id: string }
  | { kind: "pageToken"; id: string };

const READS: Record<MetaRead["kind"], { edge: string; fields: string }> = {
  page: { edge: "", fields: "id,name" },
  instagram: { edge: "", fields: "id,username" },
  publishingLimit: { edge: "/content_publishing_limit", fields: "config,quota_usage" },
  pageToken: { edge: "", fields: "id,access_token" },
};

function urlOf(read: MetaRead): URL {
  const rule = Object.hasOwn(READS, read.kind) ? READS[read.kind] : undefined;
  if (!rule || !/^\d{1,32}$/.test(read.id)) throw new MetaFailure("unknown");
  const url = new URL(`${ORIGIN}/${META_API_VERSION}/${read.id}${rule.edge}`);
  url.searchParams.set("fields", rule.fields);
  if (url.origin !== ORIGIN) throw new MetaFailure("unknown");
  return url;
}

const encoder = new TextEncoder();
export async function appSecretProof(token: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(token))), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type MetaFetch = (input: string, init?: RequestInit) => Promise<Response>;
/** Tests replace the network and shorten the wait. */
export type MetaDeps = { fetchFn?: MetaFetch; timeLimitMs?: number };

async function boundedText(response: Response): Promise<string> {
  if (Number(response.headers.get("content-length") ?? 0) > MAX_ANSWER_BYTES) throw new MetaFailure("unknown");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      void reader.cancel().catch(() => undefined);
      throw new MetaFailure("unknown");
    }
    text += decoder.decode(value, { stream: true });
  }
}

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null);
const numberOrUndefined = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) ? value : undefined);

async function answerOf(response: Response): Promise<Record<string, unknown>> {
  // A redirect is never followed: the token would go with it.
  if (response.type === "opaqueredirect" || response.redirected || (response.status >= 300 && response.status < 400)) throw new MetaFailure("unknown");
  let body: Record<string, unknown> | null = null;
  try {
    body = record(JSON.parse(await boundedText(response)));
  } catch (error) {
    if (error instanceof MetaFailure || !(error instanceof SyntaxError)) throw error;
  }
  const error = record(body?.error);
  if (error || !response.ok) {
    const code = numberOrUndefined(error?.code);
    const subcode = numberOrUndefined(error?.error_subcode);
    throw new MetaFailure(mapMetaError(code, subcode, response.status), code, subcode);
  }
  if (!body) throw new MetaFailure("unknown");
  return body;
}

/**
 * One GET. `token` is the system-user token, or the Page token inside `withPageToken`. Rejects with a `MetaFailure` only.
 * A failure to reach Meta, or no answer in time, is "network".
 */
export async function metaRead(config: MetaConfig, token: string, read: MetaRead, deps: MetaDeps = {}): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const url = urlOf(read);
    url.searchParams.set("appsecret_proof", await appSecretProof(token, config.appSecret));
    const doFetch = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    const tooSlow = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new MetaFailure("network")); }, deps.timeLimitMs ?? TIME_LIMIT_MS);
    });
    const call = doFetch(url.toString(), { method: "GET", redirect: "manual", headers: { Authorization: `Bearer ${token}` }, signal: controller.signal }).then(answerOf);
    return await Promise.race([call, tooSlow]);
  } catch (error) {
    // A new error, never the old one: its message, stack and cause may hold the address or a token.
    if (error instanceof MetaFailure) throw new MetaFailure(error.code, error.metaCode, error.metaSubcode);
    throw new MetaFailure("network");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads the Page token and hands it to `use`, which posts with it (S1: the Page refuses the system-user token). The token lives only in this call:
 * it is never returned, stored or logged, and whatever `use` throws that is not a `MetaFailure` is replaced. Nothing calls this before M9.
 */
export async function withPageToken<T>(config: MetaConfig, use: (pageToken: string) => Promise<T>, deps: MetaDeps = {}): Promise<T> {
  const answer = await metaRead(config, config.token, { kind: "pageToken", id: config.pageId }, deps);
  const pageToken = answer.access_token;
  if (answer.id !== config.pageId || typeof pageToken !== "string" || !/^[\x21-\x7E]{20,1000}$/.test(pageToken)) throw new MetaFailure("unknown");
  try {
    return await use(pageToken);
  } catch (error) {
    if (error instanceof MetaFailure) throw new MetaFailure(error.code, error.metaCode, error.metaSubcode);
    throw new MetaFailure("unknown");
  }
}
