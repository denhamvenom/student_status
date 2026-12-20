/** How many toasts show at once. A new one pushes the oldest out. */
export const MAX_TOASTS = 3;

/**
 * The toasts after adding `id`: the newest MAX_TOASTS, oldest first, and the ones pushed out, whose timers must be cancelled
 * so they do not keep running (and hold their closures) after the toast is gone.
 */
export function pushToast(ids: readonly number[], id: number, max: number = MAX_TOASTS): { ids: number[]; dropped: number[] } {
  const all = [...ids, id];
  return { ids: all.slice(-max), dropped: all.slice(0, Math.max(0, all.length - max)) };
}
