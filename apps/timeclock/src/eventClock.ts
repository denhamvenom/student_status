import { calendarSyncStale } from '../../../convex/lib/calendarSchedule';
import { chicagoDayBounds } from '../../../convex/lib/timeclock';

/** Stable subscription argument; database changes still update the live query. */
export function eventQueryTime(now: number) { return chicagoDayBounds(now).start; }

export function eventAvailableAt(event: { available: boolean; state: string; allDay: boolean; effectiveEnd: number | null; scheduledEnd: number | null }, now: number) {
  if (!event.available) return false;
  if (event.state === 'open') return event.effectiveEnd !== null && now < event.effectiveEnd;
  return event.state === 'unopened' && (event.allDay || (event.scheduledEnd !== null && now < event.scheduledEnd));
}

export function calendarStaleAt(calendar: { configured: boolean; error: string | null; lastSuccessAt: number | null }, now: number) {
  return calendarSyncStale({ ...calendar, now });
}

/** Nothing while updates are late: that has its own banner, and "Everything else is up to date" would be untrue. */
export function skippedEntriesNotice({ skippedEntries }: { skippedEntries?: number }, late: boolean) {
  if (late || !skippedEntries) return null;
  const one = skippedEntries === 1;
  return `${one ? "1 entry on Team Calendar was skipped because it couldn't be read." : `${skippedEntries} entries on Team Calendar were skipped because they couldn't be read.`} Everything else is up to date. In Google Calendar, make sure ${one ? 'it' : 'each one'} has a title and ends after it starts. Then select Refresh Calendar.`;
}
