// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPDATE_CHECK_INTERVAL_MS, shouldCheckForUpdate } from "./register";

describe("shouldCheckForUpdate", () => {
  const NOW = 10 * UPDATE_CHECK_INTERVAL_MS;
  it.each([
    ["never checked, page in front", null, true, true],
    ["checked 59 minutes ago", NOW - UPDATE_CHECK_INTERVAL_MS + 60_000, true, false],
    ["checked exactly an hour ago", NOW - UPDATE_CHECK_INTERVAL_MS, true, true],
    ["checked long ago", 0, true, true],
    ["page went to the background", 0, false, false],
  ])("%s", (_name, last, visible, expected) => {
    expect(shouldCheckForUpdate(last, NOW, visible)).toBe(expected);
  });
});

// The real registerServiceWorker, run against a fake browser: a worker container that can fire controllerchange, a page that can
// become visible again, and a registration whose update() is counted.
describe("registerServiceWorker", () => {
  class FakeContainer extends EventTarget {
    controller: object | null;
    registration = Object.assign(new EventTarget(), { waiting: null as object | null, installing: null, update: vi.fn(async () => undefined) });
    constructor(controller: object | null) { super(); this.controller = controller; }
    register = vi.fn(async () => this.registration);
  }
  class FakeDocument extends EventTarget { readyState = "complete"; visibilityState = "visible"; }

  const reload = vi.fn();
  async function start(controller: object | null) {
    const container = new FakeContainer(controller);
    const doc = new FakeDocument();
    vi.stubEnv("PROD", true);
    vi.stubGlobal("navigator", { serviceWorker: container });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { location: { reload }, addEventListener: () => undefined, setTimeout });
    const module = await import("./register");
    module.registerServiceWorker();
    await vi.waitFor(() => expect(container.register).toHaveBeenCalled());
    await Promise.resolve();
    return { container, doc, module };
  }
  const takeover = (container: EventTarget) => container.dispatchEvent(new Event("controllerchange"));

  beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-15T12:00:00Z")); reload.mockClear(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("reloads once when another tab lets a new version take over", async () => {
    const { container } = await start({});
    container.dispatchEvent(new Event("controllerchange"));
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload on the first visit, when the worker only now takes control (or a kill switch takes over)", async () => {
    const { container } = await start(null);
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("a first-visit tab that taps Update reloads once when the new version takes over", async () => {
    const { container, module } = await start(null);
    takeover(container); // the first worker arrives and claims the tab: not an update
    expect(reload).not.toHaveBeenCalled();
    container.registration.waiting = { postMessage: vi.fn() };
    expect(module.applyUpdate()).toBe(true);
    takeover(container);
    takeover(container);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("a first-visit tab that taps Update reloads even if it never saw the first takeover", async () => {
    const { container, module } = await start(null);
    container.registration.waiting = { postMessage: vi.fn() };
    module.applyUpdate();
    takeover(container);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("a first-visit tab that does not tap Update does not reload on its first takeover, but does on a later one", async () => {
    const { container } = await start(null);
    takeover(container);
    expect(reload).not.toHaveBeenCalled();
    takeover(container); // an update that another tab applied
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload twice when the tab had a controller and also asked for the update", async () => {
    const { container, module } = await start({});
    container.registration.waiting = { postMessage: vi.fn() };
    module.applyUpdate();
    takeover(container);
    takeover(container);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("forgets the request when the new version never takes over, so a later first takeover does not reload", async () => {
    const { container, module } = await start(null);
    container.registration.waiting = { postMessage: vi.fn() };
    module.applyUpdate();
    await vi.advanceTimersByTimeAsync(8000);
    takeover(container);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks for a new version when the page returns to the front, at most once an hour", async () => {
    const { container, doc } = await start({});
    const update = container.registration.update;
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 30 * 60_000);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(update).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(update).toHaveBeenCalledTimes(2);
  });
});
