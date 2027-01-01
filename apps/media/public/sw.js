/* global self, caches, fetch, indexedDB, Request, Response */
// Venom Media service worker (IMPLEMENTATION.md section 2.1). Hand-written; registered by src/pwa/register.ts in production builds only.
//
// It keeps the app shell and nothing else: the page, its scripts, styles, fonts, logos, icons, the manifest and the offline page,
// all listed at build time by pwaBuild.ts. It never touches a request it does not own: every non-GET request but the one below, every request with a Range header and every
// request to another origin (Convex data, Convex storage and the R2 bucket are all other origins) goes straight to the network and
// is never stored. There are no push handlers (notifications are the in-app bell only).
//
// The one POST it answers is the page Android opens to share files with the installed app (section 6.6). Any website can send the same POST, so nothing
// in it is trusted: only files of four kinds are kept, in the share inbox on this device (src/share/inboxStore.ts), for an hour at most, and nothing
// leaves the device before the person adds them to a post.
//
// The two lines marked "build" are rewritten by pwaBuild.ts. In development the worker is never registered.
const BUILD = "development"; // build
const PRECACHE = ["/"]; // build
const CACHE_PREFIX = "venom-media-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${BUILD}`;
// Cloudflare answers /offline.html with a redirect to /offline, and a browser refuses a redirected answer for a page, so the saved offline page is /offline.
const OFFLINE_PAGE = "/offline";

/**
 * Decides what this worker does with a request. Pure: the request is described by plain values, so it is tested without a browser.
 * "ignore" means the worker does not answer and the browser sends the request to the network as if no worker existed.
 */
function route(request, origin, precache) {
  const url = new URL(request.url);
  if (request.method === "POST" && request.mode === "navigate" && url.origin === origin && url.pathname === "/share" && url.search === "") return "share";
  if (request.method !== "GET" || request.hasRange) return "ignore";
  if (url.origin !== origin) return "ignore";
  if (request.mode === "navigate") return "navigate";
  if (url.search !== "" || !precache.includes(url.pathname)) return "ignore";
  return /\.m?js$/.test(url.pathname) && !isVersioned(url.pathname) ? "script" : "shell";
}

/** Build output names its scripts and styles with a hash of their contents (/assets/Name-AbC12345.js). Nothing else has a version in its name. */
function isVersioned(pathname) {
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/.test(pathname);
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
    try {
      await inInbox(async (files, _facts, now) => { await dropExpired(files, now); }, 2_000);
    } catch {
      // No storage, or none that answers: no shared files. The app works without them, and pages wait for this to end.
    }
  })());
});

// The page asks for the update after the person taps Update (src/pwa/register.ts); until then the old version keeps running.
self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const action = route({ method: request.method, url: request.url, mode: request.mode, hasRange: request.headers.has("range") }, self.location.origin, PRECACHE);
  if (action === "share") event.respondWith(receiveShare(request));
  else if (action === "navigate") event.respondWith(navigation(request));
  else if (action === "script") event.respondWith(scriptFile(request));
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

/**
 * Only hashed /assets/* files are always right from the cache: a changed file has a new name. Other saved files (fonts, logos, icons,
 * the manifest, the offline page's style) change rarely and are saved by the same build, so they come from the cache too.
 * Anything missing is fetched and not stored.
 */
async function shellFile(request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(request)) || fetch(request);
}

/** A script with no hash in its name (theme-init.js) could change without a new name, so the network answers first and the saved copy only covers being offline. */
async function scriptFile(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(SHELL_CACHE);
    const saved = await cache.match(request);
    if (saved) return saved;
    throw error;
  }
}

// ---- The share inbox. The page's side is src/share/; serviceWorker.test.ts checks that the names and the limits here are the app's own. ----

const INBOX_NAME = "venom-media-share";
const INBOX_HOUR_MS = 60 * 60 * 1000;
/** The kinds that are kept, and the largest file of each. The manifest's list does not bind a website, so this one decides. */
const SHARE_KINDS = new Map([["image/jpeg", 25_000_000], ["image/png", 25_000_000], ["video/mp4", 300_000_000], ["video/quicktime", 300_000_000]]);
const SHARE_HEIC = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);
/** For everything in the inbox together, however many shares it came in. */
const SHARE_MAX_FILES = 10;
const SHARE_MAX_BYTES = 600_000_000;

/** An hour after it arrived, and for a time that has not come yet, which no honest clock wrote. */
function inboxExpired(arrivedAt, now) {
  return !(arrivedAt <= now && now - arrivedAt < INBOX_HOUR_MS);
}

/** Which files of a share are kept beside what is there already, and how many are left out, by reason. Only a file's type and size are looked at. */
function sortShare(shared, held) {
  const kept = [];
  const leftOut = { heic: 0, kind: 0, empty: 0, large: 0, many: 0, full: 0 };
  let { count, bytes } = held;
  for (const file of shared) {
    const most = SHARE_KINDS.get(file.type);
    if (SHARE_HEIC.has(file.type)) leftOut.heic++;
    else if (most === undefined) leftOut.kind++;
    else if (file.size === 0) leftOut.empty++;
    else if (file.size > most) leftOut.large++;
    else if (count >= SHARE_MAX_FILES) leftOut.many++;
    else if (bytes + file.size > SHARE_MAX_BYTES) leftOut.full++;
    else {
      kept.push(file);
      count++;
      bytes += file.size;
    }
  }
  return { kept, leftOut };
}

/** Answers the share with the screen that shows it, whatever happens: an open window of the app is gone by now, so there is no other place to say it. */
async function receiveShare(request) {
  const arrivedAt = Date.now();
  let address = "/compose/shared";
  try {
    const form = await request.formData();
    // Only the files. A shared title, text or link is never read.
    const shared = form.getAll("files").filter(entry => typeof entry !== "string");
    await inInbox((files, facts, now) => keepShare(files, facts, shared, arrivedAt, now), 10_000);
  } catch {
    address += "?share=failed";
  }
  return Response.redirect(new URL(address, self.location.origin).href, 303);
}

/** Counts what is there and adds what fits, in one transaction, so two shares at once can't pass the limit together. Earlier files stay as they are. */
async function keepShare(files, facts, shared, arrivedAt, now) {
  const [held, owner = null] = await Promise.all([dropExpired(files, now), answerOf(facts.get("owner"))]);
  const { kept, leftOut } = sortShare(shared, { count: held.length, bytes: held.reduce((sum, { file }) => sum + file.size, 0) });
  for (const file of kept) files.add({ arrivedAt, owner, signedOut: owner === null, file });
  facts.put({ arrivedAt, owner, arrived: shared.length, leftOut }, "leftOut");
}

/** Deletes what has been there for an hour, and gives the rest. */
async function dropExpired(files, now) {
  const all = await answerOf(files.getAll());
  for (const { id, arrivedAt } of all) if (inboxExpired(arrivedAt, now)) files.delete(id);
  return all.filter(({ arrivedAt }) => !inboxExpired(arrivedAt, now));
}

function answerOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** A phone's storage can leave this without an answer, so it gives up after `wait` ms. What opens later than that is closed again. */
function openInbox(wait) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(INBOX_NAME, 1);
    let late = false;
    const timer = setTimeout(() => { late = true; reject(new Error("The share inbox did not open.")); }, wait);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("files", { keyPath: "id", autoIncrement: true });
      request.result.createObjectStore("facts");
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (late) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
  });
}

/** Does `work` in one transaction and resolves when it has completed. A full disk ends it, and then nothing of it has happened. */
async function inInbox(work, wait) {
  const database = await openInbox(wait);
  database.onversionchange = () => database.close();
  try {
    const transaction = database.transaction(["files", "facts"], "readwrite");
    const completed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    completed.catch(() => undefined);
    try {
      await work(transaction.objectStore("files"), transaction.objectStore("facts"), Date.now());
    } catch (error) {
      try { transaction.abort(); } catch { /* It has ended already. */ }
      throw error;
    }
    await completed;
  } finally {
    database.close();
  }
}
