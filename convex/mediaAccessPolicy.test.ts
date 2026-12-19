/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

// ACCESS POLICY: every PUBLIC Convex function in a Venom Media backend module must be decided by something a reader can point at.
// The test fails, naming the function, unless the function is one of:
//   (a) listed in MATRIX in convex/mediaMatrix.test.ts (that file runs it as every role and checks the refusals),
//   (b) proven to reach the Media role guard before any write or other side effect (see "How (b) works"),
//   (c) in ALLOWLIST below, with a reason.
// It exists because nothing else notices a new public function that is in neither place. convex/mediaMatrix.test.ts compares its own
// MATRIX with the exports of convex/media/**/*.ts and convex/mediaAccess.ts only, and it checks the behavior of the functions it lists.
// This file covers every Media module by name (convex/media/**, convex/media*.ts, convex/lib/media*.ts), also looks for Media guards
// used outside them, and checks the guard in the source.
//
// How enumeration works: the Media modules are imported and each export is asked what it is. A registered Convex function carries
// isQuery/isMutation/isAction and isPublic/isInternal, so no regex decides what is public.
//
// How (b) works: the handler's own code is read at runtime (registered functions keep it as `_handler`), so imports and comments
// outside the handler cannot satisfy it, and comments and string contents inside it are blanked before matching. The handler is
// guarded when it contains one of the following, and no write (ctx.db insert/patch/replace/delete), ctx.scheduler, ctx.storage,
// fetch( or ctx.runMutation/runAction of an unguarded function comes before it:
//   - `await requireMediaRole(...)`,
//   - `requireRole(x, "coach")` with "coach" as the ONLY role argument (it is synchronous and throws, so it needs no await),
//   - `await name(...)` of a wrapper declared in the same module, where the wrapper is NOT a registered Convex function and its own
//     body is proven by these same rules (an awaited requireMediaRole or Coach-only requireRole, before any write); a wrapper
//     that is not declared `async` needs no await,
//   - `await ctx.runQuery/runMutation/runAction(internal.<module>.<name> or api.<module>.<name>)` where that function is itself
//     guarded by these same rules (an action cannot read the database, so it checks access through a guarded internal function).
// Guard names match only as bare identifier calls (or the `(0, ns.name)(` form the test transform gives an imported name), never
// as member calls, so `ctx.db.get(` is never a call to a wrapper called `get`. The detector has self-tests at the end of this file.
// Limits, stated plainly: (b) proves the guard is reached, not that it is reached on every path or with the right minimum role;
// the role level and the refusals are what MATRIX and the matrix test prove. A wrapper imported from another module is not
// recognised (declare it in GUARD_WRAPPERS with a reason). Reads before the guard are not flagged. The scan is textual, so an
// unusual spelling (an aliased import, a computed reference, a guard inside Promise.all) is reported as unguarded and needs
// MATRIX or ALLOWLIST: it fails loudly, never passes silently.

/**
 * Public Media functions that need neither MATRIX nor the guard check. Key "<module path>:<export name>", value the reason.
 * Keep it empty unless the function truly cannot call the role guard. An entry that is not needed fails the test.
 * Do not add a function here to get past the check: list it in MATRIX or guard it.
 */
const ALLOWLIST: Record<string, string> = {
  // FOUND 2026-12-16: needs review  (none found on main 2752127: every public Media function is in MATRIX and calls the guard)
};

/** Guard wrappers imported from another module, name -> reason. Local wrappers are found automatically. */
const GUARD_WRAPPERS: Record<string, string> = {};

// import.meta.glob needs literal patterns, so the same list is written twice.
const loaders = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./_generated/**"]);
const rawLoaders = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./_generated/**"], { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;
/** Media-owned modules by name: convex/media/**, convex/media*.ts (mediaAccess.ts, a future mediaCatalog.ts) and convex/lib/media*.ts. */
const MEDIA_PATH = /^\.\/(?:lib\/)?media[^/]*(?:\/.+)?\.ts$/;
const moduleKey = (file: string) => file.replace(/^\.\//, "").replace(/\.ts$/, "");

// ---------- reading source text ----------

/** Blanks comments and string/template contents (to spaces, same length), so indexes line up with the original text. keepStrings leaves string contents in. */
function mask(text: string, keepStrings = false): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i], next = text[i + 1];
    if (c === "/" && next === "/") { while (i < text.length && text[i] !== "\n") { out += " "; i++; } }
    else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2), stop = end === -1 ? text.length : end + 2;
      while (i < stop) { out += text[i] === "\n" ? "\n" : " "; i++; }
    } else if (c === '"' || c === "'" || c === "`") {
      out += c; i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === "\\") { out += keepStrings ? text.slice(i, i + 2) : "  "; i += 2; continue; }
        out += keepStrings || text[i] === "\n" ? text[i] : " "; i++;
      }
      out += c; i++;
    } else { out += c; i++; }
  }
  return out;
}

const RUN_CALL = /ctx\.run(Query|Mutation|Action)\s*\(\s*(?:[\w$]+\.)?(?:internal|api)\.([\w$]+(?:\.[\w$]+)*)/g;
const EFFECTS = [/ctx\.db\.(?:insert|patch|replace|delete)\b/g, /ctx\.scheduler\b/g, /ctx\.storage\b/g, /\bfetch\s*\(/g];

/**
 * A call to `name` as a bare identifier (never `x.name(`). With `imported`, also the `(0, ns.name)(` form that the test transform
 * gives an imported function. The match index is where the call expression starts, and the last character of the match is its "(".
 */
const callOf = (name: string, imported: boolean) => new RegExp(`(?<![.\\w$])${name}\\s*\\(${imported ? `|\\(\\s*0\\s*,\\s*[\\w$]+\\.${name}\\s*\\)\\s*\\(` : ""}`, "g");
const awaitedAt = (masked: string, index: number) => /\bawait\s*$/.test(masked.slice(0, index));

/** The arguments of the call whose "(" is at `open`, split on top-level commas. `masked` finds the structure, `raw` supplies the text. */
function callArguments(masked: string, raw: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0, from = open + 1;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) { const last = raw.slice(from, i).trim(); if (last) args.push(last); return args; }
    } else if (c === "," && depth === 1) { args.push(raw.slice(from, i).trim()); from = i + 1; }
  }
  return args; // unbalanced: whatever was read
}

type Wrapper = { name: string; awaited: boolean; imported: boolean };
type Analysis = { guardAt: number; effectAt: number; reason: string | null };

/**
 * The detector. `code` is one handler (or wrapper body); `wrappers` are the proven wrappers of its module; `isGuardedRun` says whether the
 * function named by a "module.path.name" reference in ctx.runQuery/runMutation/runAction is itself guarded.
 */
function detect(code: string, env: { wrappers: readonly Wrapper[]; isGuardedRun: (dotted: string) => boolean }): Analysis {
  const masked = mask(code);
  const hits: number[] = [];
  let unawaited = false;
  for (const m of masked.matchAll(callOf("requireMediaRole", true))) { if (awaitedAt(masked, m.index)) hits.push(m.index); else unawaited = true; }
  for (const m of masked.matchAll(callOf("requireRole", true))) {
    const args = callArguments(masked, code, m.index + m[0].length - 1);
    if (args.length === 2 && /^["']coach["']$/.test(args[1])) hits.push(m.index); // sole role argument; requireRole is synchronous
  }
  for (const wrapper of env.wrappers) {
    for (const m of masked.matchAll(callOf(wrapper.name, wrapper.imported))) { if (!wrapper.awaited || awaitedAt(masked, m.index)) hits.push(m.index); else unawaited = true; }
  }
  let effectAt = Infinity;
  for (const pattern of EFFECTS) for (const m of masked.matchAll(pattern)) effectAt = Math.min(effectAt, m.index);
  for (const m of masked.matchAll(RUN_CALL)) {
    const awaited = awaitedAt(masked, m.index);
    if (env.isGuardedRun(m[2]) && awaited) hits.push(m.index);
    else if (env.isGuardedRun(m[2])) { unawaited = true; if (m[1] !== "Query") effectAt = Math.min(effectAt, m.index); }
    else if (m[1] !== "Query") effectAt = Math.min(effectAt, m.index);
  }
  const guardAt = hits.length ? Math.min(...hits) : -1;
  const refuse = (reason: string): Analysis => ({ guardAt, effectAt, reason });
  if (guardAt === -1) return refuse(unawaited
    ? "its handler calls the guard without awaiting it (an un-awaited guard stops nothing)"
    : "its handler never awaits requireMediaRole, a proven Media guard wrapper, or a guarded internal function");
  if (guardAt > effectAt) return refuse("its handler writes, schedules or calls out before it checks the role");
  return { guardAt, effectAt, reason: null };
}

/** Top-level declarations of a module, by column-0 keyword. Returns name -> text of that declaration (comments and strings blanked, strings kept in raw). */
function declarations(source: string): Map<string, { masked: string; raw: string }> {
  const noComments = mask(source);
  const starts = [...noComments.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+function\*?|function\*?|const|let|var|type|interface|class|enum)\b[ \t]*([A-Za-z_$][\w$]*)?/gm)];
  const out = new Map<string, { masked: string; raw: string }>();
  starts.forEach((m, i) => {
    const end = starts[i + 1]?.index ?? source.length;
    if (m[1]) out.set(m[1], { masked: noComments.slice(m.index, end), raw: source.slice(m.index, end) });
  });
  return out;
}

// ---------- enumeration ----------

type Registered = { isQuery?: boolean; isMutation?: boolean; isAction?: boolean; isPublic?: boolean; isInternal?: boolean; _handler?: unknown };
type Fn = { key: string; mod: string; name: string; kind: "query" | "mutation" | "action"; isPublic: boolean; isInternal: boolean; handler: string | null };

const mediaFiles = Object.keys(loaders).filter(file => MEDIA_PATH.test(file));
const sourceOf: Record<string, string> = {};
for (const file of Object.keys(rawLoaders)) {
  // Only files that can matter are read: Media modules, and any other module that mentions the guard.
  if (MEDIA_PATH.test(file)) sourceOf[file] = await rawLoaders[file]();
}
const outsideMentioning: string[] = [];
for (const file of Object.keys(rawLoaders)) {
  if (MEDIA_PATH.test(file)) continue;
  const text = await rawLoaders[file]();
  if (/\brequireMediaRole\b/.test(mask(text))) { sourceOf[file] = text; outsideMentioning.push(file); }
}

function enumerate(file: string, exports: Record<string, unknown>): Fn[] {
  return Object.entries(exports).flatMap(([name, value]) => {
    const fn = value as Registered | undefined;
    const kind = fn?.isQuery ? "query" : fn?.isMutation ? "mutation" : fn?.isAction ? "action" : null;
    if (!kind || !fn) return [];
    const handler = typeof fn._handler === "function" ? String(fn._handler) : null;
    return [{ key: `${moduleKey(file)}:${name}`, mod: file, name, kind, isPublic: fn.isPublic === true, isInternal: fn.isInternal === true, handler }];
  });
}

const all: Fn[] = [];
for (const file of [...mediaFiles, ...outsideMentioning]) all.push(...enumerate(file, (await loaders[file]()) as Record<string, unknown>));
const byKey = new Map(all.map(fn => [fn.key, fn]));
const publicFns = all.filter(fn => fn.isPublic && MEDIA_PATH.test(fn.mod));

// ---------- the guard analysis ----------

const external: Wrapper[] = Object.keys(GUARD_WRAPPERS).map(name => ({ name, awaited: true, imported: true }));

/**
 * Wrappers declared in a module, proven by the same rules as a handler. A registered Convex function is never a wrapper (its export name
 * is also a name other code uses, such as `get`), and a declaration counts only if its own body awaits the guard before any write.
 */
function localWrappers(source: string, registered: ReadonlySet<string>, imported: readonly Wrapper[]): Wrapper[] {
  const decls = declarations(source);
  const proven: Wrapper[] = [...imported];
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, decl] of decls) {
      if (registered.has(name) || proven.some(wrapper => wrapper.name === name)) continue;
      if (!/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+function|function|const|let|var)\b/.test(decl.masked)) continue; // types and classes
      if (detect(decl.raw, { wrappers: proven, isGuardedRun: () => false }).reason !== null) continue;
      // Needs an await at call sites when its code uses async or await anywhere (any declaration form: typed arrow, default export, ...).
      proven.push({ name, awaited: /\b(?:async|await)\b/.test(decl.masked), imported: false });
      changed = true;
    }
  }
  return proven.slice(imported.length);
}
const wrapperCache = new Map<string, Wrapper[]>();
function wrappersOf(file: string): Wrapper[] {
  if (!wrapperCache.has(file)) wrapperCache.set(file, [...external, ...localWrappers(sourceOf[file] ?? "", new Set(all.filter(fn => fn.mod === file).map(fn => fn.name)), external)]);
  return wrapperCache.get(file)!;
}

const analysisCache = new Map<string, Analysis>();
function analyse(fn: Fn, trail: string[] = []): Analysis {
  const cached = analysisCache.get(fn.key);
  if (cached) return cached;
  if (fn.handler === null) return { guardAt: -1, effectAt: Infinity, reason: "its handler is not readable, so the guard cannot be checked" };
  if (trail.includes(fn.key)) return { guardAt: -1, effectAt: Infinity, reason: "its guard depends on itself" };
  const result = detect(fn.handler, {
    wrappers: wrappersOf(fn.mod),
    isGuardedRun: dotted => {
      const target = byKey.get(`${dotted.split(".").slice(0, -1).join("/")}:${dotted.split(".").at(-1)}`);
      return target ? analyse(target, [...trail, fn.key]).reason === null : false;
    },
  });
  analysisCache.set(fn.key, result);
  return result;
}

// ---------- MATRIX, read from the matrix test's source ----------

const matrixSource = (await import("./mediaMatrix.test.ts?raw")).default as string;
function matrixKeys(source: string): string[] {
  const text = mask(source, true); // comments blanked, so a commented-out entry does not count
  const start = text.indexOf("const MATRIX");
  const open = start === -1 ? -1 : text.indexOf("{", text.indexOf("=", start));
  // The first "\n};" after the declaration closes the object literal (entries are one line each and never contain it).
  const end = open === -1 ? -1 : text.indexOf("\n};", open);
  if (end === -1) return [];
  return [...text.slice(open, end).matchAll(/^\s*"([^"]+:[^"]+)"\s*:\s*\{\s*min\s*:/gm)].map(m => m[1]);
}
const matrix = new Set(matrixKeys(matrixSource));

// ---------- the tests ----------

type Route = "MATRIX" | "guard" | "ALLOWLIST";
const routeOf = (fn: Fn): Route | null => (matrix.has(fn.key) ? "MATRIX" : analyse(fn).reason === null ? "guard" : ALLOWLIST[fn.key] !== undefined ? "ALLOWLIST" : null);

describe("Media access policy", () => {
  it("finds Media modules, public Media functions and MATRIX entries (an enumeration that finds none must not pass)", () => {
    expect(mediaFiles.length).toBeGreaterThan(0);
    expect(publicFns.length).toBeGreaterThan(0);
    expect(matrix.size).toBeGreaterThan(0);
    expect(publicFns.every(fn => fn.handler !== null)).toBe(true); // a function whose handler is hidden cannot be checked
  });

  it("has no function that is both public and internal", () => {
    expect(all.filter(fn => fn.isPublic && fn.isInternal).map(fn => fn.key)).toEqual([]);
  });

  it.each(publicFns.map(fn => ({ key: fn.key, kind: fn.kind, fn })))("$kind $key is in MATRIX, calls the Media guard, or is allowlisted", ({ key, fn }) => {
    const route = routeOf(fn);
    const why = analyse(fn).reason;
    expect(
      route,
      `Public Media function ${key} has no access decision: it is not in MATRIX (convex/mediaMatrix.test.ts), ${why}, and it is not in ALLOWLIST. ` +
      "Call requireMediaRole first thing and add it to MATRIX, or add it to ALLOWLIST with a reason.",
    ).not.toBeNull();
  });

  it("finds no Media guard used in a public function outside the Media modules", () => {
    // A Media function filed under another module name would skip every Media check. Move it into convex/media/.
    const misfiled = all.filter(fn => fn.isPublic && !MEDIA_PATH.test(fn.mod) && (analyse(fn).guardAt !== -1 || callOf("requireMediaRole", true).test(mask(fn.handler ?? "")))).map(fn => fn.key);
    expect(misfiled, `Public functions outside the Media modules call requireMediaRole: ${misfiled.join(", ")}. Move them under convex/media/.`).toEqual([]);
  });

  it("has an ALLOWLIST with a reason on every entry, naming functions that exist and need it", () => {
    const publicKeys = new Set(publicFns.map(fn => fn.key));
    const problems = Object.entries(ALLOWLIST).flatMap(([key, reason]) => {
      const fn = byKey.get(key);
      if (!reason.trim()) return [`${key}: no reason`];
      if (!fn || !publicKeys.has(key)) return [`${key}: is not a public Media function (remove the entry)`];
      if (matrix.has(key) || analyse(fn).reason === null) return [`${key}: no longer needs the allowlist (remove the entry)`];
      return [];
    });
    expect(problems).toEqual([]);
  });

  it("has GUARD_WRAPPERS entries with a reason, naming code that exists in a Media module", () => {
    const problems = Object.entries(GUARD_WRAPPERS).flatMap(([name, reason]) => (!reason.trim() ? [`${name}: no reason`] : Object.values(sourceOf).some(text => new RegExp(`\\b${name}\\b`).test(text)) ? [] : [`${name}: not found`]));
    expect(problems).toEqual([]);
  });

  it("lists in MATRIX only functions that exist in the Media modules", () => {
    const known = new Set(all.map(fn => fn.key));
    expect([...matrix].filter(key => !known.has(key))).toEqual([]);
  });
});

// ---------- the detector's own tests ----------
// These run the detector on small handler and module sources, so a change that makes it too lax or too strict fails here and not only
// when a real function happens to hit the edge.

describe("Media access policy detector (self-tests)", () => {
  const guardedRuns = new Set(["x.guarded"]);
  const isGuardedRun = (dotted: string) => guardedRuns.has(dotted);
  const check = (handler: string, wrappers: readonly Wrapper[] = []) => detect(handler, { wrappers, isGuardedRun });
  const wrappersIn = (moduleSource: string, registered: string[] = []) => localWrappers(moduleSource, new Set(registered), []);

  describe("accepts", () => {
    it("an awaited requireMediaRole, also as `return await` and in the form the test transform gives an import", () => {
      expect(check(`async ctx => { const { user } = await requireMediaRole(ctx, "editor"); return user; }`).reason).toBeNull();
      expect(check(`async ctx => { return await requireMediaRole(ctx, "editor"); }`).reason).toBeNull();
      expect(check(`async ctx => { await (0, __vi_import_1__.requireMediaRole)(ctx, "editor"); return 1; }`).reason).toBeNull();
    });

    it("an awaited same-module wrapper whose own body awaits the guard", () => {
      const source = `async function requireEditor(ctx: Ctx) {\n  const { user } = await requireMediaRole(ctx, "editor");\n  return user;\n}\n`;
      const wrappers = wrappersIn(source);
      expect(wrappers).toEqual([{ name: "requireEditor", awaited: true, imported: false }]);
      expect(check(`async ctx => { await requireEditor(ctx); return 1; }`, wrappers).reason).toBeNull();
    });

    it("a wrapper built on another proven wrapper, and a synchronous Coach-only wrapper without an await", () => {
      const source = `async function requireEditor(ctx: Ctx) { await requireMediaRole(ctx, "editor"); }\nasync function requireEditorToo(ctx: Ctx) { await requireEditor(ctx); }\nfunction coachOnly(user: User) { requireRole(user, "coach"); }\n`;
      const wrappers = wrappersIn(source);
      expect(wrappers.map(wrapper => wrapper.name).sort()).toEqual(["coachOnly", "requireEditor", "requireEditorToo"]);
      expect(check(`async ctx => { await requireEditorToo(ctx); }`, wrappers).reason).toBeNull();
      expect(check(`async (ctx, args) => { coachOnly(args.user); }`, wrappers).reason).toBeNull();
    });

    it("an action that awaits ctx.runQuery/runMutation of a guarded internal function, with and without the import prefix", () => {
      expect(check(`async (ctx, args) => { const session = await ctx.runQuery(internal.x.guarded, { id: args.id }); return session; }`).reason).toBeNull();
      expect(check(`async (ctx) => { const gate = await ctx.runMutation(__vi_import_3__.internal.x.guarded, {}); return gate; }`).reason).toBeNull();
    });

    it("an awaited typed-arrow async wrapper", () => {
      const source = `export const requireEditor: Guard = async (ctx: Ctx) => {\n  await requireMediaRole(ctx, "editor");\n};\n`;
      expect(wrappersIn(source)).toEqual([{ name: "requireEditor", awaited: true, imported: false }]);
      expect(check(`async (ctx, args) => { await requireEditor(ctx); await ctx.db.insert("t", { a: args.a }); }`, wrappersIn(source)).reason).toBeNull();
    });

    it("requireRole with Coach as the only role", () => {
      expect(check(`async (ctx, args) => { requireRole(args.stored, "coach"); return 1; }`).reason).toBeNull();
    });
  });

  describe("refuses", () => {
    it("a guard that appears only in a comment or a string", () => {
      expect(check(`async ctx => { // await requireMediaRole(ctx, "editor");\n return ctx.db.query("t").take(1); }`).reason).not.toBeNull();
      expect(check(`async ctx => { /* await requireMediaRole(ctx, "editor"); */ return 1; }`).reason).not.toBeNull();
      expect(check(`async ctx => { const note = "await requireMediaRole(ctx, 'editor')"; return note; }`).reason).not.toBeNull();
      expect(check(`async ctx => { const note = \`await requireMediaRole(ctx)\`; return note; }`).reason).not.toBeNull();
    });

    it("ctx.db.get( when the module exports a registered function called get, and a member call to any wrapper name", () => {
      const source = `export const get = query({\n  args: {},\n  handler: async ctx => { await requireMediaRole(ctx, "editor"); return null; },\n});\n`;
      expect(wrappersIn(source, ["get"])).toEqual([]); // a registered function is never a wrapper
      expect(check(`async (ctx, args) => { const row = await ctx.db.get(args.id); return row; }`, wrappersIn(source, ["get"])).reason).not.toBeNull();
      // Even a real wrapper called `get` is not reached by a member call.
      const asWrapper: Wrapper[] = [{ name: "get", awaited: true, imported: false }];
      expect(check(`async (ctx, args) => { const row = await ctx.db.get(args.id); return row; }`, asWrapper).reason).not.toBeNull();
      // A wrapper that needs no await (a synchronous one) must still be a bare call: this is what the member-call rule alone stops.
      const syncWrapper: Wrapper[] = [{ name: "get", awaited: false, imported: false }];
      expect(check(`async (ctx, args) => { const row = ctx.db.get(args.id); return row; }`, syncWrapper).reason).not.toBeNull();
      expect(check(`async (ctx, args) => { await other.requireMediaRole(ctx, "editor"); return 1; }`).reason).not.toBeNull();
    });

    it("an un-awaited guard, wrapper or guarded internal call", () => {
      expect(check(`async ctx => { requireMediaRole(ctx, "editor"); return 1; }`).reason).toMatch(/without awaiting/);
      expect(check(`async ctx => { void requireMediaRole(ctx, "editor"); return 1; }`).reason).not.toBeNull();
      expect(check(`async ctx => { const pending = requireMediaRole(ctx, "editor"); return pending; }`).reason).not.toBeNull();
      const wrappers = wrappersIn(`async function requireEditor(ctx: Ctx) { await requireMediaRole(ctx, "editor"); }\n`);
      expect(check(`async ctx => { requireEditor(ctx); return 1; }`, wrappers).reason).not.toBeNull();
      expect(check(`async ctx => { ctx.runQuery(internal.x.guarded, {}); return 1; }`).reason).not.toBeNull();
      // A wrapper whose own guard is not awaited is not a wrapper.
      expect(wrappersIn(`async function sloppy(ctx: Ctx) { requireMediaRole(ctx, "editor"); }\n`)).toEqual([]);
    });

    it("an un-awaited async wrapper, whatever its declaration form (typed arrow, default export), before a write", () => {
      const typed = `export const requireEditor: Guard = async (ctx: Ctx) => {\n  await requireMediaRole(ctx, "editor");\n};\n`;
      const typedWrappers = wrappersIn(typed);
      expect(typedWrappers).toHaveLength(1);
      expect(check(`async (ctx, args) => { requireEditor(ctx); await ctx.db.insert("t", { a: args.a }); }`, typedWrappers).reason).not.toBeNull();
      // A named default export is visible to the scan, so it is covered too (an anonymous one cannot be called by name and is never a wrapper).
      const asDefault = `export default async function requireReviewer(ctx: Ctx) {\n  await requireMediaRole(ctx, "reviewer");\n}\n`;
      const defaultWrappers = wrappersIn(asDefault);
      expect(defaultWrappers).toEqual([{ name: "requireReviewer", awaited: true, imported: false }]);
      expect(check(`async (ctx, args) => { requireReviewer(ctx); await ctx.db.insert("t", { a: args.a }); }`, defaultWrappers).reason).not.toBeNull();
      expect(check(`async (ctx, args) => { await requireReviewer(ctx); await ctx.db.insert("t", { a: args.a }); }`, defaultWrappers).reason).toBeNull();
    });

    it("requireRole with more than Coach, or with another role", () => {
      expect(check(`async (ctx, args) => { requireRole(args.stored, "coach", "mentor"); return 1; }`).reason).not.toBeNull();
      expect(check(`async (ctx, args) => { requireRole(args.stored, "mentor", "coach"); return 1; }`).reason).not.toBeNull();
      expect(check(`async (ctx, args) => { requireRole(args.stored, "mentor"); return 1; }`).reason).not.toBeNull();
      expect(check(`async (ctx, args) => { requireRole(args.stored); return 1; }`).reason).not.toBeNull();
      expect(wrappersIn(`function lax(user: User) { requireRole(user, "coach", "mentor"); }\n`)).toEqual([]);
    });

    it("a write, a schedule or an unguarded call-out before the guard", () => {
      const write = check(`async (ctx, args) => { await ctx.db.insert("t", { a: 1 }); await requireMediaRole(ctx, "editor"); return 1; }`);
      expect(write.reason).toMatch(/before it checks the role/);
      expect(check(`async ctx => { await ctx.scheduler.runAfter(0, internal.x.job, {}); await requireMediaRole(ctx, "editor"); }`).reason).not.toBeNull();
      expect(check(`async ctx => { await ctx.runMutation(internal.x.unguarded, {}); await requireMediaRole(ctx, "editor"); }`).reason).not.toBeNull();
      expect(check(`async ctx => { await fetch("https://example.invalid"); await requireMediaRole(ctx, "editor"); }`).reason).not.toBeNull();
      // A read first is allowed.
      expect(check(`async (ctx, args) => { const row = await ctx.db.get(args.id); await requireMediaRole(ctx, "editor"); return row; }`).reason).toBeNull();
    });

    it("a wrapper that is itself a registered function, and a declaration that does not guard", () => {
      const source = `export const gate = mutation({\n  args: {},\n  handler: async ctx => { await requireMediaRole(ctx, "editor"); return null; },\n});\n`;
      expect(wrappersIn(source, ["gate"])).toEqual([]);
      expect(check(`async ctx => { await gate(ctx); return 1; }`, wrappersIn(source, ["gate"])).reason).not.toBeNull();
      expect(wrappersIn(`async function noop(ctx: Ctx) { return 1; }\nconst LIMIT = 5;\ntype T = { a: number };\n`)).toEqual([]);
    });

    it("a guard that depends on an unguarded internal function, or on none at all", () => {
      expect(check(`async ctx => { const session = await ctx.runQuery(internal.x.unguarded, {}); return session; }`).reason).not.toBeNull();
      expect(check(`async ctx => { return 1; }`).reason).not.toBeNull();
    });
  });

  it("reads the real MATRIX in the matrix test, with a comment that holds an entry ignored", () => {
    expect(matrixKeys(`const MATRIX: Record<string, Entry> = {\n  // "a/b:c": { min: "editor", args: () => ({}) },\n  "a/b:d": { min: "editor", args: () => ({}) },\n};\n`)).toEqual(["a/b:d"]);
    expect(matrixKeys("nothing here")).toEqual([]);
  });
});
