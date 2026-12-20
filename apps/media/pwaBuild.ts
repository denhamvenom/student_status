/** Writes dist/sw.js for one build: the shell file list and a build id go in, or the kill switch goes out instead (IMPLEMENTATION.md section 2.1). */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Plugin } from "vite";

/** Files in the build output that the worker must not store: the worker itself (the browser handles that) and the headers file. */
const NOT_PRECACHED = new Set(["sw.js", "_headers"]);

/**
 * Address of each file the worker saves, from the paths inside the build output. The entry page is saved as "/". Other pages are saved
 * at the address Cloudflare serves them from without a redirect: offline.html is answered at /offline, not /offline.html.
 */
export function precacheEntries(files: readonly string[]): string[] {
  return savedFiles(files).map(file => (file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`)).sort();
}

/** The build output's files (paths inside it, "/" separated) that the worker saves. */
function savedFiles(files: readonly string[]): string[] {
  return files.map(file => file.split(sep).join("/")).filter(file => !NOT_PRECACHED.has(file) && !file.endsWith(".map")).sort();
}

/**
 * Puts the build id and the file list into the worker source, replacing the two lines marked "build". It refuses source where
 * those lines are missing, so a rewritten worker can never ship with the development placeholders.
 */
export function injectBuild(source: string, build: string, entries: readonly string[]): string {
  const buildLine = /^const BUILD = .*; \/\/ build$/m;
  const listLine = /^const PRECACHE = .*; \/\/ build$/m;
  if (!buildLine.test(source) || !listLine.test(source)) throw new Error('sw.js must keep its two lines marked "build".');
  return source
    .replace(buildLine, () => `const BUILD = ${JSON.stringify(build)};`)
    .replace(listLine, () => `const PRECACHE = ${JSON.stringify(entries)};`);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
}

/** The build id: a short fingerprint of every saved file, so any change to the app changes the worker and the browser offers the update. */
function fingerprint(distDir: string, files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update(readFileSync(join(distDir, file)));
  }
  return hash.digest("hex").slice(0, 12);
}

export function writeServiceWorker({ distDir, workerSource, killSwitchSource, killSwitch }: { distDir: string; workerSource: string; killSwitchSource: string; killSwitch: boolean }): void {
  const target = join(distDir, "sw.js");
  if (killSwitch) {
    writeFileSync(target, killSwitchSource);
    return;
  }
  const files = walk(distDir).map(file => relative(distDir, file));
  writeFileSync(target, injectBuild(workerSource, fingerprint(distDir, savedFiles(files)), precacheEntries(files)));
}

/** After the bundle is written: finish dist/sw.js, then run `checkOutput` on the finished output. MEDIA_KILL_SWITCH=1 ships the kill switch instead of the normal worker. */
export function serviceWorkerBuild(root: string, killSwitch: boolean, checkOutput: (distDir: string) => void): Plugin {
  let distDir = "";
  let write = true;
  return {
    name: "venom-media-service-worker",
    apply: "build",
    configResolved(config) {
      distDir = join(config.root, config.build.outDir);
      write = config.build.write;
    },
    closeBundle() {
      if (!write) return;
      writeServiceWorker({
        distDir,
        workerSource: readFileSync(join(distDir, "sw.js"), "utf8"),
        killSwitchSource: readFileSync(join(root, "killSwitchSw.js"), "utf8"),
        killSwitch,
      });
      // Last step of the build: the finished output, including the worker just written, is checked before the build can succeed.
      checkOutput(distDir);
    },
  };
}
