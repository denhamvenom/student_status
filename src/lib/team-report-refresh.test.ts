import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAsOfClock, rowsToRestore } from './team-report-refresh'

describe('team report as-of clock', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] }))
  afterEach(() => vi.useRealTimers())

  it('keeps the same time for ten minutes, then changes exactly once per refresh', () => {
    const clock = createAsOfClock()
    const seen: number[] = [clock.get()]
    clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(10 * 60 * 1000)
    expect(seen).toHaveLength(1)
    clock.refresh()
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBe(seen[0] + 10 * 60 * 1000)
  })
})

describe('rowsToRestore', () => {
  it.each([
    ['more to load, 25 wanted, 10 loaded', 25, 10, 'CanLoadMore', 10],
    ['last partial step', 25, 20, 'CanLoadMore', 5],
    ['already back', 25, 25, 'CanLoadMore', 0],
    ['still loading', 25, 10, 'LoadingMore', 0],
    ['first page still loading', 25, 0, 'LoadingFirstPage', 0],
    ['list ended early', 25, 12, 'Exhausted', 0],
    ['nothing to restore', 0, 10, 'CanLoadMore', 0],
  ])('%s', (_, wanted, loaded, status, expected) => {
    expect(rowsToRestore(wanted as number, loaded as number, status as string)).toBe(expected)
  })
})
