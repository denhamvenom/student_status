import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { assertNoDeveloperSignInInOutput, excludeDeveloperSignIn } from "./devSignInGuard.ts";
import { headersFile } from "./headers.ts";
import { serviceWorkerBuild } from "./pwaBuild.ts";

// Cloudflare reads _headers from the build output. It is written for each build from the one Convex
// deployment the bundle talks to, so the policy never allows a host the app does not use.
function pinnedHeaders(convexUrl: string | undefined, r2Host: string | undefined): Plugin {
  return {
    name: "venom-media-pinned-headers",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: headersFile({ convexUrl, r2Host }) });
    },
  };
}

// Everything below reads its settings from this folder, whatever folder the command is run from. Vite's own VITE_CONVEX_URL
// (inlined into the bundle) and the headers generator then always see the same value, so the CSP host matches the bundle.
const here = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, here, ["VITE_CONVEX_URL", "MEDIA_R2_HOST"]);
  return {
    root: here,
    envDir: here,
    plugins: [react(), tailwindcss(), pinnedHeaders(env.VITE_CONVEX_URL, env.MEDIA_R2_HOST), excludeDeveloperSignIn(), serviceWorkerBuild(here, process.env.MEDIA_KILL_SWITCH === "1", assertNoDeveloperSignInInOutput)],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: { port: 5175, strictPort: true },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  };
});
