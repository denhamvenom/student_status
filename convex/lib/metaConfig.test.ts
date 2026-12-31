import { describe, expect, it } from "vitest";
import { sha256Hex } from "./r2";
import { isAnyTeamAccount, loadMetaConfig, publishingAllowed, TEAM_ACCOUNT_HASHES, type MetaEnvSource } from "./metaConfig";

// Every value is made up.
const PAGE = "111111111111111";
const IG = "22222222222222222";
const SET: MetaEnvSource = { MEDIA_FB_PAGE_ID: PAGE, MEDIA_IG_USER_ID: IG, META_SYSTEM_USER_TOKEN: "FAKE-token-not-a-real-meta-token", META_APP_SECRET: "fake-app-secret-0000000000" };
const off = { refuseTeamAccounts: false };

describe("Meta settings", () => {
  it("is set up with all four values", async () => {
    await expect(loadMetaConfig(SET, off)).resolves.toEqual({ pageId: PAGE, igUserId: IG, token: SET.META_SYSTEM_USER_TOKEN, appSecret: SET.META_APP_SECRET });
  });

  it.each([
    ["no Page ID", { MEDIA_FB_PAGE_ID: undefined }],
    ["an empty Instagram ID", { MEDIA_IG_USER_ID: "" }],
    ["no token", { META_SYSTEM_USER_TOKEN: undefined }],
    ["no app secret", { META_APP_SECRET: undefined }],
    ["an ID that is not only digits", { MEDIA_FB_PAGE_ID: "12a45" }],
    ["an ID that starts with 0", { MEDIA_FB_PAGE_ID: "011111111111111" }],
    ["an ID that is only 0", { MEDIA_IG_USER_ID: "0" }],
    ["an ID with a space around it", { MEDIA_IG_USER_ID: ` ${IG}` }],
    ["a token with a line break", { META_SYSTEM_USER_TOKEN: "FAKE-token-not-a-real-meta-token\n" }],
    ["a token that is far too short", { META_SYSTEM_USER_TOKEN: "short" }],
    ["a secret with a space", { META_APP_SECRET: "fake app secret 0000000000" }],
  ])("is not set up with %s", async (_what, change) => {
    await expect(loadMetaConfig({ ...SET, ...change }, off)).resolves.toBeNull();
  });

  it.each([["the Page", PAGE], ["Instagram", IG]])("refuses the team’s %s account where team accounts are refused, and only there", async (_what, teamId) => {
    const teamHashes = new Set([await sha256Hex(teamId)]);
    await expect(loadMetaConfig(SET, { refuseTeamAccounts: true, teamHashes })).resolves.toBeNull();
    await expect(loadMetaConfig(SET, { refuseTeamAccounts: false, teamHashes })).resolves.not.toBeNull();
  });

  it("lets other accounts through where team accounts are refused", async () => {
    await expect(loadMetaConfig(SET, { refuseTeamAccounts: true })).resolves.not.toBeNull();
    await expect(isAnyTeamAccount([PAGE, IG], TEAM_ACCOUNT_HASHES)).resolves.toBe(false);
    expect([...TEAM_ACCOUNT_HASHES]).toHaveLength(2);
    for (const hash of TEAM_ACCOUNT_HASHES) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("publishing", () => {
  const config = { pageId: PAGE, igUserId: IG, token: "t", appSecret: "s" };
  const HERE = "https://made-up-deployment.convex.cloud";
  it.each([
    ["unset", undefined, HERE, false],
    ["empty", "", "", false],
    ["different", "https://another-deployment.convex.cloud", HERE, false],
    ["different by a slash", `${HERE}/`, HERE, false],
    ["equal", HERE, HERE, true],
  ])("with the publishing address %s is %s", (_what, publish, cloud, allowed) => {
    expect(publishingAllowed({ MEDIA_PUBLISH_CLOUD_URL: publish, CONVEX_CLOUD_URL: cloud }, config)).toBe(allowed);
  });

  it("is off while Meta is not set up", () => {
    expect(publishingAllowed({ MEDIA_PUBLISH_CLOUD_URL: HERE, CONVEX_CLOUD_URL: HERE }, null)).toBe(false);
  });
});
