/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { internal } from "../_generated/api";
import { DEVELOPER_SIGN_IN_CLOUD_URL } from "../lib/developerSignIn";
import { TEAM_ACCOUNT_HASHES } from "../lib/metaConfig";
import { sha256Hex } from "../lib/r2";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";
import { platformMayPublish } from "./metaAccounts";
import { MetaFailure, metaRead, withPageToken, type MetaFetch } from "./meta";

// The health of the Meta accounts, what Settings and the bell get, and that nothing secret gets out (IMPLEMENTATION.md 5.2). Meta is a stub and
// every value is made up. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
const PAGE = "111111111111111";
const IG = "22222222222222222";
// Short enough to read as an Instagram username, so that a secret sent back as a name gets as far as the check for it.
const TOKEN = "fake.token_0000000000";
const PAGE_TOKEN = "fake.page_00000000000";
const SECRET = "fake.secret_0000";
const HERE = "https://made-up-deployment.convex.cloud";
const SECRETS = [TOKEN, PAGE_TOKEN, SECRET, "graph.facebook.com", "appsecret_proof"];

type Platform = "facebook" | "instagram";
/** How the stub answers for one platform. */
type Mood = "ok" | "auth" | "permission" | "network" | "server";
let mood: Record<Platform, Mood>;
/** How the publishing limit read answers, when it differs from Instagram's other read. */
let limitMood: Mood | null;
let calls: string[];

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ERRORS: Record<Exclude<Mood, "ok" | "network">, () => Response> = {
  auth: () => answer({ error: { code: 190 } }, 400),
  permission: () => answer({ error: { code: 200 } }, 403),
  server: () => answer({ error: { code: 2 } }, 500),
};
async function stub(address: string): Promise<Response> {
  calls.push(address);
  const url = new URL(address);
  const platform: Platform = url.pathname.includes(PAGE) ? "facebook" : "instagram";
  const limit = url.pathname.endsWith("/content_publishing_limit");
  const now = (limit ? limitMood : null) ?? mood[platform];
  if (now === "network") throw new TypeError("fetch failed");
  if (now !== "ok") return ERRORS[now]();
  if (limit) return answer({ data: [{ quota_usage: 0 }] });
  return platform === "facebook" ? answer({ id: PAGE, name: "Made-up Page" }) : answer({ id: IG, username: "made.up_team" });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mood = { facebook: "ok", instagram: "ok" };
  limitMood = null;
  calls = [];
  vi.stubGlobal("fetch", stub);
  for (const [name, value] of Object.entries({ MEDIA_FB_PAGE_ID: PAGE, MEDIA_IG_USER_ID: IG, META_SYSTEM_USER_TOKEN: TOKEN, META_APP_SECRET: SECRET, CONVEX_CLOUD_URL: HERE, MEDIA_PUBLISH_CLOUD_URL: HERE })) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type Account = { platform: Platform; state: string; name: string | null; handle: string | null; checkedAt: number | null; reason: string | null };
type Status = { accounts: Account[]; publishingOn: boolean | null };
const status = (f: MediaFixture, who: Who = "admin") => f.query<Status>(who, "media/metaAccounts:status");
const states = async (f: MediaFixture) => (await status(f)).accounts.map(account => account.state);
/** A check, each one later than the one before. */
async function check(f: MediaFixture) {
  vi.advanceTimersByTime(60_000);
  await f.t.action(internal.media.metaAccounts.dailyCheck, {});
}
const notices = async (f: MediaFixture) => (await f.rows("mediaNotifications")).filter(row => row.kind === "account");
const mayPublish = (f: MediaFixture, platform: Platform) => f.t.run(ctx => platformMayPublish(ctx, platform));

describe("the health check", () => {
  it("reads both accounts, and only asks for what it needs", async () => {
    const f = await mediaFixture(modules);
    expect(await states(f)).toEqual(["not_checked", "not_checked"]);
    await check(f);
    expect(await status(f)).toEqual({
      publishingOn: true,
      accounts: [
        { platform: "facebook", state: "working", name: "Made-up Page", handle: null, checkedAt: Date.now(), reason: null },
        { platform: "instagram", state: "working", name: "made.up_team", handle: "made.up_team", checkedAt: Date.now(), reason: null },
      ],
    });
    expect(calls.map(address => { const url = new URL(address); return `${url.pathname}?${url.searchParams.get("fields")}`; }).sort()).toEqual([
      `/v26.0/${PAGE}?id,name`, `/v26.0/${IG}/content_publishing_limit?config,quota_usage`, `/v26.0/${IG}?id,username`,
    ].sort());
  });

  it("tells each Admin once when an account stops working, and again if it stops after working again", async () => {
    const f = await mediaFixture(modules);
    const admins = [f.ids.admin, f.ids.coach].sort();
    const told = async () => (await notices(f)).map(row => row.userId).sort();
    await check(f);
    expect(await told()).toEqual([]);
    mood.facebook = "auth";
    await check(f);
    expect(await told()).toEqual(admins);
    await check(f);
    expect(await told()).toEqual(admins);
    mood.facebook = "ok";
    await check(f);
    expect(await told()).toEqual(admins);
    mood.facebook = "permission";
    await check(f);
    expect(await told()).toEqual([...admins, ...admins].sort());
  });

  it("shows the notice to Admins in the bell, about no post, until they are no longer an Admin", async () => {
    const f = await mediaFixture(modules);
    mood.instagram = "auth";
    await check(f);
    type Notice = { id: string; kind: string; title: string; postId: string | null; read: boolean; mine: boolean; actorName: string | null };
    const bell = async (who: Who) => (await f.query<{ page: Notice[] }>(who, "media/notifications:mine", { paginationOpts: { numItems: 10, cursor: null } })).page;
    const count = async (who: Who) => (await f.query<{ count: number }>(who, "media/notifications:unreadCount")).count;
    expect(await bell("admin")).toEqual([expect.objectContaining({ kind: "account", title: "Instagram", postId: null, mine: false, actorName: null, read: false })]);
    expect(await count("coach")).toBe(1);
    for (const who of ["reviewer", "editor"] as const) expect(await bell(who)).toEqual([]);
    // No choice turns it off.
    for (const preference of ["review", "decisions", "failed"]) await f.mutation("admin", "media/notifications:setPreference", { preference, on: false });
    mood.instagram = "ok";
    await check(f);
    mood.instagram = "auth";
    await check(f);
    expect(await count("admin")).toBe(2);
    await f.mutation("admin", "media/notifications:markRead", { ids: null });
    expect(await count("admin")).toBe(0);
    const grant = (await f.rows("mediaAccess")).find(row => row.userId === f.ids.admin)!;
    await f.patch(grant._id, { role: "reviewer" });
    expect(await bell("admin")).toEqual([]);
  });

  it.each(["network", "server"] as const)("keeps the last status through a %s failure", async failing => {
    const f = await mediaFixture(modules);
    await check(f);
    mood.facebook = failing;
    await check(f);
    const [facebook, instagram] = (await status(f)).accounts;
    expect(facebook).toEqual({ platform: "facebook", state: "check_failed", name: "Made-up Page", handle: null, checkedAt: Date.now(), reason: failing });
    expect(instagram.state).toBe("working");
    expect((await f.rows("socialAccounts")).find(row => row.platform === "facebook")?.status).toBe("ok");
    expect(await notices(f)).toEqual([]);
    expect(await mayPublish(f, "facebook")).toBe(true);
  });

  it("keeps an account invalid through an outage, without telling again", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "auth";
    await check(f);
    mood.facebook = "network";
    await check(f);
    mood.facebook = "auth";
    await check(f);
    expect((await status(f)).accounts[0]).toMatchObject({ state: "attention", reason: "auth" });
    expect(await notices(f)).toHaveLength(2);
  });

  it("says a first check that did not go through, without calling the account invalid", async () => {
    const f = await mediaFixture(modules);
    mood = { facebook: "network", instagram: "network" };
    await check(f);
    expect(await states(f)).toEqual(["check_failed", "check_failed"]);
    expect((await f.rows("socialAccounts")).map(row => row.status)).toEqual(["unconfigured", "unconfigured"]);
    expect(await mayPublish(f, "facebook")).toBe(false);
  });

  it("may not publish before a first check has passed", async () => {
    const f = await mediaFixture(modules);
    for (const platform of ["facebook", "instagram"] as const) expect(await mayPublish(f, platform)).toBe(false);
    await check(f);
    for (const platform of ["facebook", "instagram"] as const) expect(await mayPublish(f, platform)).toBe(true);
  });

  it.each([["no subcode", undefined], ["subcode 33", 33]])("calls an account refused with code 100 and %s invalid, and tells each Admin once", async (_what, subcode) => {
    const f = await mediaFixture(modules);
    await check(f);
    vi.stubGlobal("fetch", async () => answer({ error: { code: 100, error_subcode: subcode } }, 400));
    await check(f);
    await check(f);
    expect((await status(f)).accounts.map(account => [account.state, account.reason])).toEqual([["attention", "permission"], ["attention", "permission"]]);
    expect((await notices(f)).map(row => `${row.userId} ${row.platform}`).sort()).toEqual([f.ids.admin, f.ids.coach].flatMap(id => [`${id} facebook`, `${id} instagram`]).sort());
    for (const platform of ["facebook", "instagram"] as const) expect(await mayPublish(f, platform)).toBe(false);
  });

  it.each([["an HTTP 500", undefined, 500], ["subcode 2207001", 2207001, 400]])("reads code 100 with %s as an outage: the status stays and nobody is told", async (_what, subcode, httpStatus) => {
    const f = await mediaFixture(modules);
    await check(f);
    vi.stubGlobal("fetch", async () => answer({ error: { code: 100, error_subcode: subcode } }, httpStatus));
    await check(f);
    expect((await f.rows("socialAccounts")).map(row => [row.status, row.lastErrorCode])).toEqual([["ok", "server"], ["ok", "server"]]);
    expect(await notices(f)).toEqual([]);
    for (const platform of ["facebook", "instagram"] as const) expect(await mayPublish(f, platform)).toBe(true);
  });

  it("counts code 100 on the publishing limit alone as refused too", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    vi.stubGlobal("fetch", async (address: string) => (address.includes("content_publishing_limit") ? answer({ error: { code: 100 } }, 400) : stub(address)));
    await check(f);
    expect(await states(f)).toEqual(["working", "attention"]);
  });

  it("calls Instagram invalid when only its publishing limit is refused", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    limitMood = "permission";
    await check(f);
    expect(await states(f)).toEqual(["working", "attention"]);
    expect(await mayPublish(f, "instagram")).toBe(false);
  });

  it("keeps Instagram’s status when only its publishing limit can’t be reached", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    limitMood = "network";
    await check(f);
    expect((await status(f)).accounts[1]).toMatchObject({ state: "check_failed", reason: "network", name: "made.up_team" });
    expect(await mayPublish(f, "instagram")).toBe(true);
  });

  it("keeps why an account was refused through a later outage, and clears it when it works again", async () => {
    const f = await mediaFixture(modules);
    const facebook = async () => (await f.rows("socialAccounts")).find(row => row.platform === "facebook")!;
    mood.facebook = "auth";
    await check(f);
    for (const passing of ["network", "server"] as const) {
      mood.facebook = passing;
      await check(f);
      expect(await facebook()).toMatchObject({ status: "invalid", lastErrorCode: "auth", lastCheckedAt: Date.now() });
    }
    mood.facebook = "ok";
    await check(f);
    expect((await facebook()).lastErrorCode).toBeUndefined();
    mood.facebook = "auth";
    await check(f);
    expect((await notices(f)).filter(row => row.userId === f.ids.admin)).toHaveLength(2);
    expect(await notices(f)).toHaveLength(4);
  });

  it.each([
    ["hidden characters and doubled spaces", "  Made\u200b-up \u202e Page\ud800 ", "Made-up Page"],
    ["a line break", "Made-up\nPage", "Made-upPage"],
  ])("cleans a Page name with %s", async (_what, given, shown) => {
    const f = await mediaFixture(modules);
    vi.stubGlobal("fetch", async (address: string) => (address.includes(PAGE) ? answer({ id: PAGE, name: given }) : stub(address)));
    await check(f);
    expect((await status(f)).accounts[0]).toMatchObject({ state: "working", name: shown });
  });

  it.each([["only hidden characters", "\u200b\u200b "], ["nothing", ""], ["far too much", "x".repeat(201)]])("calls a Page name of %s a failed check", async (_what, given) => {
    const f = await mediaFixture(modules);
    vi.stubGlobal("fetch", async (address: string) => (address.includes(PAGE) ? answer({ id: PAGE, name: given }) : stub(address)));
    await check(f);
    expect((await status(f)).accounts[0]).toMatchObject({ state: "check_failed", name: null, reason: "unknown" });
  });

  it("checks each platform on its own, and pauses only the refused one", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "permission";
    await check(f);
    expect(await states(f)).toEqual(["attention", "working"]);
    expect(await mayPublish(f, "facebook")).toBe(false);
    expect(await mayPublish(f, "instagram")).toBe(true);
  });

  it("calls an answer about another account a failed check", async () => {
    const f = await mediaFixture(modules);
    vi.stubGlobal("fetch", async () => answer({ id: "999", name: "Someone else", username: "someone.else", data: [] }));
    await check(f);
    expect((await status(f)).accounts).toEqual([expect.objectContaining({ state: "check_failed", name: null, reason: "unknown" }), expect.objectContaining({ state: "check_failed", name: null, reason: "unknown" })]);
  });

  it("does not let an older check that finishes last overwrite a newer one", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    const older = Date.now() - 1_000;
    await f.t.mutation(internal.media.metaAccounts.save, { platform: "facebook", externalId: PAGE, checkedAt: older, result: { ok: false, code: "auth" } });
    expect(await states(f)).toEqual(["working", "working"]);
    expect(await notices(f)).toEqual([]);
  });

  it("counts a result about another ID as not checked", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "auth";
    await check(f);
    vi.stubEnv("MEDIA_FB_PAGE_ID", "333333333333333");
    expect((await status(f)).accounts[0]).toEqual({ platform: "facebook", state: "not_checked", name: null, handle: null, checkedAt: null, reason: null });
    expect(await mayPublish(f, "facebook")).toBe(false);
  });

  it("takes down what was stored while Meta is not set up, without a call, and writes only once", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "network";
    await check(f);
    vi.stubEnv("META_APP_SECRET", "");
    calls = [];
    await check(f);
    expect(await states(f)).toEqual(["not_set_up", "not_set_up"]);
    const taken = await f.rows("socialAccounts");
    expect(taken.map(row => [row.status, row.lastErrorCode])).toEqual([["unconfigured", undefined], ["unconfigured", undefined]]);
    await check(f);
    await f.action("admin", "media/metaAccounts:recheck");
    expect(await f.rows("socialAccounts")).toEqual(taken);
    expect(calls).toEqual([]);
    expect((await status(f)).publishingOn).toBe(false);
    expect(await mayPublish(f, "instagram")).toBe(false);
  });

  it("says not checked yet when the same accounts are set again, not the old result", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    vi.stubEnv("META_APP_SECRET", "");
    await check(f);
    vi.stubEnv("META_APP_SECRET", SECRET);
    expect(await states(f)).toEqual(["not_checked", "not_checked"]);
    expect(await mayPublish(f, "facebook")).toBe(false);
  });

  it.each([["unset", ""], ["another deployment’s", "https://another-deployment.convex.cloud"]])("checks, but does not publish, when the publishing address is %s", async (_what, address) => {
    const f = await mediaFixture(modules);
    vi.stubEnv("MEDIA_PUBLISH_CLOUD_URL", address);
    await check(f);
    expect(await states(f)).toEqual(["working", "working"]);
    expect((await status(f)).publishingOn).toBe(false);
    expect(await mayPublish(f, "facebook")).toBe(false);
  });
});

describe("the team’s accounts on the development deployment", () => {
  /** Stands in for the team's hashes, so that no real ID is written here. */
  async function teamPage() {
    const hash = await sha256Hex(PAGE);
    vi.spyOn(TEAM_ACCOUNT_HASHES, "has").mockImplementation(value => value === hash);
  }
  const at = (address: string) => { for (const name of ["CONVEX_CLOUD_URL", "MEDIA_PUBLISH_CLOUD_URL"]) vi.stubEnv(name, address); };

  it.each([
    ["developer sign-in off", {}],
    ["all three developer sign-in settings on", { DEVELOPER_SIGN_IN_ENABLED: "true", DEVELOPER_SIGN_IN_KEY: "made-up-developer-key-0000000000000000" }],
  ] as const)("are refused by its address, with %s", async (_what, settings) => {
    await teamPage();
    const f = await mediaFixture(modules);
    at(DEVELOPER_SIGN_IN_CLOUD_URL);
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    await check(f);
    await f.action("admin", "media/metaAccounts:recheck");
    expect(await states(f)).toEqual(["not_set_up", "not_set_up"]);
    expect(calls).toEqual([]);
    for (const platform of ["facebook", "instagram"] as const) expect(await mayPublish(f, platform)).toBe(false);
  });

  it("are accepted at another address with developer sign-in off", async () => {
    await teamPage();
    const f = await mediaFixture(modules);
    await check(f);
    expect(await states(f)).toEqual(["working", "working"]);
    expect(await mayPublish(f, "facebook")).toBe(true);
  });
});

describe("who gets what", () => {
  it("gives an Editor the state only, a Reviewer the name and time, an Admin the reason and publishing too", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "network";
    await check(f);
    const at = Date.now();
    expect(await status(f, "editor")).toEqual({ publishingOn: null, accounts: [
      { platform: "facebook", state: "check_failed", name: null, handle: null, checkedAt: null, reason: null },
      { platform: "instagram", state: "working", name: null, handle: null, checkedAt: null, reason: null },
    ] });
    const reviewed = [
      { platform: "facebook", state: "check_failed", name: null, handle: null, checkedAt: at, reason: null },
      { platform: "instagram", state: "working", name: "made.up_team", handle: "made.up_team", checkedAt: at, reason: null },
    ];
    expect(await status(f, "reviewer")).toEqual({ publishingOn: null, accounts: reviewed });
    expect(await status(f, "admin")).toEqual({ publishingOn: true, accounts: [{ ...reviewed[0], reason: "network" }, reviewed[1]] });
  });

  it("gives a Reviewer the status without the reason or the publishing line, and nothing with an ID", async () => {
    const f = await mediaFixture(modules);
    mood.facebook = "auth";
    await check(f);
    const seen = await status(f, "reviewer");
    expect(seen.publishingOn).toBeNull();
    expect(seen.accounts.map(account => account.reason)).toEqual([null, null]);
    expect(seen.accounts.map(account => account.state)).toEqual(["attention", "working"]);
    for (const hidden of [PAGE, IG, ...SECRETS]) expect(JSON.stringify([seen, await status(f)])).not.toContain(hidden);
  });

  it("lets only an Admin check, 10 times an hour each", async () => {
    const f = await mediaFixture(modules);
    for (const who of ["editor", "reviewer"] as const) expect(await refusalOf(f.action(who, "media/metaAccounts:recheck"))).toContain("You do not have access");
    expect(calls).toEqual([]);
    for (let turn = 0; turn < 10; turn += 1) await expect(f.action("admin", "media/metaAccounts:recheck")).resolves.toBeNull();
    const made = calls.length;
    expect(await refusalOf(f.action("admin", "media/metaAccounts:recheck"))).toBe("You’ve used all 10 checks for now. Try again in an hour.");
    expect(calls).toHaveLength(made);
    await expect(f.action("coach", "media/metaAccounts:recheck")).resolves.toBeNull();
  });
});

describe("nothing secret gets out", () => {
  const loud = (address: string) => `request to ${address} with ${TOKEN} ${PAGE_TOKEN} ${SECRET} failed`;
  const names = (value: string) => async (address: string) => answer({ id: address.includes(PAGE) ? PAGE : IG, name: value, username: value, data: [] });
  const config = { pageId: PAGE, igUserId: IG, token: TOKEN, appSecret: SECRET };
  const thrown = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as Error & { data?: unknown });
  it.each([
    ["fetch throws an error holding them", async (address: string): Promise<Response> => { throw new Error(loud(address), { cause: new Error(loud(address)) }); }],
    ["Meta answers with them in an error", async (address: string) => answer({ error: { code: 190, message: loud(address), error_user_msg: loud(address), fbtrace_id: TOKEN } }, 400)],
    ["Meta answers with the token as a name", names(TOKEN)],
    ["Meta answers with the secret as a name", names(SECRET)],
  ])("when %s", async (_what, hostile) => {
    const written: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { written.push(...args.map(arg => inspect(arg, { depth: null, showHidden: true }))); });
    const f = await mediaFixture(modules);
    const requested: string[] = [];
    vi.stubGlobal("fetch", (address: string) => { requested.push(address); return hostile(address); });
    const returned = [await f.action("admin", "media/metaAccounts:recheck"), await f.t.action(internal.media.metaAccounts.dailyCheck, {})];
    for (let turn = 0; turn < 9; turn += 1) await f.action("admin", "media/metaAccounts:recheck");
    const refusal = await thrown(f.action("admin", "media/metaAccounts:recheck"));
    // A Page token that was really fetched, then used for a call that fails and held in an error of the caller's own.
    const fetchFn: MetaFetch = async address => (address.includes("access_token") ? answer({ id: PAGE, access_token: PAGE_TOKEN }) : hostile(address));
    const handed: string[] = [];
    const pageFailures = [
      await thrown(withPageToken(config, async token => { handed.push(token); return metaRead(config, token, { kind: "page", id: PAGE }, { fetchFn: async address => { requested.push(address); throw new Error(loud(address)); } }); }, { fetchFn })),
      await thrown(withPageToken(config, async token => { throw new Error(loud(token)); }, { fetchFn })),
      await thrown(metaRead(config, TOKEN, { kind: "page", id: PAGE }, { fetchFn: async address => { throw new Error(loud(address), { cause: new Error(TOKEN) }); } })),
    ];
    expect(handed).toEqual([PAGE_TOKEN]);
    for (const failure of pageFailures) {
      expect(failure).toBeInstanceOf(MetaFailure);
      expect(failure?.cause).toBeUndefined();
    }
    const seen = JSON.stringify([
      returned, await status(f), refusal?.message, refusal?.data, pageFailures.map(failure => [failure?.message, failure?.stack, inspect(failure, { depth: null, showHidden: true })]),
      await f.rows("socialAccounts"), await f.rows("mediaNotifications"), await f.rows("audit"), written,
    ]);
    for (const secret of SECRETS) expect(seen).not.toContain(secret);
    expect(requested.length).toBeGreaterThan(0);
    for (const address of requested) for (const secret of [TOKEN, PAGE_TOKEN, SECRET]) expect(address).not.toContain(secret);
  });
});
