// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { injectBuild, precacheEntries, writeServiceWorker } from "./pwaBuild";

const workerSource = readFileSync(new URL("public/sw.js", import.meta.url), "utf8");
const killSwitchSource = readFileSync(new URL("killSwitchSw.js", import.meta.url), "utf8");

describe("precacheEntries", () => {
  it("lists the build's files as addresses, with the page as / and other pages without .html, and leaves out the worker, the headers and source maps", () => {
    expect(precacheEntries(["index.html", "offline.html", "sw.js", "_headers", "assets/index-1a2b.js", "assets/index-1a2b.js.map", join("icons", "icon-192.png"), "manifest.webmanifest"])).toEqual([
      "/", "/assets/index-1a2b.js", "/icons/icon-192.png", "/manifest.webmanifest", "/offline",
    ]);
  });
});

describe("injectBuild", () => {
  it("replaces the two marked lines with the build id and the file list", () => {
    const built = injectBuild(workerSource, "abc123def456", ["/", "/assets/a.js"]);
    expect(built).toContain('const BUILD = "abc123def456";');
    expect(built).toContain('const PRECACHE = ["/","/assets/a.js"];');
    expect(built).not.toContain("// build");
    expect(built).not.toContain('"development"');
  });

  it("refuses a worker whose marked lines are missing, so development placeholders cannot ship", () => {
    expect(() => injectBuild("const BUILD = 1;\nconst PRECACHE = [];", "x", [])).toThrow('two lines marked "build"');
  });
});

describe("writeServiceWorker", () => {
  const dirs: string[] = [];
  afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

  function distWith(files: Record<string, string>) {
    const dist = mkdtempSync(join(tmpdir(), "venom-media-dist-"));
    dirs.push(dist);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dist, name, ".."), { recursive: true });
      writeFileSync(join(dist, name), text);
    }
    return dist;
  }

  it("writes the real file list, and a build id that changes when any saved file changes", () => {
    const files = { "index.html": "<html>1</html>", "offline.html": "<p>offline</p>", "assets/app-1.js": "one", "icons/icon-192.png": "png", "sw.js": workerSource, "_headers": "/*\n" };
    const first = distWith(files);
    writeServiceWorker({ distDir: first, workerSource, killSwitchSource, killSwitch: false });
    const text = readFileSync(join(first, "sw.js"), "utf8");
    expect(text).toContain('const PRECACHE = ["/","/assets/app-1.js","/icons/icon-192.png","/offline"];');
    expect(text).not.toContain("_headers");

    const same = distWith(files);
    writeServiceWorker({ distDir: same, workerSource, killSwitchSource, killSwitch: false });
    expect(readFileSync(join(same, "sw.js"), "utf8")).toBe(text);

    const changedPage = distWith({ ...files, "offline.html": "<p>different</p>" });
    writeServiceWorker({ distDir: changedPage, workerSource, killSwitchSource, killSwitch: false });
    expect(readFileSync(join(changedPage, "sw.js"), "utf8")).not.toBe(text);

    const changed = distWith({ ...files, "assets/app-1.js": "two" });
    writeServiceWorker({ distDir: changed, workerSource, killSwitchSource, killSwitch: false });
    expect(readFileSync(join(changed, "sw.js"), "utf8")).not.toBe(text);
  });

  it("writes the kill switch instead of the normal worker when asked", () => {
    const dist = distWith({ "index.html": "x", "sw.js": workerSource });
    writeServiceWorker({ distDir: dist, workerSource, killSwitchSource, killSwitch: true });
    expect(readFileSync(join(dist, "sw.js"), "utf8")).toBe(killSwitchSource);
  });
});
