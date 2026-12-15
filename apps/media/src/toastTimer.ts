/**
 * A countdown that stands still while anything holds it, then carries on with the time it had left.
 * A toast uses one so that pointing at it, or tabbing to its Undo button, never lets it vanish under the person.
 * `reason` names what holds it ("pointer", "focus"); the countdown runs only when no reason holds it.
 */
export type PausableTimeout = {
  hold: (reason: string, on: boolean) => void;
  cancel: () => void;
};

export function pausableTimeout(ms: number, onDone: () => void): PausableTimeout {
  const holds = new Set<string>();
  let remaining = ms;
  let startedAt = Date.now();
  let handle: ReturnType<typeof setTimeout> | undefined;
  let finished = false;

  const start = () => {
    startedAt = Date.now();
    handle = setTimeout(() => { finished = true; handle = undefined; onDone(); }, remaining);
  };
  const stop = () => {
    if (handle === undefined) return;
    clearTimeout(handle);
    handle = undefined;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  };

  start();
  return {
    hold(reason, on) {
      if (finished) return;
      const wasHeld = holds.size > 0;
      if (on) holds.add(reason); else holds.delete(reason);
      const isHeld = holds.size > 0;
      if (isHeld && !wasHeld) stop();
      else if (!isHeld && wasHeld) start();
    },
    cancel() {
      finished = true;
      if (handle !== undefined) clearTimeout(handle);
      handle = undefined;
    },
  };
}
