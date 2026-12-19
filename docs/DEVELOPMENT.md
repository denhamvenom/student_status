# Development

This directory is the application. The sibling handoff and root npm/Convex starter are preserved references (Stale as of 2026-12-17: neither folder sits next to the repository; the enclosing `C:\dev\denham-venom` folder holds `wt-*` worktrees). Use Bun here; do not run a scaffold command over this folder.

## Start from any directory

Verify the active checkout in ../HANDOFF.md first; update the example path if the integration workspace changes. Review mode is the legacy fixture-only preview, not evidence that the live authenticated UI matches the prototype. Frontend-only work must not start Mode Dev, which synchronizes Convex.

Run the absolute path to `start.ps1`, for example:

```powershell
& 'C:\dev\denham-venom\student-status-app\start.ps1' -Mode Review
```

The launcher installs locked dependencies and starts the frontend. Visit http://localhost:5173/?review=student (also parent, coach, travelLead, mentor). Review data is fictional, memory-only and explicitly marked; it does not test live authorization. Production builds cannot enable the review switch. No shell profile or PATH changes are needed for this command.

Modes: `Review` starts the local UI; `Dev` runs development Convex sync plus Vite; `Check` runs lint, strict types, tests and build; `Build` creates static output only. Neither Check nor Build deploys. `start.ps1` needs `bun` on PATH ("Install Bun from https://bun.sh"), runs `bun install --frozen-lockfile` first in every mode (in the shared checkout that touches its `node_modules`), defaults to `Review`, and `Dev` runs `bunx convex dev --env-file .env.local --tail-logs disable --start 'bun run dev'` after its guards. Timeclock and Media have no `start.ps1` mode; the file uses CRLF line endings.

## Connect development

The owner team is `daniel-eiland` (Daniel Eiland's team), explicitly approved after `frc8044` was not found as a team slug. The existing project is `denham-venom-student-status`; development deployment is `third-bandicoot-18`. Do not create another project. To reconnect this existing development project:

```powershell
bunx convex dev --configure existing --team daniel-eiland --project denham-venom-student-status --dev-deployment cloud --once
```

Configuration synchronizes backend code to the selected **development** deployment. Keep the generated `.env.local` private. `VITE_CONVEX_URL` is a public endpoint, not an authorization secret. Never put private keys, OAuth secrets or deployment keys in a `VITE_` variable.

After configuration use `start.ps1 -Mode Dev`. The launcher requires `dev:` or `local:` and rejects conflicting/key-based overrides. Do not use it for production. The app requires Google authentication plus a server-provisioned role; a Google login alone never makes someone Coach.

Google OAuth is configured in `student-status-511411` under the authorized development Google account, external **Testing** mode. That account is the authorized test user and first development Coach. Origin: `http://localhost:5173`; callback: `https://third-bandicoot-18.convex.site/api/auth/callback/google`. The client ID/secret and signing keys are stored in Convex environment variables, not app source. A real sign-in round trip was verified October 12, 2026.

The development database contains a `2026–27 Development` season (Conflict noted 2026-12-17: USAGE_OPTIMIZATION.md says the dev season is now `2027–28`; the two docs conflict and code cannot settle it, so the owner confirms), two fictional students, one Synthetic Regional, and a $1 synthetic ledger verification entry. No real student records were imported. The account itself is a real authorized developer identity. `bootstrap:firstCoach` and `bootstrap:seedSynthetic` are internal, development-URL-bound setup functions; do not rerun the seed against populated data. `scripts/setup-dev-auth.mjs` refuses to rotate existing signing keys.

## Checks

```powershell
bun run check
bun run cloudflare:check
```

Convex generated types must be committed along with source. Normal regeneration is `bun run codegen` after dev configuration. Initial offline types were produced by the installed Convex 1.46 generator using its `--system-udfs --typecheck disable` path, inspected in CLI source; this is only a local bootstrap, not proof that backend code deployed.

Read `GOAL_ACCEPTANCE.md` for implemented versus pending work. Agents read app `CLAUDE.md` and `convex/_generated/ai/guidelines.md` before changing backend code.

## Parent invitation milestone

Student Parents and Coach Join Requests now include parent invitations; see [workflow and boundaries](PARENT_INVITATIONS.md). Links are shared manually; no email service is configured (Stale as of 2026-12-17: Resend and the `PARENT_INVITE_EMAIL_*` settings are configured, see `.env.example` and `convex/lib/parentInviteEmail.ts`). Parent acceptance requires current verified Google-email evidence. Accounts signed in before this update may need to sign out and sign back in. New invited parents can establish their parent role through valid acceptance; existing student/adult or inactive accounts are never automatically converted.

Google OAuth remains in Testing mode. Two owner-controlled test accounts were added for a successful real student/parent invitation rehearsal. The resulting student profile is fictional; account addresses and invitation tokens are deliberately excluded from repository documentation. See ../CHANGELOG.md for evidence.

The invitation layout check, the fictional operations rehearsal and the Student Home scenarios moved to [DEV_FIXTURES.md](DEV_FIXTURES.md).

## Withdrawal and travel development milestone

Live routes: `/withdrawals` for Coach/Travel Lead review, `/drivers` for driver management, event detail for transport and student withdrawal requests, `/events/:eventId/rooming` for student room selection or adult room operations, `/finances` for categorized charges and source balances, `/attendance` for the Coach-only attendance workspace, and `/permissions` (Coach/Travel) and `/forms` (parent) for the read-only permission draft. The event detail includes Coach/Travel Lead signup review, waitlist promotion, capacity, and requirement operations. The finance area places **Record money returned** and **Transfer fundraising credit** beside payment recording for a Coach or a Travel Lead with the separate financial-edit grant. A money-return entry records an external cash/check refund already made from unallocated personal payments; the app does not send money. Fundraising credits cannot be paid out to a family. Transfers record same-season movement to another active student and automatically apply credit to that student's outstanding charges. New optional fields preserve existing development records. Permission submission stays disabled regardless of permission-version text.

New allocation entries record the originating payment/fundraiser ID. Legacy source inference only accepts an unambiguous source; otherwise stop for financial review. Do not reset or reseed existing records to work around this. Approved-withdrawal reenrollment is blocked until an intentional new-fee flow exists.

Synthetic browser verification added one clearly named test driver and vehicle assignment, adult/trailer settings, and a fictional extra charge that consumed the existing synthetic credit. No real payments occurred. Independent travel was toggled and restored. Do not rerun bootstrap seed. See ../CHANGELOG.md for verification boundaries and ../HANDOFF.md for remaining work.

## Timeclock workspace

Use the [backend handoff](TIMECLOCK_BACKEND_HANDOFF.md) for commands and API contracts. Root remains Student Status; `apps/timeclock` uses port 5174, independent output and Cloudflare config. Root Bun lockfile governs both workspaces. `bun run dev:timeclock` starts frontend only. The frontend chat (any helper session) must never start its own Convex watcher. Existing Student Status namespace is preserved; Timeclock uses a separate namespace and exact localhost redirect origin. Calendar credentials and operator PIN stay only in development server configuration.

## Developer sign-in

The development deployment can sign in to seven fixed fictional accounts (Coach, Mentor, Travel Lead, Travel Lead with Money editing access, Parent, Parent with staff access, Student) without Google, so every role can be tested by the owner, Claude and automated browser checks. Travel Lead with Money editing access exists to test fees and payments; it is development only and uses the same guards. After a development sync, run `bunx convex run --deployment dev developerSignIn:ensurePersonas` once so a newly added account appears. Policy and guards: [DECISIONS.md](DECISIONS.md#developer-sign-in).

It works only on `third-bandicoot-18`, only while both server settings are present, and only in a local development build (`bun run dev`); the panel appears below the normal sign-in card. Any production build fails if any of it reaches the bundle (a Vite build check). Setup, once per development deployment:

```powershell
bunx convex env set --deployment dev DEVELOPER_SIGN_IN_ENABLED true
bunx convex env set --deployment dev DEVELOPER_SIGN_IN_KEY <random value of at least 32 characters>
bunx convex run --deployment dev developerSignIn:ensurePersonas
```

Keep the key outside Git (for example in the ignored `private-data/` folder) and paste it into the panel; the panel remembers it only for the current browser tab. Rerunning `ensurePersonas` restores the fictional accounts' grants, the Dev Student profile link, both family links and the two Parents' verified-parent records (needed for Profile and Permission forms) after testing changes them; it never touches other accounts. The fictional accounts use the reserved `developer.example.invalid` domain, cannot accept invitations, and stop working as soon as either setting is removed. Never set either value on production.

Venom Media (`bun run dev:media`, port 5175) shows the same panel on its sign-in screen under the same server checks, and keeps the key in its own tab-only storage, cleared on sign-out. `bun run build:media` has its own guard: it fails if any developer sign-in code or wording reaches the bundle or the written output.

This does not test Google or parent-email sign-in. Before releasing authentication changes, still sign in once for real.

## Ports and sign-in origin

| Port | Server | Notes |
| --- | --- | --- |
| 5173 | `bun run dev` (Student Status) | `vite --host 127.0.0.1`, `strictPort` |
| 5174 | `bun run dev:timeclock` | `strictPort` |
| 5175 | `bun run dev:media` (Venom Media) | `vite --host localhost`, `strictPort`; sign-in redirects and R2 CORS allow only `http://localhost:5175` |

`strictPort` means a second server on a taken port fails instead of moving. Sign in on `localhost`, not `127.0.0.1`: OAuth redirects are exact and development `SITE_URL` is `http://localhost:5173`, even though Vite's terminal prints `127.0.0.1`. A `vite preview` for sign-in must also run on `localhost:5173`. `bun run preview` is `vite preview --host 127.0.0.1` (default port 4173, not pinned); port 5185 in USAGE_OPTIMIZATION.md was an ad-hoc `--port`, not a standing port. On Windows an orphaned Vite child process survives stopping its parent and keeps the port and file locks: find it and kill it by PID.

## Environment names

Names only; values never go in Git or docs. `.env.example` files name `VITE_CONVEX_URL` (public dev deployment URL, never secrets) and `CONVEX_DEPLOYMENT` (set by Convex configuration; must be `dev:` or `local:` for local work). Set `VITE_CONVEX_URL` in each app's ignored `.env.local` (root, `apps/timeclock`, `apps/media`). Parent email settings are server-only Convex env, not `VITE_`: `PARENT_INVITE_EMAIL_ENABLED`, `RESEND_API_KEY`, `PARENT_INVITE_EMAIL_FROM`, `PARENT_INVITE_EMAIL_REPLY_TO`, `PARENT_INVITE_APP_ORIGIN`; keep disabled until sender, domain and deployment are verified. `STUDENT_STATUS_CALENDAR_WRITE_ENABLED=true` is production-only: development must never write the real calendar. Venom Media has an optional build-only `MEDIA_R2_HOST` (one R2 bucket host added to the CSP; leave unset until R2 uploads exist). All server names are declared in `convex/convex.config.ts`.

## Development gotchas

- The development deployment's Resend sends real email. Get the owner's OK before submitting Contact admin and similar forms on development.
- Never run `bunx convex env list` where others can see: it prints every value, including multi-line private keys. Never paste its output.
- Regex-based migrations are not idempotent: chained rules re-match earlier output. Use a single pass plus a lookup, and watch `dark:hover:` variants.
- Push: Windows can block Chrome notifications at the OS level. Real push was verified only on desktop Chrome with a local production build against the development deployment; the Android install wait was seen only in DevTools emulation. `public/sw.js` runs only in production builds, and its update toast needs a hard check.
- After adding queries run `bunx convex codegen` (the lead runs it; a helper asks the lead), add wording to `docs/LANGUAGE.md` or its area file (`LANGUAGE_*.md`) and describe files under "Files" (spec procedure).
- Do not infer kickoff from a weekday rule or a season label (`kickoffForCompetitionYear` in `lib/seasonCalendar.ts`): an unknown year stays unavailable until officially verified.
- Report-affecting editors, imports and fixture writers must explicitly initialize or invalidate attendance projections; workers do not reconcile arbitrary source deletion.
- Queries cannot read the clock: `plausibleAsOf` rounds the client `asOf` down to the minute and raises it to the latest server-known time. It never widens access; mutations re-check with `Date.now()`.
- An internal function called with the authorized Coach identity failed in production while a public query worked, so the history import is a Coach-protected public mutation with server-derived identity (`importOccurrence`).
- Spreadsheet fingerprints cover `LAYOUT_VERSION` in `convex/lib/googleSheets.ts`: bump it when layout or formatting changes, otherwise no write happens.
- Dev validation once ran with two workers because the default concurrent run hit timeouts; see TESTING.md.
- Scheduled jobs are listed in [DEPLOYMENT.md](DEPLOYMENT.md#scheduled-work). Development-relevant: `eventSeries.tick` daily 10:15 UTC; `sheetExports:hourly` acts at 5 AM and 6 PM Chicago (`0 * * * *`); Zeffy `0 0,1,12,13 * * *` UTC is gated to 7 AM and 7 PM Chicago.
