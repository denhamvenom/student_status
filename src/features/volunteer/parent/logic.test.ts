import { describe, expect, it } from 'vitest'
import { MAX_SLOTS_PER_SIGNUP } from '../../../../convex/lib/volunteerSlots'
import { droppedPicks, failureReturnsToPicking, findJob, helpRows, isSelectable, noteNeedsFold, openLabel, shouldScrollToVolunteer, stillSelectable, toggleSlot } from './logic'
import type { JobId, OpenJobs, SlotId, VolunteerJob, VolunteerSlot } from './types'

const DAY = 86_400_000
const base = Date.UTC(2027, 0, 11)
const id = <T extends string>(name: string) => name as unknown as T
const slot = (name: string, dayOffset: number, filled: number, capacity = 2, mine = false): VolunteerSlot => ({
  slotId: id<SlotId>(name), kind: 'week', startsAt: base + dayOffset * DAY, endsAt: base + (dayOffset + 7) * DAY, allDay: true,
  filled, capacity, spotsLeft: capacity - filled, full: filled >= capacity, mine, canCancel: true, cancelBy: base + dayOffset * DAY - 2 * DAY,
})
const job = (name: string, slots: VolunteerSlot[], place: string | null = null): VolunteerJob => ({ jobId: id<JobId>(name), title: name, note: null, place, slots })
const open = (lists: VolunteerJob[], events: { name: string; place: string; jobs: VolunteerJob[] }[] = []): OpenJobs => ({
  lists,
  events: events.map((group, index) => ({ event: { eventId: id(`event-${index}`), name: group.name, startsAt: base, endsAt: base + DAY, place: group.place }, jobs: group.jobs })),
})

describe('isSelectable', () => {
  it.each([
    ['open', { full: false, mine: false }, true],
    ['full', { full: true, mine: false }, false],
    ['already mine', { full: false, mine: true }, false],
    ['full and mine', { full: true, mine: true }, false],
  ])('%s', (_name, flags, expected) => expect(isSelectable(flags)).toBe(expected))
})

describe('helpRows', () => {
  it('lists jobs soonest first by their next open spot, from lists and events alike', () => {
    const rows = helpRows(open(
      [job('Snacks', [slot('s1', 21, 0), slot('s2', 28, 0)], 'Build site'), job('Drinks', [slot('d1', 7, 1)])],
      [{ name: 'Field Build Day', place: 'Gym', jobs: [job('Lunch', [slot('l1', 14, 0)])] }],
    ))
    expect(rows.map(row => row.title)).toEqual(['Drinks', 'Lunch', 'Snacks'])
    expect(rows.map(row => row.eventName)).toEqual([null, 'Field Build Day', null])
    expect(rows.find(row => row.title === 'Lunch')?.place).toBe('Gym')
    expect(rows.find(row => row.title === 'Snacks')?.place).toBe('Build site')
  })

  it('skips full and already-held spots when choosing the next one and counting what is open', () => {
    const [row] = helpRows(open([job('Snacks', [slot('a', 0, 2), slot('b', 7, 1, 2, true), slot('c', 14, 0), slot('d', 21, 1)])]))
    expect(row.next.slotId).toBe('c')
    expect(row.openCount).toBe(2)
  })

  it('leaves out a job with nothing to take, so the card never offers what a Parent cannot do', () => {
    expect(helpRows(open([job('All full', [slot('a', 0, 2)]), job('All mine', [slot('b', 0, 1, 2, true)]), job('No spots', [])]))).toEqual([])
  })

  it('keeps the server order for jobs that start together', () => {
    const rows = helpRows(open([job('First', [slot('a', 7, 0)]), job('Second', [slot('b', 7, 0)])]))
    expect(rows.map(row => row.title)).toEqual(['First', 'Second'])
  })

  it('shows an event job at the place of the event unless the job has its own place', () => {
    const rows = helpRows(open([], [{ name: 'Field Build Day', place: 'Gym', jobs: [job('Own place', [slot('a', 0, 0)], 'Parking lot'), job('Event place', [slot('b', 0, 0)])] }]))
    expect(rows.map(row => row.place)).toEqual(['Parking lot', 'Gym'])
  })
})

describe('toggleSlot', () => {
  const picked = [id<SlotId>('a')]
  it.each([
    ['picks an open spot', [], slot('a', 0, 0), ['a']],
    ['keeps the order picked', picked, slot('b', 7, 1), ['a', 'b']],
    ['removes a picked spot', picked, slot('a', 0, 0), []],
    ['ignores a full spot', picked, slot('b', 7, 2), ['a']],
    ['ignores a spot the Parent already holds', picked, slot('b', 7, 1, 2, true), ['a']],
  ])('%s', (_name, selected, tapped, expected) => expect(toggleSlot(selected, tapped)).toEqual(expected))

  it('stops at the most one request can take, but still lets a picked spot be removed', () => {
    const many = Array.from({ length: MAX_SLOTS_PER_SIGNUP }, (_, index) => id<SlotId>(`s${index}`))
    expect(toggleSlot(many, slot('extra', 99, 0))).toEqual(many)
    expect(toggleSlot(many, slot('s0', 0, 0))).toHaveLength(MAX_SLOTS_PER_SIGNUP - 1)
  })
})

describe('stillSelectable', () => {
  it('drops picks that filled, were taken by this Parent, or were removed while choosing', () => {
    const live = job('Snacks', [slot('a', 0, 0), slot('b', 7, 2), slot('c', 14, 1, 2, true)])
    expect(stillSelectable(['a', 'b', 'c', 'gone'].map(name => id<SlotId>(name)), live)).toEqual(['a'])
  })
})

describe('findJob', () => {
  it('finds a list job or an event job, with the event name and place for the latter', () => {
    const data = open([job('Snacks', [slot('a', 0, 0)], 'Build site')], [{ name: 'Field Build Day', place: 'Gym', jobs: [job('Lunch', [slot('b', 0, 0)])] }])
    expect(findJob(data, id<JobId>('Snacks'))).toMatchObject({ eventName: null, place: 'Build site' })
    expect(findJob(data, id<JobId>('Lunch'))).toMatchObject({ eventName: 'Field Build Day', place: 'Gym' })
    expect(findJob(data, id<JobId>('missing'))).toBeNull()
  })
})

describe('shouldScrollToVolunteer', () => {
  const visit = { hash: '#volunteer', key: 'k1', handledKey: null, ready: true }
  it.each([
    ['arriving at /#volunteer once the data has loaded', visit, true],
    ['the data has not loaded yet', { ...visit, ready: false }, false],
    ['this visit was already scrolled', { ...visit, handledKey: 'k1' }, false],
    ['a notice tapped again on Home (same hash, new visit)', { ...visit, handledKey: 'k0' }, true],
    ['no hash', { ...visit, hash: '' }, false],
    ['another hash', { ...visit, hash: '#money' }, false],
  ])('%s', (_name, input, expected) => expect(shouldScrollToVolunteer(input)).toBe(expected))
})

describe('openLabel', () => {
  const kinds = (kind: VolunteerSlot['kind'], ...flags: { filled: number; mine?: boolean }[]) => flags.map((flag, index) => ({ ...slot(`${kind}${index}`, index * 7, flag.filled, 2, flag.mine), kind }))
  const label = (slots: VolunteerSlot[]) => { const [row] = helpRows(open([job('Job', slots)])); return openLabel(row) }
  it.each([
    ['weeks', kinds('week', { filled: 0 }, { filled: 1 }, { filled: 2 }), '2 weeks open'],
    ['days', kinds('day', { filled: 0 }, { filled: 0 }, { filled: 0 }), '3 days open'],
    ['times', kinds('time', { filled: 0 }, { filled: 2 }), '1 time open'],
    ['one open week of several', kinds('week', { filled: 2 }, { filled: 0 }, { filled: 1, mine: true }), '1 week open'],
    ['a job with one spot says nothing: its counts say it all', kinds('week', { filled: 1 }), null],
    ['spots of different kinds are just spots', [...kinds('week', { filled: 0 }), ...kinds('time', { filled: 0 })].map((s, index) => ({ ...s, slotId: id<SlotId>(`mix${index}`) })), '2 spots open'],
  ])('%s', (_name, slots, expected) => expect(label(slots)).toBe(expected))
})

describe('noteNeedsFold', () => {
  it.each([
    ['a short note', 'Bring drinks.', false],
    ['three short lines', 'One\nTwo\nThree', false],
    ['four lines', 'One\nTwo\nThree\nFour', true],
    ['one long paragraph', 'x'.repeat(141), true],
  ])('%s', (_name, note, expected) => expect(noteNeedsFold(note)).toBe(expected))
})

describe('droppedPicks', () => {
  it('names the picks that filled and counts the ones gone from the job', () => {
    const live = job('Snacks', [slot('a', 0, 0), slot('b', 7, 2)])
    const gone = droppedPicks(['a', 'b', 'removed'].map(name => id<SlotId>(name)), live)
    expect(gone.labels).toHaveLength(1)
    expect(gone.unknown).toBe(1)
  })
})

describe('failureReturnsToPicking', () => {
  it.each([
    ['a dropped connection', 'Could not reach Venom Status. Check your connection and try again.', 0, false],
    ['did not save', 'Your spots did not save. Try again. If it keeps happening, contact a Coach.', 0, false],
    ['a sign-in that expired', 'Your sign-in may have expired. Sign in again, then try again.', 0, false],
    ['the server says a spot is full', 'Snacks (Week of Mon, Nov 2) is full. Choose another, or ask a Coach or Travel Lead if you can still help.', 0, true],
    ['the server says a spot was removed', 'One of these spots was removed. Reload to see what is open now.', 0, true],
    ['the server says it already started', 'Lunch (Sat, Nov 7 · 12:00 to 2:00 PM) has already started. Choose a later one.', 0, true],
    ['the event was canceled', 'This event is canceled or over, so it no longer needs volunteers. Reload to see what is open now.', 0, true],
    ['already signed up', 'You are already signed up for Snacks (Week of Mon, Nov 2).', 0, true],
    ['an unrelated message while the live data shows a pick gone', 'Your spots did not save. Try again.', 1, true],
  ])('%s', (_name, message, dropped, expected) => expect(failureReturnsToPicking(message, dropped)).toBe(expected))
})
