import { useMemo } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { toAgendaEvents, type AgendaEvent, type ListedEventRow } from './agenda'

type Loadable<T> = T | Error | undefined

/**
 * Next up / This week events for Student and Parent Home, recomputed only when the rows change. They come with the Home
 * summary (`agenda`), so Home runs the visible-events pass once. A backend older than the agenda sends none: Home then reads
 * app.listEvents as before (`legacyRows`).
 */
export function useAgendaEvents(summary: Loadable<{ agenda?: ListedEventRow[] }>, legacyRows: Loadable<ListedEventRow[]>): Loadable<AgendaEvent[]> {
  const rows = summary === undefined || summary instanceof Error ? summary : summary.agenda ?? legacyRows
  return useMemo(() => rows === undefined || rows instanceof Error ? rows : toAgendaEvents(rows), [rows])
}

/** app.listEvents, subscribed only while a loaded summary has no agenda (a backend from before the agenda was added). */
export function useLegacyEvents(summary: Loadable<{ agenda?: unknown }>, paused: boolean): Loadable<ListedEventRow[]> {
  const needed = !paused && summary !== undefined && !(summary instanceof Error) && summary.agenda === undefined
  const queries = useMemo(() => {
    const request: Parameters<typeof useQueries>[0] = {}
    if (needed) request.events = { query: api.app.listEvents, args: {} }
    return request
  }, [needed])
  return useQueries(queries).events as Loadable<ListedEventRow[]>
}
