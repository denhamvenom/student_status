# Release 2026-12-15: Venom Media M3a installable app

**Status: merged to main on 2026-12-15 ([PR #114](https://github.com/denhamvenom/student_status/pull/114), merge commit `a69d491d966b9854a9b0c1242b2362b98ecc2742`).** The owner approved the merge. Front end only: no Convex change, and nothing is published because `apps/media` has no Cloudflare Worker yet. Main was released from `150d632`, the Convex production deploy to `amicable-eel-413` that day (see M4).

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
- **Receipt, 2026-12-15:** merged as `a69d491`. Released from main at `150d632`. There is no Convex change in this note, so the deploy it rode with (20:08:01 to 20:08:47 UTC, see M4) changed nothing for M3a. Nothing is published for it, because `apps/media` has no Cloudflare Worker yet. https://students.team8044.org and https://timeclock.team8044.org both returned 200 with working entry files.

## Rollback
Revert the merge commit on main, or ship the kill-switch build (`MEDIA_KILL_SWITCH=1`). There is no Convex change to undo.
