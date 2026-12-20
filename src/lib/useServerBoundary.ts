import { useEffect, useState } from 'react'

/**
 * A query argument that changes only when the server says its answer can change ("next change at"), not with the clock.
 * Passing a clock-driven time as a query argument makes Convex re-run the query every time it changes (docs/EFFICIENCY.md,
 * check (b)). Use it like this:
 *
 *   const [at, setAt] = useBoundaryAt()                  // stable between boundaries: use `at` in the query arguments
 *   const result = useQueries(...)                       // memoize the arguments on `at`
 *   useBoundaryWatch(at, result?.nextChangeAt, setAt)    // moves `at` to the clock only once the boundary has passed
 */

/** How long to wait when the server gave no boundary (a backend from before it did, or a failed query), so the screen still rolls over. */
export const BOUNDARY_FALLBACK_MS = 5 * 60_000
/** setTimeout cannot wait longer than this (about 24.8 days); a longer wait is re-armed. */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * The moment to move `at` on to the clock. A `changeAt` that is not after `at` belongs to an answer for an older `at` (the new
 * answer has not loaded yet), so it is not used: moving `at` again would loop.
 */
export function boundaryDeadline(at: number, changeAt: number | undefined, fallbackMs = BOUNDARY_FALLBACK_MS) {
  return changeAt !== undefined && changeAt > at ? changeAt : at + fallbackMs
}

/**
 * Calls `onPassed(Date.now())` once, when the clock reaches `deadline`: from a timer, or when the tab becomes visible again
 * (timers are throttled in background tabs, so the deadline may have passed unseen). Returns a function that stops watching.
 */
export function watchBoundary(deadline: number, onPassed: (now: number) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let done = false
  const check = () => {
    if (done) return
    clearTimeout(timer)
    const now = Date.now()
    if (now >= deadline) { done = true; onPassed(now); return }
    timer = setTimeout(check, Math.min(deadline - now, MAX_TIMER_MS))
  }
  const onVisible = () => { if (document.visibilityState === 'visible') check() }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
  check()
  return () => {
    done = true
    clearTimeout(timer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
  }
}

/** The stable time to use in query arguments: the time of the first render, then the time each boundary was passed. */
export function useBoundaryAt() {
  return useState(() => Date.now())
}

/** Moves `at` to the clock when the server's `changeAt` passes (see the comment at the top of this file). */
export function useBoundaryWatch(at: number, changeAt: number | undefined, setAt: (at: number) => void, fallbackMs = BOUNDARY_FALLBACK_MS) {
  const deadline = boundaryDeadline(at, changeAt, fallbackMs)
  useEffect(() => watchBoundary(deadline, setAt), [deadline, setAt])
}
