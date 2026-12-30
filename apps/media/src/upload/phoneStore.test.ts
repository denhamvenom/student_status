import type { ConvexReactClient } from "convex/react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { guardSignOut, signOutOfPage, type Page } from "../session";
import { sawSignIn, sawUser } from "./liveUploads";
import { phoneStore } from "./phoneStore";

// Closing or reloading the page during an upload, signing out during one, and who a new upload says it is for. The page is a stand-in that keeps the
// order its listeners came in.

vi.mock("../graphics", () => ({ preparePhonePhoto: async () => ({ bytes: Uint8Array.from([1, 2, 3]), width: 1000, height: 1000 }) }));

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
const video = () => new File(["\0\0\0\0ftyp"], "a.mp4", { type: "video/mp4" });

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

it("names the person each upload is for, as the call is made", async () => {
  const sent: { as?: string }[] = [];
  let arrived: () => void = () => {};
  const nextCall = () => new Promise<void>(resolve => { arrived = resolve; });
  const server = { action: (_: unknown, args: { as?: string }) => { sent.push(args); arrived(); return new Promise(() => {}); }, mutation: () => new Promise(() => {}), query: () => new Promise(() => {}) };
  const store = phoneStore(server as unknown as ConvexReactClient, page);
  const photo = () => new File(["x"], "a.jpg", { type: "image/jpeg" });
  const added = async (file: File) => { const call = nextCall(); store.add([file], "picker"); await call; };

  sawSignIn(false, true);
  sawUser("ana");
  await added(video());
  sawUser("ben"); // stops Ana's upload; the call that may still be held goes on naming her
  expect(sent[0].as).toBe("ana");
  await added(photo());
  expect(sent[1].as).toBe("ben");

  // Signing out forgets nobody: what is held still has a name, and the same person is not refused after signing in again.
  sawSignIn(false, false);
  sawSignIn(false, true);
  sawUser("ben");
  await added(video());
  expect(sent[2].as).toBe("ben");
  sawSignIn(false, false);
  await added(photo());
  expect(sent[3].as).toBe("ben");
});
