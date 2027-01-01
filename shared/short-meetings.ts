/**
 * A meeting gives required attendance credit only for one unbroken hour inside its planned time (convex/lib/timeclock.ts
 * `qualifies`), so one planned for an hour or less gives credit to almost nobody. Said before such a meeting becomes Required.
 */
export const isShortMeeting = (start: number, end: number) => end - start <= 60 * 60_000

const warning = (which: string, them: 'it' | 'them') =>
  `${which} planned for 1 hour or less. Students need 1 hour in a row during the planned time to get credit, so most or all will be marked down as missing ${them}.`

/** For `short` of the `all` meetings that become Required; empty when none is short. */
export function shortMeetingWarning(short: number, all: number): string {
  if (!short) return ''
  if (short === all) return all === 1 ? warning('This meeting is', 'it') : warning('These meetings are', 'them')
  return short === 1 ? warning('1 of these meetings is', 'it') : warning(`${short} of these meetings are`, 'them')
}

/** When only meetings a series adds later become Required. */
export const SHORT_LATER_WARNING = warning('Meetings added to the series later are', 'them')
