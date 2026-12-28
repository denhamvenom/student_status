// Rules for the Required meetings list on the Attendance page. Pure, so they are tested without a screen.
import type { Id } from '../../../convex/_generated/dataModel'

/** The server takes no more than this in one call (MAX_REQUIRED_CHANGES in convex/attendanceOperations.ts). */
export const MAX_AT_ONCE = 10

export type Meeting = {
  sessionId: Id<'timeclockSessions'>
  title: string
  state: 'open' | 'closed' | 'cancelled'
  scheduledStart: number
  /** Missing while the site is newer than the backend (the site publishes first). */
  required?: boolean
  outreach?: boolean
}
export type ListedMeeting = Meeting & { required: boolean; outreach: boolean }

const hasMarks = (meeting: Meeting): meeting is ListedMeeting => typeof meeting.required === 'boolean' && typeof meeting.outreach === 'boolean'

/**
 * The meetings the list shows: all but canceled ones, in the order given. Null hides the whole section: there are no
 * meetings yet, or the backend doesn't say what is Required, and a guessed badge would be wrong.
 */
export function listedMeetings(meetings: readonly Meeting[]): ListedMeeting[] | null {
  if (!meetings.length || !meetings.every(hasMarks)) return null
  return meetings.filter(meeting => meeting.state !== 'cancelled')
}

/** Outreach is never Required, so there is nothing to change on an Outreach meeting. */
export const selectable = (meeting: ListedMeeting) => !meeting.outreach

/** The chosen meetings that would end up different. */
export const meetingsToChange = (meetings: readonly ListedMeeting[], chosen: ReadonlySet<string>, required: boolean) =>
  meetings.filter(meeting => selectable(meeting) && chosen.has(meeting.sessionId) && meeting.required !== required)

/** One button's change. The limit counts what would change, not what is chosen. */
export function changeFor(meetings: readonly ListedMeeting[], chosen: ReadonlySet<string>, required: boolean) {
  const changes = meetingsToChange(meetings, chosen, required)
  return { changes, tooMany: changes.length > MAX_AT_ONCE }
}

/** Undo sets back only what the server says it changed; nothing changed means there is nothing to undo. */
export function undoArgs(changedSessionIds: Id<'timeclockSessions'>[], required: boolean) {
  return changedSessionIds.length ? { sessionIds: changedSessionIds, required: !required } : null
}

/** "Tue, Nov 10, 2026", the day in Central Time. */
export const meetingDay = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
