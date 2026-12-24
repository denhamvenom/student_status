import { useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQueries, useQuery } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import { Button } from '../../../components/ui/button'
import { volunteerStaffCopy } from './copy'
import { chunkEventIds, countsByEvent, mergeCounts, OPEN_SPOT_WINDOWS, openSpotFilled, openSpotOwner, openSpotPath, openSpotsSummary, openSpotWhen, paramForWindow, showHomeCard, SHOW_PARAM, windowFromParam } from './openSpots'
import { QuietBoundary } from './QuietBoundary'
import type { EventCount, OpenSpotsResult, OpenSpotsWindow } from './types'

const copy = volunteerStaffCopy.openSpots

/** Minute-rounded "now", fixed for the life of the page so the queries that take it don't re-subscribe every render. */
const useStartedAt = () => useState(() => Math.floor(Date.now() / 60_000) * 60_000)[0]

/** "Open spots": every unfilled spot across Volunteer lists and event jobs, soonest first, with a two-choice filter. */
export function OpenSpotsView({ result, window, onWindow }: { result: OpenSpotsResult | undefined; window: OpenSpotsWindow; onWindow: (next: OpenSpotsWindow) => void }) {
  const summary = openSpotsSummary(result, window)
  let body: ReactNode
  if (result === undefined) body = <p role="status">{copy.loading}</p>
  else if (result.spots.length === 0) {
    const nextTwo = window === 'twoWeeks'
    body = <div className="grid gap-1"><h3 className="m-0 text-base">{nextTwo ? copy.emptyTwoWeeks : copy.emptyUpcoming}</h3><p className="m-0 muted">{nextTwo ? copy.emptyTwoWeeksBody : copy.emptyUpcomingBody}</p></div>
  } else body = <>
    <ul aria-label={copy.heading} className="m-0 grid list-none gap-3 p-0">{result.spots.map(spot => {
      const when = openSpotWhen(spot), owner = openSpotOwner(spot)
      return <li key={spot.slotId}>
        <Link to={openSpotPath(spot)} aria-label={copy.viewing(spot.jobTitle, owner, when)} className="flex min-h-11 items-center gap-3 rounded-lg border border-border bg-card p-4 no-underline shadow-sm hover:border-primary">
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><strong className="text-base break-words text-foreground">{spot.jobTitle}</strong>
              <span className="text-sm font-bold text-muted-foreground">{openSpotFilled(spot)}</span></span>
            <span className="text-sm font-normal break-words text-muted-foreground">{owner}</span>
            {when && <span className="text-sm font-normal text-muted-foreground">{when}</span>}
          </span>
          <span aria-hidden="true" className="shrink-0 text-2xl leading-none text-muted-foreground">›</span>
        </Link></li>
    })}</ul>
    {result.more && <p className="m-0 text-sm text-muted-foreground">{copy.more}</p>}
  </>
  return <section className="grid gap-3" aria-labelledby="open-spots-heading">
    <h2 id="open-spots-heading" className="m-0">{copy.heading}</h2>
    <div role="group" aria-label={copy.filterLabel} className="flex flex-wrap gap-2">
      {OPEN_SPOT_WINDOWS.map(option => <Button key={option.value} type="button" size="sm" variant={window === option.value ? 'default' : 'outline'} aria-pressed={window === option.value} onClick={() => onWindow(option.value)}>{option.label}</Button>)}
    </div>
    {summary && <p role="status" className="m-0 font-semibold">{summary}</p>}
    {body}
  </section>
}

/** The filter lives in the address (?show=all), so Back and reload keep it. Switching filters replaces the entry instead of piling up history. */
export function useOpenSpotsWindow(): [OpenSpotsWindow, (next: OpenSpotsWindow) => void] {
  const [params, setParams] = useSearchParams()
  const window = windowFromParam(params.get(SHOW_PARAM))
  return [window, next => setParams(prior => {
    const copyOf = new URLSearchParams(prior), value = paramForWindow(next)
    if (value === null) copyOf.delete(SHOW_PARAM); else copyOf.set(SHOW_PARAM, value)
    return copyOf
  }, { replace: true })]
}

function OpenSpotsLoader() {
  const asOf = useStartedAt()
  const [window, setWindow] = useOpenSpotsWindow()
  const result = useQuery(api.volunteerStaff.openSpots, { asOf, window })
  return <OpenSpotsView result={result} window={window} onWindow={setWindow} />
}

/** The live Open spots section. If it can't load, it says so here and the lists below still work. */
export function OpenSpotsSection() {
  return <QuietBoundary fallback={retry => <section className="grid gap-3" aria-labelledby="open-spots-heading">
    <h2 id="open-spots-heading" className="m-0">{copy.heading}</h2>
    <p role="alert" className="m-0 rounded-sm border border-destructive p-3 text-sm font-semibold text-destructive">{copy.loadFailed}</p>
    <div><Button type="button" variant="outline" onClick={retry}>{copy.retry}</Button></div>
  </section>}><OpenSpotsLoader /></QuietBoundary>
}

/** "{n} volunteer spots open in the next 2 weeks" with a link to Volunteers. */
export function VolunteerHomeCardView({ summary }: { summary: { spotCount: number } | null | undefined }) {
  if (!showHomeCard(summary)) return null
  return <section className="card mb-5 flex flex-wrap items-center justify-between gap-3" aria-label={volunteerStaffCopy.nav}>
    <p className="m-0 font-semibold">{volunteerStaffCopy.homeCard.text(summary.spotCount)}</p>
    <Button render={<Link to="/volunteer-lists" />} nativeButton={false} variant="outline">{volunteerStaffCopy.homeCard.link}</Button>
  </section>
}

function HomeCardLoader() {
  const asOf = useStartedAt()
  return <VolunteerHomeCardView summary={useQuery(api.volunteerStaff.openSpotsSummary, { asOf })} />
}

/** Staff Home card (Coaches and Travel Leads). Shows nothing while loading, at 0, or if it can't load. */
export function VolunteerHomeCard() {
  return <QuietBoundary fallback={() => null}><HomeCardLoader /></QuietBoundary>
}

const NO_COUNTS = new Map<string, EventCount>()

/**
 * The count rows of every chunk of event ids: one request per 100 ids. A chunk that fails (or is still loading) adds nothing.
 * useQueries re-subscribes whenever it gets a new object, and the Events list passes a new id array on every render, so the
 * requests are rebuilt only when the ids themselves change. A new object each render looped until React stopped it with
 * "Too many re-renders", which showed Coaches and Travel Leads "This page could not load" on Events (December 2026).
 */
export function useEventCounts(eventIds: readonly EventCount['eventId'][]): Map<string, EventCount> {
  const key = eventIds.join(',')
  const queries = useMemo(() => {
    const ids = (key ? key.split(',') : []) as EventCount['eventId'][]
    return Object.fromEntries(chunkEventIds(ids).map((chunk, index) => [`chunk${index}`, { query: api.volunteerStaff.eventCounts, args: { eventIds: chunk } }]))
  }, [key])
  const results = useQueries(queries)
  return countsByEvent(mergeCounts(Object.values(results) as (EventCount[] | Error | undefined)[]))
}

function CountsLoader({ eventIds, children }: { eventIds: readonly EventCount['eventId'][]; children: (counts: Map<string, EventCount>) => ReactNode }) {
  return <>{children(useEventCounts(eventIds))}</>
}

/**
 * The counts for the whole Events list as one map ("Volunteers 1 of 3"), asked in requests of 100 events. Staff only: for anyone
 * else nothing is asked. A request that fails only hides the counts it would have shown; the list itself is not touched.
 */
export function StaffEventCounts({ enabled, eventIds, children }: { enabled: boolean; eventIds: readonly EventCount['eventId'][]; children: (counts: Map<string, EventCount>) => ReactNode }) {
  if (!enabled) return <>{children(NO_COUNTS)}</>
  return <CountsLoader eventIds={eventIds}>{children}</CountsLoader>
}
