# Parallel work guard (Claude Code hook)

The guard is a safety net, not authority. The rules live in CLAUDE.md §Git and releases and in [REPOSITORY.md](REPOSITORY.md) (Parallel sessions). The hook only catches some mistakes. Production still needs the owner's OK each time.

## What is registered

`.claude/settings.json` registers `.claude/hooks/parallel-work-guard.mjs` (Node built-ins only) as a `PreToolUse` hook. The matcher is `Bash|PowerShell`, the command is `node` with args `${CLAUDE_PROJECT_DIR}/.claude/hooks/parallel-work-guard.mjs`, the timeout is 30 s and the status message is "Checking parallel-work rules". It reads the tool call from stdin. Edit, Write and NotebookEdit tool calls are not guarded.

It follows `cd`, `chdir`, `pushd`, `Set-Location`, `sl`, `Push-Location`, `git -C`, `--work-tree`, nested shells (`bash`, `sh`, `zsh`, `dash`, `pwsh`, `powershell`, `cmd` with `-c`, `-lc`, `-command`, `/c`, `/k`) and `package.json` scripts for `bun`, `npm`, `pnpm` and `yarn` (`run`, `--cwd`, `--prefix`, `--dir`, `-C`). It strips heredoc bodies and PowerShell here-strings and honours quotes. `MAX_DEPTH` is 4 for nested shells and scripts. A `cd` target that contains `$` or `%` cannot be resolved: the hook warns and checks from the previous directory. Non-git directories are allowed with a warning. It recognizes the Convex CLI through `npx`, `bunx`, `pnpx`, `pnpm`, `yarn`, `npm`, `bun`, `x`, `exec`, `dlx`, `run`, `node` or `node_modules/convex`.

For the Convex checks (not the Git rules) it also looks past:

- PowerShell assignments (`$name = ...`, including a typed variable).
- `timeout`, `nice`, `stdbuf`, `setsid` and `env` with their options.
- Shell words in front of a command: `if`, `elif`, `while`, `until`, `try`, `catch`, `finally` and `!`.
- Launcher options that take a value, such as `bun --cwd`, `npm --prefix`, `pnpm -C` or `npx --package`.
- Arguments that a package-script call passes on to its script (with `npm`, only those after `--`).

It also reads `cmd //c` and `//k` (how Git Bash writes `/c` and `/k`) and commands inside `$( )` in double quotes. Single quotes and an escaped `$` stay plain text.

When a launcher option names a folder, both the current folder and the named one must pass. Some forms, such as `bun --cwd=DIR x`, do not move the command there. `env -C` does move it, so its folder is the one checked.

## When `convex dev` counts as production

`convex dev` follows the deploy rule, with the same message, when any of these points at production (names as in Convex 1.48.0):

- `--prod`.
- `--deployment` or `--deployment-name` set to `prod`, `production`, a `prod:` value or the production deployment name, `amicable-eel-413`.
- `--url` containing that name, or `--admin-key` with a production key.
- `CONVEX_DEPLOYMENT` set to a `prod:` value or that name, or a production key in `CONVEX_DEPLOY_KEY` or `CONVEX_DEPLOYMENT_TOKEN`: set on the command, with `env` or `export`, or with `$env:` earlier in the same command. `unset NAME`, `Remove-Item Env:NAME` and `$env:NAME = $null` clear it again.
- `convex deployment select` of a production deployment earlier in the same command.
- A file given to `--env-file` with production in one of those three names. A file that cannot be read counts as production when its name contains `prod`.
- The folder's `.env.local`, then `.env`, unless the command names a target another way. When only `CONVEX_DEPLOYMENT` is set on the command, a production key in these files still counts.

A production key starts with `prod:` or has no type prefix. In env files the hook looks only at those three names and never prints their values. The values of `--admin-key` and `--override-auth-password` are shown as `***` in messages.

Option spellings accepted: `--opt=value`, abbreviated long options (`--ha`), bundled short flags (`-fdn`, `-SW`), and `-Mode:Dev`, `-Mode=Dev`, `-M Dev` (also `-Mo`, `-Mod`) or a positional `Dev` for `start.ps1`.

## What it blocks (exit 2, reason shown to Claude)

- `convex deploy`, or `convex dev` aimed at production, anywhere other than a clean `main` whose HEAD equals the local `origin/main` ref. Needs a local `refs/remotes/origin/main`. The hook does not fetch: run `git fetch origin` first. When HEAD differs from `origin/main` it gives one of three reasons: "HEAD is behind origin/main; run `git pull --ff-only` on main", "HEAD has commits that are not on origin/main; merge the PR on GitHub first, then pull main" or "HEAD has diverged from origin/main". The message restates: owner approval every time; merge PR, then pull main, deploy main, notify; never deploy a feature branch. A direct `convex deploy` from a worktree on `main` with a clean up-to-date tree passes: that is the intended release path (for example `wt-release`).
- `convex dev` not aimed at production, `bun run dev:backend` (and any package script that expands to them) or `start.ps1 -Mode Dev` with a non-empty `git status --porcelain`, or on a branch that does not contain the local `origin/main` (a missing `origin/main` ref only warns). The message: sync only from your own worktree with a clean tree, announce the target deployment, one sync at a time, expect to replace the last sync.

## What it asks (exit 0 with `permissionDecision: "ask"` JSON)

Only in the shared checkout, `C:/dev/denham-venom/student-status-app`. Other worktrees, including `wt-*` and `wt-release`, are never treated as shared. The Git commands are: `git checkout` (with `--` or a file restore; `-b`/`-B`/`--orphan` new branch; otherwise a branch switch; bare `git checkout` is allowed), `git switch`, `git stash` (except `list`/`show`), `git reset --hard|--merge|--keep` (abbreviations accepted), `git restore` (except `--staged` only) and `git clean` (except dry runs).

Claude Code shows the owner the exact command, up to 20 changed or untracked paths (`MAX_LISTED_PATHS`) and a label for each: "same as main", "older version, already in main's history" (the file's blob appears among the blobs main has had for that path) or "NOT in main's history" (untracked files always get this one). The check has a 20000 ms budget (`LIST_BUDGET_MS`) inside the 30 s hook timeout. Paths still unchecked get "not checked" (when under 1 s remains). If a Convex deploy or sync check also fails, the call is blocked. Blocks outrank asks.

Since November 11, 2026 (owner decision) these Git rewrites ask instead of block. The block message suggests `git fetch origin && git worktree add ../wt-<feature> -b feat/<feature> origin/main`, then running Git in `../wt-<feature>`; "To restore one of YOUR files, ask the owner first."

## Overrides and permission modes

- `STUDENT_STATUS_GUARD_NO_ASK=1` turns the ask into a block, for a harness that cannot show prompts.
- `STUDENT_STATUS_SHARED_CHECKOUT` overrides which folder counts as the shared checkout (default `C:/dev/denham-venom/student-status-app`), for example from the Linux-mounted remote shell. Paths compare case-insensitively; backslashes and trailing slashes are normalized; MSYS paths (`/c/...`, `/mnt/c`, `/cygdrive/c`) are converted on Windows.
- If the hook input's `permission_mode` is `bypassPermissions` or `dontAsk`, an ask might be approved without the owner seeing it, so the rule blocks (exit 2) and says so. Run the command yourself or use a default-mode session. A missing mode still asks. This matters for PandaCode and subagent runs that use those modes.

## What it does not cover

- Convex: `convex logs`, `function-spec`, `codegen`, `run`, `env`, `import` and other commands besides `deploy` and `dev` are never blocked, with or without `--prod` or a production env file.
- Convex `deploy` and `dev` that the hook cannot read from the command text: a command, folder, target or key held in a variable or built while the command runs; other wrapper or launch tools; a second command inside a one-line `{ }` block; and variables set outside this one tool call (for example in the session's own environment). The hook reads commands as written and does not work out which branches will run.
- Wrangler: a real `wrangler deploy` (dry runs are fine).
- Git: `git pull`, `merge`, `rebase`, `fetch`, `commit`, `push`, `cherry-pick`, `branch -f`/`-D`, `update-ref`, `worktree remove`, `reset --soft|--mixed`. `git fetch` and `git worktree add|list|remove` are allowed on purpose. The shared checkout can still be moved by `git pull` or `git merge` without a prompt.
- Tools other than Bash and PowerShell. Codex and other tools do not run Claude Code hooks, and PandaCode workers on other runtimes skip it, so the rules apply by hand.
- It cannot check owner approval or deployment announcements.
- It fails open: unparseable stdin, a missing `tool_input.command`, any `evaluate()` error or a top-level hook error exit 0 with a `[parallel-work-guard] warning:` line. Block exit code is 2 with stderr.

## Where the hook runs from

- A session uses the hook settings of the folder it was started in, and the repository's settings find the script under `${CLAUDE_PROJECT_DIR}`. `.gitignore` keeps `.claude/` ignored except `.claude/settings.json` and `.claude/hooks/`, so a session started inside another worktree gets the hook once those files are committed and the worktree's branch includes them. A session rooted in an old `wt-*` that predates the hook (added November 7-11) has none unless the root settings apply. Start sessions from `C:\dev\denham-venom` so the root hook applies.
- Sessions started in `C:\dev\denham-venom` use `C:\dev\denham-venom\.claude\settings.json` (outside this repository). Since December 24, 2026 (owner decision) it runs `node C:/dev/denham-venom/wt-release/.claude/hooks/parallel-work-guard.mjs` by absolute path (same matcher, timeout 30); before that it ran the shared checkout's old copy. `wt-release` stays on `main`, so a hook change on main takes effect there once `wt-release` is pulled. Pull it after merging a hook change; do not wait for the next release. If `wt-release` is missing, or is on another branch without the file, the check does not run and stops nothing.
- venom-media and venom-site have no hook.

## Tests

`.claude/hooks/parallel-work-guard.test.ts` runs the real hook as a child process against throwaway Git repositories, with no network. `bun run test`, and so the GitHub check, includes it. To run it alone:

```
bunx vitest run .claude/hooks
```

Add a case there when the hook changes.

## Self-test

Pipe a sample payload. Exit code 2 means blocked; an ask prints JSON and exits 0:

```
echo '{"cwd":"C:/dev/denham-venom/student-status-app","tool_name":"Bash","tool_input":{"command":"git stash"}}' | node .claude/hooks/parallel-work-guard.mjs; echo $?
```

## Original wording (moved verbatim from REPOSITORY.md)

Kept so the first documented wording is not lost; the sections above restate it with added detail.

`.claude/settings.json` registers `.claude/hooks/parallel-work-guard.mjs` (Node built-ins only) as a `PreToolUse` hook for the Bash and PowerShell tools. It reads the tool call from stdin, follows `cd`/`Set-Location`, `git -C`, nested `bash -c`/`pwsh -Command` and `package.json` scripts, and blocks the call (exit 2, reason shown to Claude) for the first two rules below. The Git rule asks the owner for approval instead (see below).

- `convex deploy` runs anywhere other than a clean `main` whose HEAD equals the local `origin/main` ref. The hook does not fetch; run `git fetch origin` first.
- `convex dev`, `bun run dev:backend` or `start.ps1 -Mode Dev` runs with a non-empty `git status --porcelain`, or on a branch that does not contain the local `origin/main`.
- `git checkout`, `git switch`, `git stash` (except `list`/`show`), `git reset --hard|--merge|--keep`, `git restore` (except `--staged` only) or `git clean` (except dry runs) targets the shared checkout. Other worktrees are not affected. This rule does not block: the hook returns `permissionDecision: "ask"`, and Claude Code shows the owner the exact command, up to 20 changed or untracked paths and a label for each: "same as main", "older version, already in main's history" (the file's blob appears among the blobs main has had for that path) or "NOT in main's history" (untracked files always get this one). If checking takes about 20 seconds, the remaining paths are marked "not checked". If a Convex deploy or sync check also fails, the call is blocked.

Option checks accept the spellings Git and PowerShell accept: `--opt=value`, abbreviated long options (`--ha`), bundled short flags (`-fdn`, `-SW`), and `-Mode:Dev`, `-Mode=Dev`, `-M Dev` or a positional `Dev` for `start.ps1`.

It fails open (exit 0 with a warning) on unparseable input or internal errors. It cannot check owner approval or deployment announcements, and Codex or other tools do not run Claude Code hooks, so the rules above still apply by hand. Claude Code worktrees keep using the shared checkout's hook. (This sentence, and "the same script" below, are out of date since 2026-12-24: see "Where the hook runs from" above.) `.gitignore` keeps `.claude/` ignored except `.claude/settings.json` and `.claude/hooks/`, so sessions started inside another worktree get the hook once those files are committed and that worktree's branch includes them. Sessions started in the enclosing `C:\dev\denham-venom` folder use `C:\dev\denham-venom\.claude\settings.json` (outside this repository), which runs the same script by absolute path. Set `STUDENT_STATUS_SHARED_CHECKOUT` to override the shared path (for example, from the Linux-mounted remote shell). If the hook input's `permission_mode` is `bypassPermissions` or `dontAsk`, the prompt might be approved without the owner seeing it, so the Git rule blocks (exit 2) and says so; a missing mode still asks. Set `STUDENT_STATUS_GUARD_NO_ASK=1` to make the Git rule block (exit 2) instead of asking, for a harness that cannot show prompts. Check the hook by piping a sample payload; exit code 2 means blocked, and an ask prints JSON and exits 0:

(The sample payload is under Self-test above.)
