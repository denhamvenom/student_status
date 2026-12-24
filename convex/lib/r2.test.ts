import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createR2Client, loadR2Config, mapR2Failure, MAX_GET_URL_SECONDS, MAX_PART_URL_SECONDS, newR2Key, PART_URL_SECONDS, R2Failure, r2Configured, sigV4, signingKey, UNSIGNED_PAYLOAD, type SignInput } from "./r2";
import { FAKE_R2, FAKE_R2_ENV, FakeR2 } from "../../testR2Fake";

// A-L5 / Q28: the signer reproduces the published AWS Signature Version 4 examples. A 256-bit signature that matches cannot match by chance.
// Re-checked on 2026-12-15 by fetching the AWS pages (the values below were found in the page text):
//  - https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html : the GET-with-Range, PUT (test$file.text),
//    GET lifecycle and List Objects signatures.
//  - https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-query-string-auth.html : the presigned GET signature.
// NOT re-found on a live AWS page: the IAM ListUsers signature (5d672d79...) and the signing key (c4afb1cc...). AWS restructured the IAM pages
// (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html no longer carries those numbers); they are the long-published
// examples, and the ListUsers value is quoted by third-party implementations that test against it. They cannot be checked against a page today.
const AWS_EXAMPLE_KEY = "AKIAIOSFODNN7EXAMPLE";
const AWS_EXAMPLE_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const S3_DATE = Date.UTC(2013, 4, 24, 0, 0, 0);
const s3 = (input: Partial<SignInput> & Pick<SignInput, "method" | "path" | "headers" | "payloadHash">): SignInput =>
  ({ query: [], accessKeyId: AWS_EXAMPLE_KEY, secretAccessKey: AWS_EXAMPLE_SECRET, region: "us-east-1", service: "s3", at: S3_DATE, ...input });
const HOST = "examplebucket.s3.amazonaws.com";

describe("SigV4 signer (A-L5 vectors)", () => {
  it("derives the documented signing key", async () => {
    const key = await signingKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam");
    expect(Array.from(key, byte => byte.toString(16).padStart(2, "0")).join("")).toBe("c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9");
  });

  it("signs the IAM ListUsers example", async () => {
    const signed = await sigV4({
      method: "GET", path: "/", query: [["Action", "ListUsers"], ["Version", "2010-05-08"]],
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", host: "iam.amazonaws.com", "x-amz-date": "20150830T123600Z" },
      payloadHash: EMPTY, accessKeyId: AWS_EXAMPLE_KEY, secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "iam", at: Date.UTC(2015, 7, 30, 12, 36, 0),
    });
    expect(signed.signature).toBe("5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  });

  it("signs the S3 presigned GET example (query-string authentication)", async () => {
    const signed = await sigV4(s3({
      method: "GET", path: "/test.txt", headers: { host: HOST }, payloadHash: UNSIGNED_PAYLOAD,
      query: [["X-Amz-Algorithm", "AWS4-HMAC-SHA256"], ["X-Amz-Credential", `${AWS_EXAMPLE_KEY}/20130524/us-east-1/s3/aws4_request`], ["X-Amz-Date", "20130524T000000Z"], ["X-Amz-Expires", "86400"], ["X-Amz-SignedHeaders", "host"]],
    }));
    expect(signed.signature).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });

  it("signs the S3 GET Object example with a Range header", async () => {
    const signed = await sigV4(s3({ method: "GET", path: "/test.txt", headers: { host: HOST, range: "bytes=0-9", "x-amz-content-sha256": EMPTY, "x-amz-date": "20130524T000000Z" }, payloadHash: EMPTY }));
    expect(signed.signature).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  it("signs the S3 PUT Object example (a path with a character that must be encoded)", async () => {
    const payloadHash = "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072";
    const signed = await sigV4(s3({
      method: "PUT", path: "/test$file.text", payloadHash,
      headers: { date: "Fri, 24 May 2013 00:00:00 GMT", host: HOST, "x-amz-content-sha256": payloadHash, "x-amz-date": "20130524T000000Z", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
    }));
    expect(signed.signature).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("signs the S3 GET Bucket Lifecycle example (a query name with no value)", async () => {
    const signed = await sigV4(s3({ method: "GET", path: "/", query: [["lifecycle", ""]], headers: { host: HOST, "x-amz-content-sha256": EMPTY, "x-amz-date": "20130524T000000Z" }, payloadHash: EMPTY }));
    expect(signed.signature).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
  });

  it("signs the S3 List Objects example (query pairs sorted by name)", async () => {
    const signed = await sigV4(s3({ method: "GET", path: "/", query: [["prefix", "J"], ["max-keys", "2"]], headers: { host: HOST, "x-amz-content-sha256": EMPTY, "x-amz-date": "20130524T000000Z" }, payloadHash: EMPTY }));
    expect(signed.signature).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

describe("R2 settings and the deployment guard (A-Me)", () => {
  const good = { ...FAKE_R2_ENV };
  it("loads when everything is set and the guard equals this deployment's cloud URL", () => {
    expect(loadR2Config(good)).toEqual({ accountId: FAKE_R2.accountId, bucket: FAKE_R2.bucket, accessKeyId: FAKE_R2.accessKeyId, secretAccessKey: FAKE_R2.secretAccessKey });
    expect(r2Configured(good)).toBe(true);
  });
  it.each(["MEDIA_R2_ACCOUNT_ID", "MEDIA_R2_BUCKET", "MEDIA_R2_ACCESS_KEY_ID", "MEDIA_R2_SECRET_ACCESS_KEY", "MEDIA_R2_CLOUD_URL", "CONVEX_CLOUD_URL"])("refuses with `storage` when %s is unset", name => {
    const source: Record<string, string | undefined> = { ...good, [name]: undefined };
    expect(() => loadR2Config(source)).toThrow(expect.objectContaining({ code: "storage" }));
    expect(r2Configured(source)).toBe(false);
  });
  it("refuses with `storage` when the guard names another deployment", () => {
    expect(() => loadR2Config({ ...good, MEDIA_R2_CLOUD_URL: "https://other-deployment.convex.cloud" })).toThrow(expect.objectContaining({ code: "storage" }));
  });
  it("refuses an account or bucket that could change the host or path", () => {
    expect(() => loadR2Config({ ...good, MEDIA_R2_ACCOUNT_ID: "evil.example.com/x" })).toThrow(R2Failure);
    expect(() => loadR2Config({ ...good, MEDIA_R2_BUCKET: "../other" })).toThrow(R2Failure);
  });
});

describe("keys", () => {
  it("are `v/` plus 128 random bits, and differ each time", () => {
    const keys = new Set(Array.from({ length: 50 }, () => newR2Key()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^v\/[0-9a-f]{32}$/);
  });
});

describe("R2 client against the strict fake", () => {
  let fake: FakeR2;
  const client = () => createR2Client(loadR2Config(FAKE_R2_ENV), { fetchFn: fake.fetch });
  beforeEach(() => { fake = new FakeR2(); });
  afterEach(() => { vi.useRealTimers(); });

  it("runs a multipart upload: create, presigned parts, list, complete with R2's ETags, head and read back", async () => {
    const r2 = client();
    const key = newR2Key();
    const uploadId = await r2.createMultipartUpload(key, "video/mp4");
    const first = new Uint8Array(1000).fill(1), second = new Uint8Array(300).fill(2);
    for (const [number, bytes] of [[1, first], [2, second]] as const) {
      const signed = await r2.presignUploadPart(key, uploadId, number, bytes.length, PART_URL_SECONDS);
      expect((await fake.putPart(signed.url, bytes)).status).toBe(200);
    }
    const listed = await r2.listParts(key, uploadId);
    expect(listed.map(part => [part.partNumber, part.size])).toEqual([[1, 1000], [2, 300]]);
    await r2.completeMultipartUpload(key, uploadId, listed);
    expect(await r2.headObject(key)).toEqual({ size: 1300 });
    const reader = (await r2.getObjectStream(key)).getReader();
    let total = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; }
    expect(total).toBe(1300);
    await r2.deleteObject(key);
    expect(await r2.headObject(key)).toBeNull();
  });

  it("signs a part URL for host and the exact content-length, path-style, within 15 minutes", async () => {
    const r2 = client();
    const signed = await r2.presignUploadPart("v/abc", "upload-1", 3, 8 * 1024 * 1024, PART_URL_SECONDS);
    const url = new URL(signed.url);
    expect(url.protocol + "//" + url.host).toBe(`https://${FAKE_R2.accountId}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe(`/${FAKE_R2.bucket}/v/abc`);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;host");
    expect(Number(url.searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(MAX_PART_URL_SECONDS);
    expect(url.searchParams.get("partNumber")).toBe("3");
    expect(signed.url).not.toContain(FAKE_R2.secretAccessKey);
    await expect(r2.presignUploadPart("v/abc", "u", 1, 100, MAX_PART_URL_SECONDS + 1)).rejects.toBeInstanceOf(R2Failure);
    await expect(r2.presignGet("v/abc", MAX_GET_URL_SECONDS + 1)).rejects.toBeInstanceOf(R2Failure);
    await expect(r2.presignGet("v/abc", 0)).rejects.toBeInstanceOf(R2Failure);
  });

  it("is refused by R2 when a part is sent with any size but the signed one", async () => {
    const r2 = client();
    const key = newR2Key();
    const uploadId = await r2.createMultipartUpload(key, "video/mp4");
    const signed = await r2.presignUploadPart(key, uploadId, 1, 1000, PART_URL_SECONDS);
    const wrong = await fake.putPart(signed.url, new Uint8Array(999));
    expect(wrong.status).toBe(403);
    expect(fake.uploads.get(uploadId)?.parts.size).toBe(0);
    expect((await fake.putPart(signed.url, new Uint8Array(1000))).status).toBe(200);
  });

  it("is refused by R2 after the URL expires", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const r2 = client();
    const key = newR2Key();
    const uploadId = await r2.createMultipartUpload(key, "video/mp4");
    const signed = await r2.presignUploadPart(key, uploadId, 1, 10, 60);
    vi.setSystemTime(new Date("2026-12-01T10:02:00Z"));
    expect((await fake.putPart(signed.url, new Uint8Array(10))).status).toBe(403);
  });

  it("reads every page of a part listing, and refuses a listing that never ends", async () => {
    const r2 = client();
    const key = newR2Key();
    const uploadId = await r2.createMultipartUpload(key, "video/mp4");
    for (let number = 1; number <= 5; number++) await fake.putPart((await r2.presignUploadPart(key, uploadId, number, 4, 60)).url, new Uint8Array(4));
    fake.listPageSize = 2;
    expect((await r2.listParts(key, uploadId)).map(part => part.partNumber)).toEqual([1, 2, 3, 4, 5]);
    fake.inject(request => request.method === "GET" && Boolean(request.query.uploadId), () => new Response("<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>0</NextPartNumberMarker></ListPartsResult>"), 5);
    await expect(r2.listParts(key, uploadId)).rejects.toBeInstanceOf(R2Failure);
  });

  it("maps failures to fixed codes and messages that carry nothing from R2 or fetch", async () => {
    const r2 = client();
    const poison = `https://host/v/secret-key?X-Amz-Signature=sig123 ${FAKE_R2.secretAccessKey}`;
    fake.inject(() => true, () => { throw new Error(poison); });
    const networkError = await r2.headObject("v/x").catch((error: unknown) => error);
    expect(networkError).toMatchObject({ code: "network" });
    expect(JSON.stringify([(networkError as Error).message, (networkError as Error).stack?.split("\n")[0]])).not.toMatch(/secret|sig123|X-Amz/);
    fake.inject(() => true, () => new Response("<Error><Code>AccessDenied</Code><Message>token abc</Message></Error>", { status: 403 }));
    expect(await r2.deleteObject("v/x").catch((error: unknown) => error)).toMatchObject({ code: "storage", message: "Video storage is not available. Try again later." });
    fake.inject(() => true, () => new Response("down", { status: 503 }));
    expect(await r2.deleteObject("v/x").catch((error: unknown) => error)).toMatchObject({ code: "network" });
    expect(await r2.listParts("v/x", "no-such-upload").catch((error: unknown) => error)).toMatchObject({ code: "upload_expired" });
    expect(mapR2Failure(new Error(poison))).toMatchObject({ code: "unknown", message: "Video storage failed. Try again." });
  });

  it("treats an abort or delete of something already gone as done", async () => {
    const r2 = client();
    await expect(r2.abortMultipartUpload("v/x", "no-such-upload")).resolves.toBeUndefined();
    await expect(r2.deleteObject("v/never-there")).resolves.toBeUndefined();
  });

  const errorDocument = (status: number, code: string) => () => new Response(`<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status });
  it("counts only NoSuchUpload (abort) and NoSuchKey (delete) as already gone; any other 404 is a storage failure (F5)", async () => {
    const r2 = client();
    fake.inject(() => true, errorDocument(404, "NoSuchKey"));
    await expect(r2.deleteObject("v/x")).resolves.toBeUndefined();
    fake.inject(() => true, errorDocument(404, "NoSuchUpload"));
    await expect(r2.abortMultipartUpload("v/x", "u")).resolves.toBeUndefined();
    for (const code of ["NoSuchBucket", "NoSuchUpload", ""]) {
      fake.inject(() => true, code ? errorDocument(404, code) : () => new Response("", { status: 404 }));
      // A missing upload is not a missing key, and a bare 404 says nothing.
      if (code !== "NoSuchUpload") await expect(r2.deleteObject("v/x")).rejects.toMatchObject({ code: "storage" });
      else await expect(r2.deleteObject("v/x")).rejects.toMatchObject({ code: "upload_expired" });
    }
    for (const code of ["NoSuchBucket", "NoSuchKey", ""]) {
      fake.inject(() => true, code ? errorDocument(404, code) : () => new Response("", { status: 404 }));
      await expect(r2.abortMultipartUpload("v/x", "u")).rejects.toMatchObject({ code: "storage" });
    }
  });

  it("reads the clock once per request, so the signed time and the x-amz-date header cannot disagree (I1)", async () => {
    let reads = 0;
    // Each read is 5 seconds later than the last: two reads would sign one time and send another, and the strict fake would answer 403.
    const r2 = createR2Client(loadR2Config(FAKE_R2_ENV), { fetchFn: fake.fetch, now: () => 1_800_000_000_000 + reads++ * 5000 });
    expect(await r2.headObject("v/none")).toBeNull();
    expect(reads).toBe(1);
  });

  it("refuses a CompleteMultipartUpload answered 200 with an error document", async () => {
    const r2 = client();
    fake.inject(request => request.method === "POST", () => new Response("<Error><Code>InternalError</Code></Error>", { status: 200 }));
    await expect(r2.completeMultipartUpload("v/x", "u", [{ partNumber: 1, etag: '"a"' }])).rejects.toMatchObject({ code: "storage" });
  });
});

describe("R2 uploadPart (a part sent by the server)", () => {
  let fake: FakeR2;
  const client = () => createR2Client(loadR2Config(FAKE_R2_ENV), { fetchFn: fake.fetch });
  beforeEach(() => { fake = new FakeR2(); });

  it("sends the bytes signed with their hash, and its ETag completes the upload", async () => {
    const r2 = client();
    const key = newR2Key();
    const uploadId = await r2.createMultipartUpload(key, "video/mp4");
    // A view into a larger buffer: only its own bytes may be sent.
    const whole = new Uint8Array(3000).fill(9);
    const first = whole.subarray(1000, 2000).fill(1), second = new Uint8Array(300).fill(2);
    const parts = [
      { partNumber: 1, etag: await r2.uploadPart(key, uploadId, 1, first) },
      { partNumber: 2, etag: await r2.uploadPart(key, uploadId, 2, second) },
    ];
    expect([...fake.uploads.get(uploadId)!.parts.get(1)!.bytes]).toEqual(new Array(1000).fill(1));
    await r2.completeMultipartUpload(key, uploadId, parts);
    expect(await r2.headObject(key)).toEqual({ size: 1300 });
  });

  it("is refused by R2 when the bytes are not the ones signed", async () => {
    const tampered = createR2Client(loadR2Config(FAKE_R2_ENV), {
      fetchFn: (input, init) => fake.fetch(input, init?.method === "PUT" ? { ...init, body: new Uint8Array(10).fill(7).buffer } : init),
    });
    const key = newR2Key();
    const uploadId = await tampered.createMultipartUpload(key, "video/mp4");
    await expect(tampered.uploadPart(key, uploadId, 1, new Uint8Array(10))).rejects.toMatchObject({ code: "storage" });
    expect(fake.uploads.get(uploadId)?.parts.size).toBe(0);
  });

  it.each<[string, () => Response, string]>([
    ["a gone upload", () => new Response("<Error><Code>NoSuchUpload</Code></Error>", { status: 404 }), "upload_expired"],
    ["a refused request", () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }), "storage"],
    ["a busy R2", () => new Response("down", { status: 503 }), "network"],
    ["a throttled R2", () => new Response("slow down", { status: 429 }), "network"],
    ["an answer with no ETag", () => new Response(null, { status: 200 }), "unknown"],
  ])("maps %s", async (_label, respond, code) => {
    fake.inject(() => true, respond);
    await expect(client().uploadPart("v/abc", "u", 1, new Uint8Array(1))).rejects.toMatchObject({ code });
  });

  it("maps a transport failure and a cancel to network, and sends nothing for an impossible part", async () => {
    fake.inject(() => true, () => { throw new Error("socket closed"); });
    await expect(client().uploadPart("v/abc", "u", 1, new Uint8Array(1), AbortSignal.abort())).rejects.toMatchObject({ code: "network" });
    const before = fake.log.length;
    for (const [number, length] of [[0, 1], [10_001, 1], [1.5, 1], [1, 0]]) {
      await expect(client().uploadPart("v/abc", "u", number, new Uint8Array(length))).rejects.toMatchObject({ code: "unknown" });
    }
    expect(fake.log).toHaveLength(before);
  });
});
