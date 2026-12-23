// Stamps the main app's build output with an id, so an open copy can tell that the site now serves something else
// (src/pwa/appUpdate.ts). The id is a fingerprint of the output itself: a change that leaves the app as it was keeps the id.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";

const PLACEHOLDER = /<meta name="app-build" content=""\s*\/?>/g;
/** Not part of the app a page runs: the hosting headers, the id file itself and (with .map files) debugging data. */
const NOT_FINGERPRINTED = new Set(["_headers", "build.json"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
}

function fingerprint(distDir: string): string {
  const files = walk(distDir)
    .map(file => relative(distDir, file).split(sep).join("/"))
    .filter(file => !NOT_FINGERPRINTED.has(file) && !file.endsWith(".map"))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const content = readFileSync(join(distDir, file));
    hash.update(`${file}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest("hex").slice(0, 12);
}

/** Writes the build id into index.html's app-build meta tag and into build.json. index.html is fingerprinted before stamping. */
export function stampBuild(distDir: string): string {
  const indexPath = join(distDir, "index.html");
  const html = readFileSync(indexPath, "utf8");
  if (html.match(PLACEHOLDER)?.length !== 1) {
    throw new Error('index.html must keep exactly one <meta name="app-build" content=""/>: the build id goes there (appBuild.ts).');
  }
  const build = fingerprint(distDir);
  writeFileSync(indexPath, html.replace(PLACEHOLDER, () => `<meta name="app-build" content="${build}"/>`));
  writeFileSync(join(distDir, "build.json"), JSON.stringify({ build }));
  return build;
}

export function appBuild(): Plugin {
  let distDir = "";
  let write = true;
  let written = false;
  return {
    name: "app-build",
    apply: "build",
    configResolved(config) {
      distDir = resolve(config.root, config.build.outDir);
      write = config.build.write;
    },
    writeBundle() { written = true; },
    // closeBundle also runs after a failed build; without this check it would hide the real error.
    closeBundle() {
      if (!write || !written) return;
      written = false;
      stampBuild(distDir);
    },
  };
}
