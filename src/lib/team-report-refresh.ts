/** The team report's "as of" time: fixed for the visit, moved to now only when the person asks. */
export type AsOfClock = {
  get: () => number
  refresh: () => void
  subscribe: (listener: () => void) => () => void
}

export function createAsOfClock(now: () => number = Date.now): AsOfClock {
  let value = now()
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    refresh: () => {
      value = now()
      listeners.forEach(listener => listener())
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** The server returns at most this many students per page. */
export const REPORT_PAGE_SIZE = 10

/**
 * A refresh restarts the list at its first page. This says how many more students to load so the
 * person gets back the rows they had open: 0 when done, still loading, or nothing more exists.
 */
export function rowsToRestore(wanted: number, loaded: number, status: string): number {
  if (status !== 'CanLoadMore' || loaded >= wanted) return 0
  return Math.min(REPORT_PAGE_SIZE, wanted - loaded)
}
