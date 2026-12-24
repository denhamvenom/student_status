import { liveCopy } from '../../lib/live-copy'
import type { EventPages } from './useEventPages'
import styles from './EventListSections.module.css'

/**
 * "Show more events" and the paging lines under the Events list. The button stays in place (`aria-disabled`, presses ignored)
 * while the next page loads, so keyboard focus is not lost. `staff` picks the wording for a list read by staff.
 */
export function EventsMore({ pages, staff }: { pages: Extract<EventPages<unknown>, { state: 'ready' }>; staff: boolean }) {
  return <>
    {pages.cut && <p className="muted">{staff ? liveCopy.events.staffCut : liveCopy.events.cut}</p>}
    {pages.loadingMore && <p className="muted" role="status">{liveCopy.events.loadingMore}</p>}
    {pages.moreFailed && <p className="muted" role="alert">{liveCopy.events.moreFailed}</p>}
    {pages.more && <>
      <p className="muted">{liveCopy.events.laterNotShown}</p>
      <p><button type="button" className={`button button-outline ${styles.more}`} aria-disabled={pages.loadingMore || undefined} onClick={() => { if (!pages.loadingMore) pages.showMore() }}>{liveCopy.events.showMore}</button></p>
    </>}
  </>
}
