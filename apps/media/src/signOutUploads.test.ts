// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "./session";

// Signing out stops the uploads. The guard, the module of live stores and an upload store are the real ones; the browser and the server are not.
// A page that has signed out stays that way, so each test loads the modules again.

const MARK = "venom-media:signed-out";
const FLAG = "venom-media:signing-out";
const HASHES = "venom-media:upload-hashes";
const AUTH = "__convexAuthJWT_media";
const never = () => new Promise<never>(() => {});

/** `before` sets up what an earlier page load left, before the guard runs. `broken` is a store that fails when it is stopped. */
async function open({ before = (_data: Map<string, string>) => {}, broken = false } = {}) {
  const data = new Map([[AUTH, "signed in"]]);
  const events = new EventTarget();
  const documentEvents = new EventTarget();
  let visibility: DocumentVisibilityState = "visible";
  const loads: string[] = [];
  const locked: (() => unknown)[] = []; // what waits for the renewal lock, until the test frees it
  const storage = {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const page = {
    addEventListener: events.addEventListener.bind(events),
    document: { addEventListener: documentEvents.addEventListener.bind(documentEvents), get visibilityState() { return visibility; } },
    localStorage: storage,
    sessionStorage: storage,
    navigator: { locks: { request: (_name: string, run: () => unknown) => { locked.push(run); return Promise.resolve(); } } },
    history: { replaceState: () => {} },
    location: { replace: (url: string) => { loads.push(url); } },
  } as unknown as Page;

  const session = await import("./session");
  const { onStopAll } = await import("./upload/liveUploads");
  if (broken) onStopAll(() => { throw new Error("a store that fails"); }); // first, so the others come after it
  const { createPhoneUploads } = await import("./upload/phoneUploads");
  const signals: AbortSignal[] = [];
  const store = createPhoneUploads({
    preparePhonePhoto: (_photo, signal) => { signals.push(signal); return never(); },
    uploadPhoto: never,
    videos: { start: never, partUrls: never, recordPart: never, complete: never, abort: never },
    openUploads: never,
    asset: never,
    myAssets: never,
    storage,
  });
  before(data);
  session.guardSignOut(page);
  store.add([new File(["x"], "a.jpg", { type: "image/jpeg" }), new File(["x"], "b.jpg", { type: "image/jpeg" })]);

  return {
    data, loads, store, signals, page, session, onStopAll,
    lockFree: () => { for (const run of locked.splice(0)) run(); },
    stopped: () => store.getSnapshot().uploads.length === 0 && signals.every(signal => signal.aborted),
    fire: (type: string, extra: object = {}) => { events.dispatchEvent(Object.assign(new Event(type), extra)); },
    hide: () => { visibility = "hidden"; documentEvents.dispatchEvent(new Event("visibilitychange")); },
  };
}
type App = Awaited<ReturnType<typeof open>>;

/** Each way a page leaves the state "none", and whether it forgets the saved hashes. */
const ways: [string, boolean, (app: App) => void][] = [
  ["Sign out is tapped", true, app => { void app.session.signOutOfPage(never, app.page); }],
  ["another window signs out", true, app => { app.fire("storage", { key: MARK }); }],
  ["a kept page comes back from before a sign-out", false, app => { app.data.set(MARK, "1"); app.fire("pageshow", { persisted: true }); }],
];

// The first load of the upload code takes seconds on a busy machine, so it is done once, outside any test's time limit.
beforeAll(async () => { await import("./session"); await import("./upload/phoneUploads"); }, 60_000);
beforeEach(() => { vi.resetModules(); });

describe.each(ways)("when %s", (_way, forgets, leave) => {
  it("stops the uploads in the same tick", async () => {
    const app = await open();
    app.data.set(HASHES, "{}");
    expect(app.stopped()).toBe(false);
    leave(app); // nothing is awaited from here
    expect(app.stopped()).toBe(true);
    expect(app.data.has(HASHES)).toBe(!forgets);
    expect(app.signals).toHaveLength(1); // the second photo never started
  });

  it("goes on as ever when a store fails to stop, and stops the others", async () => {
    const app = await open({ broken: true });
    app.data.set(HASHES, "{}");
    expect(() => leave(app)).not.toThrow();
    expect(app.stopped()).toBe(true);
    expect(app.data.has(HASHES)).toBe(!forgets);
    expect(app.session.isSigningOut()).toBe(true);
  });
});

it("finishes a sign-out from the tap though a store fails to stop", async () => {
  const app = await open({ broken: true });
  const signOut = vi.fn(async () => {});
  await app.session.signOutOfPage(signOut, app.page);
  expect(signOut).toHaveBeenCalledTimes(1);
  expect([app.loads, app.data.has(AUTH), app.data.has(MARK)]).toEqual([["/"], false, true]);
});

it("forgets the saved hashes when a load finds an unfinished sign-out", async () => {
  const app = await open({ before: data => { data.set(FLAG, "1"); data.set(HASHES, "{}"); } });
  expect([app.data.has(HASHES), app.data.has(AUTH)]).toEqual([false, false]);
});

it("leaves uploads and saved hashes alone without a sign-out: a load, a hidden page, a page kept and shown again", async () => {
  const app = await open({ before: data => { data.set(HASHES, "{}"); } });
  app.hide();
  app.fire("pagehide");
  app.fire("pageshow", { persisted: true });
  app.fire("storage", { key: "venom-media:theme" });
  expect(app.stopped()).toBe(false);
  expect(app.data.has(HASHES)).toBe(true);
});

// A load that found an unfinished sign-out clears the keys again once the renewal lock is free: another window may have been renewing.
describe("when the renewal lock comes free", () => {
  async function opened() {
    const app = await open({ before: data => { data.set(FLAG, "1"); } });
    const stops: boolean[] = [];
    app.onStopAll(forgetHashes => { stops.push(forgetHashes); });
    app.data.set(HASHES, "{}"); // by now these may be the next person's
    return { app, stops };
  }

  it("stops the uploads of a window in use whose keys were just removed, and leaves the saved hashes", async () => {
    const { app, stops } = await opened();
    app.data.set(AUTH, "renewed");
    app.lockFree();
    expect(app.stopped()).toBe(true);
    expect([stops, app.data.has(HASHES), app.loads]).toEqual([[false], true, ["/"]]);
  });

  it("stops nothing when there was no key to remove", async () => {
    const { app, stops } = await opened();
    app.lockFree();
    expect(app.stopped()).toBe(false);
    expect([stops, app.loads]).toEqual([[], []]);
  });

  it.each(ways.slice(0, 2))("stops nothing more once %s", async (_way, _forgets, leave) => {
    const { app, stops } = await opened();
    leave(app);
    app.data.set(AUTH, "renewed");
    app.data.set(HASHES, "{}");
    app.lockFree();
    expect([stops, app.data.has(HASHES), app.data.has(AUTH)]).toEqual([[true], true, false]);
  });
});

const SRC = fileURLToPath(new URL(".", import.meta.url));
/** Every file of ours that runs when this one does, and the packages. `later` also follows what is only fetched when it is used. */
function loadedWith(entry: string, later: boolean) {
  const local = new Set<string>(), outside = new Set<string>();
  const follow = (file: string) => {
    const name = relative(SRC, file).replaceAll("\\", "/");
    if (local.has(name)) return;
    local.add(name);
    // Every import that is there when the app runs: `import type` is not.
    for (const match of readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\s)(?:[^;]*?\sfrom\s+)?"([^"]+)"|\bimport\(\s*"([^"]+)"/gm)) {
      const wanted = match[1] ?? (later ? match[2] : undefined);
      if (wanted === undefined || wanted.endsWith(".css")) continue;
      if (!wanted.startsWith(".")) { outside.add(wanted); continue; }
      const target = join(dirname(file), wanted);
      const path = [`${target}.ts`, `${target}.tsx`].find(one => { try { readFileSync(one); return true; } catch { return false; } });
      if (path) follow(path); // what is not there is made by Convex
    }
  };
  follow(join(SRC, entry));
  return { local: [...local].sort(), outside: [...outside].sort() };
}

it("adds no picture, compose or upload-store code to the first screen", () => {
  const { local, outside } = loadedWith("session.ts", true);
  // The share inbox only as far as signing out needs it: emptying it. The record is the small one of the last sign-out.
  expect(local).toEqual(["session.ts", "share/inboxStore.ts", "signOutRecord.ts", "upload/liveUploads.ts"]);
  expect(outside).toEqual(["@convex-dev/auth/react", "react"]);
});

it("loads of the share inbox only the clearing and whose it is with the app, and the rest when it is used", () => {
  const first = loadedWith("main.tsx", false).local;
  expect(first).toContain("Shell.tsx"); // so it can't pass by following nothing
  expect(first.filter(name => name.startsWith("share/"))).toEqual(["share/inboxOwner.ts", "share/inboxStore.ts"]);
  expect(first.filter(name => name.startsWith("compose/") || name.startsWith("upload/"))).toEqual(["upload/liveUploads.ts"]);
});
