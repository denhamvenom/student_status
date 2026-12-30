// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Signing out while the sign-in library is renewing the sign-in. The renewal ends when the test says so.

// What @convex-dev/auth 0.0.100 keeps and locks (react/client.tsx).
const JWT = "__convexAuthJWT_media";
const REFRESH = "__convexAuthRefreshToken_media";
const LIBRARY_LOCK = "__convexAuthRefreshToken";
const SLOW_MS = 60_000;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    keys: () => [...data.keys()],
  };
}

/** One holder of a name at a time, in the order asked. */
function lockQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request: (name: string, run: () => unknown) => {
      const held = (tails.get(name) ?? Promise.resolve()).then(run);
      tails.set(name, held.catch(() => undefined));
      return held;
    },
  };
}

type Browser = { localStorage: ReturnType<typeof memoryStorage>; locks: ReturnType<typeof lockQueue> | undefined };

/** A fresh load of the app: the module's state starts again, the storage is the browser's. */
async function load(browser: Browser = { localStorage: memoryStorage(), locks: lockQueue() }) {
  vi.resetModules();
  const session = await import("./session");
  const events = new EventTarget();
  const page = {
    addEventListener: events.addEventListener.bind(events),
    localStorage: browser.localStorage,
    sessionStorage: memoryStorage(),
    navigator: { locks: browser.locks as unknown as LockManager | undefined },
    location: { replace: vi.fn() },
    history: { replaceState: vi.fn() },
  };
  session.guardSignOut(page);
  browser.localStorage.setItem(JWT, "old");
  browser.localStorage.setItem(REFRESH, "old");
  browser.localStorage.setItem("venom-media:theme", "dark");
  page.sessionStorage.setItem(session.DEV_KEY_STORAGE, "typed");

  const authKeys = () => browser.localStorage.keys().filter(key => key.startsWith("__convexAuth"));
  const fire = (event: Event) => { events.dispatchEvent(event); return event; };
  const pageHides = () => fire(new Event("pagehide"));
  const pageShows = (persisted: boolean) => fire(Object.assign(new Event("pageshow"), { persisted }));
  const leaveAttempt = () => fire(new Event("beforeunload", { cancelable: true }));

  /** A renewal as the library does it: it holds its lock until the server answers, then writes both keys. */
  function startRenewal() {
    const answer = deferred();
    const renew = async () => {
      await answer.promise;
      browser.localStorage.setItem(JWT, "renewed");
      browser.localStorage.setItem(REFRESH, "renewed");
    };
    const done = browser.locks ? browser.locks.request(LIBRARY_LOCK, renew) : renew();
    return async () => { answer.resolve(); await done; await vi.advanceTimersByTimeAsync(0); };
  }

  /** Taps Sign out. The library's signOut removes the keys once the server has answered. */
  function tapSignOut() {
    const server = deferred();
    void session.signOutOfPage(async () => {
      await server.promise;
      browser.localStorage.removeItem(JWT);
      browser.localStorage.removeItem(REFRESH);
    }, page);
    return { serverAnswers: async () => { server.resolve(); await vi.advanceTimersByTimeAsync(0); } };
  }

  return { session, page, browser, authKeys, pageHides, pageShows, leaveAttempt, startRenewal, tapSignOut };
}

type Tap = { serverAnswers: () => Promise<void> };
const endings: [string, (tap: Tap) => Promise<unknown>][] = [
  ["the server sign-out finishes", tap => tap.serverAnswers()],
  ["the server never answers", () => vi.advanceTimersByTimeAsync(8000)],
];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe.each(endings)("a sign-in renewal during a sign-out where %s", (_name, finish) => {
  it("leaves no sign-in key when it ends before the server sign-out does", async () => {
    const app = await load();
    const renewalEnds = app.startRenewal();
    const tap = app.tapSignOut();
    await renewalEnds();
    await finish(tap);
    app.pageHides();
    expect(app.authKeys()).toEqual([]);
    expect(app.browser.localStorage.getItem("venom-media:theme")).toBe("dark");
    expect(app.page.sessionStorage.getItem(app.session.DEV_KEY_STORAGE)).toBeNull();
  });

  it.each([["right after the page load is asked for", 0], ["while the page load is slow", SLOW_MS]])("leaves no sign-in key when it ends %s", async (_when, wait) => {
    const app = await load();
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await vi.advanceTimersByTimeAsync(wait);
    await renewalEnds();
    app.pageHides();
    expect(app.authKeys()).toEqual([]);
    expect(app.page.location.replace).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("leaves no sign-in key and no app on screen when the new page never arrives", async () => {
    const app = await load();
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await vi.advanceTimersByTimeAsync(SLOW_MS);
    await renewalEnds();
    expect(app.authKeys()).toEqual([]);
    expect(app.session.hasLeft()).toBe(true);
    expect(app.page.history.replaceState).toHaveBeenCalledWith(null, "", "/");
  });

  it("removes the keys when the page goes, in a browser without Web Locks", async () => {
    const app = await load({ localStorage: memoryStorage(), locks: undefined });
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await renewalEnds();
    app.pageHides();
    expect(app.authKeys()).toEqual([]);
  });
});

it("removes the keys and the development key when the page is closed while the server has not answered", async () => {
  const app = await load();
  const renewalEnds = app.startRenewal();
  app.tapSignOut();
  await renewalEnds();
  app.pageHides();
  expect(app.authKeys()).toEqual([]);
  expect(app.page.sessionStorage.getItem(app.session.DEV_KEY_STORAGE)).toBeNull();
});

it("leaves the sign-in alone when a page goes without a sign-out", async () => {
  const app = await load();
  app.pageHides();
  expect(app.authKeys()).toEqual([JWT, REFRESH]);
});

it("keeps the library’s leave question away while signing out, and only then", async () => {
  const app = await load();
  // The library adds its own listener after ours, and holds the page while it renews.
  app.page.addEventListener("beforeunload", event => event.preventDefault());
  expect(app.leaveAttempt().defaultPrevented).toBe(true);
  const askedAtLoad: boolean[] = [];
  app.page.location.replace.mockImplementation(() => { askedAtLoad.push(app.leaveAttempt().defaultPrevented); });
  app.tapSignOut();
  expect(app.leaveAttempt().defaultPrevented).toBe(false);
  await vi.advanceTimersByTimeAsync(8000);
  expect(askedAtLoad).toEqual([false]);
  expect(app.leaveAttempt().defaultPrevented).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(app.leaveAttempt().defaultPrevented).toBe(true); // the page is still there, so its questions are back
});

describe("a page the browser kept in its back/forward cache", () => {
  it("loads the start page instead of showing itself after its own sign-out", async () => {
    const app = await load();
    await app.tapSignOut().serverAnswers();
    app.pageHides();
    app.page.location.replace.mockClear();
    app.pageShows(true);
    expect(app.page.location.replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(app.session.hasLeft()).toBe(true);
  });

  it("does the same after a sign-out on a later page, without signing out whoever is there now", async () => {
    const earlier = await load();
    const later = await load(earlier.browser);
    await later.tapSignOut().serverAnswers();
    earlier.browser.localStorage.setItem(REFRESH, "next person");
    earlier.pageShows(true);
    expect(earlier.page.location.replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(earlier.session.hasLeft()).toBe(true);
    expect(earlier.authKeys()).toEqual([REFRESH]);
  });

  it.each([["kept, with no sign-out since it loaded", true], ["shown for the first time", false]])("stays as it is when %s", async (_name, persisted) => {
    const app = await load();
    app.pageShows(persisted);
    expect(app.page.location.replace).not.toHaveBeenCalled();
    expect(app.session.hasLeft()).toBe(false);
  });
});
