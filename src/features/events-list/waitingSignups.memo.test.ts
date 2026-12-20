import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'

// Capture what the hook hands to useQueries: a new object each render would make it re-subscribe until React gives up.
const seen: unknown[] = []
vi.mock('convex/react', () => ({ useQueries: (queries: unknown) => { seen.push(queries); return {} } }))

const { useWaitingSignups } = await import('./waitingSignups')

const ids = (count: number) => Array.from({ length: count }, (_, index) => `event${index}` as Id<'events'>)

function Probe({ count }: { count: number }) {
  const [renders, setRenders] = useState(0)
  if (renders < 3) setRenders(renders + 1)
  useWaitingSignups([...ids(count)]) // a fresh array every render, like the Events list
  return createElement('output')
}

describe('useWaitingSignups hands useQueries a stable argument', () => {
  it('same ids: the same object on every re-render; other ids: a new one', () => {
    seen.length = 0
    renderToString(createElement(Probe, { count: 150 }))
    expect(seen.length).toBeGreaterThanOrEqual(3)
    expect(new Set(seen).size).toBe(1)
    const first = seen[0]
    seen.length = 0
    renderToString(createElement(Probe, { count: 3 }))
    expect(new Set(seen).size).toBe(1)
    expect(seen[0]).not.toBe(first)
  })
})
