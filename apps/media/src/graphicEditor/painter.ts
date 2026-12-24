// One drawing at a time. While one is made, only the newest of those asked for is kept, and it always comes last.

export function createPainter<Drawing>(draw: (drawing: Drawing) => Promise<void>) {
  let next: { drawing: Drawing } | null = null;
  let busy = false, open = false;

  async function run() {
    if (busy) return;
    busy = true;
    while (open && next) {
      const { drawing } = next;
      next = null;
      await draw(drawing);
    }
    busy = false;
  }

  return {
    /** Starts, or carries on after `stop`. */
    start() { open = true; void run(); },
    stop() { open = false; },
    /** `draw` handles its own failures. */
    ask(drawing: Drawing) { next = { drawing }; void run(); },
  };
}
