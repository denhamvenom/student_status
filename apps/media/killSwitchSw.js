/* global self, caches, indexedDB */
// Kill-switch service worker for Venom Media (IMPLEMENTATION.md section 2.1, A-L1). It is NOT shipped by default.
//
// To ship it: run the production build with MEDIA_KILL_SWITCH=1. pwaBuild.ts then writes this file as dist/sw.js instead of the
// normal worker. Any phone or computer that checks for a new worker (every page load; /sw.js is served no-cache) replaces the old
// worker with this one. Deploying it is a normal production deploy and needs the owner's OK.
//
// What it does on a device, in order:
//   1. install: take over at once (skipWaiting), so the old worker does not keep serving a broken shell.
//   2. activate: delete every venom-media-* cache and every venom-media-* IndexedDB database (the device-local share inbox
//      lives there, M6a), unregister itself, and reload the open Venom Media tabs so they load fresh from the network.
// Tabs are reloaded only when this device held saved pages (caches) from the old worker. That stops a loop: the page registers
// /sw.js again on load, and the second activation finds none and leaves the tab alone. The share inbox does not count: every page
// makes it again on load, so reloading for it would never end.
// One database stays on purpose: "venom-sign-out-record" (src/signOutRecord.ts). The sign-in itself is not deleted here, so without the record
// an interrupted sign-out would come undone. It holds the ID of the session that was last signed out, no files, and a page that can't read it opens all the same.
//
// To end the kill switch for good, ship a build that no longer registers a worker (remove the call in src/main.tsx), then ship
// the normal worker again later if wanted.
const PREFIX = "venom-media-";

self.addEventListener("install", () => { self.skipWaiting(); });

async function clearDatabases() {
  // Browsers without databases() (older Firefox) can't list them, so there the inbox goes by its name.
  const list = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [{ name: "venom-media-share" }];
  const names = list.map(database => database.name).filter(name => typeof name === "string" && name.startsWith(PREFIX));
  await Promise.all(names.map(name => new Promise(resolve => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve(undefined);
  })));
}

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const caught = (await caches.keys()).filter(key => key.startsWith(PREFIX));
    await Promise.all(caught.map(key => caches.delete(key)));
    try {
      await clearDatabases();
    } catch {
      // Blocked storage holds nothing, and must not keep the old worker here.
    }
    await self.registration.unregister();
    if (caught.length === 0) return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(windows.map(client => client.navigate(client.url).catch(() => undefined)));
  })());
});
