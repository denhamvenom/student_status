import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDriveClient, driveConfigured, driveFromEnv, DriveFailure, loadDriveConfig, type DriveDeps, type DriveClient, type DriveEntry, type DriveEnvSource, type DriveFile } from "./drive";
import { driveError, FAKE_DRIVE, FakeDrive, PINNED_FIELDS, type FakeDriveItem } from "../../testDriveFake";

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

  // The library is taken down after a day of refusals, so nothing else may be called one. A folder that is not there has its own code.
  it.each<[string, () => void, boolean]>([
    ["a refused sign-in", () => fake.inject(r => r.kind === "token", () => driveError(400, "invalid_grant")), true],
    ["a sign-in Google does not know", () => fake.inject(r => r.kind === "token", () => driveError(401, "invalid_client")), true],
    ["a token Drive refuses", () => fake.inject(r => r.kind === "metadata", () => driveError(401, "authError")), true],
    ["a busy token endpoint", () => fake.inject(r => r.kind === "token", () => driveError(503, "backendError")), false],
    ["a slow token endpoint", () => fake.inject(r => r.kind === "token", () => driveError(408, "timeout")), false],
    ["a sign-in answer that makes no sense", () => fake.inject(r => r.kind === "token", () => new Response("<html>")), false],
    ["no connection", () => fake.inject(r => r.kind === "token", () => { throw new TypeError("fetch failed"); }), false],
    ["a switched-off Drive service", () => fake.inject(r => r.kind === "metadata", () => driveError(403, "accessNotConfigured")), true],
    ["a used-up quota", () => fake.inject(r => r.kind === "metadata", () => driveError(403, "dailyLimitExceeded")), true],
    ["a request Google calls wrong", () => fake.inject(r => r.kind === "metadata", () => driveError(400, "badRequest")), true],
    ["a rate limit", () => fake.inject(r => r.kind === "metadata", () => driveError(403, "rateLimitExceeded"), 3), false],
    ["a timeout", () => fake.inject(r => r.kind === "metadata", () => driveError(408, "timeout")), false],
    ["a folder answer that makes no sense", () => fake.inject(r => r.kind === "metadata", () => new Response("<html>")), false],
    ["a redirect", () => fake.inject(r => r.kind === "metadata", () => new Response(null, { status: 302 })), false],
    ["a folder that is not there", () => fake.update(testFolderId, { readable: false }), false],
  ])("tells %s apart: did Google itself refuse us?", async (_label, arrange, refused) => {
    arrange();
    const error = await client("test").openFolder(testFolderId).then(() => null, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ refused });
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

// ---------- The library index's calls (IMPLEMENTATION.md 6.5) ----------

/** Lists a whole folder, opening it first as the client requires. */
async function listAll(drive: DriveClient, folderId: string) {
  const folder = await drive.openFolder(folderId);
  const entries: DriveEntry[] = [], unreadable: string[] = [];
  let nameless = false;
  for (let token: string | null = null; ;) {
    const page = await drive.listFolder(folder, token);
    if (page.kind !== "page") throw new Error("bad token");
    entries.push(...page.entries); unreadable.push(...page.unreadable); nameless ||= page.nameless;
    if (page.nextPageToken === null) return { entries, unreadable, nameless, ids: entries.map(entry => entry.id) };
    token = page.nextPageToken;
  }
}
/** The accounts as they are: prod is a member of the drive, dev can read the test folder and nothing else. */
function asAccount(scope: "test" | "team") {
  fake.member = scope === "team";
  if (scope === "test") for (const id of [EVENTS, OUTSIDE, AT_ROOT]) fake.update(id, { readable: false });
  return client(scope);
}

describe("Drive index calls: scope", () => {
  it("names exactly the pinned fields in every call, and none of the forbidden ones", async () => {
    const pinned = "id,driveId,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents,hasThumbnail,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)";
    const drive = asAccount("test");
    const folder = await drive.openFolder(testFolderId);
    await drive.listFolder(folder, null);
    await drive.openEntry(DIRECT);
    await drive.readChanges(await drive.startPageToken());
    const fieldsOf = (kind: "list" | "metadata" | "changes" | "startToken") => new Set(fake.requests(kind).map(request => request.query.fields));
    expect(fieldsOf("list")).toEqual(new Set([`nextPageToken,files(${pinned})`]));
    expect(fieldsOf("changes")).toEqual(new Set([`nextPageToken,newStartPageToken,changes(fileId,removed,file(${pinned}))`]));
    expect(fieldsOf("startToken")).toEqual(new Set(["startPageToken"]));
    expect(fieldsOf("metadata")).toEqual(new Set([pinned, "id,name,mimeType,size,md5Checksum,driveId,parents,trashed"]));
    for (const request of fake.log) expect(request.query.fields ?? "").not.toMatch(/owner|user|permission|location|sharing/i);
  });

  it.each([
    ["test", testFolderId, [DIRECT, SUB]],
    ["test", SUB, [NESTED]],
    ["team", driveId, [EVENTS, AT_ROOT]], // the test folder sits at the top of the drive and is left out
    ["team", EVENTS, [OUTSIDE]],
  ] as const)("in %s scope lists %s", async (scope, folderId, ids) => {
    expect((await listAll(asAccount(scope), folderId)).ids.sort()).toEqual([...ids].sort());
  });

  it("asks for the drive by its id only as a member; the dev account may not", async () => {
    for (const scope of ["test", "team"] as const) {
      fake.log.length = 0;
      const drive = asAccount(scope);
      await listAll(drive, drive.rootId);
      await drive.readChanges(await drive.startPageToken());
      const asked = [...fake.requests("list"), ...fake.requests("changes"), ...fake.requests("startToken")];
      expect(asked.map(request => request.query.driveId)).toEqual(asked.map(() => (scope === "team" ? driveId : undefined)));
    }
  });

  it.each([
    ["test", EVENTS], ["test", driveId], ["team", testFolderId], ["team", SUB], ["test", DIRECT], ["team", "folderNotThere00001"],
  ] as const)("in %s scope refuses to open %s, even when the account could read it", async (scope, id) => {
    fake.member = scope === "team";
    expect(await codeOf(client(scope).openFolder(id))).toBe("not_in_library");
  });

  it.each([
    ["test", DIRECT, "allowed"], ["test", NESTED, "allowed"], ["test", SUB, "allowed"], ["test", OUTSIDE, "not_in_library"], ["test", testFolderId, "not_in_library"],
    ["team", OUTSIDE, "allowed"], ["team", NESTED, "not_in_library"], ["team", SUB, "not_in_library"], ["team", testFolderId, "not_in_library"],
  ] as const)("in %s scope, looking up %s for the index: %s", async (scope, id, code) => {
    fake.member = scope === "team";
    expect(await codeOf(client(scope).openEntry(id))).toBe(code);
  });

  // Google may describe a drive's own top folder without a driveId. Its id is the drive's id, so it can be no other.
  it("in team scope opens the drive's own top without a driveId, and lists it", async () => {
    fake.member = true;
    fake.update(driveId, { driveId: null });
    const drive = client("team");
    expect(await drive.openFolder(driveId)).toEqual({ id: driveId, path: [] });
    expect((await listAll(drive, driveId)).ids.sort()).toEqual([EVENTS, AT_ROOT].sort());
    expect(await codeOf(drive.openEntry(driveId))).toBe("not_in_library");
  });
  it.each<[string, "test" | "team", string, Partial<FakeDriveItem>]>([
    ["the top in another drive", "team", driveId, { driveId: "0AAnotherDrive_PVA1" }], ["the top in the trash", "team", driveId, { driveId: null, trashed: true }],
    ["a top that is no folder", "team", driveId, { driveId: null, mimeType: "image/jpeg" }], ["any other folder without a driveId", "team", EVENTS, { driveId: null }],
    ["the drive's top in test scope", "test", driveId, { driveId: null }], ["the test folder without a driveId", "test", testFolderId, { driveId: null }],
  ])("still refuses to open %s", async (_label, scope, id, change) => {
    fake.member = true;
    fake.update(id, change);
    expect(await codeOf(client(scope).openFolder(id))).toBe("not_in_library");
  });

  it("says where an item is: its folder and the folder names from the top", async () => {
    fake.update(SUB, { name: "Kickoff" });
    fake.addFolder("folderDeeper0000001", SUB, { name: "Day 1" });
    fake.addFile("fileDeeper00000001", "folderDeeper0000001", CONTENT);
    const drive = asAccount("test");
    expect(await drive.openEntry("fileDeeper00000001")).toMatchObject({ folderId: "folderDeeper0000001", path: ["Kickoff", "Day 1"], driveId });
    expect((await listAll(drive, "folderDeeper0000001")).entries[0]).toMatchObject({ folderId: "folderDeeper0000001", path: ["Kickoff", "Day 1"], driveId });
    expect((await drive.openEntry(DIRECT)).path).toEqual([]);
  });

  it("lists, and previews, only what this client itself handed out", async () => {
    const drive = asAccount("test");
    const folder = await drive.openFolder(testFolderId), entry = await drive.openEntry(DIRECT);
    const sent = fake.log.length;
    for (const forged of [{ ...folder }, { id: EVENTS, path: [] }]) expect(await codeOf(drive.listFolder(forged, null))).toBe("not_in_library");
    for (const forged of [{ ...entry }, { ...entry, id: OUTSIDE }]) expect(await codeOf(drive.thumbnail(forged))).toBe("not_in_library");
    expect(await codeOf(client("test").listFolder(folder, null))).toBe("not_in_library");
    expect(fake.log).toHaveLength(sent);
    expect(() => { (entry as { id: string }).id = OUTSIDE; }).toThrow(TypeError);
  });

  it.each<[string, Record<string, unknown>]>([
    ["another drive", { driveId: "0AAnotherDrive_PVA1" }], ["My Drive", { driveId: undefined }], ["the trash", { trashed: true }],
    ["another folder", { parents: [EVENTS] }], ["two folders", { parents: [testFolderId, EVENTS] }],
  ])("leaves out a listed item that is in %s", async (_label, raw) => {
    fake.update(DIRECT, { raw });
    expect(await listAll(asAccount("test"), testFolderId)).toMatchObject({ ids: [SUB], unreadable: [], nameless: false });
  });

  it("drops everything it did not ask for", async () => {
    fake.update(DIRECT, { width: 40, height: 30, raw: { owners: [{ emailAddress: "someone@synthetic.invalid" }], permissions: [1], lastModifyingUser: { displayName: "Someone" }, imageMediaMetadata: { width: 40, height: 30, location: { latitude: 43 } } } });
    const drive = asAccount("test");
    for (const entry of [await drive.openEntry(DIRECT), (await listAll(drive, testFolderId)).entries[0]]) {
      expect(Object.keys(entry).sort()).toEqual(["driveId", "durationMs", "folderId", "hasThumbnail", "height", "id", "isFolder", "md5", "mimeType", "modifiedTime", "name", "path", "size", "width"]);
      expect(entry).toMatchObject({ width: 40, height: 30 });
    }
  });
});

describe("Drive index calls: answers that make no sense", () => {
  it.each<[string, Record<string, unknown>]>([
    ["no name", { name: undefined }], ["no type", { mimeType: 7 }], ["no time", { modifiedTime: "yesterday" }], ["no trashed", { trashed: undefined }],
    ["trashed as text", { trashed: "false" }], ["parents as text", { parents: testFolderId }], ["no parents", { parents: undefined }], ["a drive id that is a number", { driveId: 8 }],
  ])("a listed item with %s is reported as there but unreadable, and the page still counts", async (_label, raw) => {
    fake.update(DIRECT, { raw });
    expect(await listAll(asAccount("test"), testFolderId)).toMatchObject({ ids: [SUB], unreadable: [DIRECT], nameless: false });
  });

  it.each([undefined, 12, "", "../about", "x".repeat(200)])("an item whose id is %s makes the page say something is unnamed", async id => {
    fake.update(DIRECT, { raw: { id } });
    expect(await listAll(asAccount("test"), testFolderId)).toMatchObject({ ids: [SUB], unreadable: [], nameless: true });
  });

  it.each<[string, Record<string, unknown>]>([["trashed", { trashed: undefined }], ["parents", { parents: 5 }], ["driveId", { driveId: 5 }]])("a folder answer without a sensible %s is not a refusal", async (_label, raw) => {
    fake.injectAfter(request => request.id === testFolderId, async response => Response.json({ ...await response.json() as object, ...raw }), 2);
    const drive = asAccount("test");
    expect(await codeOf(drive.openFolder(testFolderId))).toBe("unknown");
    expect(await codeOf(drive.openEntry(DIRECT))).toBe("unknown");
  });

  // A refusal hides rows, so only a real one may be called that.
  it.each([
    [404, "notFound", "not_in_library"], [403, "insufficientFilePermissions", "not_in_library"], [403, "teamDriveMembershipRequired", "not_in_library"],
    [403, "rateLimitExceeded", "network"], [403, "userRateLimitExceeded", "network"], [429, "rateLimitExceeded", "network"], [500, "backendError", "network"],
    [403, "dailyLimitExceeded", "unknown"], [403, "quotaExceeded", "unknown"], [403, "accessNotConfigured", "unknown"], [403, "forbidden", "unknown"], [403, "someNewReason", "unknown"],
    [401, "authError", "drive_off"], [400, "badRequest", "unknown"],
  ] as const)("an index call answered %i %s means %s", async (status, reason, code) => {
    const drive = asAccount("test");
    fake.inject(request => request.kind === "metadata", () => driveError(status, reason), 9);
    expect(await codeOf(drive.openFolder(testFolderId))).toBe(code);
    expect(await codeOf(drive.openEntry(DIRECT))).toBe(code);
  });

  it("a 403 that says nothing at all is not a refusal", async () => {
    fake.inject(request => request.kind === "metadata", () => new Response("<html>", { status: 403 }));
    expect(await codeOf(asAccount("test").openFolder(testFolderId))).toBe("unknown");
  });

  it("tells a refused page token apart from other trouble", async () => {
    const drive = asAccount("test");
    const folder = await drive.openFolder(testFolderId);
    expect(await drive.listFolder(folder, "not-a-token")).toEqual({ kind: "bad_token" });
    fake.oldestChange = 5;
    expect(await drive.readChanges("change-0")).toEqual({ kind: "bad_token" });
    fake.inject(request => request.kind === "list" || request.kind === "changes", () => driveError(503, "backendError"), 6);
    expect(await codeOf(drive.listFolder(folder, "list-1"))).toBe("network");
    expect(await codeOf(drive.readChanges("change-9"))).toBe("network");
  });

  it("passes on from the changes feed only ids and removals, and never trusts the rest", async () => {
    fake.changes.push({ fileId: DIRECT, removed: false, file: { id: OUTSIDE, owners: ["x"] } }, { fileId: SUB, removed: true }, { changeType: "drive" }, { fileId: "../x", removed: false }, null, { fileId: DIRECT });
    expect(await asAccount("test").readChanges("change-0")).toEqual({
      kind: "page", nextToken: "change-6", caughtUp: true,
      changes: [{ fileId: DIRECT, removed: false }, { fileId: SUB, removed: true }, { fileId: null, removed: true }, { fileId: null, removed: false }, { fileId: null, removed: true }, { fileId: DIRECT, removed: true }],
    });
  });

  // Seeded, so a failure repeats. Whatever Drive sends, the calls answer or fail with a mapped code, and never hand out an item from elsewhere.
  it("survives 1,500 mangled list, changes and metadata answers", async () => {
    let seed = 8044;
    const random = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed % below; };
    const JUNK: unknown[] = [null, 0, -1, 1e99, "", "x", true, [], {}, [null], "\u0000", testFolderId, EVENTS, driveId, [EVENTS], [testFolderId, EVENTS], { id: DIRECT }];
    const mangle = (value: unknown): unknown => {
      if (random(12) === 0) return JUNK[random(JUNK.length)];
      if (Array.isArray(value)) return value.flatMap(item => (random(15) === 0 ? [] : [mangle(item)]));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([name, item]) => (random(15) === 0 ? [] : [[name, mangle(item)]])));
      return value;
    };
    fake.changes.push({ fileId: DIRECT, removed: false }, { fileId: SUB, removed: true });
    const drive = asAccount("test");
    const folder = await drive.openFolder(testFolderId);
    const mangled = async (response: Response) => { const text = JSON.stringify(mangle(await response.json())); return new Response(random(10) === 0 ? text.slice(0, random(text.length)) : text); };
    fake.injectAfter(() => true, mangled, 1_000_000);
    let answered = 0;
    for (let round = 0; round < 500; round++) {
      const calls = [
        drive.listFolder(folder, null).then(page => { if (page.kind === "page") for (const entry of page.entries) expect(entry).toMatchObject({ driveId, folderId: testFolderId }); }),
        drive.openEntry(NESTED).then(entry => { expect(entry).toMatchObject({ id: NESTED, driveId }); }),
        drive.readChanges("change-0").then(page => { if (page.kind === "page") for (const change of page.changes) expect(change.fileId === null || /^[\w-]{10,128}$/.test(change.fileId)).toBe(true); }),
      ];
      for (const call of calls) {
        const outcome = await codeOf(call);
        if (outcome === "allowed") answered++;
        else expect(["not_in_library", "unknown"]).toContain(outcome);
      }
    }
    expect(answered).toBeGreaterThan(200); // the mangling left enough whole answers to mean something
  });
});

describe("Drive previews", () => {
  const PICTURE = Uint8Array.of(1, 2, 3);
  const linkTo = (thumbnailLink: unknown) => fake.update(DIRECT, { thumb: PICTURE, raw: { thumbnailLink } });

  it("asks Google's picture host for 400 pixels, with the token, and gives back what it sent", async () => {
    fake.update(DIRECT, { thumb: PICTURE });
    const drive = asAccount("test");
    expect([...(await drive.thumbnail(await drive.openEntry(DIRECT)))!]).toEqual([...PICTURE]);
    expect(fake.requests("thumbnail")).toMatchObject([{ host: "lh3.googleusercontent.com", id: `${DIRECT}=s400`, redirect: "manual", authorization: `Bearer ${FAKE_DRIVE.token}` }]);
  });

  it("is null when Drive has none", async () => {
    const drive = asAccount("test");
    expect(await drive.thumbnail(await drive.openEntry(DIRECT))).toBeNull();
    expect(fake.requests("thumbnail")).toHaveLength(0);
  });

  it.each([
    "http://lh3.googleusercontent.com/fake/x=s220", "https://googleusercontent.com.evil.invalid/x=s220", "https://evilgoogleusercontent.com/x=s220", "https://evil.invalid/lh3.googleusercontent.com=s220",
    "https://ci3.googleusercontent.com/x=s220", "https://doc-0s-docs.googleusercontent.com/x=s220", "https://googleusercontent.com/x=s220", "https://lh3.x.googleusercontent.com/x=s220", "https://lh.googleusercontent.com/x=s220",
    "https://lh3.googleusercontent.com:8443/x=s220", "https://user:pass@lh3.googleusercontent.com/x", "https://lh3.googleusercontent.com@evil.invalid/x", "https://www.googleapis.com/drive/v3/files/x", "not a link", "",
  ])("never sends the token to %s", async link => {
    linkTo(link);
    const drive = asAccount("test");
    const entry = await drive.openEntry(DIRECT);
    const sent = fake.log.length;
    expect(await codeOf(drive.thumbnail(entry))).toBe("unknown");
    expect(fake.log).toHaveLength(sent);
  });

  it.each<[string, () => Response, string]>([
    ["is over 200 KB", () => new Response(new Uint8Array(200_001)), "unknown"],
    ["redirects", () => new Response(null, { status: 302, headers: { location: "https://evil.invalid/x" } }), "unknown"],
    ["is missing", () => driveError(404, "notFound"), "unknown"],
    ["fails", () => driveError(503, "backendError"), "network"],
    ["is asked for too often", () => driveError(429, "rateLimitExceeded"), "network"],
    ["is refused with 401, which says nothing about our sign-in", () => driveError(401, "authError"), "unknown"],
  ])("fails with a mapped code, once, when the picture %s", async (_label, respond, code) => {
    fake.update(DIRECT, { thumb: PICTURE });
    const drive = asAccount("test");
    const entry = await drive.openEntry(DIRECT);
    fake.inject(request => request.kind === "thumbnail", respond, 5);
    expect(await codeOf(drive.thumbnail(entry))).toBe(code);
    expect(fake.requests("thumbnail")).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("takes a picture of exactly 200 KB, and never lets the link out", async () => {
    fake.update(DIRECT, { thumb: new Uint8Array(200_000) });
    const drive = asAccount("test");
    const entry = await drive.openEntry(DIRECT);
    expect((await drive.thumbnail(entry))!.length).toBe(200_000);
    expect(JSON.stringify(entry)).not.toContain("googleusercontent");
    expect(PINNED_FIELDS.item).toContain("thumbnailLink");
  });
});
