// Cloudflare R2 for Venom Media (IMPLEMENTATION.md 6.7). The one place that talks to R2.
//
// - An in-repo WebCrypto AWS SigV4 signer (Q28; no dependency). It runs in the default Convex runtime and in Node.
// - A small client (`R2Client`) that tests replace by stubbing `fetch`. Nothing here calls R2 at import time.
// - Every failure becomes an `R2Failure` with a mapped code and a fixed message. The secret, a presigned URL and an object key
//   are never put in an error, a return value or a log line (A-Mf).

const encoder = new TextEncoder();
export const R2_REGION = "auto";
const SERVICE = "s3";
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

/** Upload-part URLs live at most 15 minutes and GET URLs at most 1 hour (IMPLEMENTATION.md 6.7). The signer refuses more. */
export const MAX_PART_URL_SECONDS = 15 * 60;
export const MAX_GET_URL_SECONDS = 60 * 60;
/** Part URLs are minted for a little under the cap, so a slow clock on the phone or the server cannot push one past 15 minutes. */
export const PART_URL_SECONDS = 14 * 60;

// ---------- SigV4 core (pure; tested against the AWS vectors) ----------

const toHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(bytes))));
}

async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey("raw", buffer(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(data)));
}

export async function signingKey(secret: string, dateStamp: string, region: string, service: string): Promise<Uint8Array> {
  const date = await hmac(encoder.encode(`AWS4${secret}`), dateStamp);
  const regionKey = await hmac(date, region);
  const serviceKey = await hmac(regionKey, service);
  return hmac(serviceKey, "aws4_request");
}

/** RFC 3986 percent-encoding as SigV4 requires. `/` is kept in paths and encoded in query values. */
export function uriEncode(value: string, keepSlash: boolean): string {
  let out = "";
  for (const byte of encoder.encode(value)) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(char) || (keepSlash && char === "/")) out += char;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export type QueryPairs = ReadonlyArray<readonly [string, string]>;
export function canonicalQuery(pairs: QueryPairs): string {
  return pairs
    .map(([key, value]) => [uriEncode(key, false), uriEncode(value, false)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

export type SignInput = {
  method: string;
  /** Absolute path, already the way it is sent (not encoded). */
  path: string;
  query: QueryPairs;
  /** Header names must be lower case. Values are trimmed. Only these are signed. */
  headers: Readonly<Record<string, string>>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  /** Epoch ms. */
  at: number;
};

export function amzDates(at: number): { amzDate: string; dateStamp: string } {
  const amzDate = new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/** The canonical request and signature, with every intermediate step so tests can compare each to the AWS examples. */
export async function sigV4(input: SignInput) {
  const { amzDate, dateStamp } = amzDates(input.at);
  const names = Object.keys(input.headers).sort();
  const canonicalHeaders = names.map(name => `${name}:${input.headers[name].trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [input.method, uriEncode(input.path, true), canonicalQuery(input.query), canonicalHeaders, signedHeaders, input.payloadHash].join("\n");
  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const signature = toHex(await hmac(await signingKey(input.secretAccessKey, dateStamp, input.region, input.service), stringToSign));
  return { amzDate, dateStamp, scope, signedHeaders, canonicalRequest, stringToSign, signature };
}

// ---------- Config and the deployment guard (A-Me) ----------

export type R2Config = { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string };

/** The values `loadR2Config` reads. Callers pass `env` from `./_generated/server`. */
export type R2EnvSource = {
  MEDIA_R2_ACCOUNT_ID?: string;
  MEDIA_R2_BUCKET?: string;
  MEDIA_R2_ACCESS_KEY_ID?: string;
  MEDIA_R2_SECRET_ACCESS_KEY?: string;
  MEDIA_R2_CLOUD_URL?: string;
  CONVEX_CLOUD_URL?: string;
};

export type R2Code = "storage" | "network" | "upload_expired" | "unknown";
/** Fixed messages: the text never depends on what R2 or `fetch` said, so a URL, key or secret cannot get into it. */
const R2_MESSAGES: Record<R2Code, string> = {
  storage: "Video storage is not available. Try again later.",
  network: "The connection to video storage failed. Try again.",
  upload_expired: "This upload has expired. Start the upload again.",
  unknown: "Video storage failed. Try again.",
};

export class R2Failure extends Error {
  constructor(readonly code: R2Code) {
    super(R2_MESSAGES[code]);
    this.name = "R2Failure";
  }
}

const ACCOUNT_PATTERN = /^[A-Za-z0-9]{8,64}$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/**
 * Reads the R2 settings. Anything unset or malformed refuses with `storage`, and so does a `MEDIA_R2_CLOUD_URL` that is not this
 * deployment's own `CONVEX_CLOUD_URL` (a copied env cannot reach another deployment's bucket).
 */
export function loadR2Config(source: R2EnvSource): R2Config {
  const accountId = source.MEDIA_R2_ACCOUNT_ID?.trim();
  const bucket = source.MEDIA_R2_BUCKET?.trim();
  const accessKeyId = source.MEDIA_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = source.MEDIA_R2_SECRET_ACCESS_KEY?.trim();
  const guard = source.MEDIA_R2_CLOUD_URL?.trim();
  const cloudUrl = source.CONVEX_CLOUD_URL?.trim();
  if (!accountId || !bucket || !accessKeyId || !secretAccessKey || !guard || !cloudUrl) throw new R2Failure("storage");
  if (guard !== cloudUrl) throw new R2Failure("storage");
  if (!ACCOUNT_PATTERN.test(accountId) || !BUCKET_PATTERN.test(bucket)) throw new R2Failure("storage");
  return { accountId, bucket, accessKeyId, secretAccessKey };
}

/** True when every R2 value is set. Used only by the cheap no-op checks (the sweeper); it does not replace `loadR2Config`. */
export function r2Configured(source: R2EnvSource): boolean {
  try { loadR2Config(source); return true; } catch { return false; }
}

// ---------- The client ----------

export type R2Part = { partNumber: number; size: number; etag: string };
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type R2Client = {
  createMultipartUpload(key: string, contentType: string): Promise<string>;
  listParts(key: string, uploadId: string): Promise<R2Part[]>;
  /** One part sent by the server itself (a copy from the team Drive), signed with the hash of these exact bytes. Returns the part's ETag. */
  uploadPart(key: string, uploadId: string, partNumber: number, bytes: Uint8Array, signal?: AbortSignal): Promise<string>;
  completeMultipartUpload(key: string, uploadId: string, parts: ReadonlyArray<{ partNumber: number; etag: string }>): Promise<void>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
  /** The object size, or null when there is no such object. */
  headObject(key: string): Promise<{ size: number } | null>;
  /** The object body as a stream (never buffered here). `signal` cancels the transfer. */
  getObjectStream(key: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  deleteObject(key: string): Promise<void>;
  /** A presigned `UploadPart` URL that signs `content-length` and `host`. It is returned only to the session's owner. */
  presignUploadPart(key: string, uploadId: string, partNumber: number, contentLength: number, expiresInSeconds: number): Promise<{ url: string; expiresAt: number }>;
  presignGet(key: string, expiresInSeconds: number): Promise<{ url: string; expiresAt: number }>;
};

/** `now` and `fetchFn` are injectable so tests control the clock and replace the network. */
export type R2Deps = { now?: () => number; fetchFn?: FetchLike };

const MAX_LIST_PAGES = 12; // 1000 parts a page; a session has at most a few dozen parts. This bounds a hostile or broken listing.
const XML_ENTITIES: Record<string, string> = { "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">", "&apos;": "'" };
const decodeXml = (text: string) => text.replace(/&(quot|amp|lt|gt|apos);/g, match => XML_ENTITIES[match]);
const encodeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];

export function createR2Client(config: R2Config, deps: R2Deps = {}): R2Client {
  const now = deps.now ?? Date.now;
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const doFetch: FetchLike = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  const objectPath = (key: string) => `/${config.bucket}/${key}`;

  /** One header-signed request. Returns the response; a transport error becomes `network`, an error status is mapped by the caller. */
  async function send(method: string, key: string, query: QueryPairs, body?: string | Uint8Array, signal?: AbortSignal, extraHeaders: Record<string, string> = {}): Promise<Response> {
    const payloadHash = body === undefined ? EMPTY_SHA256 : await sha256Hex(body);
    const path = objectPath(key);
    const at = now(); // one clock read: the x-amz-date header and the signature must name the same second
    const headers = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDates(at).amzDate, ...extraHeaders };
    const signed = await sigV4({ method, path, query, headers, payloadHash, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: R2_REGION, service: SERVICE, at });
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${signed.scope}, SignedHeaders=${signed.signedHeaders}, Signature=${signed.signature}`;
    const { host: _host, ...sendHeaders } = headers;
    const queryText = canonicalQuery(query);
    const url = `https://${host}${uriEncode(path, true)}${queryText ? `?${queryText}` : ""}`;
    try {
      return await doFetch(url, { method, headers: { ...sendHeaders, authorization }, body: body instanceof Uint8Array ? buffer(body) : body, signal });
    } catch {
      // The thrown error can carry the URL. Keep nothing of it.
      throw new R2Failure("network");
    }
  }

  /** The `<Code>` of an S3 error document, or "" when there is none. The body is only used to recognise a few codes; a failed read changes nothing. */
  const errorCode = async (response: Response): Promise<string> => {
    try { return /<Code>([A-Za-z]+)<\/Code>/.exec(await response.text())?.[1] ?? ""; } catch { return ""; }
  };
  const failure = async (response: Response, knownCode?: string): Promise<never> => {
    const status = response.status;
    if (status === 404 && (knownCode ?? await errorCode(response)) === "NoSuchUpload") throw new R2Failure("upload_expired");
    throw new R2Failure(status >= 500 || status === 429 ? "network" : "storage");
  };
  const okOrFail = async (response: Response) => { if (!response.ok) await failure(response); };
  /** An abort or delete answered "already gone". Only the named code counts: any other 404 (a missing bucket, for one) is a real failure. */
  const goneOrFail = async (response: Response, goneCode: "NoSuchUpload" | "NoSuchKey") => {
    if (response.ok) { await response.body?.cancel(); return; }
    const code = await errorCode(response);
    if (response.status === 404 && code === goneCode) return;
    await failure(response, code);
  };

  async function presign(method: string, key: string, extraQuery: QueryPairs, signedHeaders: Record<string, string>, expiresInSeconds: number, cap: number) {
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > cap) throw new R2Failure("unknown");
    const at = now();
    const { amzDate, dateStamp } = amzDates(at);
    const headers = { host, ...signedHeaders };
    const names = Object.keys(headers).sort().join(";");
    const query: Array<readonly [string, string]> = [
      ...extraQuery,
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${config.accessKeyId}/${dateStamp}/${R2_REGION}/${SERVICE}/aws4_request`],
      ["X-Amz-Date", amzDate],
      ["X-Amz-Expires", String(expiresInSeconds)],
      ["X-Amz-SignedHeaders", names],
    ];
    const path = objectPath(key);
    const signed = await sigV4({ method, path, query, headers, payloadHash: UNSIGNED_PAYLOAD, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: R2_REGION, service: SERVICE, at });
    return { url: `https://${host}${uriEncode(path, true)}?${canonicalQuery(query)}&X-Amz-Signature=${signed.signature}`, expiresAt: at + expiresInSeconds * 1000 };
  }

  return {
    async createMultipartUpload(key, contentType) {
      const response = await send("POST", key, [["uploads", ""]], undefined, undefined, { "content-type": contentType });
      await okOrFail(response);
      const uploadId = tag(await response.text(), "UploadId");
      if (!uploadId) throw new R2Failure("unknown");
      return decodeXml(uploadId);
    },
    async listParts(key, uploadId) {
      const parts: R2Part[] = [];
      let marker = "0";
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const response = await send("GET", key, [["uploadId", uploadId], ["part-number-marker", marker], ["max-parts", "1000"]]);
        await okOrFail(response);
        const xml = await response.text();
        for (const block of xml.match(/<Part>[\s\S]*?<\/Part>/g) ?? []) {
          const partNumber = Number(tag(block, "PartNumber")), size = Number(tag(block, "Size")), etag = tag(block, "ETag");
          if (!Number.isInteger(partNumber) || !Number.isInteger(size) || etag === undefined) throw new R2Failure("unknown");
          parts.push({ partNumber, size, etag: decodeXml(etag) });
        }
        if (tag(xml, "IsTruncated") !== "true") return parts;
        const next = tag(xml, "NextPartNumberMarker");
        if (!next || next === marker) throw new R2Failure("unknown");
        marker = next;
      }
      // More listing pages than any real session can have: never treat a cut-off listing as complete.
      throw new R2Failure("unknown");
    },
    async uploadPart(key, uploadId, partNumber, bytes, signal) {
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000 || bytes.length < 1) throw new R2Failure("unknown");
      const response = await send("PUT", key, [["partNumber", String(partNumber)], ["uploadId", uploadId]], bytes, signal);
      await okOrFail(response);
      const etag = response.headers.get("etag");
      await response.body?.cancel();
      if (!etag) throw new R2Failure("unknown");
      return etag;
    },
    async completeMultipartUpload(key, uploadId, parts) {
      const body = `<CompleteMultipartUpload>${[...parts].sort((a, b) => a.partNumber - b.partNumber).map(part => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${encodeXml(part.etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const response = await send("POST", key, [["uploadId", uploadId]], body, undefined, { "content-type": "application/xml" });
      await okOrFail(response);
      // S3-style services can answer 200 with an error document.
      if (/<Error>/.test(await response.text())) throw new R2Failure("storage");
    },
    async abortMultipartUpload(key, uploadId) {
      // An upload R2 no longer knows (NoSuchUpload) is the state we wanted.
      await goneOrFail(await send("DELETE", key, [["uploadId", uploadId]]), "NoSuchUpload");
    },
    async headObject(key) {
      const response = await send("HEAD", key, []);
      if (response.status === 404) return null;
      await okOrFail(response);
      const size = Number(response.headers.get("content-length"));
      if (!Number.isSafeInteger(size) || size < 0) throw new R2Failure("unknown");
      return { size };
    },
    async getObjectStream(key, signal) {
      const response = await send("GET", key, [], undefined, signal);
      await okOrFail(response);
      if (!response.body) throw new R2Failure("unknown");
      return response.body;
    },
    async deleteObject(key) {
      await goneOrFail(await send("DELETE", key, []), "NoSuchKey");
    },
    presignUploadPart(key, uploadId, partNumber, contentLength, expiresInSeconds) {
      if (!Number.isInteger(contentLength) || contentLength < 1) throw new R2Failure("unknown");
      return presign("PUT", key, [["partNumber", String(partNumber)], ["uploadId", uploadId]], { "content-length": String(contentLength) }, expiresInSeconds, MAX_PART_URL_SECONDS);
    },
    presignGet(key, expiresInSeconds) {
      return presign("GET", key, [], {}, expiresInSeconds, MAX_GET_URL_SECONDS);
    },
  };
}

/** Converts anything thrown into a mapped failure. Messages are never copied. */
export function mapR2Failure(error: unknown): R2Failure {
  return error instanceof R2Failure ? error : new R2Failure("unknown");
}

/** A random object key: `v/` and 128 bits as hex. No names or IDs, and never returned to a client. */
export function newR2Key(): string {
  return `v/${toHex(crypto.getRandomValues(new Uint8Array(16)))}`;
}
