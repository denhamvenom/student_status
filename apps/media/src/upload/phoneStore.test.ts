import type { ConvexReactClient } from "convex/react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { guardSignOut, signOutOfPage, type Page } from "../session";
import { phoneStore } from "./phoneStore";

// Closing or reloading the page during an upload, and signing out during one. The page is a stand-in that keeps the order its listeners came in.

beforeAll(() => { vi.useFakeTimers(); });
afterAll(() => { vi.useRealTimers(); });

const none = { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const target = new EventTarget();
const page = {
  addEventListener: target.addEventListener.bind(target),
  localStorage: none, sessionStorage: none,
  document: { addEventListener: () => {}, visibilityState: "visible" },
  location: { replace: () => {} }, history: { replaceState: () => {} }, navigator: {},
} as unknown as Page;

/** A server that never answers, so whatever is started stays under way. */
const convex = { action: () => new Promise(() => {}), mutation: () => new Promise(() => {}), query: () => new Promise(() => {}) } as unknown as ConvexReactClient;
const video = () => new File([new Uint8Array(4)], "a.mp4", { type: "video/mp4" });

/** Whether the browser would ask "leave this page?". */
function asks() {
  const event = new Event("beforeunload", { cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it("is one store for the client, asks before the page closes during an upload, and never while signing out", () => {
  guardSignOut(page); // as main.tsx does, before anything else can listen
  const store = phoneStore(convex, page);
  expect(phoneStore(convex, page)).toBe(store);
  expect(asks()).toBe(false);
  store.add([video()], "picker");
  expect(asks()).toBe(true);
  store.stop(store.getSnapshot().uploads[0].id);
  expect(asks()).toBe(false);
  store.add([video()], "picker");
  expect(asks()).toBe(true);

  void signOutOfPage(() => new Promise(() => {}), page);
  expect(store.getSnapshot().uploads).toEqual([]);
  expect(asks()).toBe(false);
  // Even with an upload under way, the question can't come back: the listener added first stops the event.
  store.add([video()], "picker");
  expect(store.getSnapshot().uploads[0].state.status).toBe("preparing");
  expect(asks()).toBe(false);
});
