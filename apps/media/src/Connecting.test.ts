// @vitest-environment node
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connecting } from "./Connecting";
import { brand, loading, noConnection, sharedFilesStay, signIn } from "./copy";
import { SignIn } from "./SignIn";

// What someone sees before the app knows who they are: on a start without a connection, and when they share without being signed in.

const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());
const line = vi.hoisted(() => ({ connected: false, changed: () => {} }));
const convex = vi.hoisted(() => ({ connectionState: () => ({ isWebSocketConnected: line.connected }), subscribeToConnectionState: (tell: () => void) => { line.changed = tell; return () => {}; } }));
vi.mock("convex/react", () => ({ useConvex: () => convex }));
vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signIn: async () => {} }) }));
vi.mock("./theme", () => ({ useBrandBar: () => {} }));

let root: Root;
let container: ReturnType<typeof browser.document.createElement>;
const text = () => container.textContent;
const open = async (screen: ComponentType, address: string) => {
  const [pathname, search = ""] = address.split("?");
  Object.assign(window, { location: { pathname, search: search && `?${search}` } });
  await act(async () => { root.render(createElement(screen)); });
};
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("indexedDB", { open: () => { throw new Error("nobody is known yet"); } });
  line.connected = false;
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a start without a connection", () => {
  it("says so after a few seconds, and goes on when it is back", async () => {
    await open(Connecting, "/mine");
    await pass(3_000);
    expect(text()).toBe(loading);
    await pass(2_000);
    expect(text()).toBe(brand.name + noConnection);
    line.connected = true;
    await act(async () => { line.changed(); });
    expect(text()).toBe(loading);
  });

  it.each([["/compose/shared", noConnection + sharedFilesStay], ["/compose/shared?share=failed", noConnection]])("at %s", async (address, words) => {
    await open(Connecting, address);
    await pass(5_000);
    expect(text()).toBe(brand.name + words);
  });
});

it.each([["/compose/shared", true], ["/compose/shared?share=failed", false], ["/", false]])("the sign-in page at %s says that shared files wait: %s", async (address, says) => {
  await open(SignIn, address);
  expect(text().includes(signIn.sharedFiles)).toBe(says);
});
