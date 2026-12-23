import { describe, expect, it } from 'vitest'
import { cardsBoundary, mineBoundary, nextChicagoMidnight } from './boundary'
import type { MySignup, OpenJobs } from './types'

const MIN = 60_000
const HOUR = 60 * MIN
// 2027-01-15 12:00 in Chicago (18:00 UTC), a plain winter day.
const AT = Date.parse('2027-01-15T18:00:00Z')
const MIDNIGHT = Date.parse('2027-01-16T06:00:00Z')
const row = (endsAt: number, cancelBy: number) => ({ endsAt, cancelBy })
const open = (nextChangeAt: number | undefined) => ({ lists: [], events: [], nextChangeAt }) as OpenJobs

describe('nextChicagoMidnight', () => {
  it('is the start of the next Chicago day', () => expect(nextChicagoMidnight(AT)).toBe(MIDNIGHT))
  it('moves on at midnight itself', () => expect(nextChicagoMidnight(MIDNIGHT)).toBe(MIDNIGHT + 24 * HOUR))
})

describe('mineBoundary (when Your volunteer spots changes by itself)', () => {
  it.each([
    ['no spots: the next Chicago day', [], MIDNIGHT],
    ['a spot ending soon', [row(AT + 90 * MIN, AT - HOUR)], AT + 90 * MIN],
    ['a cancel cutoff that passes first (the spot can be canceled until it, so the change is one millisecond later, rounded up)', [row(AT + 5 * HOUR, AT + 30 * MIN - 1)], AT + 30 * MIN],
    ['the soonest of several', [row(AT + 5 * HOUR, AT + 4 * HOUR), row(AT + 2 * HOUR, AT + HOUR), row(AT + 9 * HOUR, AT + 8 * HOUR)], AT + HOUR + MIN],
    ['moments already behind it are ignored', [row(AT - MIN, AT - 3 * HOUR)], MIDNIGHT],
    ['nothing later than the next Chicago day', [row(AT + 40 * HOUR, AT + 30 * HOUR)], MIDNIGHT],
    ['an end that is not on a minute is rounded up to the next one', [row(AT + 90 * MIN + 1, AT - HOUR)], AT + 91 * MIN],
  ])('%s', (_name, rows, expected) => expect(mineBoundary(AT, rows)).toBe(expected))
})

describe('cardsBoundary (the one time both cards wait for)', () => {
  const rows = [row(AT + 2 * HOUR, AT - HOUR)] as unknown as MySignup[]
  it.each([
    ['the earlier of the server time and the spots', open(AT + HOUR), rows, AT + HOUR],
    ['the spots, when they come first', open(AT + 5 * HOUR), rows, AT + 2 * HOUR],
    ['only the server time while the spots have not loaded', open(AT + HOUR), undefined, AT + HOUR],
    ['only the server time when Your volunteer spots failed', open(AT + HOUR), new Error('failed'), AT + HOUR],
    ['unknown while Help needed has not loaded', undefined, rows, undefined],
    ['unknown when Help needed failed', new Error('failed'), rows, undefined],
    ['unknown for a backend that sends no time (the screen then re-checks slowly)', open(undefined), rows, undefined],
  ])('%s', (_name, openJobs, mine, expected) => expect(cardsBoundary(AT, openJobs, mine)).toBe(expected))
})
