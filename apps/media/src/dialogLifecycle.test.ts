import { describe, expect, it, vi } from "vitest";
import { openDialog, type DialogLike } from "./dialogLifecycle";

/**
 * A <dialog> that behaves the way the browser one does in the one way that matters here: close() ends the open state at once, and the
 * `close` event follows later, as its own task (HTML spec: "queue an element task"). By then the dialog may have been opened again.
 * `flush()` runs the queued events.
 */
function browserDialog() {
  const listeners = new Set<() => void>();
  const queued: (() => void)[] = [];
  const dialog: DialogLike & { openCalls: number } = {
    open: false,
    openCalls: 0,
    showModal() { if (this.open) throw new Error("InvalidStateError: already open"); this.open = true; this.openCalls += 1; },
    close() {
      if (!this.open) return;
      this.open = false;
      queued.push(() => listeners.forEach(listener => listener()));
    },
    addEventListener(_type, listener) { listeners.add(listener); },
    removeEventListener(_type, listener) { listeners.delete(listener); },
  };
  return { dialog, flush: () => { while (queued.length) queued.shift()?.(); } };
}

describe("openDialog", () => {
  it("opens the dialog and stays open when React StrictMode mounts, cleans up and mounts again", () => {
    const { dialog, flush } = browserDialog();
    const onClosed = vi.fn();
    // StrictMode in development: effect, its cleanup, then the effect again, all before the browser fires the queued close event.
    const first = openDialog(dialog, onClosed);
    first();
    const second = openDialog(dialog, onClosed);
    flush();
    expect(dialog.open).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    second();
  });

  it("still tells the screen when the person (or the code) really closes the dialog, after StrictMode ran", () => {
    const { dialog, flush } = browserDialog();
    const onClosed = vi.fn();
    openDialog(dialog, onClosed)();
    openDialog(dialog, onClosed);
    flush();
    dialog.close(); // Escape, the X, Cancel, Discard or a finished save all end in close()
    expect(dialog.open).toBe(false);
    flush();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("does not tell the screen when the screen itself removes the dialog", () => {
    const { dialog, flush } = browserDialog();
    const onClosed = vi.fn();
    const stop = openDialog(dialog, onClosed);
    stop();
    flush();
    expect(dialog.open).toBe(false);
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("copes with several StrictMode style re-runs in a row", () => {
    const { dialog, flush } = browserDialog();
    const onClosed = vi.fn();
    openDialog(dialog, onClosed)();
    openDialog(dialog, onClosed)();
    const last = openDialog(dialog, onClosed);
    flush();
    expect(dialog.open).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    dialog.close();
    flush();
    expect(onClosed).toHaveBeenCalledTimes(1);
    last();
  });

  it("does not open a dialog that is already open", () => {
    const { dialog } = browserDialog();
    dialog.showModal();
    expect(() => openDialog(dialog, vi.fn())).not.toThrow();
    expect(dialog.openCalls).toBe(1);
  });
});
