/* global self, caches, fetch, Request, Response */
// Venom Media service worker (IMPLEMENTATION.md section 2.1). Hand-written; registered by src/pwa/register.ts in production builds only.
//
// It keeps the app shell and nothing else: the page, its scripts, styles, fonts, logos, icons and the manifest, all listed at build
// time by pwaBuild.ts. It never touches a request it does not own: every non-GET request, every request with a Range header and every
// request to another origin (Convex data, Convex storage and the R2 bucket are all other origins) goes straight to the network and
// is never stored. There are no push handlers (notifications are the in-app bell only).
//
// The share target and its device-local inbox belong to M6a; this worker handles no POST at all until then.
//
// The two lines marked "build" are rewritten by pwaBuild.ts. In development the worker is never registered.
const BUILD = "development"; // build
const PRECACHE = ["/"]; // build
const CACHE_PREFIX = "venom-media-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${BUILD}`;
const OFFLINE_PAGE = "/offline.html";

/**
 * Decides what this worker does with a request. Pure: the request is described by plain values, so it is tested without a browser.
 * "ignore" means the worker does not answer and the browser sends the request to the network as if no worker existed.
 */
function route(request, origin, precache) {
  if (request.method !== "GET" || request.hasRange) return "ignore";
  const url = new URL(request.url);
  if (url.origin !== origin) return "ignore";
  if (request.mode === "navigate") return "navigate";
  return url.search === "" && precache.includes(url.pathname) ? "shell" : "ignore";
}

self.addEventListener("install", event => {
  // Fetched past the browser's own HTTP cache, so a new build never stores a mix of old and new files.
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(PRECACHE.map(path => new Request(path, { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const stale = (await caches.keys()).filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE);
    await Promise.all(stale.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

// The page asks for the update after the person taps Update (src/pwa/register.ts); until then the old version keeps running.
self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const action = route({ method: request.method, url: request.url, mode: request.mode, hasRange: request.headers.has("range") }, self.location.origin, PRECACHE);
  if (action === "navigate") event.respondWith(navigation(request));
  else if (action === "shell") event.respondWith(shellFile(request));
});

/** Pages come from the network. Offline, the saved copy of the page from the same build opens instead, then the offline page. */
async function navigation(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match("/")) || (await cache.match(OFFLINE_PAGE)) || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

/** Shell files are named by build, so the saved copy is always the right one. Anything missing is fetched and not stored. */
async function shellFile(request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(request)) || fetch(request);
}
