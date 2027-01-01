import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixedTimeout, pausableTimeout } from "./toastTimer";

describe("pausableTimeout", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("finishes after its time when nothing holds it", () => {
    const done = vi.fn();
    pausableTimeout(8000, done);
    vi.advanceTimersByTime(7999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("stands still while held and then carries on with the time it had left", () => {
    const done = vi.fn();
    const timer = pausableTimeout(8000, done);
    vi.advanceTimersByTime(5000);
    timer.hold("pointer", true);
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled();
    timer.hold("pointer", false);
    vi.advanceTimersByTime(2999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("stays held until every reason has let go", () => {
    const done = vi.fn();
    const timer = pausableTimeout(1000, done);
    timer.hold("pointer", true);
    timer.hold("focus", true);
    timer.hold("pointer", false);
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
    timer.hold("focus", false);
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("can be held and released more than once, losing no time and gaining none", () => {
    const done = vi.fn();
    const timer = pausableTimeout(1000, done);
    vi.advanceTimersByTime(400);
    timer.hold("focus", true);
    vi.advanceTimersByTime(5000);
    timer.hold("focus", false);
    vi.advanceTimersByTime(400);
    timer.hold("focus", true);
    vi.advanceTimersByTime(5000);
    timer.hold("focus", false);
    vi.advanceTimersByTime(199);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("ignores a release it was never held for, and a hold after it finished", () => {
    const done = vi.fn();
    const timer = pausableTimeout(1000, done);
    timer.hold("focus", false);
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledTimes(1);
    timer.hold("pointer", true);
    timer.hold("pointer", false);
    vi.advanceTimersByTime(10_000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("never finishes once cancelled, held or not", () => {
    const done = vi.fn();
    const running = pausableTimeout(1000, done);
    running.cancel();
    const held = pausableTimeout(1000, done);
    held.hold("focus", true);
    held.cancel();
    held.hold("focus", false);
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
  });
});

describe("fixedTimeout", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("finishes on time even while held, so an Undo button never outlives its time", () => {
    const done = vi.fn();
    const timer = fixedTimeout(10_000, done);
    timer.hold("pointer", true);
    timer.hold("focus", true);
    vi.advanceTimersByTime(9999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("never finishes once cancelled", () => {
    const done = vi.fn();
    fixedTimeout(1000, done).cancel();
    vi.advanceTimersByTime(5000);
    expect(done).not.toHaveBeenCalled();
  });
});
