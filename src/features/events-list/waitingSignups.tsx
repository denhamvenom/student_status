import { useMemo, type ReactNode } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { chunkEventIds } from '../volunteer/staff/openSpots'

export type WaitingCount = { eventId: Id<'events'>; count: number; more: boolean }

const NO_WAITING = new Map<string, WaitingCount>()

/** Every request's rows by event. A request that is still loading or failed adds nothing: its cards just show no count. */
export function waitingByEvent(results: readonly (readonly WaitingCount[] | Error | undefined)[]): Map<string, WaitingCount> {
  const map = new Map<string, WaitingCount>()
  for (const result of results) if (Array.isArray(result)) for (const row of result) map.set(row.eventId, row)
  return map
}

/** "3 waiting", "100+ waiting"; nothing when nobody waits. */
export const waitingLine = (row: WaitingCount | undefined) => (row && row.count > 0 ? `${row.count}${row.more ? '+' : ''} waiting` : null)

/**
 * Pending sign-ups for the whole Events list: one request per 100 events instead of one per card. The requests are rebuilt only
 * when the ids themselves change (the Events list passes a new id array on every render; a new object each render makes
 * useQueries re-subscribe until React stops with "Too many re-renders", PR #143).
 */
export function useWaitingSignups(eventIds: readonly Id<'events'>[]): Map<string, WaitingCount> {
  const key = eventIds.join(',')
  const queries = useMemo(() => {
    const ids = (key ? key.split(',') : []) as Id<'events'>[]
    return Object.fromEntries(chunkEventIds(ids).map((chunk, index) => [`chunk${index}`, { query: api.workflowSummaries.waitingSignupsForEvents, args: { eventIds: chunk } }]))
  }, [key])
  const results = useQueries(queries)
  return waitingByEvent(Object.values(results) as (WaitingCount[] | Error | undefined)[])
}

function WaitingLoader({ eventIds, children }: { eventIds: readonly Id<'events'>[]; children: (waiting: Map<string, WaitingCount>) => ReactNode }) {
  return <>{children(useWaitingSignups(eventIds))}</>
}

/** Coaches and Travel Leads only: for anyone else (or when `enabled` is false) nothing is asked. */
export function StaffWaitingSignups({ enabled, eventIds, children }: { enabled: boolean; eventIds: readonly Id<'events'>[]; children: (waiting: Map<string, WaitingCount>) => ReactNode }) {
  if (!enabled) return <>{children(NO_WAITING)}</>
  return <WaitingLoader eventIds={eventIds}>{children}</WaitingLoader>
}
