import { useMemo } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { chunkStudentIds, mergeRosterChunks } from './rosterLoad'

export type EnrichedRosterRow = typeof api.coachRoster.rowsByIds._returnType[number]

/**
 * The enriched rows of these students, asked in parallel requests of 20 ids (`coachRoster.rowsByIds`). `ready` is true once
 * every request has answered. useQueries re-subscribes whenever it gets a new object, and callers pass a new id array whenever
 * they re-render, so the requests are rebuilt only when the ids or `asOf` change (a new object each render looped until React
 * stopped it, the same failure the Events list counts had in December 2026).
 */
export function useRosterRows(studentIds: readonly Id<'students'>[], asOf: number) {
  const key = studentIds.join(',')
  const queries = useMemo(() => {
    const ids = (key ? key.split(',') : []) as Id<'students'>[]
    return Object.fromEntries(chunkStudentIds(ids).map((chunk, index) => [`chunk${index}`, { query: api.coachRoster.rowsByIds, args: { studentIds: chunk, asOf } }]))
  }, [key, asOf])
  const results = useQueries(queries)
  return useMemo(() => mergeRosterChunks(Object.values(results) as (EnrichedRosterRow[] | Error | undefined)[]), [results])
}
