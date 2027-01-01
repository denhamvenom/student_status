// The Meta settings of one deployment (Venom Media, IMPLEMENTATION.md 4, 5.1). Pure: callers pass the env values and whether the team's accounts
// are refused here, tests pass made-up ones. Nothing is trimmed or repaired: a value that is missing or not well formed means Meta is not set up here.
import { sha256Hex } from "./r2";

export type MetaEnvSource = {
  MEDIA_FB_PAGE_ID?: string;
  MEDIA_IG_USER_ID?: string;
  META_SYSTEM_USER_TOKEN?: string;
  META_APP_SECRET?: string;
  MEDIA_PUBLISH_CLOUD_URL?: string;
  CONVEX_CLOUD_URL?: string;
};

export type MetaConfig = { pageId: string; igUserId: string; token: string; appSecret: string };

const ID_PATTERN = /^[1-9]\d{0,31}$/;
/** Printable ASCII with no spaces, so that nothing can break out of the Authorization header. */
const TOKEN_PATTERN = /^[\x21-\x7E]{20,1000}$/;
const SECRET_PATTERN = /^[\x21-\x7E]{16,200}$/;

/** SHA-256 of the team's real Facebook Page ID and Instagram account ID, so that neither ID is written in the code. */
export const TEAM_ACCOUNT_HASHES: ReadonlySet<string> = new Set([
  "b9746284de67459c0a623e27a9a86bf42104fd58b6cc66563032edb68a7f8e9c",
  "ab8b6c72becc13c8e51718797f37555ebb1efc7906d2bd3a0f2e91224742cf54",
]);

export async function isAnyTeamAccount(ids: readonly string[], teamHashes: ReadonlySet<string>): Promise<boolean> {
  for (const id of ids) if (teamHashes.has(await sha256Hex(id))) return true;
  return false;
}

/**
 * The four values, or null for "not set up". `refuseTeamAccounts` is true on the development deployment, whether developer sign-in is on or not:
 * there the team's own accounts are refused, because its made-up Coaches must never reach them.
 */
export async function loadMetaConfig(source: MetaEnvSource, options: { refuseTeamAccounts: boolean; teamHashes?: ReadonlySet<string> }): Promise<MetaConfig | null> {
  const { MEDIA_FB_PAGE_ID: pageId, MEDIA_IG_USER_ID: igUserId, META_SYSTEM_USER_TOKEN: token, META_APP_SECRET: appSecret } = source;
  if (!pageId || !igUserId || !token || !appSecret) return null;
  if (!ID_PATTERN.test(pageId) || !ID_PATTERN.test(igUserId) || !TOKEN_PATTERN.test(token) || !SECRET_PATTERN.test(appSecret)) return null;
  if (options.refuseTeamAccounts && await isAnyTeamAccount([pageId, igUserId], options.teamHashes ?? TEAM_ACCOUNT_HASHES)) return null;
  return { pageId, igUserId, token, appSecret };
}

/**
 * Publishing runs only on the one deployment named in MEDIA_PUBLISH_CLOUD_URL, so copied settings cannot publish from another one
 * (IMPLEMENTATION.md 12, H4). A health check does not need this.
 */
export function publishingAllowed(source: MetaEnvSource, config: MetaConfig | null): boolean {
  return config !== null && !!source.MEDIA_PUBLISH_CLOUD_URL && source.MEDIA_PUBLISH_CLOUD_URL === source.CONVEX_CLOUD_URL;
}
