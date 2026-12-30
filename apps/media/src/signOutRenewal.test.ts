// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "./session";

// Signing out while the sign-in library is renewing the sign-in, in one window and in two. A renewal ends when the test says so.

// What @convex-dev/auth keeps and locks (react/client.tsx); the last test compares these with the installed library.
const JWT = "__convexAuthJWT_media";
const REFRESH = "__convexAuthRefreshToken_media";
const LIBRARY_LOCK = "__convexAuthRefreshToken";
const THEME = "venom-media:theme";
const MARK = "venom-media:signed-out";
const SLOW_MS = 60_000;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

/** One holder of a name at a time, in the order asked. A closed page's requests are dropped, the one it holds included. */
function lockManager() {
  type Ask = { owner: object; run: () => unknown };
  const queues = new Map<string, Ask[]>();
  const names: string[] = [];
  function grant(name: string) {
    const first = queues.get(name)?.[0];
    if (!first) return;
    void Promise.resolve().then(first.run).finally(() => {
      const queue = queues.get(name)!;
      if (queue[0] !== first) return;
      queue.shift();
      grant(name);
    });
  }
  return {
    names,
    request(owner: object, name: string, run: () => unknown) {
      names.push(name);
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      queue.push({ owner, run });
      if (queue.length === 1) grant(name);
    },
    drop(owner: object) {
      for (const [name, queue] of queues) {
        const left = queue.filter(ask => ask.owner !== owner);
        queues.set(name, left);
        if (queue[0]?.owner === owner) grant(name);
      }
    },
  };
}

/** What every window of one browser shares: localStorage, with its events to the other windows, and the Web Locks. */
function browser({ webLocks = true } = {}) {
  const data = new Map([[JWT, "old"], [REFRESH, "old"], [THEME, "dark"]]);
  const locks = lockManager();
  const windows = new Map<object, (key: string) => void>();
  let markWrites = 0;

  function write(from: object, key: string, value: string | null) {
    if (key === MARK) markWrites++;
    if ((data.get(key) ?? null) === value) return;
    if (value === null) data.delete(key); else data.set(key, value);
    for (const [owner, hear] of windows) if (owner !== from) setTimeout(() => hear(key), 0);
  }

  const shared = {
    data,
    locks,
    markWrites: () => markWrites,
    authKeys: () => [...data.keys()].filter(key => key.startsWith("__convexAuth")),
    signIn(person: string) {
      data.set(JWT, person);
      data.set(REFRESH, person);
    },

    /** A window with a fresh load of the app: the module's state starts again. */
    async open() {
      vi.resetModules();
      const session = await import("./session");
      const id = {};
      let closed = false;
      let kept: string[] | null = null;
      let address = "/compose?post=draft";
      let visibility: DocumentVisibilityState = "visible";
      const loads: string[] = [];
      const events = new EventTarget();
      const documentEvents = new EventTarget();
      const tab = new Map<string, string>();
      const storage = {
        get length() { return data.size; },
        key: (index: number) => [...data.keys()][index] ?? null,
        getItem: (key: string) => data.get(key) ?? null,
        // A closed page runs no more, so nothing it still has pending may write.
        setItem: (key: string, value: string) => { if (!closed) write(id, key, value); },
        removeItem: (key: string) => { if (!closed) write(id, key, null); },
      };
      const page = {
        addEventListener: events.addEventListener.bind(events),
        document: { addEventListener: documentEvents.addEventListener.bind(documentEvents), get visibilityState() { return visibility; } },
        localStorage: storage,
        sessionStorage: { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); }, removeItem: (key: string) => { tab.delete(key); } },
        navigator: { locks: webLocks ? { request: (name: string, run: () => unknown) => { if (!closed) locks.request(id, name, run); return Promise.resolve(); } } : undefined },
        history: { replaceState: (_data: unknown, _title: string, url: string) => { if (!closed) address = url; } },
        location: { replace: (url: string) => { if (!closed) loads.push(url); } },
      } as unknown as Page;

      const fire = (event: Event) => { events.dispatchEvent(event); return event; };
      const hear = (key: string) => {
        if (closed) return;
        if (kept) kept.push(key);
        else fire(Object.assign(new Event("storage"), { key }));
      };
      windows.set(id, hear);
      session.guardSignOut(page);
      page.sessionStorage.setItem(session.DEV_KEY_STORAGE, "typed");

      const kill = () => {
        closed = true;
        windows.delete(id);
        locks.drop(id);
      };
      const pageHides = () => fire(new Event("pagehide"));
      return {
        session,
        page,
        storage,
        loads,
        kill,
        pageHides,
        address: () => address,
        devKey: () => tab.get(session.DEV_KEY_STORAGE) ?? null,
        /** The new page arrives, or the window is closed. */
        close() { pageHides(); kill(); },
        hide() {
          visibility = "hidden";
          documentEvents.dispatchEvent(new Event("visibilitychange"));
        },
        /** Into the back/forward cache: whatever happens elsewhere reaches the page only after it is shown again. */
        keep() { pageHides(); kept = []; },
        pageShows(persisted: boolean) {
          const waiting = kept ?? [];
          kept = null;
          fire(Object.assign(new Event("pageshow"), { persisted }));
          for (const key of waiting) hear(key);
        },
        leaveAttempt: () => fire(new Event("beforeunload", { cancelable: true })),
        /** A renewal as the library does it: it holds its lock until the server answers, then writes both keys. */
        startRenewal() {
          const answer = deferred();
          const renew = async () => {
            await answer.promise;
            storage.setItem(JWT, "renewed");
            storage.setItem(REFRESH, "renewed");
          };
          if (webLocks) locks.request(id, LIBRARY_LOCK, renew); else void renew();
          return async () => { answer.resolve(); await flush(); };
        },
        /** Taps Sign out. The library's signOut removes the keys once the server has answered. */
        tapSignOut() {
          const server = deferred();
          const signOut = vi.fn(async () => {
            await server.promise;
            storage.removeItem(JWT);
            storage.removeItem(REFRESH);
          });
          void session.signOutOfPage(signOut, page);
          return { signOut, serverAnswers: async () => { server.resolve(); await flush(); } };
        },
      };
    },
  };
  return shared;
}

/** Lets promises settle and delivers the storage events. */
const flush = () => vi.advanceTimersByTimeAsync(1);

type Tap = { serverAnswers: () => Promise<void> };
const endings: [string, (tap: Tap) => Promise<unknown>][] = [
  ["the server sign-out finishes", tap => tap.serverAnswers()],
  ["the server never answers", async () => { await vi.advanceTimersByTimeAsync(8000); await flush(); }],
];
const locking = [["with Web Locks", true], ["without Web Locks", false]] as const;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe.each(endings)("a sign-in renewal during a sign-out where %s", (_name, finish) => {
  it("leaves no sign-in key when it ends before the server sign-out does", async () => {
    const shared = browser();
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    const tap = app.tapSignOut();
    await renewalEnds();
    await finish(tap);
    app.close();
    expect(shared.authKeys()).toEqual([]);
    expect(shared.data.get(THEME)).toBe("dark");
    expect(app.devKey()).toBeNull();
  });

  it.each([["right after the page load is asked for", 0], ["while the page load is slow", SLOW_MS]])("leaves no sign-in key when it ends %s", async (_when, wait) => {
    const shared = browser();
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await vi.advanceTimersByTimeAsync(wait);
    await renewalEnds();
    app.close();
    expect(shared.authKeys()).toEqual([]);
    expect(app.loads).toEqual(["/"]);
  });

  it("leaves no sign-in key when the new page never arrives", async () => {
    const shared = browser();
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await vi.advanceTimersByTimeAsync(SLOW_MS);
    await renewalEnds();
    expect(shared.authKeys()).toEqual([]);
    expect(app.address()).toBe("/");
  });

  it("removes the keys when the page goes, in a browser without Web Locks", async () => {
    const shared = browser({ webLocks: false });
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    await finish(app.tapSignOut());
    await renewalEnds();
    app.close();
    expect(shared.authKeys()).toEqual([]);
  });
});

describe("while the server sign-out is waiting", () => {
  it("removes the keys and the development key when the page is closed", async () => {
    const shared = browser();
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    app.tapSignOut();
    await renewalEnds();
    app.close();
    expect(shared.authKeys()).toEqual([]);
    expect(app.devKey()).toBeNull();
  });

  it("keeps no sign-in once the app is hidden, though no pagehide follows and a renewal ends afterwards", async () => {
    const shared = browser();
    const app = await shared.open();
    const renewalEnds = app.startRenewal();
    app.tapSignOut();
    expect(shared.authKeys()).toEqual([JWT, REFRESH]); // not at the tap: the server sign-out may need a renewal
    app.hide();
    await renewalEnds();
    expect(shared.authKeys()).toEqual([]);
    expect(app.devKey()).toBeNull();
    app.kill();
    expect(shared.authKeys()).toEqual([]);
  });

  it("finds the start address and no sign-in after a reload", async () => {
    const shared = browser();
    const app = await shared.open();
    app.tapSignOut();
    expect(app.address()).toBe("/");
    app.close();
    const reloaded = await shared.open();
    expect(shared.authKeys()).toEqual([]);
    expect(reloaded.loads).toEqual([]);
  });

  it("takes a second tap as the same sign-out, with one page load", async () => {
    const shared = browser();
    const app = await shared.open();
    const first = app.tapSignOut();
    await vi.advanceTimersByTimeAsync(3000);
    const second = app.tapSignOut();
    await first.serverAnswers();
    await vi.advanceTimersByTimeAsync(8000);
    expect(second.signOut).not.toHaveBeenCalled();
    expect(app.loads).toEqual(["/"]);
  });
});

type App = Awaited<ReturnType<ReturnType<typeof browser>["open"]>>;
it.each<[string, (app: App, end: () => Promise<void>) => Promise<unknown>]>([
  ["the page is hidden, then goes, then the wait ends", async (app, end) => { app.hide(); app.pageHides(); await end(); }],
  ["the page goes during the wait, then the wait ends", async (app, end) => { app.pageHides(); await end(); }],
  ["the wait ends, then the page is hidden and goes", async (app, end) => { await end(); app.hide(); app.pageHides(); }],
])("writes the signed-out mark once when %s", async (_name, run) => {
  const shared = browser();
  const app = await shared.open();
  const tap = app.tapSignOut();
  await run(app, tap.serverAnswers);
  expect(shared.markWrites()).toBe(1);
  expect(app.loads).toEqual(["/"]);
});

it("clears nothing without a sign-out: a first load, a hidden page, a reload", async () => {
  const shared = browser();
  const app = await shared.open();
  app.hide();
  app.close();
  const reloaded = await shared.open();
  expect(shared.authKeys()).toEqual([JWT, REFRESH]);
  expect(shared.markWrites()).toBe(0);
  expect([app.devKey(), reloaded.loads]).toEqual(["typed", []]);
});

it("keeps the library’s leave question away from the tap on, and not before", async () => {
  const shared = browser();
  const app = await shared.open();
  // The library adds its own listener after ours, and holds the page while it renews.
  app.page.addEventListener("beforeunload", event => event.preventDefault());
  expect(app.leaveAttempt().defaultPrevented).toBe(true);
  const tap = app.tapSignOut();
  expect(app.leaveAttempt().defaultPrevented).toBe(false);
  await tap.serverAnswers();
  await vi.advanceTimersByTimeAsync(SLOW_MS);
  expect(app.leaveAttempt().defaultPrevented).toBe(false);
});

describe.each(locking)("a second window, %s", (_locking, webLocks) => {
  describe.each(endings)("when the first signs out and %s", (_ending, finish) => {
    it.each(["before the first window asks for its page load", "while the first window loads", "after the first window is gone"] as const)("is not left signed in by its own renewal ending %s", async when => {
      const shared = browser({ webLocks });
      const one = await shared.open();
      const two = await shared.open();
      const renewalEnds = two.startRenewal();
      const tap = one.tapSignOut();
      if (when === "before the first window asks for its page load") await renewalEnds();
      await finish(tap);
      if (when === "while the first window loads") await renewalEnds();
      one.close();
      await flush();
      if (when === "after the first window is gone") await renewalEnds();
      if (webLocks) expect(shared.authKeys()).toEqual([]); // at once, even if this window's new page never arrives
      two.close();
      expect(shared.authKeys()).toEqual([]);
      expect([one.loads, two.loads]).toEqual([["/"], ["/"]]);
      expect(shared.markWrites()).toBe(1);
    });
  });
});

describe("a window that follows another window’s sign-out", () => {
  it("forgets its development key and does not hold the page for unsaved work", async () => {
    const shared = browser();
    const one = await shared.open();
    const two = await shared.open();
    // Loaded after window two, so it is window two's guard.
    const { leavingGraphic } = await import("./graphicEditor/LeaveQuestion");
    const guard = leavingGraphic({ unsaved: () => true });
    expect(guard.holdsPage()).toBe(true);
    await one.tapSignOut().serverAnswers();
    expect(guard.holdsPage()).toBe(false);
    expect(two.devKey()).toBeNull();
  });

  it("follows a sign-out that only got as far as hiding the first window", async () => {
    const shared = browser();
    const one = await shared.open();
    const two = await shared.open();
    one.tapSignOut();
    one.hide();
    one.kill();
    await flush();
    expect(two.loads).toEqual(["/"]);
    expect(shared.authKeys()).toEqual([]);
  });

  it("does not follow any other change in storage", async () => {
    const shared = browser();
    const one = await shared.open();
    const two = await shared.open();
    one.storage.setItem(THEME, "light");
    one.storage.setItem(REFRESH, "renewed");
    one.storage.removeItem(JWT);
    await flush();
    expect(two.loads).toEqual([]);
  });
});

describe("a page the browser kept in its back/forward cache", () => {
  it("after its own sign-out, loads the start page and leaves the next person signed in", async () => {
    const shared = browser();
    const app = await shared.open();
    const tap = app.tapSignOut();
    await tap.serverAnswers();
    app.keep();
    shared.signIn("next person");
    app.pageShows(true);
    app.pageHides();
    await flush();
    expect(app.loads).toEqual(["/", "/"]);
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["next person", "next person"]);
    expect(shared.markWrites()).toBe(1);
  });

  it("from before a sign-out on a later page, loads the start page and leaves the next person signed in", async () => {
    const shared = browser();
    const earlier = await shared.open();
    earlier.keep();
    const later = await shared.open();
    await later.tapSignOut().serverAnswers();
    later.close();
    shared.signIn("next person");
    earlier.pageShows(true);
    await flush();
    earlier.pageHides();
    expect(earlier.loads).toEqual(["/"]);
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["next person", "next person"]);
    expect(shared.markWrites()).toBe(1);
  });

  it("leaves the next person signed in when its wait for the server ends late", async () => {
    const shared = browser();
    const app = await shared.open();
    app.tapSignOut();
    app.keep();
    shared.signIn("next person");
    app.pageShows(true);
    await vi.advanceTimersByTimeAsync(8000);
    app.pageHides();
    expect(app.loads).toEqual(["/"]);
    expect(shared.authKeys()).toEqual([JWT, REFRESH]);
  });

  it.each([["kept, with no sign-out since it loaded", true], ["shown for the first time", false]])("stays as it is when %s", async (_name, persisted) => {
    const shared = browser();
    const app = await shared.open();
    app.pageShows(persisted);
    expect(app.loads).toEqual([]);
    expect(app.session.isSigningOut()).toBe(false);
  });
});

it("still matches the lock and key names of the installed sign-in library", async () => {
  const entry = createRequire(import.meta.url).resolve("@convex-dev/auth/react");
  const source = readFileSync(join(dirname(entry), "client.js"), "utf8");
  const names = new Map([...source.matchAll(/const (\w+_STORAGE_KEY) = "([^"]+)";/g)].map(match => [match[1], match[2]]));
  // The lock the renewal runs under: browserMutex is given one of those constants.
  const lock = names.get(/browserMutex\((\w+_STORAGE_KEY), async/.exec(source)?.[1] ?? "");
  expect([...names.keys()]).toEqual(expect.arrayContaining(["VERIFIER_STORAGE_KEY", "JWT_STORAGE_KEY", "REFRESH_TOKEN_STORAGE_KEY"]));
  expect(lock).toBeDefined();

  const shared = browser();
  shared.data.clear();
  for (const name of names.values()) shared.data.set(`${name}_media`, "kept");
  const app = await shared.open();
  await app.tapSignOut().serverAnswers();
  expect([...shared.data.keys()]).toEqual([MARK]);
  expect(shared.locks.names).toContain(lock);
});
