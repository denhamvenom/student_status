import { chicagoDateString, chicagoMidnight, TEAM_TIME_ZONE } from '../../../shared/chicago-time'

/** Words and shapes for volunteer slots and counts, all in America/Chicago (docs/LANGUAGE.md, "Volunteering"). */
export type SlotLike = { kind: 'week' | 'day' | 'time' | 'event'; startsAt: number; endsAt: number; allDay: boolean }

const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: TEAM_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-US', { timeZone: TEAM_TIME_ZONE, hour: 'numeric', minute: '2-digit', hour12: true })
const dateKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TEAM_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })

/** "Tue, Jan 13" */
export const formatDay = (ms: number) => dayFormat.format(new Date(ms))

/** "4:00 PM" */
export const formatTime = (ms: number) => timeFormat.format(new Date(ms)).replace(/\u202f/g, ' ')

const meridiem = (time: string) => time.slice(-2)

/** "4:00 to 6:00 PM" when both ends share AM or PM, otherwise "10:00 AM to 2:00 PM". */
export function formatTimeRange(startsAt: number, endsAt: number): string {
  const start = formatTime(startsAt), end = formatTime(endsAt)
  return meridiem(start) === meridiem(end) ? `${start.slice(0, -3)} to ${end}` : `${start} to ${end}`
}

/**
 * The label for one slot:
 * - a week: "Week of Mon, Jan 12"
 * - an all-day slot: "Tue, Jan 13"
 * - a timed slot: "Tue, Jan 13 · 4:00 to 6:00 PM"
 * - a timed slot that crosses midnight: "Fri, Jan 16 · 4:00 PM to Sun, Jan 18 · 12:00 PM"
 */
export function formatSlotLabel(slot: SlotLike): string {
  if (slot.kind === 'week') return `Week of ${formatDay(slot.startsAt)}`
  if (slot.allDay) return formatDay(slot.startsAt)
  if (dateKeyFormat.format(new Date(slot.startsAt)) !== dateKeyFormat.format(new Date(slot.endsAt - 1))) {
    return `${formatDay(slot.startsAt)} · ${formatTime(slot.startsAt)} to ${formatDay(slot.endsAt)} · ${formatTime(slot.endsAt)}`
  }
  return `${formatDay(slot.startsAt)} · ${formatTimeRange(slot.startsAt, slot.endsAt)}`
}

/** "1 of 2 filled", or "Full" when no spot is left. */
export function formatCounts(counts: { filled: number; capacity: number }): string {
  return counts.filled >= counts.capacity ? 'Full' : `${counts.filled} of ${counts.capacity} filled`
}

/**
 * The last moment a Parent can cancel their own spot, for "You can cancel until {when}.":
 * - "Sat, Jan 10 at 4:00 PM" for most deadlines
 * - "the end of Fri, Jan 8" when the deadline is exactly midnight Chicago time, because "Sat, Jan 9 at 12:00 AM" reads like the end of Saturday but means the start of it
 */
export function formatCancelBy(cancelBy: number): string {
  if (chicagoMidnight(chicagoDateString(cancelBy)) === cancelBy) return `the end of ${formatDay(cancelBy - 1)}`
  return `${formatDay(cancelBy)} at ${formatTime(cancelBy)}`
}
