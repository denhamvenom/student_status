# Testing and checks

What to run, what is safe in a worktree, known slow tests, CI and browser checks. The test-writing rules live in CLAUDE.md ("Delivery, design and review"); the extra detail is under "Rules in detail" below. Setup and ports: [DEVELOPMENT.md](DEVELOPMENT.md). Branches and worktrees: [REPOSITORY.md](REPOSITORY.md).

## What to run
- Aim checks at the real risk. Run integrated checks at coherent milestones and repeat them only for relevant changes or unresolved failures.
- Documentation-only changes need a diff and reference review (links resolve, named paths and commands exist), not an application test run. Review staged files for secrets and student data before every commit. Record the actual check results and their limits.
- Code changes: the narrowest test first, then `bun run check`. Auth changes also need one real sign-in before release (developer sign-in does not test Google or parent-email sign-in).
- Passing backend tests does not prove real Google sign-in, multi-account browser behaviour or the live Coach workflow. Record live UI rehearsal results separately (routes, roles, gaps). Keep implemented, reviewed, tested, accepted, published and production-verified as separate claims.

## Test and build split
- **Worktree-safe** (parallel, inside a `wt-*` after `bun install --frozen-lockfile`; no `.env.local`, because `convex/_generated/` is tracked and tests run in-process):
  - `bun run lint`, `bun run typecheck`, `bunx vitest run <file-or-folder>` (the same as `bun run test -- <path>`), `bun run --cwd apps/media test` (runs `vitest run --root ../.. apps/media`).
  - Full gate: `bun run check` (= lint, typecheck, test, build), then `bun run check:timeclock` (lint and build only; no Timeclock unit tests), then `VITE_CONVEX_URL=https://placeholder.convex.cloud bun run check:media` (the placeholder CI uses; in PowerShell `$env:VITE_CONVEX_URL="https://placeholder.convex.cloud"`).
  - `cd tools/assistant-mcp && bun install && bun test` (`Bun.serve` on port 0).
  - After a build: `bun run cloudflare:check`, `cloudflare:timeclock`, `cloudflare:media` (wrangler dry-runs; whether they need a login is unverified).
- **Checkout-locking** (one at a time, PandaCode `files: []`, lead-owned): `bun run dev` (5173), `dev:timeclock` (5174), `dev:media` (5175), `bun run preview`, both `pandacode-run.sh` scripts, and the three browser-check scripts below.
- **Backend (lead only, announced)**: `bun run dev:backend`, `bun run codegen`, `bunx convex dev|deploy|run|env set|function-spec`, `start.ps1 -Mode Dev`, `node scripts/setup-dev-auth.mjs`. `convex deploy` and any production `run` or `env set` also need the owner's explicit OK each time. A dev `run` that sends email needs the owner's OK too (the dev Resend sends real email).
- Other scripts: `start.ps1 -Mode Check` runs `bun install --frozen-lockfile` and `bun run check` (the install touches `node_modules`, so not for the shared checkout). `apps/media` `lint` names an explicit file list; `bun run --cwd apps/media icons` writes files in `public/icons`.

## A fresh worktree needs
- `bun install --frozen-lockfile` (or a `node_modules` copy). Never run `bun install` in the shared `student-status-app` checkout.
- No `.env.local` for the root check: lint, tsc, vitest and `vite build` need no env, and the root app falls back to the sign-in screen when `VITE_CONVEX_URL` is unset. `.env.local` is for dev servers, `codegen`, `dev:backend` and the root run script. `apps/media/.env.local` is only for the media run script.
- `check:media` and `build:media` need `VITE_CONVEX_URL` set (`https://placeholder.convex.cloud` is enough; some receipts used the production cloud URL, which is the same shape): `apps/media/headers.ts` throws unless it is `https://<name>.convex.cloud`. `check:timeclock` needs no env.

## Vitest setup
- One `vitest.config.ts`: `environment: "edge-runtime"`, include `convex/**/*.test.ts`, `src/**/*.test.ts`, `apps/media/**/*.test.ts`; no setup files, no globals. Eleven media files opt into `// @vitest-environment node`. Default per-test timeout is 5 s unless a test sets its own.
- 285 test files at the 2026-12-16 audit: `convex/` 164, `src/` 103, `apps/media/` 17, `tools/` 1 (Bun's runner), `apps/timeclock/` 0.
- 24 files use `convex-test` with `import.meta.glob("./**/*.ts")` and `t.fetch` for HTTP routes: in-process, no deployment, no network, no codegen. No test reads `.env.local`; tests set their own env (a synthetic PIN, `NODE_ENV`). No Playwright runs inside Vitest.
- Targeted examples: `bunx vitest run convex/feeBulk.test.ts`; backend multi-role checks with mocked identities and fictional `example.invalid` accounts: `bunx vitest run convex/operationsRehearsal.test.ts convex/developmentRehearsal.test.ts`. Perf measurements once used `convex/readCost.test.ts`, `src/lib/roster-refresh.test.ts` and `src/timeclock-event-clock.test.ts` (output in ignored `tmp/perf-timeclock`).
- Invocations that have worked: `bunx vitest run --maxWorkers=1`, `--testTimeout=120000`, `--maxWorkers=2 --testTimeout=120000`, `--maxWorkers=4` (Media M4 receipt, 2026-12-15, on main at `150d632`: 278 files, 4636 tests passed); `bun run typecheck`; `bunx tsc --noEmit -p convex/tsconfig.json`; `bunx tsc --noEmit -p .`.

## Known load timeouts
- Accepted known load timeouts (as in CLAUDE.md): `feeBulk`, `wholeTeam`, `bulkInvites` (named in `check.yml`: "they passed on GitHub's runner") and `financeExport`, which also flakes under parallel load.
- Also seen timing out under load and passing alone, not formally accepted: `seasonTransition`, `timeclockPin`, `consentCancelled` and `src/lib/field-trip-pdf.test.ts` (an unrelated timeout in the 2026-11-02 push-notifications receipt; again on 2026-12-17 in "keeps the approved original layout to one reviewed and signed page...", 5000 ms default, passing alone 5 of 5). A targeted rerun is still not a clean suite.
- Explicit timeouts: `feeBulk` 30 s (the 501-charge fee-history test; it recurs as an unrelated failure in other features' notes); assistant fixtures `SLOW_FIXTURE_MS = 30_000` in `assistantOperations.test.ts` and `assistantInjection.test.ts`, plus one 120 s block at `assistantOperations.test.ts:661`. `wholeTeam` and `bulkInvites` have no own timeout.
- The bulk-invite daily-limit test advances 183 s while the limiter randomizes its fixed-window start, so it flakes under load. Rerun with one worker.
- Media M1 receipt, 2026-12-15 (a different run from the 4636-test one above): main at `f7d8c20` itself showed 5 of 3771 failing (3766 passed), all timeouts in `bulkInvites`, `feeBulk` (2) and `wholeTeam`; runs showed 3 to 8 timeouts, varying. Accepted as known issues. Rerun the file alone, but never present a targeted rerun as a clean suite.
- 2026-12-17: a full `bun run check` on a busy machine timed out in `bulkInvites`, `feeBulk` (2), `financeExport`, `wholeTeam` and `field-trip-pdf` (6 timeouts); a rerun on a quiet machine still timed out in `feeBulk` (2 tests), which passes alone (9 of 9). CI on `bd8b3fd` was green with identical code.
- (Stale as of 2026-12-17: the old "596 tests in 112 files; fee-bulk 9 tests in 21.9 s" figures predate later suites. Keep the durable fact: the fee-bulk suite has its own long timeout and a more-than-500-charge case.)

## Environment quirks
- Vitest temp-file ENOENT (temporary module) inside a sandbox, including combined runs on Windows: rerun outside the sandbox or as single-worker file runs. Never weaken tests or suppress failures.
- `bun run lint` is `eslint .`. Its ignore list (`eslint.config.js:15`) covers `dist`, `node_modules`, `convex/_generated`, `src/components/ui`, `.wrangler`, `private-data` but not `tmp/`, `.tmp-*` or `test-results/`. Stray preview or bundle artifacts there make plain `bun run check` stop at lint. Lint the source with those excluded, or remove the artifacts.
- Run `check` in a separate copy when working through the remote Linux shell (see CLAUDE.md "Environment quirks").
- Never mark a failure as pre-existing unless the same command fails on origin/main.

## CI (`.github/workflows/check.yml`)
- Workflow "Check": runs on `pull_request` and on `push` to `main`; `contents: read`; concurrency cancels in-progress PR runs. One `check` job on ubuntu-latest, 30-minute limit, env `VITE_CONVEX_URL=https://placeholder.convex.cloud` and `CI=true`.
- Steps: checkout (SHA-pinned, no credentials), Bun 1.4.3 (SHA-pinned `oven-sh/setup-bun`), `bun install --frozen-lockfile`, `bun run check`, `bun run check:timeclock`, `bun run check:media`. PR #124 passed in 3 min 29 s.
- It does not run the `cloudflare:*` dry-runs, any browser check or the assistant-mcp tests. Media tests run twice (the root `vitest run` includes `apps/media`, then `check:media`). Branch protection is a GitHub setting and is not verified here.

## Browser checks
- Three scripts, none in `package.json`. Each needs a server it does not start, the Edge channel, and writes `test-results/` (ignored):
  - `node scripts/browser-check.mjs` (dev server at `127.0.0.1:5173`).
  - `bun scripts/parent-invites-browser-check.mjs` (`INVITE_CHECK_BASE_URL`, default 5173): invitation layout check on the read-only fixture screens `/parents?review=student`, `/enroll?review=coach`, `/invite-parent?review=parent`; writes synthetic screenshots and results.
  - `node apps/timeclock/tests/browser-check.mjs` (mock client in `mock-client.mjs`; writes `test-results/timeclock/`).
- The installed Playwright chromium headless shell (build 1223) works through `executablePath` when the Edge channel is not available.
- `?review=` screens are static fixtures. They cannot test flows, authorization or screens such as the attendance report. Use a developer sign-in walkthrough ([PERSONAS.md](PERSONAS.md); the key's rules are in [SECURITY.md](SECURITY.md)). Haiku persona runs misfired (loading screens, wrong sign-in button, stray files): brief tightly and stop after two. In the volunteer sign-ups release (2026-12-16) Haiku runs judged loading screens, so a Sonnet builder checked by hand at 390x844 as the fictional Parent: Help needed shows between What's left and Money, and signing up for a week and canceling it both work.

## Assistant MCP tests
`cd tools/assistant-mcp && bun install && bun run typecheck && bun test`. This is Bun's runner, not Vitest. The package has its own `bun.lock` and install (it is not a workspace), uses port 0, and is outside `bun run check` and CI, so run it by hand when you touch `tools/assistant-mcp/` or `shared/assistant-keys.ts` (the client keeps a hand copy of `ASSISTANT_UNTRUSTED_NOTICE`).

## Rules in detail
- Tests check behaviour. Never weaken an assertion, skip a test or special-case an input to get green. No tautological tests: expected values come from the requirement, and mock only at system edges (network, clock, filesystem). A flaky test is a bug: no sleeps, retries or skips. Done means you ran the check and saw it pass; say what you ran and what you did not verify.
- Write tests only for real app behaviour or a fixed bug; no framework-behaviour, snapshot or code-mirroring tests; prefer table-driven tests. See CLAUDE.md for the short form and `apps/media/CLAUDE.md` for the Media voice.

## Domain invariants to cover
- Permissions and consent: old accepted version A then new B cannot fall back to A; partial supersession; explicit re-sign; stale draft rejects; paper cannot bypass the real gate; duplicate retries; byte-stable snapshots; cross-role health-export denial and immediate revocation. Full evidence list: [ACCOUNTS_PERMISSION_IMPLEMENTATION.md](ACCOUNTS_PERMISSION_IMPLEMENTATION.md) section "Required evidence".
- Finance: the staged evidence list is in [FINANCE_ADMIN_IMPLEMENTATION.md](FINANCE_ADMIN_IMPLEMENTATION.md) section "Ownership and validation sequence" (integer splits, 500-student posting with injected failure, charge correction, transfers, carryover exactly once, summaries against the ledger). Prototype conformance and live journeys are separate evidence from backend tests.
