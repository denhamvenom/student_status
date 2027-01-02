// @vitest-environment node
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSourceType, sourceKind, type SourceType } from "../../convex/lib/mediaLibrary";
import { MAX_POST_ITEMS } from "../../convex/lib/mediaPost";
import { IMAGE_SOURCE_MAX_BYTES } from "../../convex/lib/mediaSpec";
import { MAX_VIDEO_BYTES } from "../../convex/lib/mediaUpload";
import { PHONE_TYPES } from "./src/compose/PhoneButtons";
import { INBOX_NAME } from "./src/share/inboxStore";
import { RECORD_NAME } from "./src/signOutRecord";
import { fakeInboxDatabase, shareWorker, sized } from "./src/share/testing";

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
    ["files shared from another app", "POST", `${ORIGIN}/share`, "navigate", false, "share"],
    ["a POST to /share that opens no page", "POST", `${ORIGIN}/share`, "cors", false, "ignore"],
    ["a POST to /share with a query", "POST", `${ORIGIN}/share?x=1`, "navigate", false, "ignore"],
    ["a POST under /share", "POST", `${ORIGIN}/share/more`, "navigate", false, "ignore"],
    ["a POST to another page", "POST", `${ORIGIN}/compose/shared`, "navigate", false, "ignore"],
    ["a POST to /share of another site", "POST", "https://elsewhere.example/share", "navigate", false, "ignore"],
    ["a PUT to /share", "PUT", `${ORIGIN}/share`, "navigate", false, "ignore"],
    ["the address /share typed in", "GET", `${ORIGIN}/share`, "navigate", false, "navigate"],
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
      [`${ORIGIN}/share`, { method: "POST", mode: "cors" }],
      [`${ORIGIN}/compose`, { method: "POST", mode: "navigate" }],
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

  it("has no push or notification handlers, and loads no other script", () => {
    const sw = load("public/sw.js");
    expect([...sw.listeners.keys()].sort()).toEqual(["activate", "fetch", "install", "message"]);
    expect(read("public/sw.js")).not.toMatch(/showNotification|blob:|importScripts/);
  });
});

describe("files shared from another app", () => {
  type Row = { id: number; arrivedAt: number; owner: string | null; signedOut: boolean; file: File };
  const HOUR = 60 * 60 * 1000;
  const NONE = { heic: 0, kind: 0, empty: 0, large: 0, many: 0, full: 0 };
  const photo = (name: string, size = 1000) => sized(name, "image/jpeg", size);
  const video = (name: string, size = 1000) => sized(name, "video/mp4", size);
  function setup() {
    const clock = { now: 10 * HOUR };
    const inbox = fakeInboxDatabase();
    const worker = shareWorker(inbox, () => clock.now);
    return { clock, inbox, worker, names: () => inbox.rows<Row>("files").map(row => row.file.name), last: () => inbox.fact<{ arrived: number; leftOut: typeof NONE }>("leftOut") };
  }

  it("keeps them, then opens the screen that shows them", async () => {
    const { clock, inbox, worker, last } = setup();
    expect(await worker.post({ files: [photo("a.jpg"), video("b.mp4")] })).toMatchObject({ status: 303, to: "/compose/shared" });
    expect(inbox.rows<Row>("files").map(({ file, ...row }) => ({ ...row, name: file.name }))).toEqual([
      { id: 1, arrivedAt: clock.now, owner: null, signedOut: true, name: "a.jpg" },
      { id: 2, arrivedAt: clock.now, owner: null, signedOut: true, name: "b.mp4" },
    ]);
    expect(last()).toMatchObject({ arrived: 2, leftOut: NONE });
  });

  it("reads the files and never the title, the text or the link", async () => {
    const { worker, names } = setup();
    const answer = await worker.post({ files: ["a word under the same name", photo("a.jpg")] });
    expect(answer?.read).toEqual(["getAll files"]);
    expect(names()).toEqual(["a.jpg"]);
  });

  it("has the limits and the kinds that the app and the server have", () => {
    const { worker } = setup();
    const kinds = [...worker.value<Map<string, number>>("SHARE_KINDS")];
    expect(kinds.map(([type]) => type)).toEqual(PHONE_TYPES.split(","));
    for (const [type, most] of kinds) {
      expect(isSourceType(type)).toBe(true);
      expect(most).toBe(sourceKind(type as SourceType) === "video" ? MAX_VIDEO_BYTES : IMAGE_SOURCE_MAX_BYTES);
    }
    expect(worker.value("SHARE_MAX_FILES")).toBe(MAX_POST_ITEMS);
    expect(worker.value("SHARE_MAX_BYTES")).toBe(600_000_000);
    expect(worker.value("INBOX_NAME")).toBe(INBOX_NAME);
  });

  it.each([
    ["another kind", [sized("a.gif", "image/gif", 5)], { kind: 1 }],
    ["a page", [sized("a.html", "text/html", 5)], { kind: 1 }],
    ["a file that says no kind", [sized("a", "", 5)], { kind: 1 }],
    ["an empty photo and an empty video", [photo("a.jpg", 0), video("a.mp4", 0)], { empty: 2 }],
    ["a photo over 25 MB", [photo("a.jpg", 25_000_001)], { large: 1 }],
    ["a video over 300 MB", [video("a.mp4", 300_000_001)], { large: 1 }],
  ])("leaves out %s and counts it", async (_what, files, leftOut) => {
    const { worker, names, last } = setup();
    await worker.post({ files: [photo("good.jpg", 25_000_000), ...files] });
    expect(names()).toEqual(["good.jpg"]);
    expect(last()).toMatchObject({ arrived: 1 + files.length, leftOut: { ...NONE, ...leftOut } });
  });

  it("keeps neither the bytes nor the name of a HEIC photo", async () => {
    const { inbox, worker, last } = setup();
    await worker.post({ files: [sized("IMG_secret.heic", "image/heic", 5), sized("IMG_secret.heif", "image/heif", 5)] });
    expect(inbox.rows("files")).toEqual([]);
    expect(JSON.stringify(inbox.rows("facts"))).not.toContain("secret");
    expect(last()?.leftOut).toEqual({ ...NONE, heic: 2 });
  });

  it("adds shares up to one limit of ten files, and leaves the earlier ones as they were", async () => {
    const { clock, inbox, worker, names, last } = setup();
    await worker.post({ files: Array.from({ length: 7 }, (_, n) => photo(`first-${n}.jpg`)) });
    const before = inbox.rows<Row>("files");
    clock.now += 5;
    await worker.post({ files: Array.from({ length: 5 }, (_, n) => photo(`second-${n}.jpg`)) });
    expect(names()).toHaveLength(10);
    expect(inbox.rows<Row>("files").slice(0, 7)).toEqual(before);
    expect(inbox.rows<Row>("files").slice(7).map(row => row.arrivedAt)).toEqual([clock.now, clock.now, clock.now]);
    expect(last()).toMatchObject({ arrived: 5, leftOut: { ...NONE, many: 2 } });
  });

  it("holds 600 MB over all shares, and still takes a smaller file that fits", async () => {
    const { worker, names, last } = setup();
    await worker.post({ files: [video("a.mp4", 300_000_000)] });
    await worker.post({ files: [video("b.mp4", 290_000_000), video("c.mp4", 10_000_001), photo("d.jpg", 10_000_000)] });
    expect(names()).toEqual(["a.mp4", "b.mp4", "d.jpg"]);
    expect(last()?.leftOut).toEqual({ ...NONE, full: 1 });
  });

  it("keeps to the limit when two shares arrive at once", async () => {
    const { worker, names } = setup();
    const ten = (from: string) => ({ files: Array.from({ length: 8 }, (_, n) => photo(`${from}${n}.jpg`)) });
    await Promise.all([worker.post(ten("a")), worker.post(ten("b"))]);
    expect(names()).toHaveLength(10);
  });

  it.each([["an hour has passed", HOUR], ["the clock was set back", -1]])("deletes earlier files on a new share when %s, and makes room", async (_when, later) => {
    const { clock, worker, names } = setup();
    await worker.post({ files: Array.from({ length: 10 }, (_, n) => photo(`old-${n}.jpg`)) });
    clock.now += later;
    await worker.post({ files: [photo("new.jpg")] });
    expect(names()).toEqual(["new.jpg"]);
  });

  it("does not give earlier files more time when more are shared", async () => {
    const { clock, worker, names } = setup();
    await worker.post({ files: [photo("old.jpg")] });
    clock.now += HOUR - 1;
    await worker.post({ files: [photo("new.jpg")] });
    expect(names()).toEqual(["old.jpg", "new.jpg"]);
    clock.now += 1;
    await worker.activate();
    expect(names()).toEqual(["new.jpg"]);
  });

  it("reads whose the inbox is and writes the files in one transaction, so a person named meanwhile is not missed", async () => {
    const { inbox, worker } = setup();
    await worker.post({ files: [photo("a.jpg")] });
    expect(inbox.events.filter(event => event === "completed")).toHaveLength(1);
  });

  describe("when storage doesn’t answer", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
    afterEach(() => { vi.useRealTimers(); });
    const waits = (work: Promise<unknown>) => Promise.race([work.then(() => "ended"), new Promise(resolve => { setImmediate(() => resolve("waiting")); })]);

    it("ends its activation after two seconds, so pages are answered", async () => {
      const { inbox, worker } = setup();
      inbox.becomes("hangs");
      const activated = worker.activate();
      await inbox.settle();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(await waits(activated)).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(await waits(activated)).toBe("ended");
      inbox.letGo();
      expect(inbox.open()).toBe(0);
    });

    it("opens the screen after ten seconds and says so, and keeps nothing if it answers later", async () => {
      const { inbox, worker, names } = setup();
      inbox.becomes("hangs");
      const answer = worker.post({ files: [photo("a.jpg")] });
      await inbox.settle();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(await waits(answer)).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(await answer).toMatchObject({ status: 303, to: "/compose/shared?share=failed" });
      inbox.letGo();
      await inbox.settle();
      expect([inbox.open(), names()]).toEqual([0, []]);
    });
  });

  it("opens the screen and says so when the share can’t be read", async () => {
    const { inbox, worker } = setup();
    expect(await worker.post(new TypeError("not a form"))).toMatchObject({ status: 303, to: "/compose/shared?share=failed" });
    expect(inbox.rows("files")).toEqual([]);
  });

  it.each(["full", "blocked", "missing"] as const)("opens the screen and says so when storage is %s, and keeps what was there", async trouble => {
    const { clock, inbox, worker, names } = setup();
    await worker.post({ files: [photo("old.jpg")] });
    inbox.becomes(trouble);
    clock.now += 1;
    expect(await worker.post({ files: [photo("new.jpg")] })).toMatchObject({ status: 303, to: "/compose/shared?share=failed" });
    expect(names()).toEqual(["old.jpg"]);
  });

  it("becomes active though storage is blocked", async () => {
    const { inbox, worker } = setup();
    inbox.becomes("blocked");
    await expect(worker.activate()).resolves.toBeUndefined();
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
  const listless = (sw: ReturnType<typeof kill>) => { delete (sw.context.indexedDB as { databases?: unknown }).databases; return sw; };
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

  it("deletes the share inbox without a reload when there are no saved pages: every page makes it again, so a reload would never end", async () => {
    const sw = kill({ caches: {}, databases: [INBOX_NAME] });
    for (let load = 0; load < 3; load++) await run(sw);
    expect(sw.deleted).toEqual([INBOX_NAME, INBOX_NAME, INBOX_NAME]);
    expect(sw.client.navigate).not.toHaveBeenCalled();
  });

  it.each([["lists", (sw: ReturnType<typeof kill>) => sw], ["can’t list", listless]])("leaves the record of the last sign-out in a browser that %s what it holds", async (_case, given) => {
    const sw = given(kill({ caches: { "venom-media-shell-abc": ["/"] }, databases: [INBOX_NAME, RECORD_NAME] }));
    await run(sw);
    expect(sw.deleted).toEqual([INBOX_NAME]);
  });

  it("deletes the share inbox by its name in a browser that can’t list what it holds", async () => {
    const sw = listless(kill({ caches: {} }));
    await run(sw);
    expect(sw.deleted).toEqual([INBOX_NAME]);
  });

  it("still goes, and reloads the tabs, when storage is blocked", async () => {
    const sw = kill({ caches: { "venom-media-shell-abc": ["/"] } });
    sw.context.indexedDB = { databases: async () => { throw new Error("blocked"); } };
    await run(sw);
    expect(sw.registration.unregister).toHaveBeenCalledOnce();
    expect(sw.client.navigate).toHaveBeenCalledOnce();
  });

  it("does not reload tabs when there was nothing to clear, so a page that registers it again cannot loop", async () => {
    const sw = kill({ caches: {}, databases: [] });
    await run(sw);
    expect(sw.registration.unregister).toHaveBeenCalledOnce();
    expect(sw.client.navigate).not.toHaveBeenCalled();
  });
});
