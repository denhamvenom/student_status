// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Loaded here too so a slow first load is not counted against a test's time limit. A load after vi.resetModules() is still a fresh copy.
import "./graphicEditor/LeaveQuestion";
import "./session";
import type { Page } from "./session";
import { CLEAR_KEY } from "./share/inboxStore";
import { fakeInboxDatabase } from "./share/testing";
import { RECORD_NAME } from "./signOutRecord";

// Signing out while the sign-in library is renewing the sign-in, in one window and in two. A renewal ends when the test says so.

// What @convex-dev/auth keeps and locks (react/client.tsx); the last test compares these with the installed library.
const JWT = "__convexAuthJWT_media";
const REFRESH = "__convexAuthRefreshToken_media";
const LIBRARY_LOCK = "__convexAuthRefreshToken";
const THEME = "venom-media:theme";
const MARK = "venom-media:signed-out";
const FLAG = "venom-media:signing-out";
const SLOW_MS = 60_000;
/** Two sign-ins of one person, and one of another: every sign-in has a session of its own. */
const [ANA, ANA_AGAIN, BEN] = ["token1|session1", "token2|session2", "token3|session3"];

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
function browser({ webLocks = true, blockedStorage = false, signedIn = "old" } = {}) {
  const data = new Map([[JWT, signedIn], [REFRESH, signedIn], [THEME, "dark"]]);
  const locks = lockManager();
  const windows = new Map<object, (key: string, newValue: string | null) => void>();
  let markWrites = 0;

  function write(from: object, key: string, value: string | null) {
    if (key === MARK) markWrites++;
    if ((data.get(key) ?? null) === value) return;
    if (value === null) data.delete(key); else data.set(key, value);
    for (const [owner, hear] of windows) if (owner !== from) setTimeout(() => hear(key, value), 0);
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
      let kept: [string, string | null][] | null = null;
      let address = "/compose?post=draft";
      let visibility: DocumentVisibilityState = "visible";
      const loads: string[] = [];
      const events = new EventTarget();
      const documentEvents = new EventTarget();
      const tab = new Map<string, string>();
      const allowed = () => { if (blockedStorage) throw new Error("storage is blocked"); };
      const storage = {
        get length() { allowed(); return data.size; },
        key: (index: number) => { allowed(); return [...data.keys()][index] ?? null; },
        getItem: (key: string) => { allowed(); return data.get(key) ?? null; },
        // A closed page runs no more, so nothing it still has pending may write.
        setItem: (key: string, value: string) => { allowed(); if (!closed) write(id, key, value); },
        removeItem: (key: string) => { allowed(); if (!closed) write(id, key, null); },
      };
      let refusing = false;
      let refusals = 0;
      const page = {
        addEventListener: events.addEventListener.bind(events),
        document: { addEventListener: documentEvents.addEventListener.bind(documentEvents), get visibilityState() { return visibility; } },
        localStorage: storage,
        sessionStorage: { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); }, removeItem: (key: string) => { tab.delete(key); } },
        navigator: { locks: webLocks ? { request: (name: string, run: () => unknown) => { if (!closed) locks.request(id, name, run); return Promise.resolve(); } } : undefined },
        history: {
          replaceState: (_data: unknown, _title: string, url: string) => {
            if (refusing) { refusals++; throw new Error("SecurityError: too many calls"); }
            if (!closed) address = url;
          },
        },
        location: { replace: (url: string) => { if (!closed) loads.push(url); } },
      } as unknown as Page;

      const fire = (event: Event) => { events.dispatchEvent(event); return event; };
      const hear = (key: string, newValue: string | null) => {
        if (closed) return;
        if (kept) kept.push([key, newValue]);
        else fire(Object.assign(new Event("storage"), { key, newValue }));
      };
      windows.set(id, hear);
      page.sessionStorage.setItem(session.DEV_KEY_STORAGE, "typed"); // before the guard, which may have to remove it
      // As main.tsx does. Without a database, or with nobody signed in, this starts at once.
      let started = false;
      const start = () => { started = true; session.guardSignOut(page); };
      session.startAfterRecord(() => { if (!closed) start(); }, page);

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
        started: () => started,
        address: () => address,
        refuseAddressChanges() { refusing = true; },
        refusals: () => refusals,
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
          for (const [key, newValue] of waiting) hear(key, newValue);
        },
        leaveAttempt: () => fire(new Event("beforeunload", { cancelable: true })),
        /** The sign-in the library holds in this page's memory: read at load, then taken or dropped as other windows write. It hears nothing of this window's own changes. */
        library() {
          let token = data.get(JWT) ?? null;
          events.addEventListener("storage", event => {
            const { key, newValue } = event as StorageEvent;
            if (key === JWT) token = newValue;
          });
          return {
            /** Whom the screens show: nobody while the app is hidden. */
            shows: () => (session.isSigningOut() ? null : token),
            signIn(person: string) {
              storage.setItem(JWT, person);
              storage.setItem(REFRESH, person);
              token = person;
            },
          };
        },
        /** A renewal as the library does it: it holds its lock until the server answers, then writes both keys, or nothing if it fails. */
        startRenewal(token = "renewed") {
          const answer = deferred();
          let failed = false;
          const renew = async () => {
            await answer.promise;
            if (failed) return;
            storage.setItem(JWT, token);
            storage.setItem(REFRESH, token);
          };
          if (webLocks) locks.request(id, LIBRARY_LOCK, renew); else void renew();
          return async ({ fails = false } = {}) => { failed = fails; answer.resolve(); await flush(); };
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
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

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
    expect(shared.authKeys()).toEqual([]); // at once: a hidden app may be ended before anything else runs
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

it("signs out though the browser refuses every address change", async () => {
  const shared = browser();
  const app = await shared.open();
  app.refuseAddressChanges();
  await app.tapSignOut().serverAnswers();
  expect(app.refusals()).toBe(2); // at the tap, and at the load of "/"
  expect(shared.authKeys()).toEqual([]);
  expect(app.loads).toEqual(["/"]);
});

it("loads, signs out and comes back without an error where storage is blocked", async () => {
  const shared = browser({ blockedStorage: true });
  const app = await shared.open();
  await app.tapSignOut().serverAnswers();
  app.hide();
  app.pageHides();
  app.pageShows(true);
  await flush();
  expect(app.loads).toEqual(["/", "/"]);
});

describe.each(locking)("an app that ends during a sign-out without warning, %s", (_locking, webLocks) => {
  it.each([["", false], [", though a renewal had just written its keys", true]])("starts signed out the next time%s", async (_case, renewed) => {
    const shared = browser({ webLocks });
    const app = await shared.open();
    const renewalEnds = renewed ? app.startRenewal() : null;
    app.tapSignOut();
    await renewalEnds?.();
    app.kill(); // no "hidden", no "pagehide"
    expect(shared.authKeys()).toEqual([JWT, REFRESH]);
    const next = await shared.open();
    await flush();
    expect(shared.authKeys()).toEqual([]);
    expect([next.devKey(), next.loads, next.session.isSigningOut()]).toEqual([null, [], false]);
    expect(shared.data.has(FLAG)).toBe(false);
  });

  it("tells a second window that never heard of the sign-out, so its renewal cannot write over the next person", async () => {
    const shared = browser({ webLocks });
    const first = await shared.open();
    const second = await shared.open();
    const renewalEnds = second.startRenewal();
    first.tapSignOut();
    first.kill(); // crashes during the wait, before anything wrote the mark
    const next = await shared.open();
    await flush();
    if (second.loads.length > 0) second.close(); // a window that asked for a new page is gone once it arrives, its renewal with it
    next.close(); // off to Google
    shared.signIn("B");
    await renewalEnds();
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["B", "B"]);
    expect([second.loads, next.loads]).toEqual([["/"], []]);
    expect(shared.markWrites()).toBe(1);
  });

  it.each([["one after the other", false], ["both finding the flag", true]])("does not keep two windows opened at once reloading each other, %s", async (_case, bothFindFlag) => {
    const shared = browser({ webLocks });
    const app = await shared.open();
    app.tapSignOut();
    app.kill();
    const one = await shared.open();
    if (bothFindFlag) shared.data.set(FLAG, "1"); // the second read it before the first removed it
    await flush(); // a later time, so its mark differs from the first one's
    const two = await shared.open();
    await flush();
    expect([one.loads, two.loads]).toEqual([bothFindFlag ? ["/"] : [], []]);
    expect(shared.authKeys()).toEqual([]);
    // Each new page finds no flag, so it writes no mark and moves nobody.
    const writes = shared.markWrites();
    one.close();
    two.close();
    const again = [await shared.open(), await shared.open()];
    await flush();
    expect(again.map(window => [window.loads, window.session.isSigningOut()])).toEqual([[[], false], [[], false]]);
    expect(shared.markWrites()).toBe(writes);
  });
});

describe.each(locking)("the next person after a sign-out, %s", (_locking, webLocks) => {
  /** Signs in where the start page has loaded, then loads the app once more. */
  async function staysSignedIn(shared: ReturnType<typeof browser>, start: App) {
    await flush();
    expect(shared.data.has(FLAG)).toBe(false);
    shared.signIn("second person");
    start.close();
    await shared.open();
    await flush();
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["second person", "second person"]);
    expect(shared.markWrites()).toBe(1);
  }

  it.each(endings)("stays signed in across reloads when %s", async (_ending, finish) => {
    const shared = browser({ webLocks });
    const app = await shared.open();
    await finish(app.tapSignOut());
    app.close();
    await staysSignedIn(shared, await shared.open());
  });

  it("stays signed in when only a second window that followed loads the start page", async () => {
    const shared = browser({ webLocks });
    const one = await shared.open();
    const two = await shared.open();
    await one.tapSignOut().serverAnswers();
    one.close();
    await flush();
    expect(two.loads).toEqual(["/"]);
    two.close();
    await staysSignedIn(shared, await shared.open());
  });
});

describe("a second window opened while the first is waiting for the server", () => {
  it("starts signed out", async () => {
    const shared = browser();
    const one = await shared.open();
    const tap = one.tapSignOut();
    const two = await shared.open();
    expect(shared.authKeys()).toEqual([]);
    expect([two.devKey(), two.loads]).toEqual([null, []]);
    await tap.serverAnswers();
    expect(shared.data.has(FLAG)).toBe(false);
  });

  it("keeps no keys from the first window’s renewal, though that window then ends without warning", async () => {
    const shared = browser();
    const one = await shared.open();
    const renewalEnds = one.startRenewal();
    one.tapSignOut();
    await shared.open();
    await renewalEnds();
    one.kill();
    await flush();
    expect(shared.authKeys()).toEqual([]);
  });
});

describe.each(locking)("a page kept while its renewal was still running, %s", (_locking, webLocks) => {
  /** The page is kept, someone signs out on a later page, the next person signs in on the page after that, and the kept page comes back. */
  async function comeBackToNextPerson(renewing: boolean) {
    const shared = browser({ webLocks });
    const earlier = await shared.open();
    const renewalEnds = renewing ? earlier.startRenewal() : null;
    earlier.keep();
    const later = await shared.open();
    await later.tapSignOut().serverAnswers();
    later.close();
    const next = await shared.open();
    await flush();
    shared.signIn("next person");
    next.close();
    earlier.pageShows(true);
    return { shared, earlier, renewalEnds };
  }

  it("does not leave the earlier person’s keys over the next person’s", async () => {
    const { shared, earlier, renewalEnds } = await comeBackToNextPerson(true);
    await renewalEnds?.();
    if (webLocks) expect(shared.authKeys()).toEqual([]); // at once, even if the start page never arrives
    earlier.pageHides();
    expect(shared.authKeys()).toEqual([]);
  });

  it("leaves the next person’s keys alone when no renewal was running", async () => {
    const { shared, earlier } = await comeBackToNextPerson(false);
    await flush();
    earlier.pageHides();
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["next person", "next person"]);
  });
});

describe("a window in use that opened on an unfinished sign-out", () => {
  /** A is in two windows and the second is renewing. The first signs out and crashes; a third opens, and the second follows but is slow to load. */
  async function thirdWindow({ renewing = true } = {}) {
    const shared = browser();
    const first = await shared.open();
    const second = await shared.open();
    const renewalEnds = renewing ? second.startRenewal() : null;
    first.tapSignOut();
    first.kill();
    const third = await shared.open();
    const library = third.library();
    await flush();
    expect([second.loads, third.loads]).toEqual([["/"], []]);
    return { shared, second, third, library, renewalEnds: renewalEnds! };
  }

  /** The next person signs in on a fresh page, which then loads once more. */
  async function signsInAndStays(shared: ReturnType<typeof browser>) {
    const page = await shared.open();
    const library = page.library();
    await flush();
    library.signIn("B");
    await flush();
    expect([page.loads, library.shows()]).toEqual([[], "B"]);
    page.close();
    const again = await shared.open();
    await flush();
    expect([again.loads, again.library().shows(), shared.data.get(REFRESH)]).toEqual([[], "B", "B"]);
    expect(shared.markWrites()).toBe(1);
  }

  it("does not go on as the earlier person when a late renewal ends after the next one signed in", async () => {
    const { shared, second, third, library, renewalEnds } = await thirdWindow();
    library.signIn("B");
    await renewalEnds();
    expect([library.shows(), third.session.isSigningOut(), third.loads]).toEqual([null, true, ["/"]]);
    expect(shared.authKeys()).toEqual([]);
    third.close();
    second.close();
    await flush();
    await signsInAndStays(shared);
  });

  it("loads the start page when a late renewal ends before anyone signed in, and the next person then stays", async () => {
    const { shared, second, third, library, renewalEnds } = await thirdWindow();
    await renewalEnds();
    expect([library.shows(), third.session.isSigningOut(), third.loads]).toEqual([null, true, ["/"]]);
    expect(shared.authKeys()).toEqual([]);
    expect(second.loads).toEqual(["/"]);
    third.close();
    second.close();
    await signsInAndStays(shared);
  });

  it.each([["no renewal is under way", false], ["the renewal under way fails before anyone signs in", true]])("stays as it is when %s", async (_case, renewing) => {
    const { shared, second, third, library, renewalEnds } = await thirdWindow({ renewing });
    if (renewing) await renewalEnds({ fails: true });
    second.close(); // its new page arrived
    library.signIn("B");
    await flush();
    expect([library.shows(), third.session.isSigningOut(), third.loads]).toEqual(["B", false, []]);
    expect([shared.data.get(JWT), shared.data.get(REFRESH)]).toEqual(["B", "B"]);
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
  // The refresh token is stored under the lock's name, then the namespace: session.ts finds it by that beginning.
  expect(lock).toBe(names.get("REFRESH_TOKEN_STORAGE_KEY"));
  expect(source).toContain("`${key}_${escapedNamespace}`");

  const shared = browser();
  shared.data.clear();
  for (const name of names.values()) shared.data.set(`${name}_media`, "kept");
  const app = await shared.open();
  await app.tapSignOut().serverAnswers();
  // There is no database here, so the shared files could not be cleared, and the next load still has to.
  expect([...shared.data.keys()].sort()).toEqual([CLEAR_KEY, MARK]);
  expect(shared.locks.names).toContain(lock);
});

describe("the record of the last sign-out, where localStorage was not saved in time", () => {
  /** A phone with its database. `signedOutAndEnded` is the fault: the app ends right after the tap, and localStorage is as it was before it. */
  function phone(options: Parameters<typeof browser>[0] = {}) {
    const shared = browser({ signedIn: ANA, ...options });
    const disk = fakeInboxDatabase();
    const becomes = (mode: Parameters<typeof disk.becomes>[0]) => { disk.becomes(mode); vi.stubGlobal("indexedDB", disk.indexedDB); };
    becomes("works");
    const open = async () => { const app = await shared.open(); await disk.settle(); return app; };
    const restore = (saved: Map<string, string>) => { shared.data.clear(); for (const [key, value] of saved) shared.data.set(key, value); };
    return {
      ...shared, disk, becomes, open,
      /** The start as it is before the database has answered. */
      openWithoutAnswer: shared.open,
      recorded: () => disk.held(RECORD_NAME, "record", "session"),
      refresh: () => shared.data.get(REFRESH),
      async signedOutAndEnded(app: App) {
        const saved = new Map(shared.data);
        app.tapSignOut();
        await disk.settle();
        app.kill();
        restore(saved);
        await flush();
      },
    };
  }
  /** What a start leaves that found a sign-out to finish: nobody signed in, no flag, the other windows told. */
  const signedOut = (shared: ReturnType<typeof phone>, app: App) => [shared.authKeys(), shared.data.has(FLAG), shared.data.has(MARK), app.started(), app.devKey(), app.loads];
  const SIGNED_OUT = [[], false, true, true, null, []];
  const recordTries = (shared: ReturnType<typeof phone>) => shared.disk.writing.filter(entry => entry.startsWith(RECORD_NAME)).length;

  it("signs the person out at the next start", async () => {
    const shared = phone();
    await shared.signedOutAndEnded(await shared.open());
    expect([shared.refresh(), shared.data.has(FLAG), shared.data.has(MARK)]).toEqual([ANA, false, false]);
    shared.disk.events.length = 0;
    const next = await shared.open();
    await flush();
    expect(signedOut(shared, next)).toEqual(SIGNED_OUT);
    expect(shared.disk.events).toContain("files clear"); // what was shared to the app goes too
  });

  it("holds the session ID and nothing else, asked to be safe on the disk, before anything else is done", async () => {
    const shared = phone();
    const app = await shared.open();
    shared.disk.writing.length = 0;
    const order: string[] = [];
    const flagged = app.storage.setItem;
    app.storage.setItem = (key, value) => { order.push(key, String(shared.disk.writing.length)); flagged(key, value); };
    app.tapSignOut();
    expect(order.slice(0, 2)).toEqual([FLAG, "1"]);
    expect([shared.disk.writing[0], shared.disk.commits]).toEqual([`${RECORD_NAME} strict`, [RECORD_NAME]]);
    await shared.disk.settle();
    expect(shared.recorded()).toBe("session1");
  });

  it("does nothing more at the starts after that", async () => {
    const shared = phone();
    await shared.signedOutAndEnded(await shared.open());
    (await shared.open()).close();
    const again = await shared.open();
    await flush();
    expect([again.started(), again.loads, shared.markWrites()]).toEqual([true, [], 1]);
  });

  it.each([["the same person", ANA_AGAIN], ["another person", BEN]])("leaves %s signed in who signs in afterwards", async (_who, token) => {
    const shared = phone();
    await shared.signedOutAndEnded(await shared.open());
    (await shared.open()).close();
    shared.signIn(token);
    for (let start = 0; start < 2; start++) {
      const app = await shared.open();
      await flush();
      expect([app.started(), app.session.isSigningOut(), app.loads, shared.refresh()]).toEqual([true, false, [], token]);
      app.close();
    }
    expect(shared.recorded()).toBe("session1");
  });

  it("is replaced by the next sign-out", async () => {
    const shared = phone();
    await shared.signedOutAndEnded(await shared.open());
    (await shared.open()).close();
    shared.signIn(BEN);
    await shared.signedOutAndEnded(await shared.open());
    expect(shared.recorded()).toBe("session3");
    await shared.open();
    await flush();
    expect(shared.authKeys()).toEqual([]);
  });

  it("knows the sign-in again after a renewal that was under way at the tap had written its keys", async () => {
    const shared = phone();
    const app = await shared.open();
    const renewalEnds = app.startRenewal("token9|session1");
    app.tapSignOut();
    await shared.disk.settle();
    await renewalEnds();
    app.kill();
    shared.data.delete(FLAG); // the renewal's keys were saved, the flag was not
    expect(shared.refresh()).toBe("token9|session1");
    const next = await shared.open();
    await flush();
    expect(signedOut(shared, next)).toEqual(SIGNED_OUT);
  });

  it("leaves a new sign-in alone that came after a renewal under way at the tap", async () => {
    const shared = phone();
    const app = await shared.open();
    const renewalEnds = app.startRenewal("token9|session1");
    const tap = app.tapSignOut();
    await renewalEnds();
    await tap.serverAnswers();
    app.close();
    await shared.disk.settle();
    shared.signIn(ANA_AGAIN);
    const next = await shared.open();
    await flush();
    expect([next.loads, next.session.isSigningOut(), shared.refresh()]).toEqual([[], false, ANA_AGAIN]);
  });

  it("does not hold up a start with nobody signed in, or one that finds the flag", async () => {
    const shared = phone();
    shared.becomes("hangs");
    shared.data.set(FLAG, "1");
    expect((await shared.openWithoutAnswer()).started()).toBe(true);
    await flush();
    expect(shared.authKeys()).toEqual([]);
    expect((await shared.openWithoutAnswer()).started()).toBe(true);
  });

  it("waits for a storage that hangs, but for a second at most, and then leaves the person signed in", async () => {
    const shared = phone();
    shared.becomes("hangs");
    const app = await shared.openWithoutAnswer();
    await vi.advanceTimersByTimeAsync(999);
    expect(app.started()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([app.started(), app.loads, shared.refresh()]).toEqual([true, [], ANA]);
  });

  it.each(["blocked", "missing"] as const)("starts at once where the database is %s, and signs out as before", async mode => {
    const shared = phone();
    shared.becomes(mode);
    const app = await shared.openWithoutAnswer();
    expect([app.started(), shared.refresh()]).toEqual([true, ANA]);
    await app.tapSignOut().serverAnswers();
    expect([shared.authKeys(), app.loads]).toEqual([[], ["/"]]);
  });

  describe("when the answer comes after the second", () => {
    async function late(signsInMeanwhile?: string, before: (shared: ReturnType<typeof phone>) => Promise<void> = async shared => { await shared.signedOutAndEnded(await shared.open()); }) {
      const shared = phone();
      await before(shared);
      shared.becomes("hangs");
      const app = await shared.openWithoutAnswer();
      await vi.advanceTimersByTimeAsync(1000);
      expect([app.started(), app.session.isSigningOut(), shared.refresh()]).toEqual([true, false, ANA]);
      if (signsInMeanwhile) shared.signIn(signsInMeanwhile);
      shared.disk.letGo();
      await shared.disk.settle();
      return { shared, app };
    }

    it("hides the app and loads the start page, which finishes the sign-out without a wait", async () => {
      const { shared, app } = await late();
      expect([app.session.isSigningOut(), app.loads, shared.data.get(FLAG)]).toEqual([true, ["/"], "1"]);
      expect(app.leaveAttempt().defaultPrevented).toBe(false);
      app.kill();
      shared.becomes("hangs");
      const next = await shared.openWithoutAnswer();
      await flush();
      expect(signedOut(shared, next)).toEqual(SIGNED_OUT);
    });

    it("changes nothing if it is about another sign-in", async () => {
      const { shared, app } = await late(undefined, async () => {});
      expect([app.session.isSigningOut(), app.loads, shared.refresh(), shared.data.has(FLAG)]).toEqual([false, [], ANA, false]);
    });

    it("changes nothing for someone who has signed in meanwhile", async () => {
      const { shared, app } = await late(BEN);
      expect([app.session.isSigningOut(), app.loads, shared.refresh(), shared.data.has(FLAG)]).toEqual([false, [], BEN, false]);
    });

    it("changes nothing in a page that is signing out by then", async () => {
      const shared = phone();
      await shared.signedOutAndEnded(await shared.open());
      shared.becomes("hangs");
      const app = await shared.openWithoutAnswer();
      await vi.advanceTimersByTimeAsync(1000);
      const tap = app.tapSignOut();
      shared.disk.letGo();
      await shared.disk.settle();
      expect(app.loads).toEqual([]);
      await tap.serverAnswers();
      expect([app.loads, shared.markWrites()]).toEqual([["/"], 1]);
    });
  });

  it("is still written when the tap comes before the database has opened", async () => {
    const shared = phone();
    shared.becomes("hangs");
    const app = await shared.openWithoutAnswer();
    await vi.advanceTimersByTimeAsync(1000);
    app.tapSignOut();
    shared.disk.letGo();
    await shared.disk.settle();
    expect(shared.recorded()).toBe("session1");
  });

  it("is written through a new connection when the browser has closed the one from the start", async () => {
    const shared = phone();
    const app = await shared.open();
    const deleted = new Promise(resolve => {
      const request = shared.disk.indexedDB.deleteDatabase(RECORD_NAME);
      request.onsuccess = () => resolve("deleted");
      request.onblocked = () => resolve("blocked");
    });
    expect(await deleted).toBe("deleted");
    app.tapSignOut();
    await shared.disk.settle();
    expect(shared.recorded()).toBe("session1");
  });

  it.each([["has heard so", true], ["has not heard so yet", false]])("is written through a new connection when the browser dropped the old one and the page %s", async (_case, heard) => {
    const shared = phone();
    const app = await shared.open();
    shared.disk.writing.length = 0;
    shared.disk.drop(RECORD_NAME, { heard });
    await shared.signedOutAndEnded(app);
    expect([shared.recorded(), recordTries(shared)]).toEqual(["session1", heard ? 1 : 2]);
    const next = await shared.open();
    await flush();
    expect(signedOut(shared, next)).toEqual(SIGNED_OUT);
  });

  it("is written again when the browser takes the write back after the commit", async () => {
    const shared = phone();
    const app = await shared.open();
    shared.disk.writing.length = 0;
    shared.disk.fails(RECORD_NAME, "aborts", 1);
    app.tapSignOut();
    await shared.disk.settle();
    expect([shared.recorded(), recordTries(shared)]).toEqual(["session1", 2]);
  });

  it.each(["throws", "aborts"] as const)("is tried twice and no more when every write %s, and signing out goes on", async fault => {
    const shared = phone();
    const app = await shared.open();
    shared.disk.writing.length = 0;
    shared.disk.fails(RECORD_NAME, fault, Infinity);
    const tap = app.tapSignOut();
    expect([app.session.isSigningOut(), shared.data.get(FLAG)]).toEqual([true, "1"]);
    await shared.disk.settle();
    await tap.serverAnswers();
    await shared.disk.settle();
    expect([recordTries(shared), shared.recorded(), shared.authKeys(), app.loads]).toEqual([2, undefined, [], ["/"]]);
  });

  it("gives every sign-out a second try of its own", async () => {
    const shared = phone();
    await shared.open();
    const { recordSignOut } = await import("./signOutRecord"); // the one this page uses
    shared.disk.writing.length = 0;
    shared.disk.fails(RECORD_NAME, "throws", 2);
    recordSignOut("session1");
    await shared.disk.settle();
    expect([shared.recorded(), recordTries(shared)]).toEqual([undefined, 2]);
    shared.disk.fails(RECORD_NAME, "throws", 1);
    recordSignOut("session3");
    await shared.disk.settle();
    expect([shared.recorded(), recordTries(shared)]).toEqual(["session3", 4]);
  });

  it("does not hold up the start when the database opens but can’t be read", async () => {
    const shared = phone();
    await shared.signedOutAndEnded(await shared.open());
    shared.disk.fails(RECORD_NAME, "unreadable", 1);
    const app = await shared.open(); // no time passes on the clock
    expect([app.started(), app.loads, shared.refresh()]).toEqual([true, [], ANA]);
  });

  it("names every session when the browser holds the keys of two servers", async () => {
    const shared = phone();
    shared.data.set("__convexAuthRefreshToken_other", BEN);
    await shared.signedOutAndEnded(await shared.open());
    expect(shared.recorded()).toBe("session1,session3");
    const next = await shared.open();
    await flush();
    expect(signedOut(shared, next)).toEqual(SIGNED_OUT);
  });

  it("is left alone by a sign-in whose token names no session, which also does not wait", async () => {
    const shared = phone({ signedIn: "token1" });
    shared.becomes("hangs");
    const app = await shared.openWithoutAnswer();
    expect(app.started()).toBe(true);
    shared.disk.letGo();
    await shared.disk.settle();
    shared.disk.writing.length = 0;
    await app.tapSignOut().serverAnswers();
    await shared.disk.settle();
    expect([recordTries(shared), shared.recorded(), shared.authKeys(), app.loads]).toEqual([0, undefined, [], ["/"]]);
  });

  it("does not stop signing out when it can’t be written", async () => {
    const shared = phone();
    const app = await shared.open();
    shared.becomes("full");
    const tap = app.tapSignOut();
    await shared.disk.settle();
    await tap.serverAnswers();
    expect([shared.recorded(), shared.authKeys(), app.loads]).toEqual([undefined, [], ["/"]]);
  });

  it("is written only by the window where Sign out was tapped", async () => {
    const shared = phone();
    const one = await shared.open();
    const two = await shared.open();
    shared.disk.writing.length = 0;
    await one.tapSignOut().serverAnswers();
    await shared.disk.settle();
    expect([one.loads, two.loads]).toEqual([["/"], ["/"]]);
    expect(recordTries(shared)).toBe(1);
  });

  it("signs out two windows that the browser opens again together", async () => {
    const shared = phone();
    const app = await shared.open();
    const other = await shared.open();
    other.kill();
    await shared.signedOutAndEnded(app);
    const [one, two] = [await shared.openWithoutAnswer(), await shared.openWithoutAnswer()];
    await shared.disk.settle();
    await flush();
    expect([one.started(), two.started(), shared.authKeys(), shared.data.has(FLAG)]).toEqual([true, true, [], false]);
  });
});

it("still finds the session ID where the installed sign-in library puts it", async () => {
  const entry = createRequire(import.meta.url).resolve("@convex-dev/auth/react");
  const read = (...path: string[]) => readFileSync(join(dirname(entry), "..", "server", "implementation", ...path), "utf8");
  // A refresh token is "<its own ID>|<session ID>".
  expect(read("utils.js")).toContain('REFRESH_TOKEN_DIVIDER = "|"');
  const tokens = read("refreshTokens.js");
  expect(tokens).toContain("return `${refreshTokenId}${REFRESH_TOKEN_DIVIDER}${sessionId}`");
  expect(tokens).toContain("const [refreshTokenId, sessionId] = refreshToken.split(REFRESH_TOKEN_DIVIDER)");
  // A renewal gives every new token the session it found, and makes none.
  const renewal = read("mutations", "refreshSession.js");
  expect(renewal).toContain("const sessionId = session._id;");
  expect([...renewal.matchAll(/generateTokensForSession\(ctx, config, \{\s+userId,\s+sessionId,/g)]).toHaveLength(3);
  expect(renewal).not.toContain("createNewAndDeleteExistingSession");
  // A sign-in makes a new session, unless a provider names one. Ours do not.
  for (const file of ["signIn.js", "verifyCodeAndSignIn.js"]) expect(read("mutations", file)).toContain("createNewAndDeleteExistingSession(ctx, config, userId)");
  expect(read("sessions.js")).toContain('ctx.db.insert("authSessions"');
  expect(readFileSync(new URL("../../../convex/auth.ts", import.meta.url), "utf8")).not.toContain("sessionId");
});
