import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDriveClient, driveConfigured, driveFromEnv, DriveFailure, loadDriveConfig, type DriveDeps, type DriveEnvSource, type DriveFile } from "./drive";
import { driveError, FAKE_DRIVE, FakeDrive } from "../../testDriveFake";

// The scope rules come from IMPLEMENTATION.md 6.2 (Q16, Sec-Q3/Q16 #8, #10, #11): dev sees only the test folder, prod never sees it.

const { driveId, testFolderId } = FAKE_DRIVE;
const CONTENT = Uint8Array.from({ length: 100 }, (_, i) => i);
let key = "";
beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  key = await exportPKCS8(pair.privateKey);
});

const envFor = (scope: string): DriveEnvSource => ({
  MEDIA_DRIVE_ID: driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: key, MEDIA_DRIVE_TEST_FOLDER_ID: testFolderId,
  MEDIA_DRIVE_SCOPE: scope, MEDIA_DRIVE_TEAM_CLOUD_URL: FAKE_DRIVE.cloudUrl, CONVEX_CLOUD_URL: FAKE_DRIVE.cloudUrl,
});

const DIRECT = "fileDirectInTest001", NESTED = "fileNestedInTest001", OUTSIDE = "fileInEvents000001", AT_ROOT = "fileAtDriveRoot001";
const SUB = "folderInTest0000001", EVENTS = "folderEvents0000001";

let fake: FakeDrive;
let sleeps: number[];
beforeEach(() => {
  fake = new FakeDrive();
  sleeps = [];
  fake.addFolder(testFolderId, driveId);
  fake.addFile(DIRECT, testFolderId, CONTENT);
  fake.addFolder(SUB, testFolderId);
  fake.addFile(NESTED, SUB, CONTENT);
  fake.addFolder(EVENTS, driveId);
  fake.addFile(OUTSIDE, EVENTS, CONTENT);
  fake.addFile(AT_ROOT, driveId, CONTENT);
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const sleep = async (ms: number) => { sleeps.push(ms); };
const client = (scope: "test" | "team", deps: DriveDeps = {}) => createDriveClient(loadDriveConfig(envFor(scope)), { sleep, ...deps });
const codeOf = (promise: Promise<unknown>) => promise.then(() => "allowed", (error: unknown) => (error instanceof DriveFailure ? error.code : `unmapped: ${String(error)}`));

describe("Drive settings", () => {
  it.each(["MEDIA_DRIVE_ID", "MEDIA_DRIVE_SA_EMAIL", "MEDIA_DRIVE_SA_KEY", "MEDIA_DRIVE_TEST_FOLDER_ID", "MEDIA_DRIVE_SCOPE"] as const)("is off in both scopes when %s is unset", name => {
    for (const scope of ["test", "team"]) {
      const source = { ...envFor(scope), [name]: undefined };
      expect(() => loadDriveConfig(source)).toThrow(expect.objectContaining({ code: "drive_off" }));
      expect(driveConfigured(source)).toBe(false);
    }
  });

  it.each<[string, DriveEnvSource]>([
    ["an unknown scope", { MEDIA_DRIVE_SCOPE: "prod" }],
    ["a scope with other casing", { MEDIA_DRIVE_SCOPE: "Test" }],
    ["a drive id that could change the URL", { MEDIA_DRIVE_ID: "../../about?x=1" }],
    ["a malformed test folder id", { MEDIA_DRIVE_TEST_FOLDER_ID: "short" }],
    ["the drive itself as the test folder", { MEDIA_DRIVE_TEST_FOLDER_ID: driveId }],
    ["an email that is not one", { MEDIA_DRIVE_SA_EMAIL: "drive-reader" }],
    ["a key that is not a PEM private key", { MEDIA_DRIVE_SA_KEY: "abc123" }],
    ["team with no team cloud URL", { MEDIA_DRIVE_SCOPE: "team", MEDIA_DRIVE_TEAM_CLOUD_URL: undefined }],
    ["team on another deployment", { MEDIA_DRIVE_SCOPE: "team", MEDIA_DRIVE_TEAM_CLOUD_URL: "https://other.convex.cloud" }],
    ["team with neither cloud URL", { MEDIA_DRIVE_SCOPE: "team", MEDIA_DRIVE_TEAM_CLOUD_URL: undefined, CONVEX_CLOUD_URL: undefined }],
  ])("is off for %s", (_label, change) => {
    expect(() => loadDriveConfig({ ...envFor("test"), ...change })).toThrow(expect.objectContaining({ code: "drive_off" }));
  });

  it("loads test scope anywhere and team scope only on the named deployment", () => {
    expect(driveConfigured({ ...envFor("test"), MEDIA_DRIVE_TEAM_CLOUD_URL: undefined })).toBe(true);
    expect(driveConfigured(envFor("team"))).toBe(true);
  });

  it("signs in only as the MEDIA_DRIVE_* account, read-only, once per client", async () => {
    const env = {
      ...envFor("test"),
      TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL: "calendar@synthetic.invalid", TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY: "calendar-key",
      GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL: "sheets@synthetic.invalid", GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY: "sheets-key",
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const drive = driveFromEnv();
    const [first] = await Promise.all([drive.openFile(NESTED), drive.openFile(DIRECT)]);
    await drive.readRange(first, 0, 10);
    expect(fake.tokenRequests).toEqual([{ iss: FAKE_DRIVE.email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token" }]);
  });

  it.each<[string, () => void | Promise<never>, string]>([
    ["a refused sign-in", () => fake.inject(r => r.kind === "token", () => driveError(400, "invalid_grant")), "drive_off"],
    ["a busy token endpoint", () => fake.inject(r => r.kind === "token", () => driveError(503, "backendError")), "network"],
    ["a throttled token endpoint", () => fake.inject(r => r.kind === "token", () => driveError(429, "rateLimitExceeded")), "network"],
    ["a token transport failure", () => fake.inject(r => r.kind === "token", () => { throw new TypeError("fetch failed"); }), "network"],
  ])("maps %s", async (_label, arrange, code) => {
    await arrange();
    expect(await codeOf(client("test").openFile(DIRECT))).toBe(code);
    expect(fake.requests("metadata")).toHaveLength(0);
  });

  it("is off when the key cannot be read", async () => {
    const broken = "-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----";
    const drive = createDriveClient(loadDriveConfig({ ...envFor("test"), MEDIA_DRIVE_SA_KEY: broken }));
    expect(await codeOf(drive.openFile(DIRECT))).toBe("drive_off");
    expect(fake.log).toHaveLength(0);
  });
});

describe("Drive scope", () => {
  it("returns only the pinned facts about a file, never following redirects with the token", async () => {
    const file = await client("test").openFile(DIRECT);
    expect(file).toEqual({ id: DIRECT, name: `file ${DIRECT}.jpg`, mimeType: "image/jpeg", size: 100, md5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(fake.requests("metadata").every(request => request.redirect === "manual")).toBe(true);
  });

  it.each([
    ["a direct child of the test folder", "test", DIRECT, "allowed"],
    ["a file nested in the test folder", "test", NESTED, "allowed"],
    ["a file elsewhere in the drive, even if readable", "test", OUTSIDE, "not_in_library"],
    ["a file at the drive root", "test", AT_ROOT, "not_in_library"],
    ["the test folder itself", "test", testFolderId, "not_in_library"],
    ["a file elsewhere in the drive", "team", OUTSIDE, "allowed"],
    ["a file at the drive root", "team", AT_ROOT, "allowed"],
    ["a file in the test folder", "team", DIRECT, "not_in_library"],
    ["a file nested in the test folder", "team", NESTED, "not_in_library"],
    ["the test folder itself", "team", testFolderId, "not_in_library"],
    ["a file that does not exist", "team", "fileThatIsNotThere1", "not_in_library"],
  ] as const)("%s in %s scope: %s", async (_label, scope, id, code) => {
    expect(await codeOf(client(scope).openFile(id))).toBe(code);
  });

  it("works for a dev account that can see nothing outside the test folder", async () => {
    for (const id of [EVENTS, OUTSIDE, AT_ROOT]) fake.update(id, { readable: false });
    expect(await codeOf(client("test").openFile(NESTED))).toBe("allowed");
    expect(await codeOf(client("test").openFile(OUTSIDE))).toBe("not_in_library");
  });

  it.each<[string, () => void]>([
    ["another drive", () => fake.update(NESTED, { driveId: "0AAnotherDrive_PVA1" })],
    ["My Drive", () => fake.update(NESTED, { driveId: null })],
    ["the trash", () => fake.update(NESTED, { trashed: true })],
    ["a trashed folder", () => fake.update(SUB, { trashed: true })],
    ["a folder in another drive", () => fake.update(SUB, { driveId: "0AAnotherDrive_PVA1" })],
    ["a parent that is not a folder", () => fake.update(SUB, { mimeType: "image/jpeg" })],
  ])("refuses a file that is in %s", async (_label, arrange) => {
    arrange();
    expect(await codeOf(client("test").openFile(NESTED))).toBe("not_in_library");
  });

  it("refuses a trashed test folder", async () => {
    fake.update(testFolderId, { trashed: true });
    expect(await codeOf(client("test").openFile(DIRECT))).toBe("not_in_library");
  });

  const chain = (bottom: string, folders: number) => {
    let parent = bottom;
    for (let i = 0; i < folders; i++) {
      const id = `deepFolder${String(i).padStart(6, "0")}`;
      fake.addFolder(id, parent);
      parent = id;
    }
    fake.addFile("fileVeryDeep000001", parent, CONTENT);
    return "fileVeryDeep000001";
  };
  it.each([
    // levels = the folders between the file and the top, plus the top itself
    ["test", testFolderId, 20, "allowed"],
    ["test", testFolderId, 21, "not_in_library"],
    ["team", driveId, 20, "allowed"],
    ["team", driveId, 21, "not_in_library"],
  ] as const)("in %s scope, %#: a file %s + %i levels deep is %s", async (scope, top, levels, code) => {
    expect(await codeOf(client(scope).openFile(chain(top, levels - 1)))).toBe(code);
  });

  describe.each(["test", "team"] as const)("in %s scope, anything uncertain is refused", scope => {
    // A file that would be allowed in this scope, in a folder that would be too.
    const target = () => (scope === "test" ? { file: NESTED, folder: SUB } : { file: OUTSIDE, folder: EVENTS });
    it.each<[string, (folder: string) => void]>([
      ["an unreadable parent", folder => fake.update(folder, { readable: false })],
      ["a cycle", folder => fake.update(folder, { parents: [folder] })],
      ["a two-folder cycle", folder => { fake.addFolder("folderLoop00000001", folder); fake.update(folder, { parents: ["folderLoop00000001"] }); }],
      ["a folder with two parents", folder => fake.update(folder, { parents: [testFolderId, driveId] })],
      ["a folder with no parent", folder => fake.update(folder, { parents: [] })],
      ["a parent id that is not an id", folder => fake.update(folder, { parents: ["../about"] })],
    ])("%s", async (_label, arrange) => {
      const { file, folder } = target();
      arrange(folder);
      expect(await codeOf(client(scope).openFile(file))).toBe("not_in_library");
    });
  });

  it("checks again on every open, so a file moved out is refused the next time", async () => {
    const drive = client("test");
    expect(await codeOf(drive.openFile(NESTED))).toBe("allowed");
    fake.update(SUB, { parents: [EVENTS] });
    expect(await codeOf(drive.openFile(NESTED))).toBe("not_in_library");
  });

  it.each(["../about", "abc", `${DIRECT}?alt=media`, `${DIRECT}/x`, "a".repeat(129)])("sends nothing for the id %s", async id => {
    expect(await codeOf(client("team").openFile(id))).toBe("not_in_library");
    expect(fake.log).toHaveLength(0);
  });

  it("says type_not_allowed for a file without size or checksum, but only inside the library", async () => {
    fake.addFile("googleDocInTest0001", testFolderId, undefined, { mimeType: "application/vnd.google-apps.document" });
    fake.addFile("googleDocOutside001", EVENTS, undefined, { mimeType: "application/vnd.google-apps.document" });
    expect(await codeOf(client("test").openFile("googleDocInTest0001"))).toBe("type_not_allowed");
    expect(await codeOf(client("test").openFile("googleDocOutside001"))).toBe("not_in_library");
  });

  it("refuses an answer about a different file", async () => {
    const other = { id: OUTSIDE, name: "x", mimeType: "image/jpeg", driveId, parents: [testFolderId], trashed: false, size: "1", md5Checksum: "0".repeat(32) };
    fake.inject(r => r.id === DIRECT, () => new Response(JSON.stringify(other)));
    expect(await codeOf(client("test").openFile(DIRECT))).toBe("unknown");
  });
});

describe("Drive reads", () => {
  it("reads exactly the range asked for", async () => {
    const drive = client("test");
    const file = await drive.openFile(DIRECT);
    expect([...await drive.readRange(file, 10, 5)]).toEqual([10, 11, 12, 13, 14]);
    expect((await drive.readRange(file, 0, 100)).length).toBe(100);
  });

  it("refuses a file object this client did not open, without any request", async () => {
    const real = await client("test").openFile(DIRECT);
    const drive = client("test");
    const before = fake.log.length;
    const forged: DriveFile[] = [{ ...real }, { id: OUTSIDE, name: "x", mimeType: "image/jpeg", size: 100, md5: real.md5 }, real];
    for (const file of forged) expect(await codeOf(drive.readRange(file, 0, 1))).toBe("not_in_library");
    expect(fake.log).toHaveLength(before);
  });

  it("does not let an opened file be changed into another one", async () => {
    const file = await client("test").openFile(DIRECT);
    expect(() => { (file as { id: string }).id = OUTSIDE; }).toThrow(TypeError);
  });

  it.each([[-1, 5], [0, 0], [0, 101], [96, 5], [0.5, 1], [0, Number.NaN]])("sends nothing for start %s length %s", async (start, length) => {
    const drive = client("test");
    const file = await drive.openFile(DIRECT);
    expect(await codeOf(drive.readRange(file, start, length))).toBe("unknown");
    expect(fake.requests("media")).toHaveLength(0);
  });

  const partial = (bytes: number, contentRange: string, status = 206) => () => new Response(new Uint8Array(bytes), { status, headers: { "content-range": contentRange } });
  it.each<[string, () => Response]>([
    ["200 instead of 206", partial(10, "bytes 10-19/100", 200)],
    ["another range", partial(10, "bytes 0-9/100")],
    ["another total", partial(10, "bytes 10-19/101")],
    ["no Content-Range", () => new Response(new Uint8Array(10), { status: 206 })],
    ["too few bytes", partial(9, "bytes 10-19/100")],
    ["too many bytes", partial(11, "bytes 10-19/100")],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.invalid/x" } })],
  ])("refuses an answer with %s", async (_label, lie) => {
    const drive = client("test");
    const file = await drive.openFile(DIRECT);
    fake.injectAfter(r => r.kind === "media", lie);
    expect(await codeOf(drive.readRange(file, 10, 10))).toBe("unknown");
    expect(fake.requests("media")).toHaveLength(1);
  });
});

describe("Drive failures, retry and cancel", () => {
  it.each<[string, () => Response, string, number]>([
    ["429", () => driveError(429, "rateLimitExceeded"), "network", 3],
    ["500", () => driveError(500, "backendError"), "network", 3],
    ["403 rate limit", () => driveError(403, "rateLimitExceeded"), "network", 3],
    ["403 user rate limit", () => driveError(403, "userRateLimitExceeded"), "network", 3],
    ["403 other", () => driveError(403, "insufficientFilePermissions"), "not_in_library", 1],
    ["404", () => driveError(404, "notFound"), "not_in_library", 1],
    ["401", () => driveError(401, "authError"), "drive_off", 1],
    ["400", () => driveError(400, "badRequest"), "unknown", 1],
    ["not JSON", () => new Response("<html>"), "unknown", 1],
  ])("maps metadata %s", async (_label, respond, code, tries) => {
    fake.inject(r => r.kind === "metadata", respond, 10);
    expect(await codeOf(client("test").openFile(DIRECT))).toBe(code);
    expect(fake.requests("metadata")).toHaveLength(tries);
    expect(sleeps).toEqual(tries === 3 ? [1000, 2000] : []);
  });

  it("succeeds when a retry does", async () => {
    fake.inject(r => r.kind === "metadata", () => { throw new TypeError("connection reset"); });
    const drive = client("test");
    const file = await drive.openFile(DIRECT);
    fake.inject(r => r.kind === "media", () => driveError(503, "backendError"));
    expect((await drive.readRange(file, 0, 4)).length).toBe(4);
    expect(sleeps).toEqual([1000, 1000]);
  });

  const never = () => new Promise<never>(() => undefined);

  it("sends nothing when the caller has already given up", async () => {
    expect(await codeOf(client("test").openFile(DIRECT, AbortSignal.abort()))).toBe("network");
    expect(fake.log).toHaveLength(0);
  });

  it("stops at once when the caller gives up on a request that never answers", async () => {
    const controller = new AbortController();
    fake.inject(r => r.kind === "metadata", () => { queueMicrotask(() => controller.abort()); return never(); });
    expect(await codeOf(client("test").openFile(DIRECT, controller.signal))).toBe("network");
    expect(fake.requests("metadata")).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("stops at once when the caller gives up between tries", async () => {
    const controller = new AbortController();
    fake.inject(r => r.kind === "metadata", () => driveError(503, "backendError"), 10);
    const drive = client("test", { sleep: () => { queueMicrotask(() => controller.abort()); return never(); } });
    expect(await codeOf(drive.openFile(DIRECT, controller.signal))).toBe("network");
    expect(fake.requests("metadata")).toHaveLength(1);
  });

  it("gives each try 60 seconds", async () => {
    vi.useFakeTimers();
    fake.inject(r => r.kind === "metadata", never, 10);
    const result = codeOf(client("test", { getToken: async () => FAKE_DRIVE.token }).openFile(DIRECT));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fake.requests("metadata")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.requests("metadata")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await result).toBe("network");
    expect(fake.requests("metadata")).toHaveLength(3);
  });

  it("puts no id, name, URL, token, key or Google text in any error", async () => {
    const poison = `https://www.googleapis.com/drive/v3/files/${DIRECT} Bearer ${FAKE_DRIVE.token} ${key}`;
    const errors: unknown[] = [];
    const keep = (promise: Promise<unknown>) => promise.catch((error: unknown) => errors.push(error));
    const drive = client("test");
    const file = await drive.openFile(DIRECT);
    fake.inject(r => r.kind === "media", () => { throw new Error(poison); }, 3);
    await keep(drive.readRange(file, 0, 1));
    fake.inject(r => r.kind === "metadata", () => new Response(poison, { status: 400 }));
    await keep(drive.openFile(DIRECT));
    fake.inject(r => r.kind === "metadata", () => new Response(poison));
    await keep(drive.openFile(DIRECT));
    await keep(drive.openFile(OUTSIDE));
    fake.inject(r => r.kind === "token", () => new Response(poison, { status: 400 }));
    await keep(client("test").openFile(DIRECT));
    expect(errors).toHaveLength(5);
    for (const error of errors) {
      expect(error).toBeInstanceOf(DriveFailure);
      const { message, stack, cause } = error as DriveFailure;
      const text = JSON.stringify([error, message, stack, cause ?? null]);
      for (const secret of [DIRECT, OUTSIDE, FAKE_DRIVE.token, FAKE_DRIVE.email, "googleapis", "PRIVATE KEY", key.split("\n")[1]]) expect(text).not.toContain(secret);
    }
  });
});
