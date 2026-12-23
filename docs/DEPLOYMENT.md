# Deployment and recovery

Read [HANDOFF.md](../HANDOFF.md) for current status and unresolved operational risks. Production actions require explicit authorization for the intended scope; historical receipts do not authorize a new deployment.

## Applications and targets

Both frontends use Cloudflare Workers Static Assets with SPA fallback (Stale as of 2026-12-17: there are three frontends; Venom Media is the third, see the table). Convex owns authentication, authorization, stored files, domain records and scheduled work.

| Component | Configuration or target |
| --- | --- |
| Student Status | Root `wrangler.jsonc`; Worker `denham-venom-student-status`; root `dist/` |
| Timeclock | `apps/timeclock/wrangler.jsonc`; Worker `denham-venom-timeclock`; its own `dist/` |
| Venom Media | `apps/media/wrangler.jsonc`; Worker `denham-venom-media` (compatibility date 2026-10-12, SPA fallback); its own `dist/`; `bun run cloudflare:media`; target origin `https://media.team8044.org`. The 2026-12-15 receipts say it is built but not deployed (VERIFY current state) |
| Development backend | Project `denham-venom-student-status`, deployment `third-bandicoot-18` (VERIFY current account/configuration before sync) |
| Production backend | `amicable-eel-413`, recorded in release receipts (VERIFY before every operation) |
| Production frontends | `students.team8044.org` and `timeclock.team8044.org` (VERIFY) |

Both checked-in Worker configurations disable workers.dev and version preview URLs (Stale as of 2026-12-17: all three configs do). Security headers and local assets live in each app's public directory; Venom Media's headers are generated per build from `apps/media/headers.ts`, with the CSP pinned to one Convex deployment, so a build made against the wrong `VITE_CONVEX_URL` ships the wrong CSP. Why the flags are explicit: Wrangler re-enabled workers.dev and preview URLs when they were omitted, so they had to be disabled in Cloudflare after the first deploy (fixed 2026-10-18). No wrangler config has `routes`; domains are attached in the Cloudflare dashboard. Cloudflare facts from the hosting log: account "Team 8044", free zone `team8044.org`, an unrelated pre-existing Worker `part107-practice`, build token "Denham Venom production builds" limited to Workers Scripts: Edit, and a temporary Workers Builds Configuration: Edit used once and removed (IDs are in [HOSTING_RELEASE_LOG.md](releases/HOSTING_RELEASE_LOG.md)).

## Publication behavior

Repository evidence records main-only Cloudflare Git builds for both frontends (VERIFY dashboard settings and exact build configuration before release; Stale as of 2026-12-17: whether Media is main-connected is not documented). A push or merge to main can publish both websites, including a documentation-only commit. Local edits, commits, builds and packaging checks do not themselves publish. Merge to main only as part of an approved release.

Workers Builds config from the hosting log: GitHub connection `denhamvenom/student_status`, root `/`, branch main only, one trigger per Worker, no preview builds, Bun 1.4.3, `VITE_CONVEX_URL=https://amicable-eel-413.convex.cloud`. Student Status: `bun install --frozen-lockfile && bun run build`, then `bunx wrangler deploy --config wrangler.jsonc`. Timeclock: the same with `bun run build:timeclock` and `bunx wrangler deploy --config apps/timeclock/wrangler.jsonc`. No OAuth or Convex secrets in the frontend.

GitHub Pages is the preserved demo reference on `demo-reference-2026-10-17`, not the application deployment (VERIFY current Pages setting before changing it). Do not repoint it to application main. See [repository workflow](REPOSITORY.md).

The production Google client/publication and controlled onboarding were completed according to the [hosting](releases/HOSTING_RELEASE_LOG.md) and [onboarding](releases/PRODUCTION_ONBOARDING_RELEASE.md) receipts (VERIFY current settings). Do not repeat bootstrap, grant accounts, enable signing or alter secrets merely because an older plan says those steps remain pending.

## Production environment prerequisites

Names only, set on the Convex deployment (a code deploy does not set them); all are declared in `convex/convex.config.ts`. Never print values; `bunx convex env list` prints every value, see [SECURITY.md](SECURITY.md).

- Auth and origins: `SITE_URL`, `TIMECLOCK_SITE_URL`, `MEDIA_SITE_URL`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `JWT_PRIVATE_KEY`, `JWKS`. `MEDIA_SITE_URL` unset means Venom Media is disabled and its origin is rejected as a sign-in redirect; set, it must equal exactly `<origin>/` and be https (or http on localhost), and a bad value turns off only Media sign-in (`convex/lib/authRedirect.ts`).
- Signing: `PERMISSION_REAL_SIGNING_ENABLED` plus `PERMISSION_REAL_SIGNING_CLOUD_URL`.
- Timeclock and Calendar: `TIMECLOCK_OPERATOR_PIN` (group clock-in fails without it; presence has never been checked, VERIFY), `TIMECLOCK_CALENDAR_ID`, `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL`, `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY`. `STUDENT_STATUS_CALENDAR_WRITE_ENABLED=true` on production only, and code also requires `CONVEX_CLOUD_URL` to be exactly `https://amicable-eel-413.convex.cloud`; development can never write and its flag stays unset. Event import makes no Google write; app-created series and splits write only while the flag is on.
- Email: `PARENT_INVITE_EMAIL_ENABLED` (on in production, off in development), `RESEND_API_KEY`, `PARENT_INVITE_EMAIL_FROM` (sender `notifications@team8044.org`), `PARENT_INVITE_EMAIL_REPLY_TO` (`coach@team8044.org`), `PARENT_INVITE_APP_ORIGIN` (must match `SITE_URL`). Ask a Coach and Contact admin mail goes to `coach@` and `admin@team8044.org`. Adult-invitation delivery reuses this configuration; scheduled delivery has 3 bounded attempts, provider idempotency per token generation and a 20-minute stalled-queue check. The 78dd107 adult-invitation release added only an additive `adultInvitations` email/date index, with no migrations or env changes.
- Push: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:<team address>`). Generate the pair with `npx web-push generate-vapid-keys`. The owner set them on production 2026-11-02 (values not recorded). Removing the keys stops push sends without a deploy; notifications stay in the Inbox.
- Spreadsheets: `GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY` (the `\n` sequences may stay), `GOOGLE_SHEETS_EXPORT_ENABLED` (`true` turns writes on, anything else off). See [TEAM_SPREADSHEETS.md](TEAM_SPREADSHEETS.md).
- Zeffy: `ZEFFY_API_KEY`, server-side only; add the production value securely (the development setting does not propagate). The integration defaults off for new deployments.
- Other: `ASSISTANT_KEYS_ENABLED`, `SIGN_IN_MAINTENANCE_COACH_EMAIL`, `SYNTHETIC_REHEARSAL_CLEANUP_ENABLED`, `SYNTHETIC_REHEARSAL_CLEANUP_CLOUD_URL`. Build-time only: `VITE_CONVEX_URL` (each app), `MEDIA_R2_HOST` and `MEDIA_KILL_SWITCH=1` (Venom Media). Kill switches that stop a feature without a deploy are listed under Recovery; their security meaning is in SECURITY.md.

## Prepare an authorized release

1. Inspect branch, diff, exact reviewed source and requested release scope. Confirm the Cloudflare account, both Workers (Stale as of 2026-12-17: three Workers), Convex target and previous deployed versions without exposing credentials.
2. Run checks appropriate to changes: root `bun run check`, and `bun run check:timeclock` for shared contracts or Timeclock changes, and `VITE_CONVEX_URL=https://placeholder.convex.cloud bun run check:media` for Venom Media (`check:media` and `build:media` throw unless `VITE_CONVEX_URL` is set; CI uses the same placeholder). Documentation-only work needs diff/reference review. Use `bun run cloudflare:check` / `bun run cloudflare:timeclock` / `bun run cloudflare:media` for relevant packaging dry-runs.
3. Set each frontend's public `VITE_CONVEX_URL` before building; built assets cannot be retargeted by changing dashboard variables afterward. Keep server secrets out of VITE variables.
4. If backend changes are included, synchronize only the explicitly approved deployment and review schema/index effects. Frontend publication does not deploy Convex. Preserve old/new contract compatibility during rollout.
5. Publish only with authorization, then verify exact backend/source revision, both required build outcomes, served assets, relevant redirects and minimal role-scoped smoke behavior. Use synthetic checks where possible; do not manufacture real financial/consent writes as evidence. Usual live checks: both sites return HTTP 200; the entry bundle names `amicable-eel-413.convex.cloud` and no development deployment; the lazy `LiveApp-*.js` chunk holds a new string from the release; no `__parent-home-preview` or developer sign-in strings; `/sw.js` has `Cache-Control: no-cache, max-age=0, must-revalidate`; `/manifest.webmanifest` is `application/manifest+json`; on Venom Status, `/build.json` answers JSON and its id equals the `app-build` tag in the served page. A plain script probe of students.team8044.org once got HTTP 403 while browsers worked (nothing was disabled); Chrome `ERR_BLOCKED_BY_CLIENT` on timeclock.team8044.org was a local blocker. Cloudflare injects an analytics script, so byte comparisons must strip it.
6. Record exact versions, performed checks, limitations and rollback scope in `docs/releases/`. Mark unobserved behavior `(VERIFY)`; a cron definition alone does not prove scheduled execution. Several receipts promised the merge commit, deploy time and checks "in the PR and HANDOFF.md"; record them in the receipt itself with a follow-up docs PR. (Stale as of 2026-12-17: no Worker version ID is recorded after 2026-11-07, and the last tag named in any receipt is `v0.1.0-onboarding.19` of 2026-10-25; whether tagging continues is the owner's call.)

## Production deploy recipe

1. The owner approves. Merge with `gh pr merge --merge --match-head-commit <full 40-char SHA>`: GitHub rejects a short SHA, and the team uses merge commits, not squash.
2. Update the clean `wt-release` worktree on `main` (`git pull --ff-only`). It has no `.env.local`; the ignored `.env.release-production` holds only `CONVEX_DEPLOYMENT=prod:amicable-eel-413`, so pass `--env-file .env.release-production`. A bare `convex deploy` where `.env.local` names development is ambiguous. The first production deploy used `--typecheck enable --codegen disable`.
3. Dry run first: `bunx convex deploy --env-file .env.release-production --dry-run` (receipts wrote `CONVEX_DEPLOYMENT=prod:amicable-eel-413 bunx convex deploy --dry-run`). It confirms the target, expects "No indexes are deleted by this push", validates the schema and lists indexes to add. Every dry run since 2026-10-28 also prints a blank "Change the server's version for Node.js actions" line; the deploy applies it. It was never resolved: confirm Node actions (push, email) still run (VERIFY, dashboard).
4. Deploy with `bunx convex deploy --env-file .env.release-production --yes`, then `bunx convex function-spec --deployment amicable-eel-413` to confirm the new functions. The latest release receipt has the current production count. Earlier counts: 760 (2026-12-19, after efficiency Phase 1), 703 (2026-12-16, after volunteer sign-ups), 577, 554, 565 (2026-11-11), 679 before Media M1, 683, 684. Development was 697 at M4 (`84c90a3`). `convex codegen` prints "Uploading functions" but deploys nothing.
5. Notify other sessions. Order since 2026-11-07: merge, update `wt-release`, deploy main (through 2026-11-04 Convex deployed before the merge). The frontend auto-builds on merge, so for about 1.5 minutes (94 s and 97 s on 2026-11-07) it can call functions not yet deployed: new screens must fail soft ("Could not load", "Try again"), and the backend must stay backward compatible.
6. Stacked PRs: deleting a base branch after its merge made GitHub close the stacked PR and refuse a retarget (#83, 2026-11-08). Recovery was an owner-approved push of the unchanged branch, reopen, retarget to main, merge without deleting. Retarget first, delete stale refs after.

What people see after a release: if the Venom Status app changed, an open older copy shows "A new version is ready" with Refresh when the person next comes back to it (checked at most once an hour; nothing reloads by itself). VenomTime has no such message. The message, and Refresh in every tab, apply to copies loaded from the release of this feature on; copies opened before it notice that release only when the browser re-reads `sw.js`, for example when the app is opened in another tab.

## Configuration and signing boundaries

Google origins/redirect callbacks and allowed Student Status/Timeclock destinations are explicit auth configuration. Browser sessions remain origin-local; a common backend does not grant cross-role access.

Real PDF signing is guarded by server `PERMISSION_REAL_SIGNING_ENABLED=true` plus an exact matching `PERMISSION_REAL_SIGNING_CLOUD_URL`; development synthetic signing remains separately scoped. Verify actual configuration and owner approval before any real signing operation. The approved PDF workflow replaces active Medication Choices; old signed evidence remains immutable. A client `synthetic` flag, version label or draft name cannot bypass the gate, and wording and medication products need Coach approval before any real signature. Parent signing also has a Coach/Travel Lead On/Off switch, default Off for existing production seasons (`seasons.permissionSigningPaused`, `permissionSigningChangedBy/At`); Off rejects parent signing and signature requests, existing receipts stay readable.

Google production: project `denham-venom-production` (development uses `student-status-511411`). One production Web client serves `https://students.team8044.org` and `https://timeclock.team8044.org` with the exact redirect `https://amicable-eel-413.convex.site/api/auth/callback/google`; only `openid`, `userinfo.email` and `userinfo.profile` are requested, and `convex/auth.ts` adds no scopes. `convex/calendar.ts` uses a service-account assertion with `calendar.readonly`. About 50 students, 15 mentors and up to 100 parents sign in with personal or school accounts, so it is production: keep separate Google projects for development and production (policy reviewed 2026-10-17); invitation-only does not make an External audience Internal. After publication verify one real sign-in, return and sign-out per app; Google login does not grant a role. The Media origin is not in the 2026-10-17 packet (VERIFY).

## Scheduled work

Calendar and Zeffy scheduling use UTC triggers plus America/Chicago slot guards. Calendar is intended for 6 AM/3 PM Central plus manual refresh; Zeffy for 7 AM/7 PM Central when enabled. Check deployed settings and execution evidence rather than inferring operation from source (VERIFY). Crons in `convex/crons.ts` (no receipt proves a new cron ran on production except Calendar and Zeffy):

| Job | Schedule (UTC unless noted) | Target |
| --- | --- | --- |
| `archive past events` | hourly (safety net; each event also has its own end-time timer) | `eventArchive.sweep` |
| `refresh team calendar` | `0 11,12,20,21 * * *` | 6 AM/3 PM Central across DST |
| `sync Zeffy donations` | `0 0,1,12,13 * * *` | `zeffyActions.scheduledRun`, gated to 7 AM/7 PM Chicago |
| `extend recurring meetings` | `15 10 * * *` | `eventSeries.tick` |
| `delete old notifications` / `delete old adult invitation upload records` | `30 9 * * *` / `45 9 * * *` | 30-day purge for the second |
| `notification digest`, `notification reminders`, `volunteer reminders`, `update team spreadsheets` | hourly `0 * * * *`, each acts only at its Chicago hour | digest flush 5 PM; volunteer notices (`volunteerNotices:hourly`) 4 PM; spreadsheets (`sheetExports:hourly`) 5 AM and 6 PM |
| `delete old timeclock command receipts` | `0 10 * * *` | `timeclock.purgeCommandReceipts`: receipts older than 7 days whose command can no longer apply twice (D-10) |
| `update media drive index` / `rebuild media drive index` | every 10 minutes / `15 9 * * *` | `media.driveIndex.poll` / `nightly`: the index of the team Drive folder for Venom Media; while the `MEDIA_DRIVE_*` settings are missing both do nothing, except that an index made before is hidden and its previews are deleted |
| `assistant key expiry reminders`, `expire assistant requests`, `check assistant key use`, `clean up connected app sign-ins` | `0 15 * * *`, `20 * * * *`, `40 * * * *`, `50 * * * *` | requests waiting over 24 hours expire |

A cron run delayed past its intended local hour is skipped; Refresh recovers. Calendar automatic attempts fell from 1,440 to 2 a day (four UTC candidates for DST); provider edits can wait until the next sync. Spreadsheet manual presses are limited to 5 per 10 minutes per person and 10 access checks per 10 minutes per Coach.

## Rollouts and commands

- Spreadsheets: Google Sheets and Drive APIs enabled; service account "Venom Status reports" with no project roles on a Workspace shared drive (My Drive is refused) as Content manager; folders "Venom Status Reports" with General, Money, Health and Events inside; share per subfolder only and never add people as drive members. Setup check uses read-only `drive.metadata.readonly`; writes request only `https://www.googleapis.com/auth/drive`. Order: deploy with export off, owner checks sharing, turn it on, then `bunx convex run sheetExports:startNow` (production only with owner approval; answers `started`, `alreadyUpdating`, `notSetUp`, `noSeason` or `off`). `npx convex run sheetExports:refreshPastEvents` (internal) rewrites event files up to 60 days out, at most 150 per run, continuing via `refreshNextBatch`; optional `{"makeFor":["<eventId>"]}` takes at most 20 ids. `bunx convex run sheetArchive:archiveSeasonNow '{"seasonId":"..."}'` is idempotent and answers `notArchived` while the season is active or draft. Key rotation needs an owner-approved temporary policy exception (SECURITY.md). Each of these commands against production needs my approval.
- Zeffy: only with my approval for the production release and activation: publish the branch/PR (no merge of a deploying branch without approval), add `ZEFFY_API_KEY` securely to the production deployment, deploy with automatic checks disabled, review the Coach's live preview, enable, run the first import, verify the ledger, run again to prove skip, confirm the schedule. Pause by disabling automatic checks; recorded credits stay.

## Recovery and open risks

Capture the prior code, Worker versions and compatible backend baseline before a release. When no version ID is recorded, read Deployments in the Cloudflare dashboard before a rollback. On failed validation, stop rollout and choose a scoped rollback/forward fix; do not erase new data or remove additive auth/schema evidence to simulate reversal. Frontend rollback does not reverse financial entries, signatures, imports or external Calendar changes. Do not remove populated tables as a rollback; stop imports, revoke affected unused invitations, and preserve imported records, claimed accounts and Coach assignments. Do not delete new parent auth records or indexes (they may hold live accounts).

Attendance spreadsheet hours: after redeploying over a backend rollback, a Coach chooses Recalculate attendance, because attendance saved while the older version ran is not in the stored per-student totals (`attendanceStudentTotals`). The same applies to the shared development deployment after another branch was synced over it.

Venom Status service worker and update message:
- A fix in `public/sw.js` alone waits until all tabs close or someone taps Refresh. To make it take over at once, call `self.skipWaiting()` in that release's install step (pages do not reload), and raise `VERSION` as well to drop saved pages and files.
- A rollback of the site must keep the build id (`appBuild.ts` and its line in `vite.config.ts`), or open copies are not told about it.

Kill switches that stop a feature without a deploy: `PARENT_INVITE_EMAIL_ENABLED` off (stops new mail and new invitations, not existing sessions or links already sent), remove `VAPID_*`, `GOOGLE_SHEETS_EXPORT_ENABLED` not `true`, the Calendar write flag off, the signing switch Off (UI), a `MEDIA_KILL_SWITCH=1` build (self-removing service worker), and Media sign-in off while `MEDIA_SITE_URL` is unset. Specific limits: do not bulk-clear `archived` flags (manually archived events cannot be told apart); six-digit individual codes issued after 2026-10-25 are rejected by a pre-10-25 frontend; after `bulkInvites.previewCode` was removed (PR #82) a frontend rollback past 2026-10-25 needs a backend at or before `1e9768b`; accounts relying on a stored `travelLead` flag lost Travel Lead actions on purpose (PR #83).

An approved backup plan/cost, file-inclusive backups, isolated restore drill, restoration of environment/code and scheduled work, failure alerts and retention/export/hold procedures remain unverified (VERIFY). Manual release exports are not proof of a recurring backup or tested recovery. Automatic retention deletion remains unauthorized, except Timeclock command receipts (kept 7 days, D-10). See HANDOFF.md for the security/test/device follow-ups and [release receipts](releases/) for historical recovery evidence.

## Preserved build and bootstrap safeguards

The initial hosting packet recorded both builds from repository root with Bun 1.4.3 and frozen bun.lock: Student Status uses `bun run build`, Timeclock uses `bun run build:timeclock` (Venom Media: `bun run build:media`); each deploy selects its own Wrangler configuration. Verify live build settings before changing them. Both require the public production endpoint at build time; never add server secrets to build variables.

Use narrowly scoped Workers build permissions for the intended account and only required account-discovery access; manage domains separately and limit any zone access to the approved zone. No new paid feature or broader resource permission is implied by an existing release approval.

First-Coach production bootstrap was a one-time empty-target launch procedure. Its function (`bootstrap.productionFirstCoach`) was removed in November 2026 because it refuses any deployment that already has users or seasons. Preserve existing identities and seasons; never delete them to recreate a bootstrap. If the temporary `PRODUCTION_BOOTSTRAP_ENABLED` / `PRODUCTION_BOOTSTRAP_CLOUD_URL` settings are still set on a deployment, they do nothing and can be removed. Do not rerun completed launch setup from historical notes.

After application main changes, never restore the demo by pointing Pages at application main; use the unchanged preserved reference branch. On partial rollout failure, stop remaining deployment work, preserve data and evaluate code/config compatibility before rollback. Recovery is not permission to restore over production or erase post-release writes.
