import { createMemoryRouter, type BlockerFunction } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession as createPost } from "./compose/session";
import { settled, words } from "./compose/testing";
import type { Work } from "./graphicEditor/model";
import { createSession as createGraphic } from "./graphicEditor/session";
import { SIGN_OUT_TIMEOUT_MS, type Page } from "./session";
// The guards each test loads, loaded here too so a slow first load is not counted against a test's time limit.
import "./compose/leaving";
import "./graphicEditor/LeaveQuestion";

// Signing out with something unsaved, on both screens that ask. The router, the guards and the sessions are the real ones.
// A page that has signed out stays that way, so each test loads the guards again.

const never = () => new Promise<never>(() => {});
async function newPost() {
  const { createLeaving } = await import("./compose/leaving");
  const session = createPost({
    stored: null, saved: null, words: words(), files: [], online: true, onDuplicate() {},
    server: { create: never, update: never, submit: never, resubmit: never, remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: never, watch: () => () => {}, prepare: never, save: never, explain: () => "failed", gone: "gone" },
  });
  session.update({ caption: "Hello" });
  const leaving = createLeaving(session);
  const blocks: BlockerFunction = ({ currentLocation, nextLocation }) => leaving.asks(currentLocation, nextLocation);
  return { address: "/compose?post=made", blocks, holdsPage: () => leaving.holdsPage() };
}
async function graphicEditor() {
  const { leavingGraphic } = await import("./graphicEditor/LeaveQuestion");
  const session = createGraphic({ name: "Match day", team: null }, {} as Work);
  session.change({} as Work);
  return { address: "/templates?tab=graphic", ...leavingGraphic(session) };
}

describe.each([["New post", newPost], ["the graphic editor", graphicEditor]])("signing out of %s with unsaved changes", (_name, screen) => {
  beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); });
  afterEach(() => { vi.useRealTimers(); });

  async function open() {
    const guard = await screen();
    const router = createMemoryRouter([{ path: "/" }, { path: "/mine" }, { path: "/compose" }, { path: "/templates" }], { initialEntries: [guard.address] });
    router.getBlocker("leave", guard.blocks);
    router.initialize();
    const at = () => router.state.location.pathname + router.state.location.search;
    const none = { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const load = vi.fn();
    const page = { localStorage: none, sessionStorage: none, history: { replaceState: () => {} }, location: { replace: load }, navigator: {} } as unknown as Page;
    const { signOutOfPage } = await import("./session");
    const signOut = (server: () => Promise<unknown>) => signOutOfPage(server, page);
    return { guard, router, at, load, signOut };
  }

  it("asks before leaving, as always", async () => {
    const { guard, router, at } = await open();
    await router.navigate("/mine");
    expect([at(), guard.holdsPage()]).toEqual([guard.address, true]);
  });

  it("lets the person leave without a question from the tap on", async () => {
    const { guard, router, at, signOut } = await open();
    void signOut(never);
    expect(guard.holdsPage()).toBe(false);
    await router.navigate("/mine");
    await settled();
    expect(at()).toBe("/mine");
    router.dispose();
  });

  it.each([["the server sign-out finishes", async () => null], ["the server never answers", never]])("loads the app again without the browser’s question when %s", async (_when, server) => {
    const { guard, load, signOut } = await open();
    const heldAtLoad: boolean[] = [];
    load.mockImplementation(() => { heldAtLoad.push(guard.holdsPage()); });
    void signOut(server);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
    expect(heldAtLoad).toEqual([false]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(guard.holdsPage()).toBe(false); // the app is hidden by now, so there is nothing left to ask about
  });
});
