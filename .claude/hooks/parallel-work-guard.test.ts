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
// older than origin/main), dirty (main with an untracked file), shared (the stand-in shared checkout)
// and linked (a clean feature branch whose ignored .env.local points at production).
type Repo = 'clean' | 'feature' | 'behind' | 'dirty' | 'shared' | 'linked' | 'plain';

const ENV_FILES: Record<string, string> = {
  'prod.env': 'CONVEX_DEPLOYMENT=prod:some-name-1 # team: t, project: p\n',
  'named.env': '# comment\nCONVEX_DEPLOYMENT="amicable-eel-413"\n',
  'key.env': `export CONVEX_DEPLOY_KEY='prod:amicable-eel-413|${SECRET}'\r\n`,
  'dev.env': `CONVEX_DEPLOYMENT=dev:third-bandicoot-18 # team: t, project: prod\nVITE_CONVEX_URL=https://amicable-eel-413.convex.cloud\n`,
  'devkey.env': `CONVEX_DEPLOY_KEY=dev:third-bandicoot-18|${SECRET}\n`,
  'prod-named-but-dev.env': 'CONVEX_DEPLOYMENT=dev:third-bandicoot-18\n',
  'no-target.env': 'VITE_CONVEX_URL=https://example.invalid\n',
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
// ask: exit 0 with a permission prompt for the owner.
type Outcome = 'allow' | 'deploy' | 'sync' | 'rewrite' | 'ask';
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
  else if (outcome === 'ask') {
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
  'env -i bunx convex deploy',
  'env -u CI FOO=1 bunx convex deploy',
  'nohup timeout 60 env FOO=1 bunx convex deploy',
  'setsid bunx convex deploy',
  'timeout 60 bash -c "bunx convex deploy"',
  'timeout 60 bun run release',
  'npx --package convex convex deploy',
  'npx -p convex@1.48.0 convex deploy',
  'pnpm --filter app exec convex deploy',
  'yarn -p convex convex deploy',
];

table('wrapped deploy, from a feature branch', WRAPPED_DEPLOY.map((command): Case => ['feature', command, 'deploy']));

table('wrapped deploy, from a clean main', [
  ['clean', '$r = bunx convex deploy', 'allow'],
  ['clean', 'timeout 60 bunx convex deploy', 'allow'],
  ['clean', 'npx --package convex convex deploy', 'allow'],
]);

table('a folder named by a wrapper is the one checked', [
  ['clean', 'bun --cwd ../feature x convex deploy', 'deploy'],
  ['feature', 'bun --cwd ../clean x convex deploy', 'allow'],
  ['clean', 'bun --cwd=../feature x convex deploy', 'deploy'],
  ['clean', 'pnpm -C ../feature exec convex deploy', 'deploy'],
  ['clean', 'pnpm --dir ../feature exec convex deploy', 'deploy'],
  ['clean', 'yarn --cwd ../feature convex deploy', 'deploy'],
  ['clean', 'env -C ../feature bunx convex deploy', 'deploy'],
  ['clean', 'env --chdir=../feature bunx convex deploy', 'deploy'],
  ['clean', 'bun --cwd ../linked x convex dev', 'deploy'],
  // npm and npx --prefix still run in the current folder, so both folders are checked.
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
];

table('never blocked', NEVER_BLOCKED.map((command): Case => ['feature', command, 'allow']));
