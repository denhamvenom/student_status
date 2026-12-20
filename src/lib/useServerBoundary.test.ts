import { createElement, useMemo, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, useQueries, type ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { BOUNDARY_FALLBACK_MS, boundaryDeadline, useBoundaryAt, watchBoundary } from './useServerBoundary'

const MINUTE = 60_000

describe('boundaryDeadline', () => {
  it.each([
    ['uses the time the server gave', 1_000, 5_000, 5_000],
    ['ignores a time from an older answer (not after `at`)', 1_000, 1_000, 1_000 + BOUNDARY_FALLBACK_MS],
    ['ignores a time before `at`', 9_000, 5_000, 9_000 + BOUNDARY_FALLBACK_MS],
    ['falls back when the server gave none', 1_000, undefined, 1_000 + BOUNDARY_FALLBACK_MS],
  ])('%s', (_, at, changeAt, expected) => expect(boundaryDeadline(at, changeAt)).toBe(expected))
})

describe('watchBoundary', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-11-07T14:00:00Z')) })
  afterEach(() => vi.useRealTimers())

  it('makes no change for 30 idle minutes, then exactly one when the boundary passes', () => {
    const deadline = Date.now() + 2 * 60 * MINUTE
    const onPassed = vi.fn()
    watchBoundary(deadline, onPassed)
    vi.advanceTimersByTime(30 * MINUTE)
    expect(onPassed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(89 * MINUTE)
    expect(onPassed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(MINUTE)
    expect(onPassed).toHaveBeenCalledTimes(1)
    expect(onPassed).toHaveBeenCalledWith(deadline)
    vi.advanceTimersByTime(60 * MINUTE)
    expect(onPassed).toHaveBeenCalledTimes(1)
  })

  it('does nothing after it is stopped', () => {
    const onPassed = vi.fn()
    const stop = watchBoundary(Date.now() + MINUTE, onPassed)
    stop()
    vi.advanceTimersByTime(10 * MINUTE)
    expect(onPassed).not.toHaveBeenCalled()
  })

  it('waits out a boundary longer than one timer can', () => {
    const deadline = Date.now() + 30 * 24 * 60 * MINUTE
    const onPassed = vi.fn()
    watchBoundary(deadline, onPassed)
    vi.advanceTimersByTime(29 * 24 * 60 * MINUTE)
    expect(onPassed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(24 * 60 * MINUTE)
    expect(onPassed).toHaveBeenCalledTimes(1)
  })
})

// Parent Home hands useQueries an argument object built from the boundary time. It must stay the same object across renders
// (a new object each render loops until React throws; see src/features/volunteer/staff/eventCounts.test.ts).
describe('query arguments built from the boundary time', () => {
  const studentId = 'student1' as Id<'students'>
  const seen: string[] = []
  const watch = { onUpdate: () => () => {}, localQueryResult: () => undefined, journal: () => undefined }
  const client = { watchQuery: (_query: unknown, args: unknown) => { seen.push(JSON.stringify(args)); return watch } } as unknown as ConvexReactClient

  function Probe() {
    const [renders, setRenders] = useState(0)
    if (renders < 3) setRenders(renders + 1)
    const [boundaryAt] = useBoundaryAt()
    const queries = useMemo(() => ({ summary: { query: api.studentHome.parentSummary, args: { studentId, asOfDay: '2026-11-07', asOf: boundaryAt } } }), [boundaryAt])
    return createElement('output', null, Object.keys(useQueries(queries)).length)
  }

  it('re-renders without new arguments or a loop', () => {
    vi.useFakeTimers()
    try {
      const html = renderToString(createElement(ConvexProvider, { client }, createElement(Probe)))
      expect(html).toBe('<output>1</output>')
      expect(new Set(seen).size).toBe(1)
    } finally { vi.useRealTimers() }
  })
})
