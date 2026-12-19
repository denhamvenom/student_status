// @vitest-environment node
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

// These tests run the real public/sw.js and killSwitchSw.js in a sandbox with a fake worker scope, so what is checked is the
// code that ships, not a copy of it.
const ORIGIN = "https://media.example";
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

type Listener = (event: Record<string, unknown>) => void;

/** A small in-memory CacheStorage. `puts` records every write so a test can prove nothing was stored. */
function fakeCaches(initial: Record<string, string[]> = {}) {
  const stores = new Map<string, Map<string, unknown>>(Object.entries(initial).map(([name, urls]) => [name, new Map(urls.map(url => [url, `saved ${url}`]))]));
  const puts: string[] = [];
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (request: string | { url: string }) => {
        const url = typeof request === "string" ? request : new URL(request.url).pathname;
        return store.get(url) ?? store.get(url.startsWith("http") ? new URL(url).pathname : url);
      },
      put: async (request: string | { url: string }) => { puts.push(typeof request === "string" ? request : request.url); },
      addAll: async (requests: { url: string }[]) => { for (const request of requests) store.set(new URL(request.url).pathname, `saved ${new URL(request.url).pathname}`); },
    };
  };
  return { stores, puts, open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name) };
}

/** In a worker, a relative address is resolved against the worker's own address. */
class WorkerRequest {
  url: string;
  constructor(path: string, public init?: unknown) { this.url = new URL(path, ORIGIN).href; }
}

function load(file: string, caches = fakeCaches(), networkFails = false) {
  const listeners = new Map<string, Listener>();
  const fetchMock = vi.fn(async (request: { url: string }) => {
    if (networkFails) throw new TypeError("Failed to fetch");
    return new Response(`network ${request.url}`);
  });
  const clients = { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => [] as unknown[]) };
  const registration = { unregister: vi.fn(async () => true) };
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, listener: Listener) => listeners.set(type, listener), skipWaiting: vi.fn(), clients, registration };
  const context = vm.createContext({ self, caches, fetch: fetchMock, Request: WorkerRequest, Response, URL, indexedDB: undefined as unknown });
  vm.runInContext(read(file), context);
  return { context, listeners, fetchMock, clients, registration, self, caches };
}

function fetchEvent(url: string, { method = "GET", mode = "cors", range = false } = {}) {
  const respondWith = vi.fn();
  const event = { request: { method, url, mode, headers: { has: (name: string) => range && name === "range" }, clone: () => event.request }, respondWith, waitUntil: vi.fn() };
  return { event, respondWith };
}

describe("public/sw.js request rules", () => {
  const { context } = load("public/sw.js");
  const route = context.route as (request: { method: string; url: string; mode: string; hasRange: boolean }, origin: string, precache: string[]) => string;
  const precache = ["/", "/assets/index-1a2b3c4d.js", "/assets/index-9z8y7x6w.css", "/assets/fonts/inter-latin-wght-normal.woff2", "/theme-init.js", "/offline.css", "/manifest.webmanifest", "/icons/icon-192.png"];

  it.each([
    ["a saved shell file", "GET", `${ORIGIN}/assets/index-1a2b3c4d.js`, "cors", false, "shell"],
    ["a hashed style file", "GET", `${ORIGIN}/assets/index-9z8y7x6w.css`, "cors", false, "shell"],
    ["a font with no hash in its name", "GET", `${ORIGIN}/assets/fonts/inter-latin-wght-normal.woff2`, "cors", false, "shell"],
    ["the unhashed offline style", "GET", `${ORIGIN}/offline.css`, "cors", false, "shell"],
    ["a script with no hash in its name", "GET", `${ORIGIN}/theme-init.js`, "no-cors", false, "script"],
    ["an icon", "GET", `${ORIGIN}/icons/icon-192.png`, "no-cors", false, "shell"],
    ["a page the person opens", "GET", `${ORIGIN}/review`, "navigate", false, "navigate"],
    ["the entry page", "GET", `${ORIGIN}/`, "navigate", false, "navigate"],
    ["a same-origin file the build did not list", "GET", `${ORIGIN}/assets/other.js`, "cors", false, "ignore"],
    ["a listed file with a query string", "GET", `${ORIGIN}/assets/index-1a2b3c4d.js?x=1`, "cors", false, "ignore"],
    ["the worker script itself", "GET", `${ORIGIN}/sw.js`, "cors", false, "ignore"],
    ["a POST to /share (the share target is M6a)", "POST", `${ORIGIN}/share`, "navigate", false, "ignore"],
    ["a POST to any page", "POST", `${ORIGIN}/`, "cors", false, "ignore"],
    ["a PUT", "PUT", `${ORIGIN}/assets/index-1a2b3c4d.js`, "cors", false, "ignore"],
    ["a DELETE", "DELETE", `${ORIGIN}/`, "cors", false, "ignore"],
    ["a Range request for a listed file", "GET", `${ORIGIN}/assets/index-1a2b3c4d.js`, "cors", true, "ignore"],
    ["a Range request for a page", "GET", `${ORIGIN}/`, "navigate", true, "ignore"],
    ["Convex data", "GET", "https://sample-animal-123.convex.cloud/api/query", "cors", false, "ignore"],
    ["Convex storage", "GET", "https://sample-animal-123.convex.cloud/api/storage/abc", "cors", false, "ignore"],
    ["the Convex HTTP site", "GET", "https://sample-animal-123.convex.site/auth/callback", "cors", false, "ignore"],
    ["the R2 bucket", "GET", "https://0123abcd.r2.cloudflarestorage.com/media/photo.jpg?X-Amz-Signature=x", "cors", false, "ignore"],
    ["a look-alike host", "GET", `${ORIGIN}.evil.example/assets/index-1a2b3c4d.js`, "cors", false, "ignore"],
  ])("%s -> %s", (_name, method, url, mode, hasRange, expected) => {
    expect(route({ method, url, mode, hasRange }, ORIGIN, precache)).toBe(expected);
  });
});

describe("public/sw.js behavior", () => {
  it("never answers, fetches or stores a request it does not own", () => {
    const sw = load("public/sw.js");
    const fetchHandler = sw.listeners.get("fetch")!;
    const ignored: [string, Parameters<typeof fetchEvent>[1]][] = [
      ["https://sample-animal-123.convex.cloud/api/storage/abc", {}],
      ["https://0123abcd.r2.cloudflarestorage.com/media/video.mp4", { range: true }],
      [`${ORIGIN}/share`, { method: "POST", mode: "navigate" }],
      [`${ORIGIN}/assets/video.mp4`, { range: true }],
    ];
    for (const [url, options] of ignored) {
      const { event, respondWith } = fetchEvent(url, options);
      fetchHandler(event);
      expect(respondWith, url).not.toHaveBeenCalled();
    }
    expect(sw.fetchMock).not.toHaveBeenCalled();
    expect(sw.caches.puts).toEqual([]);
  });

  it("asks the network first for a script with no hash, and uses the saved copy only when offline", async () => {
    // The sandbox's PRECACHE is the development placeholder ["/"]; the build writes the real list, so the test adds the script to it.
    const withScript = (sw: ReturnType<typeof load>) => { vm.runInContext('PRECACHE.push("/theme-init.js")', sw.context); return sw; };
    const online = withScript(load("public/sw.js", fakeCaches({ "venom-media-shell-development": ["/theme-init.js"] })));
    const a = fetchEvent(`${ORIGIN}/theme-init.js`, { mode: "no-cors" });
    online.listeners.get("fetch")!(a.event);
    expect(await (await a.respondWith.mock.calls[0][0]).text()).toBe(`network ${ORIGIN}/theme-init.js`);

    const offline = withScript(load("public/sw.js", fakeCaches({ "venom-media-shell-development": ["/theme-init.js"] }), true));
    const b = fetchEvent(`${ORIGIN}/theme-init.js`, { mode: "no-cors" });
    offline.listeners.get("fetch")!(b.event);
    expect(await b.respondWith.mock.calls[0][0]).toBe("saved /theme-init.js");

    const empty = withScript(load("public/sw.js", fakeCaches(), true));
    const c = fetchEvent(`${ORIGIN}/theme-init.js`, { mode: "no-cors" });
    empty.listeners.get("fetch")!(c.event);
    await expect(c.respondWith.mock.calls[0][0]).rejects.toThrow("Failed to fetch");
  });

  it("serves a hashed file from the saved copy without asking the network", async () => {
    const sw = load("public/sw.js", fakeCaches({ "venom-media-shell-development": ["/assets/index-1a2b3c4d.js"] }));
    vm.runInContext('PRECACHE.push("/assets/index-1a2b3c4d.js")', sw.context);
    const { event, respondWith } = fetchEvent(`${ORIGIN}/assets/index-1a2b3c4d.js`);
    sw.listeners.get("fetch")!(event);
    expect(await respondWith.mock.calls[0][0]).toBe("saved /assets/index-1a2b3c4d.js");
    expect(sw.fetchMock).not.toHaveBeenCalled();
  });

  it("opens the saved page when the network is gone, and never writes a page it fetched", async () => {
    const caches = fakeCaches({ "venom-media-shell-development": ["/"] });
    const offline = load("public/sw.js", caches, true);
    const { event, respondWith } = fetchEvent(`${ORIGIN}/calendar`, { mode: "navigate" });
    offline.listeners.get("fetch")!(event);
    expect(await respondWith.mock.calls[0][0]).toBe("saved /");

    const online = load("public/sw.js", fakeCaches({ "venom-media-shell-development": ["/"] }));
    const next = fetchEvent(`${ORIGIN}/calendar`, { mode: "navigate" });
    online.listeners.get("fetch")!(next.event);
    expect(await (await next.respondWith.mock.calls[0][0]).text()).toBe(`network ${ORIGIN}/calendar`);
    expect(online.caches.puts).toEqual([]);
  });

  it("falls back to the offline page, then to plain text, when no saved page exists", async () => {
    const withPage = load("public/sw.js", fakeCaches({ "venom-media-shell-development": ["/offline"] }), true);
    const a = fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
    withPage.listeners.get("fetch")!(a.event);
    expect(await a.respondWith.mock.calls[0][0]).toBe("saved /offline");

    const empty = load("public/sw.js", fakeCaches(), true);
    const b = fetchEvent(`${ORIGIN}/`, { mode: "navigate" });
    empty.listeners.get("fetch")!(b.event);
    expect((await b.respondWith.mock.calls[0][0]).status).toBe(503);
  });

  it("saves the listed shell on install, and on activate removes only older venom-media caches", async () => {
    const caches = fakeCaches({ "venom-media-shell-old": ["/"], "venom-media-inbox-old": [], "venom-status-shell-v2": ["/"], "someone-else": [] });
    const sw = load("public/sw.js", caches);
    let installed: Promise<unknown> = Promise.resolve();
    sw.listeners.get("install")!({ waitUntil: (work: Promise<unknown>) => { installed = work; } });
    await installed;
    expect(caches.stores.get("venom-media-shell-development")?.has("/")).toBe(true);

    let activated: Promise<unknown> = Promise.resolve();
    sw.listeners.get("activate")!({ waitUntil: (work: Promise<unknown>) => { activated = work; } });
    await activated;
    expect([...caches.stores.keys()].sort()).toEqual(["someone-else", "venom-media-shell-development", "venom-status-shell-v2"]);
    expect(sw.clients.claim).toHaveBeenCalled();
  });

  it("waits for the person: it takes over only when the page sends SKIP_WAITING", () => {
    const sw = load("public/sw.js");
    sw.listeners.get("install")!({ waitUntil: () => undefined });
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.listeners.get("message")!({ data: { type: "SOMETHING_ELSE" } });
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.listeners.get("message")!({ data: { type: "SKIP_WAITING" } });
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
  });

  it("has no push or notification handlers and no POST handling", () => {
    const sw = load("public/sw.js");
    expect([...sw.listeners.keys()].sort()).toEqual(["activate", "fetch", "install", "message"]);
    expect(read("public/sw.js")).not.toMatch(/showNotification|blob:|importScripts|indexedDB/);
  });
});

describe("killSwitchSw.js (A-L1)", () => {
  function kill({ caches, databases }: { caches: Record<string, string[]>; databases?: string[] }) {
    const sw = load("killSwitchSw.js", fakeCaches(caches));
    const deleted: string[] = [];
    const client = { url: `${ORIGIN}/calendar`, navigate: vi.fn(async () => undefined) };
    sw.clients.matchAll.mockResolvedValue([client]);
    sw.context.indexedDB = {
      databases: async () => (databases ?? []).map(name => ({ name })),
      deleteDatabase: (name: string) => { const request: Record<string, () => void> = {}; deleted.push(name); queueMicrotask(() => request.onsuccess()); return request; },
    };
    return { ...sw, deleted, client };
  }
  const run = async (sw: ReturnType<typeof kill>) => {
    let done: Promise<unknown> = Promise.resolve();
    sw.listeners.get("activate")!({ waitUntil: (work: Promise<unknown>) => { done = work; } });
    await done;
  };

  it("takes over at once when installed", () => {
    const sw = kill({ caches: {} });
    sw.listeners.get("install")!({});
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
  });

  it("deletes every venom-media cache and database, unregisters, and reloads the open tabs", async () => {
    const sw = kill({ caches: { "venom-media-shell-abc": ["/"], "venom-media-inbox": [], "venom-status-shell-v2": ["/"] }, databases: ["venom-media-share", "venom-status-db"] });
    await run(sw);
    expect([...sw.caches.stores.keys()]).toEqual(["venom-status-shell-v2"]);
    expect(sw.deleted).toEqual(["venom-media-share"]);
    expect(sw.registration.unregister).toHaveBeenCalledOnce();
    expect(sw.client.navigate).toHaveBeenCalledWith(`${ORIGIN}/calendar`);
  });

  it("does not reload tabs when there was nothing to clear, so a page that registers it again cannot loop", async () => {
    const sw = kill({ caches: {}, databases: [] });
    await run(sw);
    expect(sw.registration.unregister).toHaveBeenCalledOnce();
    expect(sw.client.navigate).not.toHaveBeenCalled();
  });
});
