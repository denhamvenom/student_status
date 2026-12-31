/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../_generated/api";
import { mediaFixture, refusalOf, type MediaFixture, type Who } from "../../testMediaFixture";
import { platformMayPublish } from "./metaAccounts";
import { withPageToken } from "./meta";

// The health of the Meta accounts, what Settings and the bell get, and that nothing secret gets out (IMPLEMENTATION.md 5.2). Meta is a stub and
// every value is made up. The clock is fixed: Friday, January 1, 2027, noon Central.
const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z");
const PAGE = "111111111111111";
const IG = "22222222222222222";
const TOKEN = "FAKE-token-not-a-real-meta-token";
const PAGE_TOKEN = "FAKE-page-token-not-a-real-one";
const SECRET = "fake-app-secret-0000000000";
const HERE = "https://made-up-deployment.convex.cloud";
const SECRETS = [TOKEN, PAGE_TOKEN, SECRET, "graph.facebook.com", "appsecret_proof"];

type Platform = "facebook" | "instagram";
/** How the stub answers for one platform. */
type Mood = "ok" | "auth" | "permission" | "network" | "server";
let mood: Record<Platform, Mood>;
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
  const now = mood[platform];
  if (now === "network") throw new TypeError("fetch failed");
  if (now !== "ok") return ERRORS[now]();
  if (url.pathname.endsWith("/content_publishing_limit")) return answer({ data: [{ quota_usage: 0 }] });
  return platform === "facebook" ? answer({ id: PAGE, name: "Made-up Page" }) : answer({ id: IG, username: "made.up_team" });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mood = { facebook: "ok", instagram: "ok" };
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
    expect(await mayPublish(f, "facebook")).toBe(true);
  });

  it("makes no call while Meta is not set up, and Check now forgets the old results", async () => {
    const f = await mediaFixture(modules);
    await check(f);
    vi.stubEnv("META_APP_SECRET", "");
    calls = [];
    await check(f);
    expect(await states(f)).toEqual(["not_set_up", "not_set_up"]);
    expect((await f.rows("socialAccounts")).map(row => row.status)).toEqual(["ok", "ok"]);
    await f.action("admin", "media/metaAccounts:recheck");
    expect((await f.rows("socialAccounts")).map(row => row.status)).toEqual(["unconfigured", "unconfigured"]);
    expect(calls).toEqual([]);
    expect((await status(f)).publishingOn).toBe(false);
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

describe("who gets what", () => {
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
    expect(await refusalOf(f.action("admin", "media/metaAccounts:recheck"))).toBe("You’ve checked 10 times in the last hour. Try again later.");
    expect(calls).toHaveLength(made);
    await expect(f.action("coach", "media/metaAccounts:recheck")).resolves.toBeNull();
  });
});

describe("nothing secret gets out", () => {
  const loud = (address: string) => `request to ${address} with ${TOKEN} ${PAGE_TOKEN} ${SECRET} failed`;
  it.each([
    ["fetch throws an error holding them", async (address: string): Promise<Response> => { throw new Error(loud(address), { cause: new Error(loud(address)) }); }],
    ["Meta answers with them in an error", async (address: string) => answer({ error: { code: 190, message: loud(address), error_user_msg: loud(address), fbtrace_id: TOKEN } }, 400)],
    ["Meta answers with them as names", async (address: string) => answer({ id: address.includes(PAGE) ? PAGE : IG, name: loud(address), username: TOKEN, data: [] })],
  ])("when %s", async (_what, hostile) => {
    const written: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { written.push(args.map(String)); });
    const f = await mediaFixture(modules);
    const requested: string[] = [];
    vi.stubGlobal("fetch", (address: string) => { requested.push(address); return hostile(address); });
    const returned = [await f.action("admin", "media/metaAccounts:recheck"), await f.t.action(internal.media.metaAccounts.dailyCheck, {})];
    for (let turn = 0; turn < 9; turn += 1) await f.action("admin", "media/metaAccounts:recheck");
    const refusal = await f.action("admin", "media/metaAccounts:recheck").then(() => null, (error: unknown) => error as Error & { data?: unknown });
    const pageFailure = await withPageToken({ pageId: PAGE, igUserId: IG, token: TOKEN, appSecret: SECRET }, async () => null).then(() => null, (error: unknown) => error as Error);
    const seen = JSON.stringify([
      returned, await status(f), refusal?.message, refusal?.data, pageFailure?.message, pageFailure?.stack, pageFailure?.cause, pageFailure,
      await f.rows("socialAccounts"), await f.rows("mediaNotifications"), await f.rows("audit"), written,
    ]);
    for (const secret of SECRETS) expect(seen).not.toContain(secret);
    expect(requested.length).toBeGreaterThan(0);
    for (const address of requested) for (const secret of [TOKEN, PAGE_TOKEN, SECRET]) expect(address).not.toContain(secret);
  });
});
