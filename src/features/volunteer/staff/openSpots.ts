import { formatDay, formatSlotLabel, formatTime } from '../format'
import { volunteerStaffCopy } from './copy'
import type { EventCount, OpenSpot, OpenSpotsWindow } from './types'

/** The address of the Volunteers page remembers the filter: nothing for Next 2 weeks, ?show=all for All upcoming. */
export const SHOW_PARAM = 'show'
export const SPOT_PARAM = 'spot'
/** The most event ids one eventCounts call accepts. */
export const EVENT_COUNTS_CHUNK = 100

/** Pure rules for the Open spots section, the Home card and the Events list counts (Coaches and Travel Leads). */
const copy = volunteerStaffCopy

/** The two choices, Next 2 weeks first: it is the default. */
export const OPEN_SPOT_WINDOWS: readonly { value: OpenSpotsWindow; label: string }[] = [
  { value: 'twoWeeks', label: copy.openSpots.twoWeeks },
  { value: 'upcoming', label: copy.openSpots.upcoming },
]
export const DEFAULT_OPEN_SPOTS_WINDOW: OpenSpotsWindow = 'twoWeeks'

/** The filter from the address: "all" is All upcoming; anything else (or nothing) is Next 2 weeks. */
export const windowFromParam = (value: string | null | undefined): OpenSpotsWindow => value === 'all' ? 'upcoming' : DEFAULT_OPEN_SPOTS_WINDOW
/** What to put in the address for a filter: null (no parameter) for the default. */
export const paramForWindow = (window: OpenSpotsWindow): string | null => window === 'upcoming' ? 'all' : null

/**
 * Where a row goes: a list's page with the spot named (`?spot=`, so the page can mark it), or the event's page with its
 * Volunteers section named (`#event-volunteers`, so the page opens it) for an event job.
 */
export function openSpotPath(spot: Pick<OpenSpot, 'jobKind' | 'jobId' | 'eventId' | 'slotId'>): string {
  return spot.jobKind === 'eventJob' && spot.eventId ? `/events/${spot.eventId}#event-volunteers` : `/volunteer-lists/${spot.jobId}?${SPOT_PARAM}=${encodeURIComponent(spot.slotId)}`
}

/** The spot to mark on a list page: the `?spot=` value when it is one of the list's spots, otherwise none (old links, removed spots). */
export const markedSlotId = (param: string | null | undefined, slotIds: readonly string[]): string | null => param && slotIds.includes(param) ? param : null

/** The id of a spot's row, for scrolling to it. */
export const spotElementId = (slotId: string) => `spot-${slotId}`

/** The summary line under the filter, or null when there is nothing to count (loading, or nothing open: the empty state speaks). */
export function openSpotsSummary(result: { spots: readonly unknown[]; more: boolean } | undefined, window: OpenSpotsWindow): string | null {
  return result && result.spots.length > 0 ? copy.openSpots.summary(result.spots.length, window, result.more) : null
}

/** "Tue, Jan 13 · 4:00 to 6:00 PM", "Week of Mon, Jan 12", or "" when the spot has no time. */
export function openSpotWhen(spot: Pick<OpenSpot, 'slotKind' | 'startsAt' | 'endsAt' | 'allDay'>): string {
  if (spot.startsAt === null) return ''
  if (spot.endsAt === null) return spot.allDay || spot.slotKind === 'week' ? formatSlotLabel({ kind: spot.slotKind, startsAt: spot.startsAt, endsAt: spot.startsAt + 1, allDay: true }) : `${formatDay(spot.startsAt)} · ${formatTime(spot.startsAt)}`
  return formatSlotLabel({ kind: spot.slotKind, startsAt: spot.startsAt, endsAt: spot.endsAt, allDay: spot.allDay })
}

/** The list or event a spot belongs to: the event's name, or "Volunteer list" with its place ("Volunteer list · At The build site"). */
export function openSpotOwner(spot: Pick<OpenSpot, 'jobKind' | 'eventName' | 'place'>): string {
  if (spot.jobKind === 'eventJob' && spot.eventName) return spot.eventName
  return [copy.openSpots.list, spot.place ? copy.list.place(spot.place) : ''].filter(Boolean).join(' · ')
}

/** "0 of 2 filled" (a spot in this section is never full). */
export const openSpotFilled = (spot: Pick<OpenSpot, 'filled' | 'capacity'>) => copy.list.filled(spot.filled, spot.capacity)

/** "Volunteers 1 of 3" for an event card, or null when the event has no jobs (the server leaves it out). */
export function eventCountLine(counts: Map<string, EventCount>, eventId: string): string | null {
  const row = counts.get(eventId)
  return row && row.capacity > 0 ? copy.eventCard.volunteers(row.filled, row.capacity) : null
}

/** Event ids split into requests of at most 100 (the most one call takes), each id once, in order. */
export function chunkEventIds<T>(ids: readonly T[], size = EVENT_COUNTS_CHUNK): T[][] {
  const unique = [...new Set(ids)]
  const chunks: T[][] = []
  for (let start = 0; start < unique.length; start += size) chunks.push(unique.slice(start, start + size))
  return chunks
}

/** Every request's rows together. A request that is still loading or failed adds nothing: its cards just show no count. */
export function mergeCounts(results: readonly (readonly EventCount[] | Error | undefined)[]): EventCount[] {
  return results.flatMap(result => result === undefined || result instanceof Error ? [] : [...result])
}

/** The counts keyed by event id, for one lookup per card. */
export const countsByEvent = (rows: readonly EventCount[] | undefined) => new Map<string, EventCount>((rows ?? []).map(row => [row.eventId, row]))

/** The Home card counts spots (the rows of Open spots), so its number matches the list. It says nothing at 0, while loading, or when the viewer is not staff (the server sends null). */
export const showHomeCard = (summary: { spotCount: number } | null | undefined): summary is { spotCount: number } => !!summary && summary.spotCount > 0
