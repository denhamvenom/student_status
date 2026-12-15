// @vitest-environment node
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";
import { findDeveloperSignIn } from "./devSignInGuard";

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
