import { useCallback, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { chicagoDateKey } from '../student-home/format'
import { useNow } from '../student-home/useNow'

type Page = FunctionReturnType<typeof api.app.familyEventsPage>
export type FamilyEventRow = Page['rows'][number]

export type FamilyEventPages =
  | { state: 'off' }
  | { state: 'loading' }
  /** The first page failed, for example on a backend from before familyEventsPage: the list falls back to app.listEvents. */
  | { state: 'unavailable' }
  | { state: 'ready'; rows: FamilyEventRow[]; more: boolean; loadingMore: boolean; moreFailed: boolean; cut: boolean; showMore: () => void }

const NO_PAGES: readonly number[] = []

/**
 * The Student and Parent Events list, page by page (app.familyEventsPage). The first page holds events ending in the next 60
 * days; each "Show more events" adds the next page. Every page stays subscribed, so rows stay live. Pages start over when the
 * Chicago day or the chosen student changes. `studentId` is the Parent's chosen student (its signup shows on each row).
 */
export function useFamilyEventPages(enabled: boolean, studentId: Id<'students'> | null): FamilyEventPages {
  const asOfDay = chicagoDateKey(useNow())
  const scope = `${asOfDay}|${studentId ?? ''}`
  const [later, setLater] = useState<{ scope: string; afters: readonly number[] }>({ scope, afters: NO_PAGES })
  const afters = later.scope === scope ? later.afters : NO_PAGES
  const queries = useMemo(() => {
    const request: Parameters<typeof useQueries>[0] = {}
    if (!enabled) return request
    const base = { asOfDay, ...(studentId ? { studentId } : {}) }
    request.first = { query: api.app.familyEventsPage, args: base }
    afters.forEach((after, index) => { request[`after${index}`] = { query: api.app.familyEventsPage, args: { ...base, after } } })
    return request
  }, [enabled, asOfDay, studentId, afters])
  const results = useQueries(queries) as Record<string, Page | Error | undefined>
  const first = results.first
  const pages = [first, ...afters.map((_, index) => results[`after${index}`])]
  const last = pages[pages.length - 1]
  const nextAfter = last && !(last instanceof Error) ? last.nextAfter : null
  const showMore = useCallback(() => {
    if (nextAfter === null) return
    setLater(previous => {
      const current = previous.scope === scope ? previous.afters : NO_PAGES
      return current.includes(nextAfter) ? previous : { scope, afters: [...current, nextAfter] }
    })
  }, [nextAfter, scope])
  if (!enabled) return { state: 'off' }
  if (first === undefined) return { state: 'loading' }
  if (first instanceof Error) return { state: 'unavailable' }
  const loaded = pages.filter((page): page is Page => !!page && !(page instanceof Error))
  // A few hundred rows at most, so they are merged on each render: without repeats and soonest first.
  const seen = new Set<string>()
  const rows = loaded.flatMap(page => page.rows).filter(row => !seen.has(row.event._id) && !!seen.add(row.event._id)).sort((a, b) => a.event.startsAt - b.event.startsAt)
  return { state: 'ready', rows, more: nextAfter !== null, loadingMore: last === undefined, moreFailed: last instanceof Error, cut: loaded.some(page => page.cut), showMore }
}
