import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { useBoundaryAt, useBoundaryWatch } from '@/lib/useServerBoundary'

/**
 * A Mentor query whose only argument is `asOf` (the time the answer is measured from), kept still between the server's own
 * change times: `asOf` moves on only when the answer's `nextChangeAt` passes (src/lib/useServerBoundary.ts), so the screen
 * does not re-subscribe every minute (efficiency P2-2). While the answer for a new `asOf` loads, the last answer stays on screen.
 * "Try again" (`retry`) drops the subscription for one render, then subscribes again.
 *
 * Pass the function reference from module scope: `api.x.y` is a new object on every read, and a new `query` each render would build
 * new arguments each render (an endless re-render).
 */
export function useBoundaryQuery<T extends { nextChangeAt?: number }>(query: FunctionReference<'query', 'public', { asOf: number }>) {
  const [boundaryAt, setBoundaryAt] = useBoundaryAt()
  // Rounded down to the minute (as the server does), so every Mentor screen mounted in the same minute asks the same question and shares one subscription.
  const asOf = Math.floor(boundaryAt / 60_000) * 60_000
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused) return
    const timer = window.setTimeout(() => setPaused(false), 0)
    return () => window.clearTimeout(timer)
  }, [paused])
  const queries = useMemo(() => Object.fromEntries(paused ? [] : [['answer', { query, args: { asOf } }]]), [paused, query, asOf])
  const loaded = useQueries(queries).answer as T | Error | undefined
  const [kept, setKept] = useState<T | undefined>()
  if (loaded !== undefined && !(loaded instanceof Error) && loaded !== kept) setKept(loaded)
  const data = loaded === undefined && !paused ? kept : loaded
  useBoundaryWatch(boundaryAt, data === undefined || data instanceof Error ? undefined : data.nextChangeAt, setBoundaryAt)
  const retry = useCallback(() => setPaused(true), [])
  return { data, retry }
}
