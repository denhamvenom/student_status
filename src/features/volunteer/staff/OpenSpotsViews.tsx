import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import { Button } from '../../../components/ui/button'
import { volunteerStaffCopy } from './copy'
import { DEFAULT_OPEN_SPOTS_WINDOW, countsByEvent, OPEN_SPOT_WINDOWS, openSpotFilled, openSpotOwner, openSpotPath, openSpotWhen, showHomeCard } from './openSpots'
import { QuietBoundary } from './QuietBoundary'
import type { EventCount, OpenSpotsResult, OpenSpotsWindow } from './types'

const copy = volunteerStaffCopy.openSpots

/** Minute-rounded "now", fixed for the life of the page so the queries that take it don't re-subscribe every render. */
const useStartedAt = () => useState(() => Math.floor(Date.now() / 60_000) * 60_000)[0]

/** "Open spots": every unfilled spot across Volunteer lists and event jobs, soonest first, with a two-choice filter. */
export function OpenSpotsView({ result, window, onWindow }: { result: OpenSpotsResult | undefined; window: OpenSpotsWindow; onWindow: (next: OpenSpotsWindow) => void }) {
  let body: ReactNode
  if (result === undefined) body = <p role="status">{copy.loading}</p>
  else if (result.spots.length === 0) {
    const nextTwo = window === 'twoWeeks'
    body = <div className="grid gap-1"><h3 className="m-0 text-base">{nextTwo ? copy.emptyTwoWeeks : copy.emptyUpcoming}</h3><p className="m-0 muted">{nextTwo ? copy.emptyTwoWeeksBody : copy.emptyUpcomingBody}</p></div>
  } else body = <>
    <ul aria-label={copy.heading} className="m-0 grid list-none gap-3 p-0">{result.spots.map(spot => {
      const when = openSpotWhen(spot)
      return <li key={spot.slotId}>
        <Link to={openSpotPath(spot)} aria-label={copy.viewing(spot.jobTitle, when)} className="grid min-h-11 gap-1 rounded-lg border border-border bg-card p-4 no-underline shadow-sm hover:border-primary">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><strong className="text-base break-words text-foreground">{spot.jobTitle}</strong>
            <span className="text-sm font-bold text-muted-foreground">{openSpotFilled(spot)}</span></span>
          <span className="text-sm break-words text-muted-foreground">{openSpotOwner(spot)}</span>
          {when && <span className="text-sm text-muted-foreground">{when}</span>}
        </Link></li>
    })}</ul>
    {result.more && <p className="m-0 text-sm text-muted-foreground">{copy.more}</p>}
  </>
  return <section className="grid gap-3" aria-labelledby="open-spots-heading">
    <h2 id="open-spots-heading" className="m-0">{copy.heading}</h2>
    <div role="group" aria-label={copy.filterLabel} className="flex flex-wrap gap-2">
      {OPEN_SPOT_WINDOWS.map(option => <Button key={option.value} type="button" size="sm" variant={window === option.value ? 'default' : 'outline'} aria-pressed={window === option.value} onClick={() => onWindow(option.value)}>{option.label}</Button>)}
    </div>
    {body}
  </section>
}

function OpenSpotsLoader() {
  const asOf = useStartedAt()
  const [window, setWindow] = useState<OpenSpotsWindow>(DEFAULT_OPEN_SPOTS_WINDOW)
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
export function VolunteerHomeCardView({ summary }: { summary: { openCount: number } | null | undefined }) {
  if (!showHomeCard(summary)) return null
  return <section className="card mb-5 flex flex-wrap items-center justify-between gap-3" aria-label={volunteerStaffCopy.nav}>
    <p className="m-0 font-semibold">{volunteerStaffCopy.homeCard.text(summary.openCount)}</p>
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

function CountsLoader({ eventIds, children }: { eventIds: readonly EventCount['eventId'][]; children: (counts: Map<string, EventCount>) => ReactNode }) {
  const rows = useQuery(api.volunteerStaff.eventCounts, { eventIds: [...eventIds] })
  return <>{children(countsByEvent(rows))}</>
}

/**
 * One eventCounts call for the whole Events list, handed to the cards as a map ("Volunteers 1 of 3"). Staff only: for anyone
 * else nothing is asked. If the call fails the list shows without counts.
 */
export function StaffEventCounts({ enabled, eventIds, children }: { enabled: boolean; eventIds: readonly EventCount['eventId'][]; children: (counts: Map<string, EventCount>) => ReactNode }) {
  if (!enabled || eventIds.length === 0) return <>{children(NO_COUNTS)}</>
  return <QuietBoundary fallback={() => children(NO_COUNTS)}><CountsLoader eventIds={eventIds.slice(0, 100)}>{children}</CountsLoader></QuietBoundary>
}
