import type { Id } from '../../../convex/_generated/dataModel'
import { at } from '../student-home/fixtures'
import type { CoachSummary, ComingUpEvent, PinnedData, TeamMoneyData, VolunteerItem, WhoIsHereData } from './contract'

/*
 * Synthetic Coach Home states for the dev preview and for tests. Fictional people, events and money only.
 * Times are Chicago wall-clock times so each state reads the same on any machine. They match the approved laptop and phone boards.
 */

export const NOW = at('2026-12-17T15:30')
export const NAME = 'Casey Rivera'
/** Midnight: the next moment these answers would change on their own. */
const NEXT_CHANGE_AT = at('2026-12-18T00:00')

const eventId = (key: string) => `fixture_event_${key}` as Id<'events'>
const jobId = (key: string) => `fixture_job_${key}` as Id<'volunteerJobs'>
const none = { count: 0, capped: false }

export function comingUp(key: string, startsAt: number, overrides: Partial<ComingUpEvent> = {}): ComingUpEvent {
  return {
    eventId: eventId(key), name: key, type: 'Team', startsAt, location: null, repeats: false, signedUp: 12, forms: null,
    transport: { state: 'notApplicable' }, rooms: 'notApplicable', volunteerSpots: null, ...overrides,
  }
}

const openHouseForms = { missing: 4, turnedIn: 18, total: 22 }
export const openHouse = comingUp('Robotics Open House', at('2026-12-19T10:00'), {
  type: 'Outreach', location: 'Denham Springs High School gym', signedUp: 22, forms: openHouseForms,
  transport: { state: 'ready' }, volunteerSpots: { filled: 9, capacity: 14 },
})
const openHouseDue = { eventId: openHouse.eventId, name: openHouse.name, startsAt: openHouse.startsAt, forms: openHouseForms }
const teamMeeting = comingUp('Team Meeting', at('2026-12-22T18:00'), { location: 'Robotics room', repeats: true, signedUp: 31 })
/** Events more than 7 days away carry no transport, room or volunteer facts. */
const far = { transport: null, rooms: null, volunteerSpots: null }
const carWash = comingUp('Winter Car Wash', at('2027-01-02T09:00'), { ...far, type: 'Fundraiser', signedUp: 12 })
const kickoff = comingUp('Kickoff', at('2027-01-09T09:00'), { ...far, signedUp: 35 })

const volunteers: VolunteerItem[] = [
  { kind: 'list', jobId: jobId('greeters'), eventId: null, name: 'Open House greeters', eventName: null, filled: 3, capacity: 4, nextSpotStartsAt: at('2026-12-19T09:30') },
  { kind: 'list', jobId: jobId('concession'), eventId: null, name: 'Concession stand', eventName: null, filled: 6, capacity: 10, nextSpotStartsAt: at('2026-12-19T09:30') },
  { kind: 'eventJob', jobId: jobId('snacks'), eventId: eventId('Week 1 Regional'), name: 'Pit snacks', eventName: 'Week 1 Regional', filled: 2, capacity: 8, nextSpotStartsAt: at('2027-03-04T08:00') },
]

export function summary(overrides: Partial<CoachSummary> = {}, needs: Partial<CoachSummary['needsYou']> = {}): CoachSummary {
  const needsYou: CoachSummary['needsYou'] = {
    joinRequests: { count: 2, capped: false }, withdrawalRequests: { count: 1, capped: false }, wholeTeamLeaveNotices: none,
    connectionRequests: { count: 3, capped: false }, assistantRequests: { count: 1, capped: false }, profileCorrections: none, signupsToApprove: { ...none, eventId: null, eventName: null },
    firstRegistrations: none,
    calendarSyncProblems: { count: 0, more: false }, timeclockCalendarStale: false,
    formsDue: { events: [openHouseDue], more: false },
    ...needs,
  }
  return {
    needsYou, comingUp: [openHouse, teamMeeting, carWash, kickoff], signingPaused: false,
    // Open spots counts open time slots, so it is not the number of places left in the rows.
    volunteerNeeds: { items: volunteers, openSpots: 7, more: false },
    keyDates: { kickoffAt: at('2027-01-09T00:00'), nextCompetition: { eventId: eventId('Week 1 Regional'), name: 'Week 1 Regional', startsAt: at('2027-03-04T09:00') } },
    seasonReminders: { attendanceRecalc: 'uninitialized', nextSeasonPlan: { state: 'reviewing', targetStartDate: '2027-05-01' } },
    truncated: false, nextChangeAt: NEXT_CHANGE_AT,
    ...overrides,
  }
}

export function whoIsHere(count: number, names: string[] = ['Avery P.', 'Jordan K.', 'Maya R.', 'Sam L.', 'Devin T.', 'Riley B.'], truncated = false): WhoIsHereData {
  return { count, firstClockInAt: count === 0 ? null : at('2026-12-17T15:05'), students: names.slice(0, Math.min(count, 5)).map(displayName => ({ displayName })), truncated, nextChangeAt: NEXT_CHANGE_AT }
}

export function teamMoney(overrides: Partial<Extract<TeamMoneyData, { state: 'ready' }>['finance']> = {}): TeamMoneyData {
  return {
    state: 'ready', maintenance: null, activeStudents: 38, inactiveStudents: 2, travelTeamStudents: 24,
    finance: { chargedCents: 900_000, paidCents: 558_000, dueCents: 342_000, travelBalanceCents: 120_000, personalAvailableCents: 60_000, fundraisingAvailableCents: 60_000, raisedCents: 891_500, travelShareCents: 0, transferredInCents: 0, updatedAt: at('2026-12-17T14:14'), ...overrides },
  }
}

export const money = {
  updating: { state: 'updating', maintenance: null, activeStudents: 38, inactiveStudents: 2, travelTeamStudents: 24, finance: null, processed: 12, rebuildRunning: true, canRebuild: false, message: 'Money records are still being prepared. Check back in a few minutes.' } as TeamMoneyData,
  failed: { state: 'failed', maintenance: null, activeStudents: 38, inactiveStudents: 2, travelTeamStudents: 24, finance: null, processed: 0, rebuildRunning: false, canRebuild: true, message: 'Some student accounts need Coach review before team totals can be shown.' } as TeamMoneyData,
}

export const pinned: PinnedData = [
  { id: 'fixture_pin_parking' as PinnedData[number]['id'], title: 'Open House parking change', body: 'Park in the north lot; the gym lot is closed.', authorName: 'Coach Rivera', authorRole: 'coach', pinnedAt: at('2026-12-16T09:00'), showUntil: null, urgent: true },
  { id: 'fixture_pin_shop' as PinnedData[number]['id'], title: 'Shop closed Dec 24 to Jan 1', body: 'The shop is closed for winter break.', authorName: 'Coach Rivera', authorRole: 'coach', pinnedAt: at('2026-12-10T09:00'), showUntil: null, urgent: false },
]

const calm = summary(
  { comingUp: [teamMeeting], volunteerNeeds: { items: [], openSpots: 0, more: false }, keyDates: { kickoffAt: null, nextCompetition: null }, seasonReminders: { attendanceRecalc: 'complete', nextSeasonPlan: null } },
  { joinRequests: none, withdrawalRequests: none, connectionRequests: none, assistantRequests: none, formsDue: { events: [], more: false } },
)

const second = { eventId: eventId('Winter Banquet'), name: 'Winter Banquet', startsAt: at('2026-12-23T18:00'), forms: { missing: 3, turnedIn: 20, total: 23 } }
const gold = { eventId: eventId('Build Season Prep'), name: 'Build Season Prep', startsAt: at('2026-12-29T18:00'), forms: { missing: 3, turnedIn: 30, total: 33 } }

export type CoachHomeFixture = { now: number; name: string; summary: CoachSummary; here: WhoIsHereData; money: TeamMoneyData; pinned: PinnedData }

const base = { now: NOW, name: NAME, here: whoIsHere(14), money: teamMoney(), pinned }

/** `busy` is the board. `calm` has nothing waiting. `twoBlocked` combines two events in one red card. `paused` has permission signing paused. */
export const coachHomeFixtures = {
  busy: {
    ...base,
    summary: summary({}, { signupsToApprove: { count: 3, capped: false, eventId: teamMeeting.eventId, eventName: teamMeeting.name }, firstRegistrations: { count: 2, capped: false } }),
  },
  twoBlocked: {
    ...base,
    summary: summary({ comingUp: [openHouse, comingUp('Winter Banquet', second.startsAt, { signedUp: 23, forms: second.forms, transport: { state: 'open', seatsNeeded: 0 } }), kickoff], volunteerNeeds: { items: [{ ...volunteers[1], filled: 3 }, volunteers[2]], openSpots: 9, more: false } }, {
      formsDue: { events: [openHouseDue, second, gold], more: false },
      calendarSyncProblems: { count: 2, more: false }, timeclockCalendarStale: true, wholeTeamLeaveNotices: { count: 1, capped: false }, joinRequests: { count: 100, capped: true },
      signupsToApprove: { count: 2, capped: false, eventId: teamMeeting.eventId, eventName: teamMeeting.name }, profileCorrections: { count: 1, capped: false },
    }),
  },
  paused: { ...base, summary: summary({ signingPaused: true }) },
  calm: { ...base, summary: calm, here: whoIsHere(0), pinned: [] },
  moneyUpdating: { ...base, summary: summary(), money: money.updating },
  moneyFailed: { ...base, summary: summary(), money: money.failed },
} satisfies Record<string, CoachHomeFixture>
