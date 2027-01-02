// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { loading } from "./copy";

// How main.tsx joins signing out to the page. It runs as it is; only its edges are stood in for, since there is no browser here.

const seen = vi.hoisted(() => ({ listening: [] as string[], atRender: [] as string[], tree: null as unknown, registered: 0 }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: (tree: unknown) => { seen.tree = tree; seen.atRender = [...seen.listening]; } }) }));
vi.mock("convex/react", () => ({ ConvexReactClient: class {} }));
vi.mock("@convex-dev/auth/react", async () => {
  const { createElement } = await import("react");
  return { ConvexAuthProvider: ({ children }: { children?: unknown }) => createElement("auth-provider", null, children as never), useAuthActions: () => ({}) };
});
vi.mock("react-router", () => ({ RouterProvider: () => "the app" }));
vi.mock("./router", () => ({ router: {} }));
vi.mock("./pwa/UpdatePrompt", () => ({ UpdatePrompt: () => null }));
vi.mock("./pwa/useInstallPrompt", () => ({ captureInstallPrompt: () => {} }));
vi.mock("./pwa/register", () => ({ registerServiceWorker: () => { seen.registered++; } }));
vi.mock("./theme", () => ({}));

beforeAll(async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_CONVEX_URL", "https://placeholder.convex.cloud");
  const none = { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const document = { getElementById: () => ({}), addEventListener: (type: string) => { seen.listening.push(`document ${type}`); }, visibilityState: "visible" };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, addEventListener: (type: string) => { seen.listening.push(type); }, localStorage: none, sessionStorage: none, history: { replaceState: () => {} }, location: { replace: () => {} }, navigator: {} });
  await import("./main");
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("guards signing out before the app renders, so its listeners come before the sign-in library’s", () => {
  expect(seen.atRender.sort()).toEqual(["beforeunload", "document visibilitychange", "pagehide", "pageshow", "storage"]);
});

it("hides the app from the tap on Sign out, and keeps the auth provider for the server sign-out", async () => {
  const page = () => renderToStaticMarkup(seen.tree as never);
  expect(page()).toContain("the app");
  const { signOutOfPage } = await import("./session");
  void signOutOfPage(() => new Promise(() => {}));
  expect(page()).not.toContain("the app");
  expect(page()).toMatch(new RegExp(`<auth-provider>.*${loading}.*</auth-provider>`));
});

it("with someone signed in, renders nothing until the record of the last sign-out is read or a second has gone, but registers the worker at once", async () => {
  vi.resetModules();
  Object.assign(seen, { listening: [], atRender: [], tree: null, registered: 0 });
  const key = "__convexAuthRefreshToken_media";
  Object.assign(window, { localStorage: { length: 1, key: () => key, getItem: (name: string) => (name === key ? "token1|session1" : null), setItem: () => {}, removeItem: () => {} } });
  vi.stubGlobal("indexedDB", { open: () => ({}) }); // never answers
  await import("./main");
  await vi.advanceTimersByTimeAsync(999);
  expect([seen.tree, seen.listening, seen.registered]).toEqual([null, [], 1]);
  await vi.advanceTimersByTimeAsync(1);
  expect(seen.tree).not.toBeNull();
  expect(seen.atRender.sort()).toEqual(["beforeunload", "document visibilitychange", "pagehide", "pageshow", "storage"]);
});
