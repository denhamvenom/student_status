import { readinessCopy } from '@/features/design-review/readinessCopy'
import { operationsCopy } from '@/lib/operations-copy'
import { announcementsCopy } from '@/features/announcements/copy'
import { volunteerStaffCopy } from '@/features/volunteer/staff/copy'
import { assistantKeysCopy } from '@/features/assistant-keys/copy'

/*
 * Every word on the Coach Home (docs/LANGUAGE.md, Coach Home spec section 3). Counts come first in each sentence; singular and
 * plural are handled here so no screen builds a sentence by hand. Page names come from the real menu labels.
 */

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
/** A count that stops at the read cap: "100+". */
export const cappedLabel = (count: number, capped: boolean) => `${count}${capped ? '+' : ''}`
/** The noun after a count. A count with "+" stands for more than it says, so it is always plural: "1+ join requests". */
const noun = (count: number, capped: boolean, one: string, many: string) => plural(capped ? 2 : count, one, many)
const counted = (count: number, capped: boolean, one: string, many: string) => `${cappedLabel(count, capped)} ${noun(count, capped, one, many)}`

const nav = readinessCopy.navigation
/** A count that couldn't be read says so, then names the page its row opens. */
const seeOn = (what: string, page: string) => `Some ${what} couldn’t be checked here. Open ${page} to check.`

export const coachHomeCopy = {
  /** "Thu, Dec 17 · Good afternoon, Coach Rivera". */
  greeting: (date: string, part: 'morning' | 'afternoon' | 'evening', name: string) => `${date} · Good ${part}${name ? `, ${name}` : ''}`,
  /** Real page names, so a link says where it goes. Attendance is named by its page heading. */
  pages: { money: nav.money, season: nav.season, attendance: operationsCopy.attendance.attendance },
  open: (page: string) => `Open ${page}`,
  /** Each block's own loading and could-not-load lines. */
  states: {
    tryAgain: 'Try again',
    /** The button's spoken name: "Try again: Coming up". */
    tryAgainFor: (heading: string) => `Try again: ${heading}`,
    needs: { loading: 'Checking what needs you…', failed: 'This list didn’t load. Try again, or reload the page.' },
    comingUp: { loading: 'Loading events…', failed: 'Events didn’t load. Try again, or reload the page.' },
    volunteers: { loading: 'Loading volunteer needs…', failed: 'Volunteer needs didn’t load. Try again, or reload the page.' },
    summary: { loading: 'Loading team numbers…', failed: 'Team numbers didn’t load. Try again, or reload the page.' },
    here: { loading: 'Checking who’s here…', failed: 'The clock-in list didn’t load. Try again, or reload the page.' },
    money: { loading: 'Loading team money…', failed: 'Team money didn’t load. Try again, or reload the page.' },
    pinned: { loading: 'Loading announcements…', failed: 'Announcements didn’t load. Try again, or reload the page.' },
    seasonReminders: { loading: 'Loading season reminders…', failed: 'Season reminders didn’t load. Try again, or reload the page.' },
  },
  needs: {
    title: 'Needs you',
    allClear: 'All caught up. Nothing is waiting on you.',
    seeMissing: 'See who is missing',
    /** The combined card opens one event, so its button says which. */
    seeMissingFor: (event: string) => `See missing forms for ${event}`,
    /** "In 2 days", "Today", "Tomorrow": the badge on an event with forms missing. */
    dayBadge: (days: number) => (days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`),
    formsMissing: (count: number, where: string) => `${count} permission ${plural(count, 'form', 'forms')} missing for ${where}`,
    /** "Robotics Open House (Sat, Dec 19)". */
    eventWhen: (name: string, date: string) => `${name} (${date})`,
    /** The combined urgent card: "7 permission forms missing for 2 events in the next 7 days". */
    eventsSoon: (events: number) => `${events} events in the next 7 days`,
    turnedIn: (turnedIn: number, total: number) => `${turnedIn} of ${total} permission ${plural(total, 'form is', 'forms are')} turned in.`,
    /** The whole red card is one link; this is its spoken name. */
    urgentLabel: (title: string, badge: string, fact: string | null, action: string) => [title, badge, fact, action].flatMap(part => (part ? [part.replace(/\.+$/, '')] : [])).join('. ') + '.',
    join: (count: number, capped: boolean) => `${counted(count, capped, 'join request', 'join requests')} to review`,
    withdrawals: (count: number, capped: boolean) => `${counted(count, capped, 'withdrawal request', 'withdrawal requests')} to review`,
    connections: (count: number, capped: boolean) => `${counted(count, capped, 'account connection request', 'account connection requests')} to review`,
    /** The row opens one event's page, so it names it: "for" a lone sign-up, "Start with" when there are more, which may all be there. */
    signups: (count: number, capped: boolean, event: string | null) => {
      const waiting = `${counted(count, capped, 'event signup', 'event signups')} waiting for approval`
      if (event === null) return waiting
      return count === 1 && !capped ? `${waiting} for ${event}` : `${waiting}. Start with ${event}.`
    },
    firstRegistrations: (count: number, capped: boolean) => `${counted(count, capped, 'FIRST registration', 'FIRST registrations')} waiting for approval`,
    corrections: (count: number, capped: boolean) => `${counted(count, capped, 'profile correction', 'profile corrections')} to review`,
    assistant: (count: number, capped: boolean) => `${counted(count, capped, 'assistant request', 'assistant requests')} waiting for approval`,
    leaveNotices: (count: number, capped: boolean) => `${counted(count, capped, 'Whole Team leave notice', 'Whole Team leave notices')} to read`,
    calendar: (count: number, more: boolean) => `Team Calendar didn’t update for ${counted(count, more, 'event', 'events')}`,
    /** Only the VenomTime app can refresh its calendar, so the row says where it goes. */
    venomTimeCalendar: 'VenomTime calendar stopped updating. Open VenomTime to refresh it.',
    moneyAccounts: 'Some student money accounts need review',
    moreForms: 'More events may have permission forms missing',
    /** Nothing found, but the server could not read everything, so the page can't call it caught up. */
    unchecked: {
      signups: seeOn('event signups', nav.events),
      join: seeOn('join requests', nav.joinRequests),
      withdrawals: seeOn('withdrawal requests', nav.withdrawals),
      connections: seeOn('account connection requests', nav.joinRequests),
      firstRegistrations: seeOn('FIRST registrations', nav.team),
      corrections: seeOn('profile corrections', nav.users),
      assistant: seeOn('assistant requests', assistantKeysCopy.title),
      leaveNotices: seeOn('Whole Team leave notices', nav.withdrawals),
      calendar: seeOn('Team Calendar updates', nav.events),
    },
  },
  summary: {
    region: 'Team summary',
    clockedIn: (count: number, capped: boolean) => noun(count, capped, 'student clocked in', 'students clocked in'),
    balanceDue: 'balance due',
    spotsOpen: (count: number, capped: boolean) => noun(count, capped, 'volunteer spot open', 'volunteer spots open'),
    updating: 'Updating…',
    unavailable: '—',
    loadingValue: '…',
    /** Read out in place of "—" and "…". */
    unavailableLabel: 'Not available',
    loadingLabel: 'Loading',
  },
  comingUp: {
    title: 'Coming up',
    seeAll: 'See all events',
    empty: 'No upcoming events.',
    newEvent: 'New event',
    signedUp: (count: number) => `${count} signed up`,
    repeats: 'Repeats',
    formsChip: (count: number, paused: boolean) => `${count} permission ${plural(count, 'form', 'forms')} ${paused ? 'not open yet' : 'missing'}`,
    detailsLabel: (name: string) => `${name} details`,
    formsMeter: (turnedIn: number, total: number) => `${turnedIn} of ${total} permission ${plural(total, 'form', 'forms')} turned in`,
    driversSet: 'Drivers set',
    seatsNeeded: (count: number) => `${count} more ${plural(count, 'seat', 'seats')} needed`,
    /** Transport is still open for a reason other than seats, such as a driver who can tow. */
    transportNotReady: 'Transport not ready',
    roomsNotFinal: 'Rooms not final',
    volunteerSpots: (filled: number, capacity: number) => `${filled} of ${capacity} volunteer ${plural(capacity, 'spot', 'spots')} filled`,
    truncated: 'Some of these numbers may be incomplete. Open an event to check.',
  },
  /** The words the Volunteers page already uses, so both screens say the same thing. */
  volunteers: {
    title: 'Volunteer needs',
    seeAll: volunteerStaffCopy.homeCard.link,
    empty: 'No open volunteer spots.',
    /** Nothing to list, but not every spot could be read. */
    unchecked: `Some spots couldn’t be checked here. Choose ${volunteerStaffCopy.homeCard.link}.`,
    newList: volunteerStaffCopy.list.newButton,
    eventJob: (job: string, event: string) => `${job} for ${event}`,
    nextSpot: volunteerStaffCopy.list.nextSpot,
    filled: volunteerStaffCopy.list.filled,
    startsIn: (days: number) => (days <= 0 ? 'Starts today' : days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`),
  },
  here: {
    title: 'Who’s here now',
    where: 'At VenomTime',
    empty: 'No students are clocked in.',
    firstClockIn: (time: string) => `First clock-in ${time}`,
    more: (count: number, truncated: boolean) => `+${cappedLabel(count, truncated)} more`,
    /** "14 students clocked in: Avery P., Jordan K. and 12 more". */
    label: (count: number, truncated: boolean, names: readonly string[], more: number) => {
      const total = `${counted(count, truncated, 'student', 'students')} clocked in`
      if (names.length === 0) return total
      const list = more > 0 || names.length === 1 ? names.join(', ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      return `${total}: ${list}${more > 0 ? ` and ${more} more` : ''}`
    },
  },
  money: {
    title: 'Team money',
    raised: 'Raised so far',
    raisedNotReady: 'Not ready yet',
    travelTeam: 'Travel Team',
    students: (count: number) => `${count} ${plural(count, 'student', 'students')}`,
    updated: (time: string) => `Updated ${time}`,
    updating: 'Money totals are updating. Check back in a few minutes.',
    failed: 'Money totals aren’t ready. Some student accounts need review. Open Money.',
  },
  pinned: {
    title: 'Pinned and key dates',
    urgent: announcementsCopy.urgentBadge,
    by: (name: string) => `By ${name}`,
    empty: 'No pinned announcements.',
    seeAll: 'See all announcements',
    newAnnouncement: 'New announcement',
    keyDates: 'Key dates',
    keyDatesFailed: 'Key dates didn’t load. Try again, or reload the page.',
    nextCompetition: 'Next competition',
    kickoff: 'Kickoff',
    buildSeason: 'Build season',
    keyDateWhen: (date: string, days: number) => `${date} · ${days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`,
  },
  reminders: {
    title: 'Season reminders',
    seeAll: 'Open Season',
    lock: 'Only Coaches see these',
    empty: 'No season reminders right now.',
    recalculateBeforeKickoff: 'Recalculate attendance before kickoff',
    recalculate: 'Recalculate attendance',
    on: (page: string) => `On ${page}`,
    before: (date: string, page: string) => `Before ${date} · On ${page}`,
    running: 'Attendance is recalculating',
    runningDetail: 'Check back in a few minutes.',
    failed: 'Attendance recalculation didn’t finish',
    failedDetail: (page: string) => `Open ${page}, then More options, to try again`,
    review: 'Review returning students for next season',
    plan: 'Plan next season',
    starts: (date: string) => `Starts ${date}`,
  },
} as const
