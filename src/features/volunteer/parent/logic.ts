import { MAX_SLOTS_PER_SIGNUP } from '../../../../convex/lib/volunteerSlots'
import { formatSlotLabel } from '../format'
import type { JobId, OpenJobs, SlotId, VolunteerJob, VolunteerSlot } from './types'

/** A spot a Parent can still take: not full, and not one they already hold. */
export const isSelectable = (slot: Pick<VolunteerSlot, 'full' | 'mine'>) => !slot.full && !slot.mine

/** One row of the Help needed card: a job with at least one spot left, and its soonest open spot. */
export type HelpRow = {
  jobId: JobId
  title: string
  /** The event's name for an event job, otherwise null. */
  eventName: string | null
  /** The place: the event's place for an event job, the list's place otherwise. */
  place: string | null
  next: VolunteerSlot
  openCount: number
  /** How many spots the job has in all (open or not): one spot is described by its own counts, so it gets no "open" line. */
  spotCount: number
  /** What its open spots are called: all weeks, all days, all times, or just spots when they differ. */
  openUnit: 'week' | 'day' | 'time' | 'spot'
}

/** The job behind a row, found in either list or event jobs. */
export function findJob(open: OpenJobs, jobId: JobId): { job: VolunteerJob; eventName: string | null; place: string | null } | null {
  const list = open.lists.find(job => job.jobId === jobId)
  if (list) return { job: list, eventName: null, place: list.place }
  for (const group of open.events) {
    const job = group.jobs.find(candidate => candidate.jobId === jobId)
    if (job) return { job, eventName: group.event.name, place: job.place ?? group.event.place }
  }
  return null
}

const UNIT: Record<VolunteerSlot['kind'], HelpRow['openUnit']> = { week: 'week', day: 'day', time: 'time', event: 'spot' }
const unitOf = (spots: VolunteerSlot[]): HelpRow['openUnit'] => spots.every(spot => UNIT[spot.kind] === UNIT[spots[0].kind]) ? UNIT[spots[0].kind] : 'spot'

/**
 * Upcoming open spots, soonest first. A job with no spot left to take (all full, or all already the Parent's) is left out,
 * so the card never lists something a Parent cannot do. Ties keep the order the server sent.
 */
export function helpRows(open: OpenJobs): HelpRow[] {
  const rows: HelpRow[] = []
  const add = (job: VolunteerJob, eventName: string | null, place: string | null) => {
    const spots = job.slots.filter(isSelectable)
    if (spots.length) rows.push({ jobId: job.jobId, title: job.title, eventName, place, next: spots.reduce((a, b) => b.startsAt < a.startsAt ? b : a), openCount: spots.length, spotCount: job.slots.length, openUnit: unitOf(spots) })
  }
  for (const job of open.lists) add(job, null, job.place)
  for (const group of open.events) for (const job of group.jobs) add(job, group.event.name, job.place ?? group.event.place)
  return rows.map((row, index) => ({ row, index })).sort((a, b) => a.row.next.startsAt - b.row.next.startsAt || a.index - b.index).map(entry => entry.row)
}

/** The spots to keep after the live data changed: only ones that are still open to this Parent. */
export function stillSelectable(selected: readonly SlotId[], job: Pick<VolunteerJob, 'slots'>): SlotId[] {
  const open = new Set(job.slots.filter(isSelectable).map(slot => slot.slotId))
  return selected.filter(id => open.has(id))
}

/**
 * Tapping a spot: picks it, or removes it when already picked. A full spot or one the Parent holds is never picked, and
 * a pick over the most one request can take is ignored (the wizard says why).
 */
export function toggleSlot(selected: readonly SlotId[], slot: VolunteerSlot, max = MAX_SLOTS_PER_SIGNUP): SlotId[] {
  if (selected.includes(slot.slotId)) return selected.filter(id => id !== slot.slotId)
  if (!isSelectable(slot) || selected.length >= max) return [...selected]
  return [...selected, slot.slotId]
}

/** The picked spots in the order they are shown (soonest first), for the confirm step and the done screen. */
export const pickedSlots = (selected: readonly SlotId[], job: Pick<VolunteerJob, 'slots'>) => job.slots.filter(slot => selected.includes(slot.slotId))

/** The address notices open (`/#volunteer`): Parent Home scrolls to the volunteer cards. */
export const VOLUNTEER_ANCHOR = 'volunteer'

/**
 * Whether to scroll to the volunteer cards now: the address names them, their data has loaded (so the cards are where they
 * will stay), and this visit to the address has not been scrolled already (a tap on a notice gives a new `key`, even when
 * the hash is the same, so tapping again scrolls again).
 */
export const shouldScrollToVolunteer = ({ hash, key, handledKey, ready }: { hash: string; key: string; handledKey: string | null; ready: boolean }) =>
  hash === `#${VOLUNTEER_ANCHOR}` && ready && key !== handledKey

const PLURAL: Record<HelpRow['openUnit'], [string, string]> = { week: ['week', 'weeks'], day: ['day', 'days'], time: ['time', 'times'], spot: ['spot', 'spots'] }

/**
 * "3 weeks open", "2 days open", "4 times open" for a job with several spots, counted in what the spots are. A job with one
 * spot gets none: "1 of 2 filled" or "Full" says it all. "filled" always describes one spot, never the whole job.
 */
export function openLabel(row: Pick<HelpRow, 'openCount' | 'spotCount' | 'openUnit'>): string | null {
  if (row.spotCount <= 1) return null
  const [one, many] = PLURAL[row.openUnit]
  return `${row.openCount} ${row.openCount === 1 ? one : many} open`
}

/** A long note starts folded (about three lines) with Show more, so the spots stay on screen. */
export const noteNeedsFold = (note: string) => note.length > 140 || note.split('\n').length > 3

/** Spots the Parent had picked that are no longer open: their labels, and how many are gone from the job altogether. */
export function droppedPicks(picked: readonly SlotId[], job: Pick<VolunteerJob, 'slots'>): { labels: string[]; unknown: number } {
  const open = new Set(stillSelectable(picked, job))
  const labels: string[] = []
  let unknown = 0
  for (const id of picked) {
    if (open.has(id)) continue
    const slot = job.slots.find(candidate => candidate.slotId === id)
    if (slot) labels.push(formatSlotLabel(slot)); else unknown += 1
  }
  return { labels, unknown }
}

const SPOT_CHANGED = /\b(?:is full|was removed|were removed|no longer|already started|already signed up|canceled or over)\b/i

/**
 * After a failed sign-up: go back to choosing only when a spot the Parent picked filled or was removed (the data shows it, or
 * the server's message says it). Anything else, such as a dropped connection or "did not save", stays on the confirm step so
 * nothing has to be picked again.
 */
export const failureReturnsToPicking = (message: string, droppedCount: number) => droppedCount > 0 || SPOT_CHANGED.test(message)
