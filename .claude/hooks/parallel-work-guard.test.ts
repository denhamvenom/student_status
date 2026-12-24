// @vitest-environment node
// Runs the real hook as a child process, with the tool call as JSON on stdin, against throwaway Git
// repositories in a temp folder. Nothing in a command is ever executed: the hook only reads it.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HOOK = fileURLToPath(new URL('./parallel-work-guard.mjs', import.meta.url));
// Stands in for a secret. It must never show up in anything the hook prints.
const SECRET = 'not-a-real-secret-5150';

let root = '';
let env: NodeJS.ProcessEnv = {};

// Repositories: clean (main equal to origin/main), feature (clean branch ahead of main), behind (main
// older than origin/main), dirty (main with an untracked file), shared (the stand-in shared checkout),
// and two clean feature branches whose ignored .env.local points at production: linked (by deployment)
// and keyed (by deploy key).
type Repo = 'clean' | 'feature' | 'behind' | 'dirty' | 'shared' | 'linked' | 'keyed' | 'plain';

const ENV_FILES: Record<string, string> = {
  'prod.env': 'CONVEX_DEPLOYMENT=prod:some-name-1 # team: t, project: p\n',
  'named.env': '# comment\nCONVEX_DEPLOYMENT="amicable-eel-413"\n',
  'key.env': `export CONVEX_DEPLOY_KEY='prod:amicable-eel-413|${SECRET}'\r\n`,
  'dev.env': `CONVEX_DEPLOYMENT=dev:third-bandicoot-18 # team: t, project: prod\nVITE_CONVEX_URL=https://amicable-eel-413.convex.cloud\n`,
  'devkey.env': `CONVEX_DEPLOY_KEY=dev:third-bandicoot-18|${SECRET}\n`,
  'prod-named-but-dev.env': 'CONVEX_DEPLOYMENT=dev:third-bandicoot-18\n',
  'no-target.env': 'VITE_CONVEX_URL=https://example.invalid\n',
  'token.env': `CONVEX_DEPLOYMENT_TOKEN=prod:amicable-eel-413|${SECRET}\n`,
  'devtoken.env': `CONVEX_DEPLOYMENT_TOKEN=dev:third-bandicoot-18|${SECRET}\n`,
};

function git(cwd: string, ...args: string[]) {
  execFileSync('git', ['-C', cwd, ...args], { env, stdio: 'pipe' });
}

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'guard-test-')));
  const emptyConfig = path.join(root, 'gitconfig');
  writeFileSync(emptyConfig, '');
  env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: root };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'STUDENT_STATUS_GUARD_NO_ASK']) delete env[name];
  env.STUDENT_STATUS_SHARED_CHECKOUT = path.join(root, 'shared');

  const clean = path.join(root, 'clean');
  mkdirSync(clean);
  git(clean, 'init', '--quiet');
  git(clean, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(clean, 'config', 'user.name', 'Test');
  git(clean, 'config', 'user.email', 'test@example.invalid');
  git(clean, 'config', 'core.autocrlf', 'false');
  writeFileSync(path.join(clean, '.gitignore'), '.env*\n');
  writeFileSync(path.join(clean, 'package.json'), JSON.stringify({ scripts: { 'dev:backend': 'convex dev', dev: 'vite', release: 'convex deploy' } }));
  git(clean, 'add', '.');
  git(clean, 'commit', '--quiet', '-m', 'base');
  git(clean, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

  const copy = (name: Repo) => {
    const dir = path.join(root, name);
    cpSync(clean, dir, { recursive: true });
    return dir;
  };
  const commit = (dir: string) => {
    writeFileSync(path.join(dir, 'next.txt'), 'next\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '--quiet', '-m', 'next');
  };
  const feature = copy('feature');
  git(feature, 'checkout', '--quiet', '-b', 'feat/x');
  commit(feature);
  const behind = copy('behind');
  commit(behind);
  git(behind, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(behind, 'reset', '--quiet', '--hard', 'HEAD~1');
  writeFileSync(path.join(copy('dirty'), 'untracked.txt'), 'x\n');
  writeFileSync(path.join(copy('shared'), 'untracked.txt'), 'x\n');
  const linked = path.join(root, 'linked');
  cpSync(feature, linked, { recursive: true });
  writeFileSync(path.join(linked, '.env.local'), 'CONVEX_DEPLOYMENT=prod:amicable-eel-413\n');
  const keyed = path.join(root, 'keyed');
  cpSync(feature, keyed, { recursive: true });
  writeFileSync(path.join(keyed, '.env.local'), `CONVEX_DEPLOY_KEY=prod:amicable-eel-413|${SECRET}\n`);

  mkdirSync(path.join(root, 'plain'));
  mkdirSync(path.join(root, 'envs'));
  for (const [name, body] of Object.entries(ENV_FILES)) writeFileSync(path.join(root, 'envs', name), body);
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

type Result = { code: number | null; stdout: string; stderr: string };

function run(input: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

// allow: exit 0 and nothing on stdout. deploy / sync / rewrite: blocked (exit 2) by that rule.
// ask: exit 0 with a permission prompt for the owner. held: blocked or asked, by any rule.
type Outcome = 'allow' | 'deploy' | 'sync' | 'rewrite' | 'ask' | 'held';
const BLOCK_TEXT = {
  deploy: 'is a PRODUCTION Convex deploy',
  sync: 'synchronizes the development Convex deployment',
  rewrite: 'Several sessions work in this folder',
};

type Case = [from: Repo, command: string, outcome: Outcome];

async function check(from: Repo, command: string, outcome: Outcome, mode = 'default') {
  const result = await run(JSON.stringify({ cwd: path.join(root, from), permission_mode: mode, tool_name: 'Bash', tool_input: { command } }));
  const seen = `exit ${result.code}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`;
  expect(seen).not.toContain(SECRET);
  if (outcome === 'allow') expect({ code: result.code, stdout: result.stdout }, seen).toEqual({ code: 0, stdout: '' });
  else if (outcome === 'held') {
    expect(result.code === 2 || result.stdout.includes('"permissionDecision":"ask"'), seen).toBe(true);
  } else if (outcome === 'ask') {
    expect(result.code, seen).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  } else {
    expect(result.code, seen).toBe(2);
    expect(result.stderr, seen).toContain(BLOCK_TEXT[outcome]);
  }
}

const table = (title: string, cases: Case[]) =>
  describe(title, () => {
    it.concurrent.each(cases)('%s: %s -> %s', (from, command, outcome) => check(from, command, outcome), 30_000);
  });

// ---------- behaviour that already held, kept so later edits cannot break it ----------

table('deploy rule', [
  ['clean', 'bunx convex deploy', 'allow'],
  ['clean', 'bunx convex deploy --dry-run', 'allow'],
  ['clean', 'bun run release', 'allow'],
  ['feature', 'bunx convex deploy', 'deploy'],
  ['feature', 'bunx convex deploy --dry-run', 'deploy'],
  ['feature', 'bun run release', 'deploy'],
  ['behind', 'npx convex deploy', 'deploy'],
  ['dirty', 'convex deploy -y', 'deploy'],
  ['clean', 'cd ../feature && bunx convex deploy', 'deploy'],
  ['feature', 'cd ../clean && bunx convex deploy', 'allow'],
  ['feature', 'bash -c "bunx convex deploy"', 'deploy'],
  ['feature', 'pwsh -Command "bunx convex deploy"', 'deploy'],
  ['feature', '[void](bunx convex deploy)', 'deploy'],
  ['plain', 'bunx convex deploy', 'allow'],
]);

table('development sync rule', [
  ['feature', 'bunx convex dev --once', 'allow'],
  ['clean', 'bun run dev:backend', 'allow'],
  ['behind', 'bunx convex dev', 'sync'],
  ['dirty', 'bun run dev:backend', 'sync'],
  ['dirty', './start.ps1 -Mode Dev', 'sync'],
  ['dirty', 'bun run dev', 'allow'],
]);

table('shared checkout Git rules', [
  ['shared', 'git status', 'allow'],
  ['shared', 'git commit -m "convex deploy"', 'allow'],
  ['shared', 'git stash', 'ask'],
  ['shared', 'env FOO=1 git reset --hard', 'ask'],
  ['feature', 'git stash', 'allow'],
]);

describe('input and modes', () => {
  it('blocks a Git rewrite when the session may not show prompts', () => check('shared', 'git stash', 'rewrite', 'bypassPermissions'));
  it.each(['not json', '{}', '{"tool_input":{"command":""}}'])('allows unusable input %s', async (input) => {
    const result = await run(input);
    expect(result).toMatchObject({ code: 0, stdout: '' });
  });
});

// ---------- commands that were held before the guard learned more spellings ----------

// Each was blocked or asked about by the earlier hook (commit 9ed7d47). Some are odd or would not do
// what they look like; they are listed so that no later change quietly lets one through.
const heldIn = (from: Repo, commands: string[]) => commands.map((command): Case => [from, command, 'held']);

table('held before, held still', [
  ...heldIn('feature', [
    'bunx convex deploy',
    'npx convex@latest deploy',
    'pnpm convex deploy',
    'yarn convex deploy',
    'bun x convex deploy',
    'npm exec -- convex deploy',
    'node node_modules/convex/bin/main.js deploy',
    'CI=1 bunx convex deploy',
    'env CI=1 bunx convex deploy',
    'env -i bunx convex deploy',
    'env -C x convex deploy',
    'env -C ../run convex deploy',
    'env -u convex deploy',
    'sudo bunx convex deploy',
    'time bunx convex deploy',
    'nohup bunx convex deploy',
    '! bunx convex deploy',
    '{ bunx convex deploy; }',
    'if true; then bunx convex deploy; fi',
    'for x in 1; do bunx convex deploy; done',
    'echo $(bunx convex deploy)',
    'bunx convex deploy 2>&1 | tail -5',
    'bun release',
    'npm run release',
    'pnpm release',
    'yarn run release',
    'cmd /c bunx convex deploy',
    'cmd //c bash -c "bunx convex deploy"',
    'powershell -Command "bunx convex deploy"',
    'npx --package convex convex deploy',
    'npx -p convex@1.48.0 convex deploy',
    'yarn -p convex convex deploy',
    'bun --cwd=../clean x convex deploy',
    'bunx --cwd=../clean convex deploy',
    'bun --cwd x convex deploy',
    'pnpm -C convex deploy',
    'bun run --cwd convex deploy',
  ]),
  ...heldIn('dirty', [
    'bunx convex dev',
    'bun dev:backend',
    'npm run dev:backend',
    'bun run --cwd convex dev',
    'bunx --cwd=../clean convex dev',
    'pwsh -File ./start.ps1 -Mode:Dev',
  ]),
  ...heldIn('behind', ['bunx convex deploy', 'bunx convex dev --once']),
  ['clean', 'cd ../feature && bunx convex deploy', 'held'],
  ...heldIn('shared', [
    'git checkout main',
    'git switch main',
    'git stash',
    'git reset --hard',
    'git restore .',
    'git clean -fd',
    'git -C . stash',
    'bash -c "git stash"',
    'time git stash',
    '! git stash',
    'cd . && git stash',
    'git stash 2>&1 | tail',
    'cmd //c powershell -Command "git stash"',
  ]),
]);

table('release and everyday commands stay allowed', [
  ['clean', 'bunx convex deploy --env-file .env.release-production --dry-run', 'allow'],
  ['clean', 'bunx convex deploy --env-file .env.release-production --yes', 'allow'],
  ['feature', 'bun run test', 'allow'],
  ['feature', 'bunx convex codegen', 'allow'],
  ['shared', 'git status', 'allow'],
]);

// The Git rules do not look through the newer spellings.
table('Git rules unchanged', [
  ['shared', '$r = git stash', 'allow'],
  ['shared', 'timeout 5 git stash', 'allow'],
  ['shared', 'if git stash; then echo ok; fi', 'allow'],
  ['shared', 'cmd //c "git stash"', 'allow'],
  ['shared', 'r="$(git stash)"', 'allow'],
]);

// ---------- `convex dev` aimed at production follows the deploy rule ----------

const PRODUCTION_DEV = [
  'bunx convex dev --once --prod',
  'bunx convex dev --prod',
  'bunx convex dev --configure existing --prod',
  'bunx convex dev --deployment prod --once',
  'bunx convex dev --deployment=production',
  'bunx convex dev --deployment prod:some-name-1',
  'bunx convex dev --deployment amicable-eel-413',
  'bunx convex dev --deployment team:project:prod',
  'bunx convex dev --deployment-name amicable-eel-413',
  'bunx convex dev --url https://amicable-eel-413.convex.cloud',
  `bunx convex dev --admin-key "prod:amicable-eel-413|${SECRET}"`,
  'CONVEX_DEPLOYMENT=prod:amicable-eel-413 bunx convex dev',
  'CONVEX_DEPLOYMENT=amicable-eel-413 bunx convex dev',
  `CONVEX_DEPLOY_KEY='prod:amicable-eel-413|${SECRET}' bunx convex dev`,
  `CONVEX_DEPLOYMENT_TOKEN='prod:some-name-1|${SECRET}' bunx convex dev`,
  'env CONVEX_DEPLOYMENT=prod:some-name-1 bunx convex dev',
  'export CONVEX_DEPLOYMENT=prod:some-name-1 && bunx convex dev',
  "$env:CONVEX_DEPLOYMENT = 'prod:some-name-1'; bunx convex dev",
  '$env:CONVEX_DEPLOYMENT="prod:some-name-1"\nbunx convex dev',
  `$env:CONVEX_DEPLOY_KEY = 'prod:some-name-1|${SECRET}'; bunx convex dev`,
  'CONVEX_DEPLOYMENT=prod:some-name-1 bash -c "bunx convex dev"',
  'CONVEX_DEPLOYMENT=prod:some-name-1 bun run dev:backend',
  'bun run dev:backend --prod',
  'bun run dev:backend -- --prod',
  'bun dev:backend --prod',
  'npm run dev:backend -- --prod',
  'bun run dev:backend --env-file ../envs/prod.env',
  'bun --env-file=../envs/prod.env run dev:backend',
  'bunx convex dev --env-file ../envs/prod.env',
  'bunx convex dev --env-file=../envs/named.env',
  'bunx convex dev --env-file ../envs/key.env',
  'bunx convex dev --env-file ../envs/missing-production.env',
  'timeout 60 bunx convex dev --prod',
  'bunx convex dev --env-file ../envs/token.env',
  'bunx convex deployment select prod && bunx convex dev --once',
  'bunx convex deployment select amicable-eel-413; bun run dev:backend',
  `bunx convex dev --prod --override-auth-password "${SECRET}"`,
  `bunx convex dev --prod --override-auth-password=${SECRET}`,
  `bunx convex dev --prod --admin-key '' "${SECRET}"`,
  `bunx convex dev --prod --admin-key= "${SECRET}"`,
  // Clearing some other variable leaves the production one in place.
  'export CONVEX_DEPLOYMENT=prod:some-name-1; unset CI; bunx convex dev',
  "$env:CONVEX_DEPLOYMENT='prod:some-name-1'; Remove-Item Env:CI; bunx convex dev",
  'r="$(bunx convex dev --prod)"',
  'if ! bunx convex dev --prod; then echo no; fi',
];

table('dev aimed at production, from a feature branch', PRODUCTION_DEV.map((command): Case => ['feature', command, 'deploy']));

table('dev aimed at production', [
  ['clean', 'bunx convex dev --once --prod', 'allow'],
  ['clean', 'bunx convex dev --env-file ../envs/prod.env', 'allow'],
  ['dirty', 'bunx convex dev --prod', 'deploy'],
  // Without any option, .env.local decides where `convex dev` pushes.
  ['linked', 'bunx convex dev', 'deploy'],
  ['linked', 'bun run dev:backend', 'deploy'],
  ['feature', 'cd ../linked && bunx convex dev --once', 'deploy'],
  ['linked', 'bun --env-file=../envs/no-target.env x convex dev', 'deploy'],
  // Naming a development target replaces .env.local.
  ['linked', 'bunx convex dev --env-file ../envs/dev.env', 'allow'],
  ['linked', 'CONVEX_DEPLOYMENT=dev:third-bandicoot-18 bunx convex dev', 'allow'],
  // A deploy key in .env.local still counts when only the deployment is set on the command.
  ['keyed', 'bunx convex dev', 'deploy'],
  ['keyed', 'CONVEX_DEPLOYMENT=dev:third-bandicoot-18 bunx convex dev', 'deploy'],
  ['keyed', `CONVEX_DEPLOY_KEY='dev:third-bandicoot-18|${SECRET}' bunx convex dev`, 'allow'],
  // A variable that was cleared again no longer replaces .env.local.
  ['linked', 'export CONVEX_DEPLOYMENT=dev:third-bandicoot-18; unset CONVEX_DEPLOYMENT; bunx convex dev', 'deploy'],
  ['linked', "$env:CONVEX_DEPLOYMENT='dev:third-bandicoot-18'; Remove-Item Env:CONVEX_DEPLOYMENT; bunx convex dev", 'deploy'],
  ['linked', '$env:CONVEX_DEPLOYMENT = $null; bunx convex dev', 'deploy'],
  ['feature', 'export CONVEX_DEPLOYMENT=prod:some-name-1; unset CONVEX_DEPLOYMENT; bunx convex dev', 'allow'],
  ['feature', "$env:CONVEX_DEPLOYMENT='prod:some-name-1'; Remove-Item -Path Env:\\CONVEX_DEPLOYMENT; bunx convex dev", 'allow'],
  ['feature', "$env:CONVEX_DEPLOYMENT='prod:some-name-1'; $env:CONVEX_DEPLOYMENT=$null; bunx convex dev", 'allow'],
]);

table('dev not aimed at production keeps the development rule', [
  ['feature', 'bunx convex dev --env-file ../envs/dev.env', 'allow'],
  ['feature', 'bunx convex dev --env-file ../envs/devkey.env', 'allow'],
  ['feature', 'bunx convex dev --env-file ../envs/prod-named-but-dev.env', 'allow'],
  ['feature', 'bunx convex dev --env-file ../envs/missing.env', 'allow'],
  ['feature', 'bunx convex dev --deployment dev', 'allow'],
  ['feature', 'bunx convex dev --deployment dev/prod-fix', 'allow'],
  ['feature', 'CONVEX_DEPLOYMENT=dev:third-bandicoot-18 bunx convex dev', 'allow'],
  ['feature', 'bunx convex dev --start "vite --prod"', 'allow'],
  ['feature', 'CONVEX_DEPLOYMENT=prod:some-name-1 echo ok; bunx convex dev', 'allow'],
  ['feature', 'bunx convex dev --env-file ../envs/devtoken.env', 'allow'],
  ['feature', 'bunx convex deployment select dev && bunx convex dev --once', 'allow'],
  ['feature', 'bunx convex deployment select prod && bunx convex deployment select dev && bunx convex dev', 'allow'],
  ['behind', 'bunx convex dev --env-file ../envs/dev.env', 'sync'],
  ['dirty', 'timeout 60 bunx convex dev', 'sync'],
]);

// ---------- deploy and dev behind a wrapper are recognised ----------

const WRAPPED_DEPLOY = [
  '$r = bunx convex deploy',
  '$r=bunx convex deploy',
  '$null = bunx convex deploy',
  '$script:out += bunx convex deploy',
  '[string]$r = bunx convex deploy',
  '$r = timeout 60 bunx convex deploy',
  '$env:CI = bunx convex deploy --yes',
  'timeout 60 bunx convex deploy',
  'timeout -k 5 --signal=KILL 2m bunx convex deploy',
  'timeout --preserve-status -s TERM 60s bunx convex deploy',
  'nice bunx convex deploy',
  'nice -n 10 bunx convex deploy',
  'stdbuf -oL -e 0 bunx convex deploy',
  'env -u CI FOO=1 bunx convex deploy',
  'nohup timeout 60 env FOO=1 bunx convex deploy',
  'setsid bunx convex deploy',
  'timeout 60 bash -c "bunx convex deploy"',
  'timeout 60 bun run release',
  'npx --package typescript convex deploy',
  'npx -p typescript convex deploy',
  'pnpm --filter app exec convex deploy',
  'yarn -p typescript convex deploy',
  'timeout $T bunx convex deploy',
  'timeout "${LIMIT}" bunx convex deploy',
  'timeout .5m bunx convex deploy',
  // cmd's `/c` as Git Bash writes it.
  'cmd //c "bunx convex deploy"',
  'cmd //k "bunx convex deploy"',
  // Shell words in front of the command.
  'try { bunx convex deploy } catch { }',
  'try { echo ok }\ncatch { bunx convex deploy }',
  'if ! bunx convex deploy; then echo no; fi',
  'if bunx convex deploy; then echo ok; fi',
  'if false; then echo; elif bunx convex deploy; then echo; fi',
  'until bunx convex deploy; do sleep 1; done',
  'while ! bunx convex deploy; do sleep 1; done',
  // A command substitution inside double quotes still runs.
  'r="$(bunx convex deploy 2>&1)"',
  'echo "result: $(bunx convex deploy)"',
  'r="$(bunx convex deploy --message "release")"',
  'bash -c \'echo "$(bunx convex deploy)"\'',
  `bunx convex deploy --admin-key '' "${SECRET}"`,
];

table('wrapped deploy, from a feature branch', WRAPPED_DEPLOY.map((command): Case => ['feature', command, 'deploy']));

table('wrapped deploy, from a clean main', [
  ['clean', '$r = bunx convex deploy', 'allow'],
  ['clean', 'timeout 60 bunx convex deploy', 'allow'],
  ['clean', 'npx --package convex convex deploy', 'allow'],
]);

// An option that names a folder does not always move the command there (`bun --cwd=DIR x` stays where
// it is), so both the current folder and the named one must be safe.
const FOLDER_FORMS = [
  'bun --cwd=DIR x convex deploy',
  'bun --cwd DIR x convex deploy',
  'bunx --cwd=DIR convex deploy',
  'bunx --cwd DIR convex deploy',
];
table('a named folder and the current one are both checked', [
  ...FOLDER_FORMS.flatMap((form): Case[] => [
    ['feature', form.replace('DIR', '../clean'), 'deploy'],
    ['clean', form.replace('DIR', '../feature'), 'deploy'],
    ['clean', form.replace('DIR', '../clean'), 'allow'],
  ]),
  ['feature', 'pnpm -C ../clean exec convex deploy', 'deploy'],
  ['feature', 'yarn --cwd=../clean convex deploy', 'deploy'],
  ['clean', 'pnpm -C ../feature exec convex deploy', 'deploy'],
  ['clean', 'pnpm --dir ../feature exec convex deploy', 'deploy'],
  ['clean', 'yarn --cwd ../feature convex deploy', 'deploy'],
  ['clean', 'env -C ../feature bunx convex deploy', 'deploy'],
  ['clean', 'env --chdir=../feature bunx convex deploy', 'deploy'],
  ['clean', 'bun --cwd ../linked x convex dev', 'deploy'],
  ['clean', 'npm --prefix ../feature exec -- convex deploy', 'deploy'],
  ['feature', 'npm --prefix ../clean exec -- convex deploy', 'deploy'],
  ['clean', 'npm --prefix ../clean exec -- convex deploy', 'allow'],
]);

// ---------- never blocked ----------

const NEVER_BLOCKED = [
  'bunx convex logs --prod',
  'bunx convex function-spec --prod',
  'bunx convex codegen',
  'bunx convex run app:dev --prod',
  'bunx convex env set NAME deploy --prod',
  'bunx convex env list --env-file ../envs/prod.env',
  'bunx convex import --prod --table t data.jsonl',
  'timeout 60 bunx convex logs --prod',
  '$r = bunx convex function-spec --env-file ../envs/prod.env',
  'CONVEX_DEPLOYMENT=prod:some-name-1 bunx convex run app:check',
  'echo bunx convex deploy',
  'timeout 60 echo bunx convex dev --prod',
  'echo "$r = bunx convex deploy"',
  '$msg = "timeout 60 bunx convex deploy"',
  '$msg = \'bunx convex dev --prod\'',
  'git commit -m "bunx convex dev --prod"',
  'gh pr create --body "Runs timeout 60 bunx convex deploy"',
  'grep -rn "convex deploy" docs',
  'rg -p convex deploy',
  "cat <<'EOF'\nbunx convex dev --prod\nEOF",
  "git commit -m @'\nbunx convex deploy\n'@",
  'cat docs/convex/deploy.md',
  'npm view convex deploy',
  'bun add convex@1.48.0',
  'echo \'$(bunx convex deploy)\'',
  'echo "\\$(bunx convex deploy)"',
  'Write-Output "`$(bunx convex deploy)"',
  'r="$(bunx convex logs --prod)"',
  'echo "$(grep -rn \'convex deploy\' docs)"',
  'git commit -m "$(cat <<\'EOF\'\nStop $(bunx convex deploy) slipping through\nEOF\n)"',
  '# "$(bunx convex deploy)"',
  'if grep -q "convex deploy" docs/a.md; then echo ok; fi',
  'try { echo "bunx convex deploy" } catch { }',
  'cmd //c "echo bunx convex deploy"',
  'bunx convex deployment select prod',
  'bunx convex deployment select prod && bunx convex logs',
  'timeout $T echo bunx convex deploy',
];

table('never blocked', NEVER_BLOCKED.map((command): Case => ['feature', command, 'allow']));
