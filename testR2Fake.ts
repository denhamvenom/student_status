import { sha256Hex, sigV4, UNSIGNED_PAYLOAD, type QueryPairs } from "./convex/lib/r2";

// An in-memory stand-in for Cloudflare R2's S3 API, installed as `fetch` in tests (system edge: the network). It is deliberately strict:
// it re-computes every presigned and header signature with the same signer the code under test uses (and the bytes it was sent),
// refuses a PUT whose `content-length` was not the signed one, refuses an expired URL, and checks the parts named when an upload is completed.
// All values are fake. Nothing here talks to a network.

export const FAKE_R2 = {
  accountId: "fakeaccount0123456789abcdef012345",
  bucket: "venom-media-test",
  accessKeyId: "FAKEACCESSKEYID0000",
  secretAccessKey: "fake-secret-value-for-tests-only-0000000000",
  cloudUrl: "https://synthetic-deployment.convex.cloud",
} as const;

export const FAKE_R2_ENV: Record<string, string> = {
  MEDIA_R2_ACCOUNT_ID: FAKE_R2.accountId,
  MEDIA_R2_BUCKET: FAKE_R2.bucket,
  MEDIA_R2_ACCESS_KEY_ID: FAKE_R2.accessKeyId,
  MEDIA_R2_SECRET_ACCESS_KEY: FAKE_R2.secretAccessKey,
  MEDIA_R2_CLOUD_URL: FAKE_R2.cloudUrl,
  CONVEX_CLOUD_URL: FAKE_R2.cloudUrl,
};

export type FakeObject = { size: number; stream: () => ReadableStream<Uint8Array> };
type Part = { size: number; etag: string; bytes: Uint8Array };
type Upload = { key: string; contentType: string; parts: Map<number, Part>; aborted: boolean };
export type LoggedRequest = { method: string; key: string; query: Record<string, string> };
type Injection = { when: (request: LoggedRequest) => boolean; respond: () => Response | Promise<Response>; times: number };
type LateInjection = { when: (request: LoggedRequest) => boolean; respond: (original: Response) => Response | Promise<Response>; times: number };

const xml = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "content-type": "application/xml", ...headers } });
const errorXml = (status: number, code: string) => xml(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>fake</Message></Error>`);
const bytesStream = (bytes: Uint8Array, chunk = 1024 * 1024) => (): ReadableStream<Uint8Array> => {
  let at = 0;
  return new ReadableStream({ pull(controller) { if (at >= bytes.length) { controller.close(); return; } controller.enqueue(bytes.slice(at, at + chunk)); at += chunk; } });
};

export class FakeR2 {
  readonly uploads = new Map<string, Upload>();
  readonly objects = new Map<string, FakeObject>();
  readonly log: LoggedRequest[] = [];
  /** ETags named by the last CompleteMultipartUpload request, as the server sent them. */
  lastCompleteEtags: string[] = [];
  /** Part listings page at this size (default: everything in one page), so pagination can be tested. */
  listPageSize = 1000;
  private injections: Injection[] = [];
  private lateInjections: LateInjection[] = [];
  private counter = 0;

  /** Makes the next `times` requests that match answer with `respond` (or throw, if `respond` throws). */
  inject(when: (request: LoggedRequest) => boolean, respond: () => Response | Promise<Response>, times = 1) { this.injections.push({ when, respond, times }); }

  /**
   * Lets the next `times` matching requests really happen, then answers with `respond(original)` instead: R2 did the work but the caller never
   * hears of it (a lost reply or a 5xx after the fact). `respond` may also run a side effect.
   */
  injectAfter(when: (request: LoggedRequest) => boolean, respond: (original: Response) => Response | Promise<Response>, times = 1) { this.lateInjections.push({ when, respond, times }); }

  /** Stores an object that is generated on read, so a very large one never sits in memory. */
  putObject(key: string, object: FakeObject) { this.objects.set(key, object); }
  putBytes(key: string, bytes: Uint8Array) { this.objects.set(key, { size: bytes.length, stream: bytesStream(bytes) }); }
  openUploadCount() { return [...this.uploads.values()].filter(upload => !upload.aborted && !this.objects.has(upload.key)).length; }

  /** What a browser does with a presigned part URL: PUT the bytes. Returns the response (the ETag header carries the part's ETag). */
  async putPart(url: string, bytes: Uint8Array, contentLength = bytes.length): Promise<Response> {
    return this.fetch(url, { method: "PUT", headers: { "content-length": String(contentLength) }, body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const response = await this.handle(input, init);
    const url = new URL(input);
    const prefix = `/${FAKE_R2.bucket}/`;
    if (!url.pathname.startsWith(prefix)) return response;
    const request: LoggedRequest = { method: (init.method ?? "GET").toUpperCase(), key: decodeURIComponent(url.pathname.slice(prefix.length)), query: Object.fromEntries(url.searchParams) };
    const late = this.lateInjections.find(item => item.times > 0 && item.when(request));
    if (!late) return response;
    late.times--;
    return late.respond(response);
  };

  private handle = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const prefix = `/${FAKE_R2.bucket}/`;
    if (url.hostname !== `${FAKE_R2.accountId}.r2.cloudflarestorage.com` || !url.pathname.startsWith(prefix)) return errorXml(403, "AccessDenied");
    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    const query: Record<string, string> = {};
    for (const [name, value] of url.searchParams) query[name] = value;
    const request: LoggedRequest = { method, key, query };
    this.log.push(request);
    const injected = this.injections.find(item => item.times > 0 && item.when(request));
    if (injected) { injected.times--; return injected.respond(); }
    const headers = new Headers(init.headers);
    const denied = await this.authenticate(method, url, headers);
    if (denied) return denied;
    const body = init.body;
    const bytes = body === undefined || body === null ? new Uint8Array(0) : typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body as ArrayBuffer);

    // A header-signed request signs the hash of its body, so different bytes are refused. A presigned PUT leaves the payload unsigned.
    if (!url.searchParams.has("X-Amz-Signature") && headers.get("x-amz-content-sha256") !== await sha256Hex(bytes)) return errorXml(400, "XAmzContentSHA256Mismatch");

    if (method === "POST" && "uploads" in query) {
      const uploadId = `fake-upload-${++this.counter}`;
      this.uploads.set(uploadId, { key, contentType: headers.get("content-type") ?? "", parts: new Map(), aborted: false });
      return xml(200, `<InitiateMultipartUploadResult><Bucket>${FAKE_R2.bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (method === "PUT" && query.uploadId && query.partNumber) {
      const upload = this.uploads.get(query.uploadId);
      if (!upload || upload.aborted || upload.key !== key) return errorXml(404, "NoSuchUpload");
      const etag = `"${(await sha256Hex(bytes)).slice(0, 32)}"`;
      upload.parts.set(Number(query.partNumber), { size: bytes.length, etag, bytes });
      return new Response(null, { status: 200, headers: { etag } });
    }
    if (method === "GET" && query.uploadId) {
      const upload = this.uploads.get(query.uploadId);
      if (!upload || upload.aborted || upload.key !== key) return errorXml(404, "NoSuchUpload");
      const marker = Number(query["part-number-marker"] ?? "0");
      const all = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]).filter(([number]) => number > marker);
      const page = all.slice(0, Math.min(Number(query["max-parts"] ?? "1000"), this.listPageSize));
      const truncated = all.length > page.length;
      const items = page.map(([number, part]) => `<Part><PartNumber>${number}</PartNumber><ETag>${part.etag.replace(/"/g, "&quot;")}</ETag><Size>${part.size}</Size></Part>`).join("");
      const next = truncated ? `<NextPartNumberMarker>${page[page.length - 1][0]}</NextPartNumberMarker>` : "";
      return xml(200, `<ListPartsResult><IsTruncated>${truncated}</IsTruncated>${next}${items}</ListPartsResult>`);
    }
    if (method === "POST" && query.uploadId) {
      const upload = this.uploads.get(query.uploadId);
      if (!upload || upload.aborted || upload.key !== key) return errorXml(404, "NoSuchUpload");
      const text = new TextDecoder().decode(bytes);
      const named = [...text.matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>([\s\S]*?)<\/ETag><\/Part>/g)].map(match => ({ number: Number(match[1]), etag: match[2].replace(/&quot;/g, '"') }));
      this.lastCompleteEtags = named.map(part => part.etag);
      const chunks: Uint8Array[] = [];
      for (const part of named) {
        const stored = upload.parts.get(part.number);
        if (!stored || stored.etag !== part.etag) return errorXml(400, "InvalidPart");
        chunks.push(stored.bytes);
      }
      const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let at = 0;
      for (const chunk of chunks) { whole.set(chunk, at); at += chunk.length; }
      this.putBytes(key, whole);
      this.uploads.delete(query.uploadId);
      return xml(200, `<CompleteMultipartUploadResult><Key>${key}</Key></CompleteMultipartUploadResult>`);
    }
    if (method === "DELETE" && query.uploadId) {
      const upload = this.uploads.get(query.uploadId);
      if (!upload || upload.aborted) return errorXml(404, "NoSuchUpload");
      upload.aborted = true;
      return new Response(null, { status: 204 });
    }
    if (method === "HEAD") {
      const object = this.objects.get(key);
      return object ? new Response(null, { status: 200, headers: { "content-length": String(object.size) } }) : new Response(null, { status: 404 });
    }
    if (method === "GET") {
      const object = this.objects.get(key);
      return object ? new Response(object.stream(), { status: 200, headers: { "content-length": String(object.size) } }) : errorXml(404, "NoSuchKey");
    }
    if (method === "DELETE") { this.objects.delete(key); return new Response(null, { status: 204 }); }
    return errorXml(400, "BadRequest");
  };

  /** Verifies the presigned query signature or the Authorization header the way R2 does. */
  private async authenticate(method: string, url: URL, headers: Headers): Promise<Response | null> {
    const pairs: Array<[string, string]> = [...url.searchParams].filter(([name]) => name !== "X-Amz-Signature");
    const presigned = url.searchParams.get("X-Amz-Signature");
    let signedNames: string[], signature: string, payloadHash: string, credential: string, at: number;
    if (presigned) {
      signedNames = (url.searchParams.get("X-Amz-SignedHeaders") ?? "").split(";");
      signature = presigned;
      payloadHash = UNSIGNED_PAYLOAD;
      credential = url.searchParams.get("X-Amz-Credential") ?? "";
      const date = url.searchParams.get("X-Amz-Date") ?? "";
      at = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`);
      const expires = Number(url.searchParams.get("X-Amz-Expires") ?? "0");
      if (Date.now() > at + expires * 1000) return errorXml(403, "ExpiredRequest");
    } else {
      const header = headers.get("authorization") ?? "";
      const match = header.match(/^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/);
      if (!match) return errorXml(403, "AccessDenied");
      credential = match[1]; signedNames = match[2].split(";"); signature = match[3];
      payloadHash = headers.get("x-amz-content-sha256") ?? "";
      const stamp = headers.get("x-amz-date") ?? "";
      at = Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`);
    }
    if (!credential.startsWith(`${FAKE_R2.accessKeyId}/`)) return errorXml(403, "InvalidAccessKeyId");
    const signedHeaders: Record<string, string> = {};
    for (const name of signedNames) signedHeaders[name] = name === "host" ? url.host : headers.get(name) ?? "";
    const expected = await sigV4({
      method, path: url.pathname.split("/").map(decodeURIComponent).join("/"), query: pairs as QueryPairs, headers: signedHeaders, payloadHash,
      accessKeyId: FAKE_R2.accessKeyId, secretAccessKey: FAKE_R2.secretAccessKey, region: "auto", service: "s3", at,
    });
    return expected.signature === signature ? null : errorXml(403, "SignatureDoesNotMatch");
  }
}

