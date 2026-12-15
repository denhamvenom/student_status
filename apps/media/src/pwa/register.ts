// Service worker registration (public/sw.js). Production builds only, so development and hot reload never meet a saved shell.
import { useSyncExternalStore } from "react";

/** The update the page is offering. One value, with named steps: ready (a new version waits), then applying (reloading into it). */
export type UpdateState = { status: "none" } | { status: "ready" } | { status: "applying" };

let updateState: UpdateState = { status: "none" };
let registration: ServiceWorkerRegistration | null = null;
let reloading = false;
/** Set when the person taps Update in this tab: the takeover that follows is the one they asked for, so this tab reloads into it. */
let updateRequested = false;
let lastUpdateCheck: number | null = null;
const APPLY_TIMEOUT_MS = 8000;
/** A page that stays open is asked whether a new version exists when it comes back to the front, at most this often. */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const listeners = new Set<() => void>();
const setUpdate = (next: UpdateState) => { updateState = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** True when the page has come back to the front and the last check was never made or is at least an hour old. */
export function shouldCheckForUpdate(lastCheckedAt: number | null, now: number, visible: boolean): boolean {
  return visible && (lastCheckedAt === null || now - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS);
}

/** Registers the worker. A new version that finishes installing while a worker is already in charge raises the update prompt. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  // A new version can take over because the person tapped Update in this tab or another one. A tab then reloads once, so none keeps
  // running old scripts against the new worker. A tab reloads when it asked for the update, when a worker already controlled it at
  // load, or when it has already seen its first takeover (the first one, on a first visit, is the worker arriving, not an update).
  // A first visit therefore never reloads by itself, and a kill switch, which takes nothing over on a first visit, cannot loop.
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    const shouldReload = (controlled || updateRequested) && !reloading;
    controlled = true;
    if (!shouldReload) return;
    reloading = true;
    window.location.reload();
  });
  document.addEventListener("visibilitychange", () => {
    const now = Date.now();
    if (!registration || !shouldCheckForUpdate(lastUpdateCheck, now, document.visibilityState === "visible")) return;
    lastUpdateCheck = now;
    registration.update().catch((error: unknown) => {
      console.error("Venom Media could not check for a new version.", error instanceof Error ? error.name : "unknown");
    });
  });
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

/** Lets the waiting version take over; the page-wide listener in registerServiceWorker then reloads. Returns false when no update is waiting. */
export function applyUpdate(): boolean {
  const waiting = registration?.waiting;
  if (!waiting) return false;
  updateRequested = true;
  setUpdate({ status: "applying" });
  waiting.postMessage({ type: "SKIP_WAITING" });
  // If the new version never takes over, put the Update button back instead of leaving it stuck on "Updating…".
  window.setTimeout(() => { if (!reloading) { updateRequested = false; setUpdate({ status: "ready" }); } }, APPLY_TIMEOUT_MS);
  return true;
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, () => updateState, () => updateState);
}
