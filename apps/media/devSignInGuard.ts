/** Keeps the development-only developer sign-in out of every production build (docs/DEVELOPMENT.md "Developer sign-in"). */
import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { Plugin } from "vite";

/**
 * Lowercase fragments that only the developer sign-in panel, its wording or its backend calls contain. If one reaches a built file,
 * the build fails. The list is checked against the real bundle, so a panel that slips past the `import.meta.env.DEV` guard is caught.
 */
export const DEVELOPER_SIGN_IN_MARKERS = [
  "developer-sign-in",
  "developersignin",
  "developer sign-in",
  "developer key",
  "fictional account",
] as const;

export type BuiltFile = { fileName: string; text: string };

/** Each marker found in each file, as "file: marker". Matching ignores case. */
export function findDeveloperSignIn(files: readonly BuiltFile[]): string[] {
  return files.flatMap(file => {
    const text = file.text.toLowerCase();
    return DEVELOPER_SIGN_IN_MARKERS.filter(marker => text.includes(marker)).map(marker => `${file.fileName}: ${marker}`);
  });
}

/** Files that can hold words. Images and fonts cannot, so they are not read. */
const TEXT_FILES = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".txt", ".svg", ".map"]);

/**
 * Reads the written build output (the page, copied `public/` files, the worker and the headers file, which the bundle check cannot
 * see) and returns each marker found, as "file: marker". Called after the worker is written, so the finished output is what is checked.
 */
export function findDeveloperSignInInOutput(distDir: string): string[] {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
  const files = walk(distDir).filter(file => TEXT_FILES.has(extname(file).toLowerCase()) || file.endsWith("_headers"));
  return findDeveloperSignIn(files.map(file => ({ fileName: relative(distDir, file).split(sep).join("/"), text: readFileSync(file, "utf8") })));
}

/** Throws when the written build output holds developer sign-in code or wording. */
export function assertNoDeveloperSignInInOutput(distDir: string): void {
  const found = findDeveloperSignInInOutput(distDir);
  if (found.length) throw new Error(`The production build output contains development-only developer sign-in code:\n${found.join("\n")}`);
}

/** Fails the build when any built script, style or page holds developer sign-in code or wording, whatever the mode or NODE_ENV. */
export function excludeDeveloperSignIn(): Plugin {
  return {
    name: "venom-media-exclude-developer-sign-in",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.values(bundle).flatMap((file): BuiltFile[] => {
        const text = file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : "";
        return text ? [{ fileName: file.fileName, text }] : [];
      });
      const found = findDeveloperSignIn(files);
      if (found.length) this.error(`The production build contains development-only developer sign-in code:\n${found.join("\n")}`);
    },
  };
}
