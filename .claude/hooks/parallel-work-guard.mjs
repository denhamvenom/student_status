#!/usr/bin/env node
// Claude Code PreToolUse guard for parallel sessions (Bash and PowerShell tools).
// Rules: CLAUDE.md "Git and releases"; how-to: docs/REPOSITORY.md "Parallel sessions".
// Exit 2 blocks the tool call and shows stderr to Claude (Convex deploy and sync checks).
// Shared-checkout Git rewrites ask the owner instead: exit 0 with permissionDecision "ask"
// JSON on stdout. Set STUDENT_STATUS_GUARD_NO_ASK=1 to block those too (for harnesses
// that cannot show prompts). Any hook error or unparseable input exits 0 (fail open)
// after printing a warning.
// Node built-ins only; no dependencies.

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const SHARED_CHECKOUT =
  process.env.STUDENT_STATUS_SHARED_CHECKOUT || 'C:/dev/denham-venom/student-status-app';
const NO_ASK = process.env.STUDENT_STATUS_GUARD_NO_ASK === '1';
const MAX_DEPTH = 4;
const MAX_LISTED_PATHS = 20;
const LIST_BUDGET_MS = 20000; // the hook itself times out at 30s
const PRODUCTION_DEPLOYMENT = 'amicable-eel-413';
// Not a variable name, so no real variable can collide with it.
const SELECTED_PRODUCTION = 'selected production deployment';
// In these modes an ask may be auto-approved without the owner seeing it, so block instead.
const NO_PROMPT_MODES = new Set(['bypassPermissions', 'dontAsk']);
let permissionMode = null;
const RULES_REF = "See CLAUDE.md 'Git and releases' and docs/REPOSITORY.md 'Parallel sessions'.";

const warn = (message) => process.stderr.write(`[parallel-work-guard] warning: ${message}\n`);

// ---------- paths ----------

function toNativePath(p) {
  if (process.platform === 'win32') {
    const msys = /^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?=\/|$)/.exec(p);
    if (msys) return `${msys[1]}:${p.slice(msys[0].length) || '/'}`;
  }
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) return path.join(homedir(), p.slice(1));
  return p;
}

function resolveFrom(base, target) {
  return path.resolve(toNativePath(base), toNativePath(target));
}

function pathKey(p) {
  let s = String(p).trim().replace(/\\/g, '/').replace(/\/+$/, '');
  s = s.replace(/^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?=\/|$)/, '$1:');
  return s.toLowerCase();
}

const isSharedCheckout = (toplevel) => pathKey(toplevel) === pathKey(SHARED_CHECKOUT);

// ---------- git ----------

function git(cwd, args, timeout = 15000) {
  return execFileSync('git', ['-C', toNativePath(cwd), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  }).trim();
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

function isAncestor(cwd, ancestor, descendant) {
  try {
    git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

// ---------- command parsing ----------

// Remove heredoc bodies and PowerShell here-strings so message text is not parsed as commands.
function stripLiteralBlocks(command) {
  const noHereStrings = command
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "''")
    .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, "''");
  const out = [];
  const pending = [];
  for (const line of noHereStrings.split(/\r?\n/)) {
    if (pending.length) {
      if (line.replace(/^\t+/, '').trim() === pending[0]) pending.shift();
      continue;
    }
    out.push(line);
    const re = /(?<!<)<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g;
    let match;
    while ((match = re.exec(line))) pending.push(match[2]);
  }
  return out.join('\n');
}

// The inside of `$( ... )`, where `open` is the index of its "(", honouring quotes. Null if unclosed.
function substitution(input, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < input.length; i += 1) {
    const c = input[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && (c === '\\' || c === '`')) i += 1;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '\\' || c === '`') i += 1;
    else if (c === '(') depth += 1;
    else if (c === ')' && --depth === 0) return { body: input.slice(open + 1, i), end: i };
  }
  return null;
}

// Split into simple-command segments (arrays of words), honouring quotes. A segment also lists, in
// `substitutions`, the commands inside `$( ... )` in double quotes: the shell runs those first.
function tokenize(input) {
  const segments = [];
  let words = [];
  let current = '';
  let hasWord = false;
  let quote = null;
  let substitutions = [];
  let substitutedTo = -1;
  const endWord = () => {
    if (hasWord) words.push(current);
    current = '';
    hasWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) segments.push(Object.assign(words, { substitutions }));
    words = [];
    substitutions = [];
  };
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i];
    const next = input[i + 1];
    if (quote === "'") {
      if (c === "'") quote = null;
      else current += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if ((c === '\\' || c === '`') && (next === '"' || next === '\\')) {
        current += next;
        i += 1;
      } else if ((c === '\\' || c === '`') && next === '$') {
        current += c + next; // an escaped `$(` is plain text
        i += 1;
      } else {
        // The words stay as they were; the substitution is only noted.
        const found = c === '$' && next === '(' && i > substitutedTo ? substitution(input, i + 1) : null;
        if (found) {
          substitutions.push(found.body);
          substitutedTo = found.end;
        }
        current += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      hasWord = true;
    } else if ((c === '\\' || c === '`') && (next === '\n' || (next === '\r' && input[i + 2] === '\n'))) {
      i += next === '\r' ? 2 : 1;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
    } else if (c === '#' && !hasWord) {
      while (i + 1 < input.length && input[i + 1] !== '\n') i += 1;
    } else if (c === '&' && (current.endsWith('>') || current.endsWith('<'))) {
      current += c;
    } else if (c === ';' || c === '\n' || c === '&' || c === '|' || c === '(' || c === ')') {
      endSegment();
    } else {
      current += c;
      hasWord = true;
    }
  }
  endSegment();
  return segments;
}

const exeBase = (word) =>
  String(word)
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(cmd|exe|ps1|bat|js|mjs|cjs)$/, '');

const LEADING_NOISE = new Set(['{', '}', '!', 'then', 'do', 'else', 'time', 'exec', 'nohup', 'command', 'builtin', 'sudo', 'call', 'env', 'start-process']);
const LAUNCHERS = new Set(['npx', 'bunx', 'pnpx', 'pnpm', 'yarn', 'npm', 'bun', 'x', 'exec', 'dlx', 'run', 'node']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd']);
const CD_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);

function stripLeading(words) {
  let i = 0;
  while (i < words.length && (LEADING_NOISE.has(words[i].toLowerCase()) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) i += 1;
  return words.slice(i);
}

// Commands that run the rest of the line, with the options of each that take a separate value.
const WRAPPERS = new Map([
  ['timeout', ['-s', '--signal', '-k', '--kill-after']],
  ['nice', ['-n', '--adjustment']],
  ['stdbuf', ['-i', '-o', '-e', '--input', '--output', '--error']],
  ['env', ['-u', '--unset', '-C', '--chdir']],
  ['setsid', []],
]);
// Shell words that can come before a command on the same line.
const BLOCK_WORDS = new Set(['if', 'elif', 'while', 'until', 'try', 'catch', 'finally']);

// stripLeading for the Convex checks (the Git rules keep using stripLeading): also looks past
// wrappers and PowerShell assignments, and remembers the variables they set.
// Returns { words, vars (for this command), keep (for later commands), dir (from `env -C`) }.
function unwrap(rawWords) {
  let words = rawWords;
  const vars = {};
  let dir = null;
  while (words.length) {
    const [word] = words;
    // PowerShell: `$r = command`, `[string]$r=command`, `$env:NAME = 'value'`.
    const variable = /^(?:\[[^\]]*\])*\$(\{[^}]*\}|[\w:]+)(?:[+\-*/?]*=(.*))?$/s.exec(word);
    if (variable) {
      let value = variable[2];
      let used = 1;
      if (value === undefined) {
        const operator = /^[+\-*/?]*=(.*)$/s.exec(words[1] ?? '');
        if (!operator) break;
        value = operator[1];
        used = 2;
      }
      const rest = value ? [value, ...words.slice(used)] : words.slice(used);
      const envName = /^\{?env:(\w+)\}?$/i.exec(variable[1]);
      if (envName && rest.length <= 1) {
        const set = rest[0] === '$null' ? '' : (rest[0] ?? '');
        return { words: [], vars, keep: { [envName[1].toUpperCase()]: set }, dir };
      }
      words = rest;
      continue;
    }
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(word);
    if (assignment) {
      vars[assignment[1]] = assignment[2];
      words = words.slice(1);
      continue;
    }
    const name = exeBase(word);
    const valueOptions = WRAPPERS.get(name);
    if (valueOptions) {
      let i = 1;
      while (i < words.length && words[i].startsWith('-')) {
        const chdir = name === 'env' ? /^(?:-C|--chdir)(?:=(.+))?$/.exec(words[i]) : null;
        if (chdir) dir = chdir[1] ?? words[i + 1] ?? null;
        i += valueOptions.includes(words[i]) ? 2 : 1;
      }
      if (name === 'timeout') {
        // A duration (`60`, `2m`, `.5m`) or a variable holding one.
        if (!/^((\d+(\.\d+)?|\.\d+)[smhd]?|\$\{?[\w:]+\}?)$/.test(words[i] ?? '')) break;
        i += 1;
      }
      words = words.slice(i);
      continue;
    }
    if (!LEADING_NOISE.has(word.toLowerCase()) && !BLOCK_WORDS.has(word.toLowerCase())) break;
    words = words.slice(1);
  }
  return { words, vars, keep: {}, dir };
}

// ---------- the Convex command and its target ----------

// Launcher options whose value is a folder, and others whose value is not the program name.
const DIR_OPTIONS = new Set(['--cwd', '--prefix', '--dir', '-C']);
const VALUE_OPTIONS = new Set(['--package', '-p', '--filter', '-F', '--workspace', '-w', '--require', '-r', '--import', '--loader', '--config', '--cache', '--registry', '--loglevel', '--userconfig']);

const isConvexWord = (word) => {
  const base = exeBase(word);
  return base === 'convex' || base.startsWith('convex@') || /node_modules[\\/]convex[\\/]/i.test(word);
};

// The narrow reading: the first Convex word, with only launchers and options before it.
function plainConvex(words) {
  const index = words.findIndex(isConvexWord);
  return index >= 0 && words.slice(0, index).every((w) => LAUNCHERS.has(exeBase(w)) || w.startsWith('-')) ? index : -1;
}

// The wider reading, which also steps over the values of launcher options and notes named folders.
function findConvex(words) {
  const dirs = [];
  const envArgs = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const previous = words[i - 1];
    if (DIR_OPTIONS.has(previous)) {
      dirs.push(w);
      continue;
    }
    const base = exeBase(w);
    if (isConvexWord(w)) return { index: i, dirs, envArgs };
    const glued = /^--(?:cwd|prefix|dir)=(.+)$/.exec(w);
    if (glued) dirs.push(glued[1]);
    if (/^--env-file=/.test(w)) envArgs.push(w);
    if (w.startsWith('-') || LAUNCHERS.has(base)) continue;
    if (previous === '--env-file') envArgs.push(previous, w);
    else if (!VALUE_OPTIONS.has(previous)) return null;
  }
  return null;
}

function resolveDir(base, target) {
  if (!/[$%]/.test(target)) return resolveFrom(base, target);
  warn(`cannot resolve folder "${target}"; checking from ${base}`);
  return base;
}

// The values given to `--name value` or `--name=value`.
const optionValues = (args, name) =>
  args.flatMap((a, i) => {
    if (a === name) return [args[i + 1] ?? ''];
    return a.startsWith(`${name}=`) ? [a.slice(name.length + 1)] : [];
  });

const isProdSelector = (value) => {
  const s = value.toLowerCase();
  return /^prod:|(^|:)(prod|production)$/.test(s) || s.split(':').pop() === PRODUCTION_DEPLOYMENT;
};

// A deploy key is `type:name|secret`; a key without a type is a production key.
const isProdKey = (value = '') => {
  const [prefix, secret] = value.split('|');
  if (secret === undefined) return value.startsWith('prod:');
  return prefix.startsWith('prod:') || !prefix.includes(':') || prefix.endsWith(`:${PRODUCTION_DEPLOYMENT}`);
};

const namesProduction = (vars) =>
  /^prod:/.test(vars.CONVEX_DEPLOYMENT ?? '') ||
  (vars.CONVEX_DEPLOYMENT ?? '').split(':').pop() === PRODUCTION_DEPLOYMENT ||
  isProdKey(vars.CONVEX_DEPLOY_KEY) ||
  isProdKey(vars.CONVEX_DEPLOYMENT_TOKEN);

// Reads only the names that choose a deployment; the values are compared, never printed.
// Returns null when the file cannot be read.
function readTargetVars(folder, file) {
  try {
    const full = resolveFrom(folder, file);
    if (!statSync(full).isFile()) return null;
    const vars = {};
    for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
      const match = /^\uFEFF?\s*(?:export\s+)?(CONVEX_DEPLOYMENT|CONVEX_DEPLOY_KEY|CONVEX_DEPLOYMENT_TOKEN)\s*(?:=|:\s)(.*)$/.exec(line);
      if (!match) continue;
      const raw = match[2].trim();
      const quoted = /^(["'`])(.*?)\1/.exec(raw);
      vars[match[1]] = quoted ? quoted[2] : raw.split('#')[0].trim();
    }
    return vars;
  } catch {
    return null;
  }
}

// Whether `convex dev` with these arguments and variables, run in `folder`, would push to production.
function aimsAtProduction(args, vars, folder) {
  if (args.includes('--prod') || vars[SELECTED_PRODUCTION]) return true;
  if ([...optionValues(args, '--deployment'), ...optionValues(args, '--deployment-name')].some(isProdSelector)) return true;
  const urls = optionValues(args, '--url');
  if (urls.some((url) => url.toLowerCase().includes(PRODUCTION_DEPLOYMENT))) return true;
  if (optionValues(args, '--admin-key').some(isProdKey) || namesProduction(vars)) return true;
  let fileNamesTarget = false;
  for (const file of optionValues(args, '--env-file')) {
    const found = readTargetVars(folder, file);
    if (found ? namesProduction(found) : /prod/i.test(file.split(/[\\/]/).pop())) return true;
    if (found?.CONVEX_DEPLOYMENT || found?.CONVEX_DEPLOY_KEY || found?.CONVEX_DEPLOYMENT_TOKEN) fileNamesTarget = true;
  }
  if (fileNamesTarget || urls.length || vars.CONVEX_DEPLOY_KEY) return false;
  // The CLI also loads .env.local, then .env. A variable that is already set is not replaced, but a
  // deploy key in a file still wins over CONVEX_DEPLOYMENT.
  const loaded = { ...readTargetVars(folder, '.env'), ...readTargetVars(folder, '.env.local') };
  return namesProduction({ ...loaded, ...Object.fromEntries(Object.entries(vars).filter(([, value]) => value)) });
}

// The values of these options are never repeated in a message.
function masked(words) {
  let hide = false;
  return words.map((word) => {
    const option = /^(--admin-key|--override-auth-password)(?:=(.*))?$/s.exec(word);
    if (option) {
      hide = !option[2];
      return option[2] ? `${option[1]}=***` : word;
    }
    if (!hide || !word) return word; // after an empty value, the next word is hidden too
    hide = false;
    return '***';
  });
}

function findPackageJson(dir) {
  let current = toNativePath(dir);
  for (;;) {
    const candidate = path.join(current, 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function packageScript(dir, name) {
  const file = findPackageJson(dir);
  if (!file) return null;
  try {
    const body = JSON.parse(readFileSync(file, 'utf8'))?.scripts?.[name];
    return typeof body === 'string' ? { body, dir: path.dirname(file) } : null;
  } catch (error) {
    warn(`could not read ${file}: ${error.message}`);
    return null;
  }
}

// Returns findings: { kind: 'deploy' | 'devsync' | 'git', cwd, label, ... }
// `inherited` holds variables set by earlier commands; `forwarded` holds the arguments that a
// package-script call passes on to its script.
function analyze(command, cwd, depth, via, inherited = {}, forwarded = []) {
  if (depth > MAX_DEPTH) return [];
  const findings = [];
  let effectiveCwd = cwd;
  const exported = { ...inherited };
  for (const rawWords of tokenize(stripLiteralBlocks(command))) {
    for (const body of rawWords.substitutions) {
      // Convex findings only: the Git rules do not look inside a quoted substitution.
      findings.push(...analyze(body, effectiveCwd, depth + 1, via, exported).filter((f) => f.kind !== 'git'));
    }
    const words = stripLeading(rawWords); // for cd, start.ps1 and Git
    const unwrapped = unwrap(rawWords); // for everything that can reach Convex
    Object.assign(exported, unwrapped.keep);
    if (!words.length) continue;
    const first = exeBase(words[0]);
    const run = unwrapped.words;
    const program = run.length ? exeBase(run[0]) : '';
    const vars = { ...exported, ...unwrapped.vars };
    const runCwd = unwrapped.dir ? resolveDir(effectiveCwd, unwrapped.dir) : effectiveCwd;
    const label = via || masked(run).join(' ');
    // Git rules see what they always saw: nothing found behind a wrapper adds a Git finding.
    const nested = (found, plain) => findings.push(...(plain ? found : found.filter((f) => f.kind !== 'git')));

    if (program === 'export' || program === 'set') {
      for (const w of run.slice(1)) {
        const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w);
        if (assignment) exported[assignment[1]] = assignment[2];
      }
    }
    // `unset NAME` and `Remove-Item Env:NAME` clear what was set earlier.
    if (program === 'unset') {
      for (const name of run.slice(1)) delete exported[name];
    } else if (['remove-item', 'ri', 'rm', 'del'].includes(program)) {
      for (const [, name] of run.slice(1).join(',').matchAll(/(?:^|,)env:\\?(\w+)/gi)) delete exported[name.toUpperCase()];
    }

    if (CD_COMMANDS.has(first)) {
      const target = words.slice(1).find((w) => !/^(-|\/d$)/i.test(w));
      if (target && !/[$%]/.test(target) && target !== '-') effectiveCwd = resolveFrom(effectiveCwd, target);
      else if (target) warn(`cannot resolve directory change "${target}"; checking from ${effectiveCwd}`);
      continue;
    }

    // Nested shells: bash -c "...", pwsh -Command "...", cmd /c ...
    if (SHELLS.has(program)) {
      // Git Bash writes cmd's `/c` as `//c`. It is looked for on its own, so that it does not hide a
      // later `-c` or `-Command` of a shell that cmd starts.
      const flagAt = (pattern) => run.findIndex((w, i) => i > 0 && pattern.test(w));
      for (const flagIndex of [flagAt(/^(-c|-lc|-command|\/c|\/k)$/i), program === 'cmd' ? flagAt(/^\/\/[ck]$/i) : -1]) {
        if (flagIndex > 0 && flagIndex + 1 < run.length) {
          const inner = program === 'cmd' || program === 'pwsh' || program === 'powershell'
            ? run.slice(flagIndex + 1).join(' ')
            : run[flagIndex + 1];
          nested(analyze(inner, runCwd, depth + 1, via, vars, forwarded), SHELLS.has(first) && !run[flagIndex].startsWith('//'));
        }
      }
    }

    // Direct Convex CLI (npx/bunx/bun x/npm exec/node_modules/.bin/convex ...). Both readings count:
    // the narrow one, in the current folder, so nothing it catches is lost, and the wider one.
    const convexCall = (list, index, envArgs, folders) => {
      const after = list.slice(index + 1).concat(forwarded);
      const [sub, action, target] = after.filter((w) => !w.startsWith('-') && exeBase(w) !== 'convex');
      for (const folder of folders) {
        if (sub === 'deploy') findings.push({ kind: 'deploy', cwd: folder, label });
        if (sub === 'dev') findings.push({ kind: aimsAtProduction([...envArgs, ...after], vars, folder) ? 'deploy' : 'devsync', cwd: folder, label });
      }
      // Selecting a deployment changes where the commands after it go.
      if (sub === 'deployment' && action === 'select' && target) exported[SELECTED_PRODUCTION] = isProdSelector(target) ? 'yes' : '';
    };
    const plain = plainConvex(words);
    if (plain >= 0) convexCall(words, plain, [], [effectiveCwd]);
    const wide = findConvex(run);
    if (wide) {
      // An option that names a folder does not always move the command there, so check both.
      const folders = wide.dirs.length ? [runCwd, wide.dirs.reduce(resolveDir, runCwd)] : [runCwd];
      convexCall(run, wide.index, wide.envArgs, folders);
    }

    // Package scripts: bun run X, bun X, npm run X, pnpm [run] X, yarn [run] X
    if (['bun', 'npm', 'pnpm', 'yarn'].includes(program)) {
      let scriptCwd = runCwd;
      const rest = [];
      const envArgs = [];
      for (let i = 1; i < run.length; i += 1) {
        const w = run[i];
        const eq = /^--(cwd|prefix|dir)=(.+)$/.exec(w);
        if (eq) scriptCwd = resolveFrom(scriptCwd, eq[2]);
        else if (DIR_OPTIONS.has(w) && run[i + 1]) {
          scriptCwd = resolveFrom(scriptCwd, run[i + 1]);
          i += 1;
        } else if (w.startsWith('--env-file=')) envArgs.push(w);
        else if (!w.startsWith('-')) {
          const envValue = run[i - 1] === '--env-file';
          if (envValue) envArgs.push('--env-file', w);
          rest.push({ word: w, at: i, envValue });
        }
      }
      const pick = (list) => {
        if (list[0]?.word === 'run' || list[0]?.word === 'run-script') return list[1];
        return program === 'npm' ? undefined : list[0];
      };
      let picked = pick(rest);
      let script = picked ? packageScript(scriptCwd, picked.word) : null;
      // `--env-file x` before the name: the script is the word after the value.
      const shifted = !script;
      if (shifted) {
        picked = pick(rest.filter((r) => !r.envValue));
        script = picked ? packageScript(scriptCwd, picked.word) : null;
      }
      if (script) {
        const after = run.slice(picked.at + 1);
        // npm passes on only what follows `--`; the others pass on everything after the name.
        const passed = program !== 'npm' ? after : after.includes('--') ? after.slice(after.indexOf('--') + 1) : [];
        const args = [...envArgs, ...passed.filter((w) => w !== '--'), ...forwarded];
        nested(analyze(script.body, script.dir, depth + 1, `${program} run ${picked.word} (${script.body})`, vars, args), ['bun', 'npm', 'pnpm', 'yarn'].includes(first) && !shifted);
      }
    }

    // start.ps1 -Mode Dev. PowerShell also accepts -Mode:Dev, abbreviated parameter
    // names (-M, -Mo, -Mod) and a positional value; -Mode=Dev is treated the same way.
    const startIndex = words.findIndex((w) => /(^|[\\/])start\.ps1$/i.test(w));
    if (startIndex >= 0) {
      const after = words.slice(startIndex + 1);
      let mode = null;
      for (let i = 0; i < after.length; i += 1) {
        const m = /^-(?:m|mo|mod|mode)(?:[:=](.*))?$/i.exec(after[i]);
        if (m) {
          mode = m[1] ? m[1] : (after[i + 1] ?? null);
          break;
        }
      }
      if (mode === null && after.some((w) => w.toLowerCase() === 'dev')) mode = 'dev';
      if (mode && mode.toLowerCase() === 'dev') {
        const scriptDir = path.dirname(resolveFrom(effectiveCwd, words[startIndex]));
        findings.push({ kind: 'devsync', cwd: scriptDir, label });
      }
    }

    // git <subcommand>
    if (first === 'git') {
      let gitCwd = effectiveCwd;
      let i = 1;
      while (i < words.length && words[i].startsWith('-')) {
        const w = words[i];
        if (w === '-C' && words[i + 1]) {
          gitCwd = resolveFrom(gitCwd, words[i + 1]);
          i += 2;
        } else if (/^--work-tree=/.test(w)) {
          gitCwd = resolveFrom(gitCwd, w.slice('--work-tree='.length));
          i += 1;
        } else if (['-c', '--git-dir', '--work-tree', '--namespace'].includes(w)) {
          if (w === '--work-tree' && words[i + 1]) gitCwd = resolveFrom(gitCwd, words[i + 1]);
          i += 2;
        } else i += 1;
      }
      const sub = words[i];
      const args = words.slice(i + 1);
      const reason = gitRewriteReason(sub, args);
      if (reason) findings.push({ kind: 'git', cwd: gitCwd, label: words.join(' '), reason });
    }
  }
  return findings;
}

// Git option normalization. Git accepts `--opt=value` and unambiguous long-option
// prefixes (`--ha` for `--hard`), and bundles short flags (`-fdx`).
function longKey(arg) {
  const match = /^--([^=]+)/.exec(arg);
  return match ? match[1].toLowerCase() : null;
}

// True for `--name`, `--name=value` and any prefix abbreviation of `--name`.
function isLong(arg, name) {
  const key = longKey(arg);
  return key !== null && name.startsWith(key);
}

// Letters of a short-flag cluster, stopping after a flag that takes a value (`-fe n` style).
function shortFlags(arg, valueFlags = '') {
  if (!/^-[a-zA-Z]+$/.test(arg)) return '';
  let flags = '';
  for (const ch of arg.slice(1)) {
    flags += ch;
    if (valueFlags.includes(ch)) break;
  }
  return flags;
}

const anyLong = (args, ...names) => args.some((a) => names.some((name) => isLong(a, name)));
const anyShort = (args, letters, valueFlags = '') =>
  args.some((a) => [...shortFlags(a, valueFlags)].some((ch) => letters.includes(ch)));

// Commands that move the shared checkout's branch or discard working-tree edits.
function gitRewriteReason(sub, args) {
  switch (sub) {
    case 'checkout':
      if (!args.length) return null;
      if (args.includes('--')) return 'restores files and discards uncommitted edits';
      if (anyShort(args, 'bB', 'bB') || anyLong(args, 'orphan')) return 'creates and switches to a new branch';
      return 'switches branches or overwrites files';
    case 'switch':
      return 'switches branches';
    case 'stash':
      return ['list', 'show'].includes(args[0]) ? null : 'stashes or restores everyone\'s uncommitted edits';
    case 'reset':
      return anyLong(args, 'hard', 'merge', 'keep') ? 'resets the working tree' : null;
    case 'restore': {
      const staged = (anyLong(args, 'staged') || anyShort(args, 'S', 's')) && !anyLong(args, 'no-staged');
      const worktree = anyLong(args, 'worktree') || anyShort(args, 'W', 's');
      return staged && !worktree ? null : 'discards uncommitted edits';
    }
    case 'clean': {
      const dryRun = (anyLong(args, 'dry-run') || anyShort(args, 'n', 'e')) && !anyLong(args, 'no-dry-run');
      return dryRun ? null : 'deletes untracked files';
    }
    default:
      return null;
  }
}

// ---------- evaluation ----------

const gitSucceeds = (cwd, args, timeout) => {
  try {
    git(cwd, args, timeout);
    return true;
  } catch {
    return false;
  }
};

// "same as main", "older version, already in main's history" or "NOT in main's history".
function mainLabel(cwd, file, untracked, timeout) {
  if (untracked) return "NOT in main's history";
  if (gitSucceeds(cwd, ['diff', '--quiet', 'origin/main', '--', file], timeout)) return 'same as main';
  try {
    const blob = git(cwd, ['hash-object', '--', file], timeout);
    const history = git(cwd, ['log', 'origin/main', '--raw', '--no-abbrev', '--format=', '--', file], timeout);
    // Raw lines look like ":100644 100644 <old blob> <new blob> M<TAB>path".
    const known = history.split('\n').some((line) => line.trim().split(/\s+/)[3] === blob);
    return known ? "older version, already in main's history" : "NOT in main's history";
  } catch {
    return "NOT in main's history";
  }
}

// What a shared-checkout rewrite could lose: changed/untracked paths and whether main already has them.
function lostWorkLines(cwd) {
  const started = Date.now();
  const remaining = () => LIST_BUDGET_MS - (Date.now() - started);
  try {
    const lines = git(cwd, ['status', '--porcelain'], Math.min(15000, remaining())).split('\n').filter(Boolean);
    if (!lines.length) return ['Nothing is changed or untracked right now.'];
    const out = [`${lines.length} changed/untracked path(s)${lines.length > MAX_LISTED_PATHS ? `, first ${MAX_LISTED_PATHS} shown` : ''}:`];
    for (const line of lines.slice(0, MAX_LISTED_PATHS)) {
      const untracked = line.startsWith('??');
      const file = line.replace(/^\s*\S+\s+/, '').split(' -> ').pop().replace(/^"|"$/g, '');
      const label = remaining() < 1000 ? 'not checked' : mainLabel(cwd, file, untracked, Math.min(15000, remaining()));
      out.push(`  ${file} (${label})`);
    }
    return out;
  } catch (error) {
    return [`The list of changed files could not be read (${error.message.split('\n')[0]}).`];
  }
}

function askReason(finding, toplevel) {
  return [
    `\`${finding.label}\` ${finding.reason} in the shared checkout ${toplevel}, which several sessions use at once.`,
    'It can move their branch or discard their uncommitted work. Safer: use your own worktree.',
    ...lostWorkLines(toplevel),
  ].join('\n');
}

function evaluate(finding) {
  const toplevel = tryGit(finding.cwd, ['rev-parse', '--show-toplevel']);
  if (toplevel === null) {
    warn(`${finding.cwd} is not a readable git working tree; allowing "${finding.label}"`);
    return null;
  }

  if (finding.kind === 'git') {
    if (!isSharedCheckout(toplevel)) return null;
    const modeBlocks = NO_PROMPT_MODES.has(permissionMode);
    if (!NO_ASK && !modeBlocks) return { ask: askReason(finding, toplevel) };
    return [
      `BLOCKED: \`${finding.label}\` ${finding.reason} in the shared checkout ${toplevel}.`,
      'Several sessions work in this folder at once; changing its branch or discarding files there moves or destroys their work.',
      'Work in your own worktree instead, for example (run from the shared folder; `git worktree add` is allowed):',
      '  git fetch origin && git worktree add ../wt-<feature> -b feat/<feature> origin/main',
      'then run Git commands inside ../wt-<feature>. To restore one of YOUR files, ask the owner first.',
      ...(modeBlocks ? [`Shared-checkout Git rewrites need the owner's approval in a prompt; this session's permission mode (${permissionMode}) may not show one. Run the command yourself, or use a session in default mode.`] : []),
    ].join('\n');
  }

  const branch = tryGit(finding.cwd, ['branch', '--show-current']) ?? '';
  const status = git(finding.cwd, ['status', '--porcelain']);
  const head = git(finding.cwd, ['rev-parse', 'HEAD']);
  const originMain = tryGit(finding.cwd, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']);
  const dirtyCount = status ? status.split('\n').length : 0;
  const problems = [];

  if (finding.kind === 'deploy') {
    if (branch !== 'main') problems.push(`current branch is "${branch || '(detached HEAD)'}", not main`);
    if (dirtyCount) problems.push(`working tree is not clean (${dirtyCount} changed/untracked path(s) in git status --porcelain)`);
    if (!originMain) problems.push('no local origin/main ref; run `git fetch origin`');
    else if (head !== originMain) {
      if (isAncestor(finding.cwd, head, originMain)) problems.push('HEAD is behind origin/main; run `git pull --ff-only` on main');
      else if (isAncestor(finding.cwd, originMain, head)) problems.push('HEAD has commits that are not on origin/main; merge the PR on GitHub first, then pull main');
      else problems.push('HEAD has diverged from origin/main');
    }
    if (!problems.length) return null;
    return [
      `BLOCKED: \`${finding.label}\` is a PRODUCTION Convex deploy from ${toplevel}.`,
      ...problems.map((p) => `  - ${p}`),
      'Production deploys need the owner\'s explicit approval every time and run only from a clean, up-to-date main after the PR is merged:',
      '  merge PR -> git pull on main -> deploy main -> notify other sessions. Never deploy a feature branch.',
      'This check compares HEAD with your LOCAL origin/main ref; run `git fetch origin` first so it is current.',
      RULES_REF,
    ].join('\n');
  }

  // devsync
  if (dirtyCount) {
    problems.push(`working tree is not clean (${dirtyCount} changed/untracked path(s)); \`convex dev\` uploads the whole working-tree convex/ folder, including other sessions' unfinished edits`);
  }
  if (!originMain) warn('no local origin/main ref; cannot confirm the branch includes current main');
  else if (!isAncestor(finding.cwd, originMain, head)) {
    problems.push('branch does not include your local origin/main; run `git fetch origin` and rebase/merge origin/main first (a sync from an old base removes functions other features already shipped)');
  }
  if (!problems.length) return null;
  return [
    `BLOCKED: \`${finding.label}\` synchronizes the development Convex deployment from ${toplevel} (branch ${branch || '(detached HEAD)'}).`,
    ...problems.map((p) => `  - ${p}`),
    'Sync only from your own worktree with a clean tree whose branch includes current origin/main; commit your work there first,',
    'announce the target deployment, run one sync at a time, and expect it to replace whatever was synced last.',
    RULES_REF,
  ].join('\n');
}

// ---------- main ----------

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    warn('unparseable hook input; allowing the command');
    return 0;
  }
  const command = input?.tool_input?.command;
  if (typeof command !== 'string' || !command.trim()) return 0;
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();

  permissionMode = typeof input.permission_mode === 'string' ? input.permission_mode : null;
  const messages = [];
  const asks = [];
  for (const finding of analyze(command, cwd, 0, null)) {
    try {
      const message = evaluate(finding);
      if (message?.ask) {
        if (!asks.includes(message.ask)) asks.push(message.ask);
      } else if (message && !messages.includes(message)) messages.push(message);
    } catch (error) {
      warn(`could not check "${finding.label}" (${error.message}); allowing it`);
    }
  }
  if (messages.length) {
    process.stderr.write(`${messages.join('\n\n')}\n`);
    return 2;
  }
  if (asks.length) {
    process.stdout.write(`${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: asks.join('\n\n'),
      },
    })}\n`);
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    warn(`hook error (${error?.message ?? error}); allowing the command`);
    process.exit(0);
  },
);
