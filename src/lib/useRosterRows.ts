import { useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { chunkStudentIds, mergeRosterChunks, rosterRowsToShow } from './rosterLoad'

export type EnrichedRosterRow = typeof api.coachRoster.rowsByIds._returnType[number]

/**
 * The enriched rows of these students, asked in parallel requests of 20 ids (`coachRoster.rowsByIds`). `ready` is true once
 * every request has answered. `settled` says the id list is final (every directory page loaded); the last complete rows stay shown
 * while changed chunks reload (`rosterRowsToShow`). useQueries re-subscribes whenever it gets a new object, and callers pass a new id array whenever
 * they re-render, so the requests are rebuilt only when the ids or `asOf` change (a new object each render looped until React
 * stopped it, the same failure the Events list counts had in December 2026).
 */
export function useRosterRows(studentIds: readonly Id<'students'>[], asOf: number, settled: boolean) {
  const key = studentIds.join(',')
  const queries = useMemo(() => {
    const ids = (key ? key.split(',') : []) as Id<'students'>[]
    return Object.fromEntries(chunkStudentIds(ids).map((chunk, index) => [`chunk${index}`, { query: api.coachRoster.rowsByIds, args: { studentIds: chunk, asOf } }]))
  }, [key, asOf])
  const results = useQueries(queries)
  const merged = useMemo(() => mergeRosterChunks(Object.values(results) as (EnrichedRosterRow[] | Error | undefined)[]), [results])
  const [lastComplete, setLastComplete] = useState<EnrichedRosterRow[] | null>(null)
  if (merged.ready && settled && merged.rows !== lastComplete) setLastComplete(merged.rows)
  return rosterRowsToShow(merged, settled, lastComplete)
}
