import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { chicagoDateKey } from '../student-home/format'
import { useNow } from '../student-home/useNow'

/** What every Events page query returns (app.familyEventsPage and app.staffEventsPage share one paging contract). */
type EventPageShape = { rows: { event: { _id: string; startsAt: number } }[]; nextAfter: number | null; cut: boolean }

export type EventPages<Row> =
  | { state: 'off' }
  | { state: 'loading' }
  /** The first page failed, for example on a backend from before the page query: the list falls back to app.listEvents. */
  | { state: 'unavailable' }
  /**
   * `more`: later events are not loaded yet ("Show more events"). `loadingMore`: pages are loading, and the rows on screen are
   * the last ones that answered; `showMore` does nothing until they do. `moreFailed`: a page after the first failed.
   */
  | { state: 'ready'; rows: Row[]; more: boolean; loadingMore: boolean; moreFailed: boolean; cut: boolean; showMore: () => void }

const NO_PAGES: readonly number[] = []
/** Pages with no rows for this viewer that load on their own, one after another, before "Show more events" shows again. */
const AUTO_EMPTY_PAGES = 3

/**
 * The arguments of each loaded page. Page i starts after `afters[i - 1]` (the first page has no start) and, once a later page
 * exists, ends at `afters[i]`, so every page keeps fixed bounds: an event added or moved while the list is open lands on exactly
 * one page. Only the last page is open-ended.
 */
export function eventPageArgs<Base extends { asOfDay: string }>(base: Base, afters: readonly number[]) {
  return [undefined, ...afters].map((after, index) => ({
    ...base,
    ...(after === undefined ? {} : { after }),
    ...(index < afters.length ? { through: afters[index] } : {}),
  }))
}

/**
 * The Events list page by page: the first page holds events starting in the next 60 days (and those under way); each "Show more
 * events" adds the next page. Every page stays subscribed, so rows stay live. Pages start over when the Chicago day or `key`
 * (the chosen student, for a Parent) changes. `extra` holds the query's other arguments and must be stable (a constant or
 * memoized) for the same `key`.
 *
 * Changing a page's arguments makes Convex answer `undefined` until the server replies ("Show more events" bounds the page that
 * was last, and a new day changes every page). So the pages that last answered stay subscribed, and on screen, until the new
 * ones answer; they are only ever reused for the same query and `key`.
 */
export function useEventPages<Page extends EventPageShape>(
  query: FunctionReference<'query', 'public', { asOfDay: string; after?: number; through?: number }, Page>,
  enabled: boolean,
  key = '',
  extra: object | null = null,
): EventPages<Page['rows'][number]> {
  const asOfDay = chicagoDateKey(useNow())
  const scope = `${asOfDay}|${key}`
  // `clicked`: how many pages existed when "Show more events" was last pressed; pages after it were loaded on their own.
  const [later, setLater] = useState<{ scope: string; afters: readonly number[]; clicked: number }>({ scope, afters: NO_PAGES, clicked: 0 })
  const afters = later.scope === scope ? later.afters : NO_PAGES
  const clicked = later.scope === scope ? later.clicked : 0
  const name = getFunctionName(query)
  const wanted = useMemo(() => eventPageArgs({ asOfDay, ...extra }, afters), [asOfDay, extra, afters])
  // The page arguments that last answered in full, for this query and key.
  const [settled, setSettled] = useState<{ name: string; key: string; args: readonly object[] } | null>(null)
  const held = settled && settled.name === name && settled.key === key ? settled.args : null
  const heldDiffers = !!held && JSON.stringify(held) !== JSON.stringify(wanted)
  const extraHeld = heldDiffers ? held : null
  const queries = useMemo(() => {
    const request: Parameters<typeof useQueries>[0] = {}
    if (!enabled) return request
    // Keyed by the arguments, so an unchanged page keeps its subscription.
    for (const args of [...wanted, ...(extraHeld ?? [])]) request[JSON.stringify(args)] = { query, args: args as Record<string, never> }
    return request
  }, [enabled, query, wanted, extraHeld])
  const results = useQueries(queries) as Record<string, Page | Error | undefined>
  const read = (args: object) => results[JSON.stringify(args)]
  const wantedPages = wanted.map(read)
  const first = wantedPages[0]
  const answered = enabled && !(first instanceof Error) && wantedPages.every(page => page !== undefined)
  // Set during render, so React renders again before painting and never shows a gap.
  if (answered && (!held || heldDiffers)) setSettled({ name, key, args: wanted })
  const last = wantedPages[wantedPages.length - 1]
  const nextAfter = answered && last && !(last instanceof Error) ? last.nextAfter : null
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
  if (first instanceof Error) return { state: 'unavailable' }
  const shown = answered ? wantedPages : (held ?? []).map(read)
  const shownFirst = shown[0]
  if (!shownFirst || shownFirst instanceof Error) return { state: 'loading' }
  const shownLast = shown[shown.length - 1]
  const loaded = shown.filter((page): page is Page => !!page && !(page instanceof Error))
  // A few hundred rows at most, so they are merged on each render: without repeats and soonest first.
  const seen = new Set<string>()
  const rows = loaded.flatMap(page => page.rows).filter(row => !seen.has(row.event._id) && !!seen.add(row.event._id)).sort((a, b) => a.event.startsAt - b.event.startsAt)
  const more = !!shownLast && !(shownLast instanceof Error) && shownLast.nextAfter !== null
  return { state: 'ready', rows, more, loadingMore: !answered || autoMore, moreFailed: shown.slice(1).some(page => page instanceof Error), cut: loaded.some(page => page.cut), showMore }
}
