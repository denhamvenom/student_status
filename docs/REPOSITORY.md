# Repository workflow

Repository: https://github.com/denhamvenom/student_status

This app directory is the Git working tree. The enclosing Logistics Work directory, root npm starter and sibling design handoff are not part of this repository (Stale as of 2026-12-17: none of those folders exists; the enclosing folder is `C:\dev\denham-venom`, which is not Git and holds this repository plus `wt-*` worktrees).

The original four standalone demo HTML files are preserved byte-for-byte under `demo/`, from main commit `c7b1209`. Application source lives at repository root. `demo/index.html` opens the archived prototype; its companion pages remain alongside it.

## Publication boundary

Student records must never be stored in Git or GitHub, regardless of whether the repository is public or private. This includes commits, issues, pull requests, comments, attachments, and CI logs or artifacts. Never commit real student records, signed forms, health information, exports, database snapshots, OAuth credentials or environment values. Use synthetic student data only in fixtures, tests and documentation. `.gitignore` excludes common local artifacts but cannot detect sensitive content saved under arbitrary filenames. Review staged changes before every push.

As of the approved October 17 release, GitHub Pages publishes demo-reference-2026-10-17/root at original main 18ef1c2. Never point Pages at application main. PR10/PR11 are merged; main release 60505b4 deployed to production Convex. Both Cloudflare Workers and HTTPS domains are deployed and verified at the same revision. Main-only builds now automatically deploy both Workers, so subsequent merges remain release-controlled. (Stale as of 2026-12-17: this paragraph is the 2026-10-17 state, not a rule. HEAD has many later releases, see HANDOFF.md and `docs/releases/`. "Both" is now three apps: Student Status, Timeclock and Venom Media, Worker `denham-venom-media`; whether Media is main-connected is not documented, see DEPLOYMENT.md.) Do not merge progress documentation merely to publish evidence or move the approved release SHA.

## Included and excluded

Commit source, public brand assets, docs, package.json, bun.lock, blank .env.example, project instructions, and Convex generated API/type files. Exclude dependencies, dist, local environment files, credentials, local Convex/Wrangler state, browser results, exports and downloaded agent-skill bundles.

On a new workstation: `bun install --frozen-lockfile`, connect the approved development deployment as documented in DEVELOPMENT.md, then `bun run dev`. Run `bun run check` before submitting code. Optional local agent guidance can be installed using `bunx convex ai-files install`; review any resulting project-instruction edits.

Use feature branches and pull requests. Keep backend and frontend changes together when they share a contract. Do not force-push main or rewrite the preserved demo history.


## Ongoing version control

- Maintain GitHub history throughout development. Inspect the current branch, working tree and remote state before starting; preserve other agents' and users' uncommitted work.
- Make focused commits at meaningful, reviewable checkpoints. Commit messages must describe the actual change; do not bundle unrelated work or claim unfinished features are complete.
- Review staged files for secrets and student data before every commit. Run checks appropriate to the change and record actual results and unresolved limitations. Documentation-only changes require diff review, not an unnecessary application test run.
- Push completed, reviewed checkpoints to the appropriate development branch and keep its pull request title, description and validation evidence aligned with the current scope. If a push is blocked, report what remains local. Do not claim work is backed up until the push is verified.
- Update the project plan and relevant implementation documentation in the same checkpoint. Distinguish proposed, implemented, tested and released work; record remaining work for the next agent.
- Coordinate parallel agents through one integration owner for staging, commits and pushes in a shared working tree. Do not stage another agent's unfinished files or overwrite their changes.
- Preserve published history: use follow-up commits for corrections; do not amend published commits, force-push or move published tags without explicit authorization.
- Use commit IDs for development checkpoints. Assign intentional semantic version numbers and matching immutable tags to approved releases, with release notes describing changes, checks and known limitations. Do not label ordinary development checkpoints as production releases or bump versions for every commit. (Stale as of 2026-12-17: the last tag named in any receipt is `v0.1.0-onboarding.19` of 2026-10-25, and no tag is recorded since; `git tag` was not run. Whether tagging stopped on purpose is the owner's call.)
- Version control does not authorize merging into a deploying branch, publishing a release or deploying production. Existing main/GitHub Pages and production approval boundaries remain in force; for merges, see the merge rule in [CLAUDE.md](../CLAUDE.md#roles-and-standing-oks).

## Parallel sessions

Several Claude Code and Codex sessions may work at the same time. `C:\dev\denham-venom\student-status-app` is the shared checkout: its branch and working tree belong to every session in it, so a branch switch there moves all of them and a stash, reset or restore there destroys their uncommitted edits. Since November 11, 2026 (owner decision), the guard asks the owner for approval before such Git commands in the shared checkout; Convex deploy and sync checks still block.

### One worktree per feature

```
cd C:\dev\denham-venom\student-status-app
git fetch origin
git worktree add ../wt-<feature> -b feat/<feature> origin/main
cd ../wt-<feature>
bun install --frozen-lockfile
```

Copy the ignored `.env.local` from the shared checkout only if the worktree needs the development backend. Claude Code worktrees under `.claude/worktrees/` count as separate worktrees too. After the branch is merged: `git worktree remove ../wt-<feature>`, then `git branch -d feat/<feature>`. Helper worktrees can start at an old commit: briefs must say to verify the base or reset it to `origin/main`. Retarget stacked PRs to main before deleting their base branch, otherwise GitHub closes them and refuses to retarget or reopen.

In the shared folder, read-only Git commands, `git worktree add/list/remove`, and staging your own explicit paths (when the owner assigned work there) are fine. Do not run `git checkout` (including `-b` and `-- <file>`), `git switch`, `git stash`, `git reset --hard`, `git restore` or `git clean` there.

### Development Convex sync

`convex dev` (also `--once`, `bun run dev:backend` and `start.ps1 -Mode Dev`) uploads the entire working-tree `convex/` folder to the development deployment and replaces whatever was synced last, including another feature's functions or another session's uncommitted edits. Before a sync:

1. Work in your own worktree and commit there; `git status --porcelain` must be empty.
2. `git fetch origin`, then rebase or merge `origin/main` so the branch includes current main. On Windows prefer merging `origin/main` instead of a multi-step rebase: file locks can break a rebase midway.
3. Announce the target deployment (from `.env.local`) to the owner and other sessions; only one sync runs at a time.
4. Expect the next session's sync to replace yours; re-sync before relying on the backend again.

### Production releases

Only with the owner's explicit approval each time, one feature at a time. A merge that leaves every published app and the backend unchanged is not a release; the merge rule in [CLAUDE.md](../CLAUDE.md#roles-and-standing-oks) covers it.

1. The owner approves and the PR is merged into main on GitHub.
2. Update a clean main checkout. A dedicated release worktree works well: create it once with `git worktree add ../wt-release main` (Git refuses if main is checked out in another worktree), then `cd ../wt-release; git pull --ff-only` before every release.
3. Run `bunx convex deploy` there; HEAD must equal `origin/main` and the tree must be clean. `wt-release` has no `.env.local`, so the deploy needs `--env-file .env.release-production`; the full recipe (dry run first, then deploy, then `function-spec`) is in [DEPLOYMENT.md](DEPLOYMENT.md#production-deploy-recipe).
4. Notify the other sessions; each rebases or merges `origin/main` before its next development sync.

Never deploy a feature branch: production would lose every function that other merged features shipped.

### Guard hook (Claude Code)

The parallel-work guard hook is a safety net, not authority. What it blocks, what it asks, its overrides (`STUDENT_STATUS_GUARD_NO_ASK`, `STUDENT_STATUS_SHARED_CHECKOUT`), what it does not cover and the self-test are in [PARALLEL_WORK_GUARD.md](PARALLEL_WORK_GUARD.md).

## Continuous integration

`.github/workflows/check.yml` ("Check") runs on every `pull_request` and on `push` to `main`, with `contents: read` and a concurrency group that cancels in-progress PR runs. One job `check` on ubuntu-latest (30 minutes) sets `VITE_CONVEX_URL=https://placeholder.convex.cloud` and `CI=true`. Steps: checkout (SHA-pinned, no credentials), `oven-sh/setup-bun` 1.4.3 (SHA-pinned), `bun install --frozen-lockfile`, `bun run check`, `bun run check:timeclock`, `bun run check:media`. It does not run the `cloudflare:*` dry-runs, the `tools/assistant-mcp` tests or any browser check. Media tests run twice, because the root `vitest run` includes `apps/media` and `check:media` runs them again. The workflow notes that `feeBulk`, `wholeTeam` and `bulkInvites` can time out on a busy local machine but passed on GitHub's runner. See TESTING.md.


