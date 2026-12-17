import { describe, expect, it } from 'vitest'
import { zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import { chunkEventIds, countsByEvent, eventCountLine, markedSlotId, mergeCounts, OPEN_SPOT_WINDOWS, openSpotFilled, openSpotOwner, openSpotPath, openSpotsSummary, openSpotWhen, paramForWindow, showHomeCard, windowFromParam } from './openSpots'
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
    ['a Volunteer list goes to its page with the spot named', spot(), '/volunteer-lists/job-1?spot=slot-1'],
    ['an event job goes to its event, Volunteers section open', spot({ jobKind: 'eventJob', eventId: 'event-9' as unknown as OpenSpot['eventId'], eventName: 'Kickoff' }), '/events/event-9#event-volunteers'],
    ['an event job without an event falls back to its list page', spot({ jobKind: 'eventJob', eventId: null }), '/volunteer-lists/job-1?spot=slot-1'],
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
    ['nothing open', { spotCount: 0 }, false],
    ['one spot open', { spotCount: 1 }, true],
    ['many open', { spotCount: 12 }, true],
  ])('shows when %s: %s', (_name, summary, shown) => expect(showHomeCard(summary)).toBe(shown))

  it.each([[1, '1 volunteer spot open in the next 2 weeks'], [2, '2 volunteer spots open in the next 2 weeks'], [14, '14 volunteer spots open in the next 2 weeks']])('%i reads %s', (count, text) => {
    expect(volunteerStaffCopy.homeCard.text(count)).toBe(text)
  })
})

it('counts the rows of Open spots, not the open places: one row with 2 places open says 1', () => {
  // The server sends { openCount: 2, spotCount: 1 } for one "0 of 2 filled" spot; the card reads spotCount.
  const summary = { openCount: 2, spotCount: 1 }
  expect(showHomeCard(summary)).toBe(true)
  expect(volunteerStaffCopy.homeCard.text(summary.spotCount)).toBe('1 volunteer spot open in the next 2 weeks')
})

describe('the summary line under the filter', () => {
  const rows = (count: number, more = false) => ({ spots: Array.from({ length: count }, () => ({})), more })
  it.each([
    ['Next 2 weeks, several', rows(3), 'twoWeeks', '3 open spots in the next 2 weeks'],
    ['Next 2 weeks, one', rows(1), 'twoWeeks', '1 open spot in the next 2 weeks'],
    ['All upcoming, several', rows(10), 'upcoming', '10 open spots coming up'],
    ['All upcoming, one', rows(1), 'upcoming', '1 open spot coming up'],
    ['more than shown, Next 2 weeks', rows(100, true), 'twoWeeks', 'More than 100 open spots in the next 2 weeks'],
    ['more than shown, All upcoming', rows(100, true), 'upcoming', 'More than 100 open spots coming up'],
    ['nothing open (the empty state speaks)', rows(0), 'twoWeeks', null],
    ['still loading', undefined, 'twoWeeks', null],
  ] as const)('%s', (_name, result, window, expected) => expect(openSpotsSummary(result, window)).toBe(expected))
})

describe('the filter in the address', () => {
  it.each([
    ['nothing', null, 'twoWeeks'],
    ['show=all', 'all', 'upcoming'],
    ['something else', 'everything', 'twoWeeks'],
    ['empty', '', 'twoWeeks'],
    ['capitals are not "all"', 'ALL', 'twoWeeks'],
  ])('%s reads %s', (_name, value, expected) => expect(windowFromParam(value)).toBe(expected))
  it('writes nothing for the default and "all" for All upcoming, and reads back what it wrote', () => {
    expect(paramForWindow('twoWeeks')).toBeNull()
    expect(paramForWindow('upcoming')).toBe('all')
    for (const window of ['twoWeeks', 'upcoming'] as const) expect(windowFromParam(paramForWindow(window))).toBe(window)
  })
})

describe('the spot to mark on a list page', () => {
  const ids = ['slot-a', 'slot-b']
  it.each([
    ['one of the list\'s spots', 'slot-b', 'slot-b'],
    ['a spot that is not in this list (removed, or another list)', 'slot-z', null],
    ['no parameter', null, null],
    ['an empty parameter', '', null],
  ])('%s', (_name, param, expected) => expect(markedSlotId(param, ids)).toBe(expected))
})

describe('asking for event counts in chunks of 100', () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `event-${index}`)
  it.each([
    [0, []], [1, [1]], [100, [100]], [101, [100, 1]], [230, [100, 100, 30]],
  ])('%i events make requests of %j', (count, sizes) => expect(chunkEventIds(ids(count)).map(chunk => chunk.length)).toEqual(sizes))
  it('keeps the order and asks for each event once', () => {
    expect(chunkEventIds(['a', 'b', 'a', 'c'], 2)).toEqual([['a', 'b'], ['c']])
  })
  it('puts every request together, and a request that is loading or failed adds nothing', () => {
    const one = { eventId: 'event-1', filled: 1, capacity: 4 }, two = { eventId: 'event-150', filled: 0, capacity: 2 }
    expect(mergeCounts([[one], undefined, new Error('boom'), [two]] as never)).toEqual([one, two])
    expect(eventCountLine(countsByEvent(mergeCounts([[one], [two]] as never)), 'event-150')).toBe('Volunteers 0 of 2')
  })
})
