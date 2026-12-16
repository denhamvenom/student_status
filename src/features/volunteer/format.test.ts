import { describe, expect, it } from 'vitest'
import { zonedWallTimeToUtc } from '../../../shared/chicago-time'
import { formatCancelBy, formatCounts, formatSlotLabel, formatTimeRange } from './format'

const at = (date: string, time: string) => zonedWallTimeToUtc(date, time)

describe('formatSlotLabel', () => {
  it.each([
    ['a week', { kind: 'week', startsAt: at('2027-01-12', '00:00'), endsAt: at('2027-01-19', '00:00'), allDay: true }, 'Week of Tue, Jan 12'],
    ['a week that starts on a Monday', { kind: 'week', startsAt: at('2027-01-11', '00:00'), endsAt: at('2027-01-18', '00:00'), allDay: true }, 'Week of Mon, Jan 11'],
    ['a week across the spring DST change', { kind: 'week', startsAt: at('2027-03-08', '00:00'), endsAt: at('2027-03-15', '00:00'), allDay: true }, 'Week of Mon, Mar 8'],
    ['an all-day chosen day', { kind: 'day', startsAt: at('2027-01-13', '00:00'), endsAt: at('2027-01-14', '00:00'), allDay: true }, 'Wed, Jan 13'],
    ['a chosen day with a time window in one half of the day', { kind: 'day', startsAt: at('2027-01-13', '16:00'), endsAt: at('2027-01-13', '18:00'), allDay: false }, 'Wed, Jan 13 · 4:00 to 6:00 PM'],
    ['a time window across noon', { kind: 'time', startsAt: at('2027-01-13', '10:00'), endsAt: at('2027-01-13', '14:00'), allDay: false }, 'Wed, Jan 13 · 10:00 AM to 2:00 PM'],
    ['half-hour times', { kind: 'time', startsAt: at('2027-07-13', '17:30'), endsAt: at('2027-07-13', '19:15'), allDay: false }, 'Tue, Jul 13 · 5:30 to 7:15 PM'],
    ['an event that runs past midnight', { kind: 'event', startsAt: at('2027-01-15', '16:00'), endsAt: at('2027-01-17', '12:00'), allDay: false }, 'Fri, Jan 15 · 4:00 PM to Sun, Jan 17 · 12:00 PM'],
    ['an event ending exactly at midnight stays on its own day', { kind: 'event', startsAt: at('2027-01-15', '18:00'), endsAt: at('2027-01-16', '00:00'), allDay: false }, 'Fri, Jan 15 · 6:00 PM to 12:00 AM'],
  ] as const)('%s', (_name, slot, expected) => expect(formatSlotLabel(slot)).toBe(expected))

  it('reads the Chicago day, not the viewer\'s, for a slot late on a Chicago evening', () => {
    // 11 PM Chicago is already the next day in UTC.
    expect(formatSlotLabel({ kind: 'day', startsAt: at('2027-01-13', '23:00'), endsAt: at('2027-01-13', '23:30'), allDay: false })).toBe('Wed, Jan 13 · 11:00 to 11:30 PM')
  })
})

describe('formatTimeRange', () => {
  it.each([
    [at('2027-01-13', '08:00'), at('2027-01-13', '11:00'), '8:00 to 11:00 AM'],
    [at('2027-01-13', '11:00'), at('2027-01-13', '13:00'), '11:00 AM to 1:00 PM'],
  ])('%#', (from, to, expected) => expect(formatTimeRange(from, to)).toBe(expected))
})

describe('formatCounts', () => {
  it.each([
    [{ filled: 0, capacity: 2 }, '0 of 2 filled'],
    [{ filled: 1, capacity: 2 }, '1 of 2 filled'],
    [{ filled: 2, capacity: 2 }, 'Full'],
    [{ filled: 3, capacity: 2 }, 'Full'],
    [{ filled: 0, capacity: 1 }, '0 of 1 filled'],
  ])('%j reads %s', (counts, expected) => expect(formatCounts(counts)).toBe(expected))
})

describe('formatCancelBy', () => {
  it('names the day and time in Chicago', () => expect(formatCancelBy(at('2027-01-10', '16:00'))).toBe('Sun, Jan 10 at 4:00 PM'))
})
