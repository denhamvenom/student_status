// Service worker registration (public/sw.js). Production builds only, so development and hot reload never meet a saved shell.
import { useSyncExternalStore } from "react";

/** The update the page is offering. One value, with named steps: ready (a new version waits), then applying (reloading into it). */
export type UpdateState = { status: "none" } | { status: "ready" } | { status: "applying" };

let updateState: UpdateState = { status: "none" };
let registration: ServiceWorkerRegistration | null = null;
let reloading = false;
const APPLY_TIMEOUT_MS = 8000;
const listeners = new Set<() => void>();
const setUpdate = (next: UpdateState) => { updateState = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Registers the worker. A new version that finishes installing while a worker is already in charge raises the update prompt. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const start = () => navigator.serviceWorker.register("/sw.js", { scope: "/" }).then(registered => {
    registration = registered;
    // A controller exists only on later visits; on the first visit there is nothing older to update.
    const announce = () => { if (navigator.serviceWorker.controller) setUpdate({ status: "ready" }); };
    if (registered.waiting) announce();
    registered.addEventListener("updatefound", () => {
      const worker = registered.installing;
      worker?.addEventListener("statechange", () => { if (worker.state === "installed") announce(); });
    });
  }).catch((error: unknown) => {
    console.error("Venom Media could not start its saved copy for offline use.", error instanceof Error ? error.name : "unknown");
  });
  if (document.readyState === "complete") void start();
  else window.addEventListener("load", () => { void start(); }, { once: true });
}

/** Lets the waiting version take over, then reloads once it has. Returns false when no update is waiting. */
export function applyUpdate(): boolean {
  const waiting = registration?.waiting;
  if (!waiting) return false;
  setUpdate({ status: "applying" });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  }, { once: true });
  waiting.postMessage({ type: "SKIP_WAITING" });
  // If the new version never takes over, put the Update button back instead of leaving it stuck on "Updating…".
  window.setTimeout(() => { if (!reloading) setUpdate({ status: "ready" }); }, APPLY_TIMEOUT_MS);
  return true;
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, () => updateState, () => updateState);
}
