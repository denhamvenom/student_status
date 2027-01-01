# Release 2026-12-31: Venom Media M8 Meta settings and account health

**Status: not merged, not deployed.** Branch `feat/media-m8-meta`. It builds on M7 ([PR #195](https://github.com/denhamvenom/student_status/pull/195)), which must merge first. Pull request [#196](https://github.com/denhamvenom/student_status/pull/196).

| Item | Value |
| --- | --- |
| Convex deploy | Yes: one new table, changes to the bell's table, two new public functions, one new daily job and five new env names. No migration |
| Frontend | Venom Media only: a "Team accounts" section in Settings and one new bell notice. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Settings, Team accounts:** one line each for Facebook and Instagram: Connected, Needs attention, Not set up, Not checked yet, or Last check didn’t go through.
  - An Editor sees the state only. A Reviewer also sees the name and when it was checked.
  - An Admin also sees what to do about a problem, whether publishing is turned off here, and a "Check now" button (10 times an hour).
  - When an account needs attention, everyone who is not an Admin reads "Tell a Coach."
- **Bell:** Admins get "The team’s Facebook account stopped working" (or Instagram) once when an account turns bad, and again only after it has worked and stopped again. It has no off switch.

Until the settings below exist, Settings shows "Not set up". **Nothing is published** by this release.

## How it works
- Once a day, and on "Check now", the server reads the Page's name, the Instagram account's username and its publishing limit. The token goes only in a header, with `appsecret_proof`. No redirect is followed.
- Only a mapped word is kept about a failure. What Meta says is never stored, logged or returned.
- A refused key or account makes the account invalid. An outage or a rate limit keeps the last status. Meta’s code 100 counts as a refused account only where nothing says it is an outage: an HTTP 500 with code 100, or code 100 with subcode 2207001, keeps the last status and tells nobody (a Low finding of the security review, fixed).
- Publishing (M9) will be allowed only on the deployment named for it, and only for an account that has passed a check. The team's pause switch is M9's to check.
- The development deployment refuses the team's real Page and Instagram account by its address.

## Data and functions
- New table `socialAccounts` (index `by_platform`): a status cache with no secrets.
- `mediaNotifications`: `postId` and `revision` are now optional, there is a new optional `platform`, and a new kind `account`. `notifications.mine` can now return a null `postId`.
- New public functions: `media/metaAccounts.status` (query, Editor and up) and `media/metaAccounts.recheck` (action, Admins).
- New internal functions: `media/metaAccounts.dailyCheck`, `save`, `markUnconfigured` and `claimRecheck`.
- New daily job "check Meta accounts", 08:30 UTC (2 or 3 AM Chicago). While Meta is not set up it only takes down results stored before.
- New env names (names only): `MEDIA_FB_PAGE_ID`, `MEDIA_IG_USER_ID`, `META_SYSTEM_USER_TOKEN`, `META_APP_SECRET`, `MEDIA_PUBLISH_CLOUD_URL`. The owner sets the values.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No new dependency and no DNS change.
- Nothing is sent to Instagram or Facebook: every call only reads.

## Still needs the owner's test key
Meta has never been called. These are unproven:
- The fields the two account reads and `content_publishing_limit` return.
- Whether Instagram accepts the system-user token for its reads.
- That `appsecret_proof` is accepted.
- Which code a wrong app secret gives, and which an account that was never assigned gives.
- Reading the Page token from Convex.
- That redirects are not followed on hosted Convex.

## Rollback
- After an account notice exists, the M7 version can't be deployed again without first removing those notices: its schema does not allow them.
- A copy of the M7 app left open does not know the new notice, so its bell may show "could not load" until the page is reloaded.

## Validation
Run before the last merge of M7:

- `bunx vitest run convex/media convex/lib/media convex/lib/metaConfig convex/mediaMatrix.test.ts convex/mediaAccessPolicy.test.ts src/lib/media-access`: 2,173 passed in 26 files.
- `bunx eslint convex` and `bun run typecheck`: passed.
- The two tests for the code 100 outage cases failed without the fix.

GitHub check: see pull request #196.

## Deploy receipt
______ (blank)
