import { formatDay, formatSlotLabel, formatTime } from '../format'
import { volunteerStaffCopy } from './copy'
import type { EventCount, OpenSpot, OpenSpotsWindow } from './types'

/** Pure rules for the Open spots section, the Home card and the Events list counts (Coaches and Travel Leads). */
const copy = volunteerStaffCopy

/** The two choices, Next 2 weeks first: it is the default. */
export const OPEN_SPOT_WINDOWS: readonly { value: OpenSpotsWindow; label: string }[] = [
  { value: 'twoWeeks', label: copy.openSpots.twoWeeks },
  { value: 'upcoming', label: copy.openSpots.upcoming },
]
export const DEFAULT_OPEN_SPOTS_WINDOW: OpenSpotsWindow = 'twoWeeks'

/** Where a row goes: a list's page, or the event's page for an event job (its Volunteers section). */
export function openSpotPath(spot: Pick<OpenSpot, 'jobKind' | 'jobId' | 'eventId'>): string {
  return spot.jobKind === 'eventJob' && spot.eventId ? `/events/${spot.eventId}` : `/volunteer-lists/${spot.jobId}`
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

/** The counts keyed by event id, for one lookup per card. */
export const countsByEvent = (rows: readonly EventCount[] | undefined) => new Map<string, EventCount>((rows ?? []).map(row => [row.eventId, row]))

/** The Home card says nothing at 0, while loading, or when the viewer is not staff (the server sends null). */
export const showHomeCard = (summary: { openCount: number } | null | undefined): summary is { openCount: number } => !!summary && summary.openCount > 0
