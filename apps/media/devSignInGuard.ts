/** Keeps the development-only developer sign-in out of every production build (docs/DEVELOPMENT.md "Developer sign-in"). */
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
