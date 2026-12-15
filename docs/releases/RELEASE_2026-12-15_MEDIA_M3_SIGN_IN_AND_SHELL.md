# Release 2026-12-15: Venom Media M3 sign-in rule and app shell

**Status: merged and deployed to production on 2026-12-15 ([PR #113](https://github.com/denhamvenom/student_status/pull/113), merge commit `262bd309fbb69b3d757adf20e2e087a4bfdaba76`).** The owner approved the merge and the production Convex deploy. The deploy to `amicable-eel-413` ran from the clean release worktree on main, 15:49:27 to 15:50:10 UTC. The PR was retargeted to main after #111 merged. `MEDIA_SITE_URL` is not set on production, so Venom Media sign-in stays off there until the production Media site (M11).

| Item | Value |
| --- | --- |
| Convex deploy | Yes: the sign-in return rule in `convex/lib/authRedirect.ts`. Inert in production because `MEDIA_SITE_URL` is not set there |
| Frontend | None published: `apps/media` has no Cloudflare Worker deployed yet. Venom Status and VenomTime are unchanged |

## Scope
- **Sign-in return rule:** Convex Auth sends a person back to the Venom Media site only when `MEDIA_SITE_URL` is set, the address is exactly `<origin>/` (no path, query or fragment), and the value is https, or http only on `localhost`. A missing or malformed value turns off Media sign-in only. Student Status and VenomTime sign-in run first and are unchanged.
- **`apps/media`:** a Vite app for a Cloudflare Worker (static assets only) named `denham-venom-media`, built and tested but not deployed.
  - Security headers, with a Content Security Policy generated at each build and pinned to one Convex deployment.
  - Sign-in with Google, then an access gate: No access shows only for the server's own refusal sentences; anything else shows "could not load" with Try again and Sign out. Access changes appear live.
  - Shell: nav rail on desktop, tab bar on phones, lazy routes. Phone Settings shows name, level and Sign out.
  - All visible text lives in one copy module, checked by a test for banned words and form rules.
- **Root changes:** scripts `dev:media` (port 5175), `check:media`, `build:media` and `cloudflare:media`; root `vitest.config.ts` now includes `apps/media/**/*.test.ts` (owner confirmed 2026-12-15); `eslint.config.js` rules scoped to `apps/media`; `convex/_generated/server.d.ts` gains the `MEDIA_SITE_URL` line.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No Cloudflare deployment, no DNS, no PWA (M3a), no feature screens.
- No production env change: `MEDIA_SITE_URL=https://media.team8044.org` is on the M11 release checklist.

## Validation
Results are from the PR body, run on the branch; they were not re-run for this note.
- `bunx vitest run convex/calendarAuth.test.ts apps/media`: 129 passed, covering every return-rule case and malformed `MEDIA_SITE_URL` values.
- `bun run check:media`: 83 tests and a passing build. `bun run cloudflare:media` dry run passes.
- Root `bun run lint` and `bunx tsc --noEmit`: exit 0.
- Full suite (before the last small UI round): 261 files, 4,005 passed, 0 failed.
- Local Worker check with `wrangler dev`: `POST /share` and other writes return 405 with an empty body; all routes carry the full header set.
- Reviews: correctness (Opus) approve after two fix rounds; security (Opus) approve and the M3 security gate is closed; wording (Sonnet) approve; senior review and design score (Opus) approve at 8, 8 and 8.
- **Not yet done:** real Google sign-in round trip and the Student, Mentor and Coach test runs on the development deployment. They need the dev `MEDIA_SITE_URL` and a dev Convex sync.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` "Production releases".
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt, 2026-12-15:** merged as `262bd30`. Deploy to `amicable-eel-413` ran 15:49:27 to 15:50:10 UTC. The function list stayed at 684 and nothing was removed. The dry run showed only the expected change plus a blank "Change the server's version for Node.js actions" line. `MEDIA_SITE_URL` is not set on production. https://students.team8044.org and https://timeclock.team8044.org both returned 200 with working entry files.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. Reverting is safe because Media sign-in is off in production.
