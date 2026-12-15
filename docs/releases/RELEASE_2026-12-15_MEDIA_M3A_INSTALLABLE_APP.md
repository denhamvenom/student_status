# Release 2026-12-15: Venom Media M3a installable app

**Status: Pull request open, awaiting the owner’s merge.** Prepared on branch `feat/media-m3a-pwa` at head `52686ad` (commits `c2031e7`, `c527b03`, `52686ad`). Not merged and not deployed. The merge commit, deploy time and checks are added after release.

| Item | Value |
| --- | --- |
| Convex deploy | None: front-end only. `git diff --stat origin/main..HEAD -- convex` shows no changes |
| Frontend | None published: `apps/media` has no Cloudflare Worker deployed yet. Venom Status and VenomTime are unchanged |

## Scope
- **Installable app:** a web manifest, wasp-logo icons and install help in Settings. The icons are temporary; the owner will give a custom icon later.
- **Update flow:**
  - An Update prompt shows in every open tab.
  - A tab opened for the first time reloads after its own Update.
  - A hidden tab checks for updates every hour.
- **Service worker:** shell only. The cache name includes the build ID. Unhashed `.js` files are fetched network-first, and hashed `/assets` files are cache-first.
- **Offline page:** `/offline` shows when the app cannot load.
- **Kill-switch build:** a build made with `MEDIA_KILL_SWITCH=1` replaces the service worker with one that removes itself.
- **Test sign-in panel:** shown in development only. A build guard fails the build if it reaches a production bundle.
- **Sign-out:** finishes within 8 seconds, then clears the local sign-in.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No Convex change, no Cloudflare deployment, no DNS, no feature screens.

## Validation
Results are from the work on the branch; they were not re-run for this note.
- `bun run check:media`: 190 tests.
- `bunx vitest run apps/media`: 11 files, 190 tests, exit 0.
- The search of the built files for the test sign-in marker finds only the allowed marker.
- Reviews:
  - Correctness (Opus): approved with changes, all fixed.
  - Security gate (light, Opus Reviewer): closed at `c527b03`. Its one Low finding, the first-visit reload, was fixed in `52686ad`.
  - Wording: approved with changes, applied.
  - Student, Mentor and Coach test runs on the combined M3a and M4 build.

## Known limitations
- The icons are temporary.
- Install help depends on the browser. On iPhone, use Share, then Add to Home Screen.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- Record the deploy time and the dry-run result here. Pending.

## Rollback
Revert the merge commit on main, or ship the kill-switch build (`MEDIA_KILL_SWITCH=1`). There is no Convex change to undo.
