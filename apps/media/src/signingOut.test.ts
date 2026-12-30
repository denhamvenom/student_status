import { createMemoryRouter, type BlockerFunction } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLeaving } from "./compose/leaving";
import { createSession as createPost } from "./compose/session";
import { settled, words } from "./compose/testing";
import { leavingGraphic } from "./graphicEditor/LeaveQuestion";
import type { Work } from "./graphicEditor/model";
import { createSession as createGraphic } from "./graphicEditor/session";
import { isSigningOut, SIGN_OUT_TIMEOUT_MS, signOutUnasked } from "./session";

// Signing out with something unsaved, on both screens that ask. The router, the guards and the sessions are the real ones.

const never = () => new Promise<never>(() => {});
function newPost() {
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
function graphicEditor() {
  const session = createGraphic({ name: "Match day", team: null }, {} as Work);
  session.change({} as Work);
  return { address: "/templates?tab=graphic", ...leavingGraphic(session) };
}

describe.each([["New post", newPost], ["the graphic editor", graphicEditor]])("signing out of %s with unsaved changes", (_name, screen) => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function open() {
    const guard = screen();
    const router = createMemoryRouter([{ path: "/" }, { path: "/mine" }, { path: "/compose" }, { path: "/templates" }], { initialEntries: [guard.address] });
    router.getBlocker("leave", guard.blocks);
    router.initialize();
    const at = () => router.state.location.pathname + router.state.location.search;
    const steps = { clearKey: vi.fn(), clearTokens: vi.fn() };
    return { guard, router, at, steps };
  }

  it("asks before leaving, as always", async () => {
    const { guard, router, at } = open();
    await router.navigate("/mine");
    expect([at(), guard.holdsPage()]).toEqual([guard.address, true]);
  });

  it("lets the person leave without a question from the tap on", async () => {
    const { guard, router, at, steps } = open();
    void signOutUnasked({ ...steps, signOut: never, restart: vi.fn() });
    expect(guard.holdsPage()).toBe(false);
    await router.navigate("/mine");
    await settled();
    expect(at()).toBe("/mine");
    await vi.runAllTimersAsync();
    router.dispose();
  });

  it("loads the app again without the browser’s question when the server sign-out finishes", async () => {
    const { guard, steps } = open();
    const heldAtRestart: boolean[] = [];
    await signOutUnasked({ ...steps, signOut: async () => null, restart: () => { heldAtRestart.push(guard.holdsPage()); } });
    expect(heldAtRestart).toEqual([false]);
    await vi.runAllTimersAsync();
    expect(guard.holdsPage()).toBe(true);
  });

  it("loads the app again without the browser’s question when the server never answers", async () => {
    const { guard, steps } = open();
    const heldAtRestart: boolean[] = [];
    void signOutUnasked({ ...steps, signOut: never, restart: () => { heldAtRestart.push(guard.holdsPage()); } });
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
    expect(heldAtRestart).toEqual([false]);
    expect(guard.holdsPage()).toBe(false); // the browser may ask a moment after it is told to load
    await vi.runAllTimersAsync();
  });

  it("asks again when the page is still there after a forced sign-out", async () => {
    const { guard, router, at, steps } = open();
    void signOutUnasked({ ...steps, signOut: never, restart: vi.fn() }); // as when someone presses Cancel in a question of the browser's
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS + 2000);
    await router.navigate("/mine");
    expect([at(), guard.holdsPage()]).toEqual([guard.address, true]);
  });

  it("stays silent through a second try that starts right after a forced one", async () => {
    const { guard, steps } = open();
    const forced = { ...steps, signOut: never, restart: vi.fn() };
    void signOutUnasked(forced);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS + 1000);
    void signOutUnasked(forced);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
    expect([forced.restart.mock.calls.length, guard.holdsPage()]).toEqual([2, false]);
    await vi.runAllTimersAsync();
    expect(guard.holdsPage()).toBe(true);
  });
});

it("starts each forced reload silent when a second tap outlasts the first one's two seconds", async () => {
  vi.useFakeTimers();
  try {
    const silentAtRestart: boolean[] = [];
    const forced = { signOut: never, clearKey: vi.fn(), clearTokens: vi.fn(), restart: () => { silentAtRestart.push(isSigningOut()); } };
    void signOutUnasked(forced);
    await vi.advanceTimersByTimeAsync(3000);
    void signOutUnasked(forced); // while the first is still waiting, so it cannot stop the first one's two seconds
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
    expect(silentAtRestart).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(isSigningOut()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(isSigningOut()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
