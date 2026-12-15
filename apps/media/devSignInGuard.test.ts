// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";
import { assertNoDeveloperSignInInOutput, findDeveloperSignIn, findDeveloperSignInInOutput } from "./devSignInGuard";
import { serviceWorkerBuild } from "./pwaBuild";

describe("findDeveloperSignIn", () => {
  it.each([
    ["the panel test id", "<section data-testid=\"developer-sign-in-panel\">"],
    ["the backend call", "api.developerSignIn.available"],
    ["the heading, in any case", "Developer Sign-In"],
    ["the key label", "Developer key"],
    ["the note about the test accounts", "Signs in as one of the Fictional Accounts"],
  ])("finds %s", (_name, text) => {
    expect(findDeveloperSignIn([{ fileName: "assets/index-abc.js", text }])).toHaveLength(1);
  });

  it("names the file and the marker, and finds nothing in ordinary app code", () => {
    expect(findDeveloperSignIn([{ fileName: "assets/a.js", text: "sign in with Google; developer tools" }, { fileName: "assets/b.js", text: "x developer-sign-in y" }])).toEqual(["assets/b.js: developer-sign-in"]);
  });
});

// The proof that the check fires: the real app is built with the development flag forced on, which pulls the panel into the
// bundle, and the build must fail. (vite build keeps NODE_ENV=development if it is set, which is how a stray setting could leak it.)
describe("the production build", () => {
  const saved = { nodeEnv: process.env.NODE_ENV, convexUrl: process.env.VITE_CONVEX_URL };
  afterEach(() => {
    if (saved.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.nodeEnv;
    if (saved.convexUrl === undefined) delete process.env.VITE_CONVEX_URL; else process.env.VITE_CONVEX_URL = saved.convexUrl;
  });

  it("fails if the developer sign-in panel reaches the bundle", async () => {
    process.env.NODE_ENV = "development";
    process.env.VITE_CONVEX_URL ??= "https://sample-animal-123.convex.cloud";
    const config = fileURLToPath(new URL("vite.config.ts", import.meta.url));
    await expect(build({ configFile: config, logLevel: "silent", build: { write: false } })).rejects.toThrow(/development-only developer sign-in code[\s\S]*developer-sign-in/);
  }, 120_000);
});

describe("the written output check", () => {
  const dirs: string[] = [];
  afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
  const dist = (files: Record<string, string | Buffer>) => {
    const dir = mkdtempSync(join(tmpdir(), "venom-media-guard-"));
    dirs.push(dir);
    for (const [name, content] of Object.entries(files)) { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), content); }
    return dir;
  };

  it.each([
    ["the page", { "index.html": "<h2>Developer sign-in</h2>" }, "index.html: developer sign-in"],
    ["a copied public script", { "theme-init.js": "var p = 'developer-sign-in-panel'" }, "theme-init.js: developer-sign-in"],
    ["the written worker", { "sw.js": "const x = 'Developer key'" }, "sw.js: developer key"],
    ["the headers file", { "_headers": "/*\n  X-Note: fictional account" }, "_headers: fictional account"],
    ["a nested file", { "assets/fonts/notes.txt": "api.developerSignIn" }, "assets/fonts/notes.txt: developersignin"],
  ])("finds the markers in %s", (_name, files, expected) => {
    expect(findDeveloperSignInInOutput(dist(files))).toContain(expected);
    expect(() => assertNoDeveloperSignInInOutput(dist(files))).toThrow("developer sign-in code");
  });

  it("passes a clean build, and does not read images or fonts", () => {
    const clean = dist({ "index.html": "<title>Venom Media</title>", "assets/app-1a2b3c4d.js": "signIn('google')", "icons/icon.png": Buffer.from("developer-sign-in") });
    expect(findDeveloperSignInInOutput(clean)).toEqual([]);
    expect(() => assertNoDeveloperSignInInOutput(clean)).not.toThrow();
  });

  it("fails the real build step: the plugin throws after writing the worker when the output holds a marker", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const out = dist({ "index.html": "x", "sw.js": readFileSync(join(root, "public/sw.js"), "utf8"), "offline.html": "<p>Developer sign-in</p>" });
    const plugin = serviceWorkerBuild(root, false, assertNoDeveloperSignInInOutput) as unknown as { configResolved: (config: unknown) => void; closeBundle: () => void };
    plugin.configResolved({ root: out, build: { outDir: ".", write: true } });
    expect(() => plugin.closeBundle()).toThrow("offline.html: developer sign-in");
  });
});
