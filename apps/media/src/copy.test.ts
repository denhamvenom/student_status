// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { OPT_OUT, bannedIn, formProblems } from "./bannedWords";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const APP = fileURLToPath(new URL("..", import.meta.url));

/**
 * JSX attributes that never carry words a person reads: styling, wiring, links and state flags. Every other string-literal
 * attribute is scanned, so a new attribute name (title, label, aria-*, alt, placeholder, ...) is covered without anyone remembering it.
 */
const NOT_VISIBLE_ATTRIBUTES = new Set([
  "className", "id", "type", "to", "href", "src", "role", "key", "name", "rel", "target", "htmlFor",
  "aria-labelledby", "aria-controls", "aria-describedby", "aria-hidden", "aria-live", "aria-atomic", "aria-expanded", "aria-pressed", "aria-current", "aria-disabled", "aria-haspopup",
  "lang", "charSet", "autoComplete", "inputMode", "loading", "crossOrigin",
]);
const isNotVisibleAttribute = (name: string) => NOT_VISIBLE_ATTRIBUTES.has(name) || name.startsWith("data-");

/** Calls whose arguments reach the screen as a toast. */
const MESSAGE_CALLEES = new Set(["toast", "showToast", "notify"]);

/**
 * Strings in plain .ts files (other than copy.ts) that have whitespace but are not for people: server sentences that are only
 * matched, and a media query. Anything else with a space in a .ts file must move to copy.ts.
 */
const NOT_VISIBLE_STRINGS = new Set([
  "Your account is waiting for approval or is inactive.",
  "You do not have access to this.",
  "This email sign-in works only for its",
  "This sign-in has no email address.",
  "(prefers-color-scheme: dark)",
]);

type Found = { file: string; line: number; text: string; optedOut: boolean };

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && entry.name !== "bannedWords.ts" ? [path] : [];
  });
}

function literalsIn(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child) || ts.isTemplateHead(child) || ts.isTemplateMiddle(child) || ts.isTemplateTail(child)) out.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return out;
}

const textOf = (node: ts.Node) => (node as ts.StringLiteral).text;
const isConsoleCall = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "console";
const isErrorConstructor = (node: ts.Node): node is ts.NewExpression => ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text.endsWith("Error");

/** Every string a person can read: all of a copy module, JSX text, every non-wiring JSX attribute, document.title, toast and error messages. */
function userFacingStrings(file: string): Found[] {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = relative(SRC, file).replace(/\\/g, "/");
  const found: Found[] = [];
  const add = (node: ts.Node, value: string) => {
    if (value.trim() === "") return;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    found.push({ file: rel, line: line + 1, text: value, optedOut: OPT_OUT.test(lines[line] ?? "") || OPT_OUT.test(lines[line - 1] ?? "") });
  };
  const addLiterals = (node: ts.Node) => literalsIn(node).forEach(literal => add(literal, textOf(literal)));
  const isCopyModule = /(^|\/)copy\.ts$/.test(rel);
  const visit = (node: ts.Node) => {
    if (isCopyModule && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) add(node, node.text);
    else if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isJsxAttribute(node) && !isNotVisibleAttribute(node.name.getText(source)) && node.initializer) addLiterals(node.initializer);
    else if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent) && node.expression) addLiterals(node.expression);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText(source) === "document.title") addLiterals(node.right);
    else if (isErrorConstructor(node) && node.arguments?.[0]) addLiterals(node.arguments[0]);
    else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && MESSAGE_CALLEES.has(node.expression.text)) node.arguments.forEach(addLiterals);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Words in the page itself: the <title> and any description or app-name meta tag in index.html. */
function htmlStrings(): Found[] {
  const html = readFileSync(join(APP, "index.html"), "utf8");
  const found: Found[] = [];
  for (const match of html.matchAll(/<title>([^<]*)<\/title>/g)) found.push({ file: "index.html", line: 0, text: match[1], optedOut: false });
  for (const match of html.matchAll(/<meta\s+name="(?:description|apple-mobile-web-app-title|application-name)"\s+content="([^"]*)"/g)) found.push({ file: "index.html", line: 0, text: match[1], optedOut: false });
  return found;
}

/** Plain .ts files other than copy.ts must hold no sentence a person could read. Returns the string literals that break that rule. */
function wordsOutsideCopy(file: string): Found[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const rel = relative(SRC, file).replace(/\\/g, "/");
  const found: Found[] = [];
  const visit = (node: ts.Node) => {
    // Developer output and error messages are scanned elsewhere (error constructors) or never shown (console).
    if (isConsoleCall(node) || isErrorConstructor(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node) || ts.isCaseClause(node)) return;
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\s/.test(node.text.trim()) && !NOT_VISIBLE_STRINGS.has(node.text)) {
      found.push({ file: rel, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, text: node.text, optedOut: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("banned-words scan (DESIGN.md section 9.2)", () => {
  const files = sourceFiles(SRC);
  const found = [...files.flatMap(userFacingStrings), ...htmlStrings()];

  it("reads the copy module, the screens and index.html, so it cannot pass by reading nothing", () => {
    const names = new Set(found.map(item => item.file));
    expect(names).toContain("copy.ts");
    expect(names).toContain("index.html");
    expect([...names].some(name => name.startsWith("routes/"))).toBe(true);
    expect(found.length).toBeGreaterThan(40);
  });

  it("finds no banned word or {{…}} placeholder in any user-facing string", () => {
    const problems = found.flatMap(item => bannedIn(item.text, { optedOut: item.optedOut }).map(word => `${item.file}:${item.line} "${item.text.trim()}" uses "${word}"`));
    expect(problems).toEqual([]);
  });

  it("follows the form rules: no !, em dash, three dots, straight quotes or emoji", () => {
    const problems = found.flatMap(item => formProblems(item.text).map(problem => `${item.file}:${item.line} "${item.text.trim()}": ${problem}`));
    expect(problems).toEqual([]);
  });

  it("calls the team’s files the Team Library, everywhere", () => {
    // The server's messages are read on screen too. Between them the two readers see every sentence in a file: thrown ones and the rest.
    const convex = join(APP, "..", "..", "convex");
    const server = [...sourceFiles(join(convex, "media")), ...sourceFiles(join(convex, "lib")).filter(file => /[\\/](media|meta)[A-Za-z]*\.ts$/.test(file))]
      .flatMap(file => [...userFacingStrings(file), ...wordsOutsideCopy(file)]);
    expect(server.filter(item => item.text.includes("Team Library")).length).toBeGreaterThan(8);
    const old = [...found, ...server].filter(item => /media library|from library/i.test(item.text));
    expect(old.map(item => `${item.file}:${item.line} "${item.text.trim()}"`)).toEqual([]);
  });

  it("keeps sentences out of plain .ts files: they belong in copy.ts", () => {
    const loose = files.filter(file => file.endsWith(".ts") && !/(^|[\\/])copy\.ts$/.test(file)).flatMap(wordsOutsideCopy);
    expect(loose.map(item => `${item.file}:${item.line} "${item.text}"`)).toEqual([]);
  });
});

describe("banned-word matcher", () => {
  it.each([
    ["Retry now", "Retry now"],
    ["We will retry later", "retry"],
    ["Check the cache", "cache"],
    ["Syncing…", "syncing"],
    ["Log in to continue", "log in"],
    ["Please log out", "log out"],
    ["Logout", "logout"],
    ["The log-in page", "log-in"],
    ["Log into your account", "log into"],
    ["You are logged in", "logged in"],
    ["A retry key", "retry key"],
    ["Hello {{event.name}}", "{{…}} placeholder syntax"],
    ["Something went wrong.", "Something went wrong (alone)"],
    ["Welcome back", "Welcome back"],
    ["The post’s lease ended", "lease"],
  ])("flags %s", (text, expected) => {
    expect(bannedIn(text)).toContain(expected);
  });

  it.each([
    ["Sign in with Google"],
    ["Approved “Meet the drive team”"],
    ["Photos from the parting of the crowd"],
    ["Something went wrong with Instagram. Try again."],
    ["Your account can’t use Venom Media yet. Ask a Coach to give you access."],
    ["Reindexed"],
    ["You do not have permission"],
  ])("allows %s", text => {
    expect(bannedIn(text)).toEqual([]);
  });

  it("lets an ordinary word opt out, but never a platform word", () => {
    expect(bannedIn("Part of the crew", { optedOut: true })).toEqual([]);
    expect(bannedIn("Part of the crew")).toContain("part");
    expect(bannedIn("Ask a Coach to grant access", { optedOut: true })).toEqual([]);
    expect(bannedIn("Retry now", { optedOut: true })).toContain("Retry now");
    expect(bannedIn("Convex is down", { optedOut: true })).toContain("Convex");
  });

  it("accepts an opt-out comment only when it gives a reason", () => {
    expect(OPT_OUT.test("// banned-words-ok: everyday sense, not an upload part")).toBe(true);
    expect(OPT_OUT.test("// banned-words-ok:")).toBe(false);
    expect(OPT_OUT.test("// banned-words-ok: ok")).toBe(false);
  });
});

describe("form-rule matcher", () => {
  it.each([
    ["Approved!", "exclamation mark"],
    ["Oct 26 — Nov 1", "em dash"],
    ["Loading...", "three dots instead of …"],
    ["Can't open", "straight apostrophe (use ’)"],
    ['Approved "T"', "straight quote (use “ ”)"],
    ["Nice 🎉", "emoji"],
  ])("flags %s", (text, expected) => {
    expect(formProblems(text)).toContain(expected);
  });

  it.each([["Loading…"], ["Can’t open"], ["Approved “T”"], ["Oct 26 – Nov 1, 2026"], ["Venom Media · Team 8044"]])("allows %s", text => {
    expect(formProblems(text)).toEqual([]);
  });
});
