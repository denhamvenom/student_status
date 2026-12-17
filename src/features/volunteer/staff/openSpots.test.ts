import { describe, expect, it } from 'vitest'
import { zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import { countsByEvent, eventCountLine, OPEN_SPOT_WINDOWS, openSpotFilled, openSpotOwner, openSpotPath, openSpotWhen, showHomeCard } from './openSpots'
import { volunteerStaffCopy } from './copy'
import type { EventCount, OpenSpot } from './types'

const at = (date: string, time: string) => zonedWallTimeToUtc(date, time)
const spot = (change: Partial<OpenSpot> = {}): OpenSpot => ({
  slotId: 'slot-1' as OpenSpot['slotId'], jobId: 'job-1' as OpenSpot['jobId'], jobKind: 'list', jobTitle: 'Snacks and drinks', place: null, eventId: null, eventName: null,
  slotKind: 'week', startsAt: at('2027-01-11', '00:00'), endsAt: at('2027-01-18', '00:00'), allDay: true, filled: 1, capacity: 2, ...change,
})

describe('the filter', () => {
  it('has two choices, Next 2 weeks first (the default) and All upcoming', () => {
    expect(OPEN_SPOT_WINDOWS).toEqual([{ value: 'twoWeeks', label: 'Next 2 weeks' }, { value: 'upcoming', label: 'All upcoming' }])
  })
})

describe('openSpotPath', () => {
  it.each([
    ['a Volunteer list goes to its page', spot(), '/volunteer-lists/job-1'],
    ['an event job goes to its event', spot({ jobKind: 'eventJob', eventId: 'event-9' as unknown as OpenSpot['eventId'], eventName: 'Kickoff' }), '/events/event-9'],
    ['an event job without an event falls back to its list page', spot({ jobKind: 'eventJob', eventId: null }), '/volunteer-lists/job-1'],
  ])('%s', (_name, input, expected) => expect(openSpotPath(input)).toBe(expected))
})

describe('openSpotWhen', () => {
  it.each([
    ['a week', spot(), 'Week of Mon, Jan 11'],
    ['a chosen day with a time window', spot({ slotKind: 'day', startsAt: at('2027-01-13', '16:00'), endsAt: at('2027-01-13', '18:00'), allDay: false }), 'Wed, Jan 13 · 4:00 to 6:00 PM'],
    ['an all-day chosen day', spot({ slotKind: 'day', startsAt: at('2027-01-13', '00:00'), endsAt: at('2027-01-14', '00:00') }), 'Wed, Jan 13'],
    ['a spot that follows an event across days', spot({ slotKind: 'event', startsAt: at('2027-03-04', '07:30'), endsAt: at('2027-03-06', '17:00'), allDay: false }), 'Thu, Mar 4 · 7:30 AM to Sat, Mar 6 · 5:00 PM'],
    ['no time at all', spot({ startsAt: null, endsAt: null }), ''],
    ['a start with no end', spot({ slotKind: 'time', startsAt: at('2027-01-13', '16:00'), endsAt: null, allDay: false }), 'Wed, Jan 13 · 4:00 PM'],
  ])('%s', (_name, input, expected) => expect(openSpotWhen(input)).toBe(expected))
})

describe('openSpotOwner', () => {
  it.each([
    ['an event job names its event', spot({ jobKind: 'eventJob', eventName: 'Regional Qualifier', place: 'Convention Center' }), 'Regional Qualifier'],
    ['a list says what it is and where', spot({ place: 'The build site' }), 'Volunteer list · At The build site'],
    ['a list without a place', spot(), 'Volunteer list'],
  ])('%s', (_name, input, expected) => expect(openSpotOwner(input)).toBe(expected))
})

it('says how full a spot is', () => expect(openSpotFilled(spot({ filled: 0, capacity: 3 }))).toBe('0 of 3 filled'))

describe('event counts', () => {
  const rows = [{ eventId: 'event-1', filled: 1, capacity: 4 }, { eventId: 'event-2', filled: 0, capacity: 0 }] as EventCount[]
  const counts = countsByEvent(rows)
  it.each([
    ['an event with jobs', 'event-1', 'Volunteers 1 of 4'],
    ['an event with no jobs (the server leaves it out)', 'event-3', null],
    ['an event whose jobs have no places', 'event-2', null],
  ])('%s', (_name, id, expected) => expect(eventCountLine(counts, id)).toBe(expected))
  it('is empty while loading or for someone who is not staff', () => {
    expect(eventCountLine(countsByEvent(undefined), 'event-1')).toBeNull()
    expect(eventCountLine(countsByEvent([]), 'event-1')).toBeNull()
  })
})

describe('the Home card', () => {
  it.each([
    ['still loading', undefined, false],
    ['not staff', null, false],
    ['nothing open', { openCount: 0 }, false],
    ['one place open', { openCount: 1 }, true],
    ['many open', { openCount: 12 }, true],
  ])('shows when %s: %s', (_name, summary, shown) => expect(showHomeCard(summary)).toBe(shown))

  it.each([[1, '1 volunteer spot open in the next 2 weeks'], [2, '2 volunteer spots open in the next 2 weeks'], [14, '14 volunteer spots open in the next 2 weeks']])('%i reads %s', (count, text) => {
    expect(volunteerStaffCopy.homeCard.text(count)).toBe(text)
  })
})
