import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import type { FunctionReference } from 'convex/server'

/**
 * A query with no arguments that hands back its failure instead of throwing, so one failing lookup never takes the page down.
 * "Try again" (`retry`) drops the subscription for one render, then subscribes again.
 *
 * Pass the function reference from module scope: `api.x.y` is a new object on every read, and a new `query` each render would build
 * new arguments each render (an endless re-render).
 */
export function useRetryableQuery<T>(query: FunctionReference<'query', 'public', Record<string, never>>) {
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused) return
    const timer = window.setTimeout(() => setPaused(false), 0)
    return () => window.clearTimeout(timer)
  }, [paused])
  const queries = useMemo(() => Object.fromEntries(paused ? [] : [['answer', { query, args: {} }]]), [paused, query])
  const data = useQueries(queries).answer as T | Error | undefined
  const retry = useCallback(() => setPaused(true), [])
  return { data, retry }
}
