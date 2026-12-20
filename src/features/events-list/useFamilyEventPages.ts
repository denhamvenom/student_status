import { useCallback, useEffect, useMemo, useState } from 'react'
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
/** Pages with no rows for this viewer that load on their own, one after another, before "Show more events" shows again. */
const AUTO_EMPTY_PAGES = 3

/**
 * The arguments of each loaded page. Page i starts after `afters[i - 1]` (the first page has no start) and, once a later page
 * exists, ends at `afters[i]`, so every page keeps fixed bounds: an event added or moved while the list is open lands on exactly
 * one page. Only the last page is open-ended.
 */
export function familyPageArgs(base: { asOfDay: string; studentId?: Id<'students'> }, afters: readonly number[]) {
  return [undefined, ...afters].map((after, index) => ({
    ...base,
    ...(after === undefined ? {} : { after }),
    ...(index < afters.length ? { through: afters[index] } : {}),
  }))
}

/**
 * The Student and Parent Events list, page by page (app.familyEventsPage). The first page holds events starting in the next
 * 60 days (and those under way); each "Show more events" adds the next page. Every page stays subscribed, so rows stay live.
 * Pages start over when the Chicago day or the chosen student changes. `studentId` is the Parent's chosen student.
 */
export function useFamilyEventPages(enabled: boolean, studentId: Id<'students'> | null): FamilyEventPages {
  const asOfDay = chicagoDateKey(useNow())
  const scope = `${asOfDay}|${studentId ?? ''}`
  // `clicked`: how many pages existed when "Show more events" was last pressed; pages after it were loaded on their own.
  const [later, setLater] = useState<{ scope: string; afters: readonly number[]; clicked: number }>({ scope, afters: NO_PAGES, clicked: 0 })
  const afters = later.scope === scope ? later.afters : NO_PAGES
  const clicked = later.scope === scope ? later.clicked : 0
  const queries = useMemo(() => {
    const request: Parameters<typeof useQueries>[0] = {}
    if (!enabled) return request
    familyPageArgs({ asOfDay, ...(studentId ? { studentId } : {}) }, afters).forEach((args, index) => { request[`page${index}`] = { query: api.app.familyEventsPage, args } })
    return request
  }, [enabled, asOfDay, studentId, afters])
  const results = useQueries(queries) as Record<string, Page | Error | undefined>
  const pages = [undefined, ...afters].map((_, index) => results[`page${index}`])
  const first = pages[0]
  const last = pages[pages.length - 1]
  const nextAfter = last && !(last instanceof Error) ? last.nextAfter : null
  const addPage = useCallback((byClick: boolean) => {
    if (nextAfter === null) return
    setLater(previous => {
      const current = previous.scope === scope ? previous.afters : NO_PAGES
      if (current.includes(nextAfter)) return previous
      return { scope, afters: [...current, nextAfter], clicked: byClick ? current.length + 1 : previous.scope === scope ? previous.clicked : 0 }
    })
  }, [nextAfter, scope])
  const showMore = useCallback(() => addPage(true), [addPage])
  // A later page with nothing this viewer may see loads the next one on its own (at most AUTO_EMPTY_PAGES after a press), so
  // "Show more events" never adds an empty step.
  const lastEmpty = afters.length > 0 && !!last && !(last instanceof Error) && last.rows.length === 0
  const autoMore = enabled && lastEmpty && nextAfter !== null && afters.length - clicked < AUTO_EMPTY_PAGES
  useEffect(() => { if (autoMore) addPage(false) }, [autoMore, addPage])
  if (!enabled) return { state: 'off' }
  if (first === undefined) return { state: 'loading' }
  if (first instanceof Error) return { state: 'unavailable' }
  const loaded = pages.filter((page): page is Page => !!page && !(page instanceof Error))
  // A few hundred rows at most, so they are merged on each render: without repeats and soonest first.
  const seen = new Set<string>()
  const rows = loaded.flatMap(page => page.rows).filter(row => !seen.has(row.event._id) && !!seen.add(row.event._id)).sort((a, b) => a.event.startsAt - b.event.startsAt)
  return { state: 'ready', rows, more: nextAfter !== null && !autoMore, loadingMore: last === undefined || autoMore, moreFailed: last instanceof Error, cut: loaded.some(page => page.cut), showMore }
}
