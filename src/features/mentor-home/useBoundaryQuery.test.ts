import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../../convex/_generated/api'
import { useBoundaryQuery } from './useBoundaryQuery'

// Mentor Home and Who's here hand useQueries an argument object built from the boundary time. It must be the same object across
// renders (a new object each render loops until React throws; see src/lib/useServerBoundary.test.ts) and the same question for
// every Mentor screen mounted in the same minute, so they share one subscription.
const homeQuery = api.mentorHome.mentorHome
const hereQuery = api.mentorClockedIn.mySubteamClockedIn

describe('useBoundaryQuery', () => {
  const seen: { path: string; args: string }[] = []
  const watch = { onUpdate: () => () => {}, localQueryResult: () => undefined, journal: () => undefined }
  const client = { watchQuery: (query: FunctionReference<'query'>, args: unknown) => { seen.push({ path: getFunctionName(query), args: JSON.stringify(args) }); return watch } } as unknown as ConvexReactClient

  function Probe({ home }: { home: boolean }) {
    const [renders, setRenders] = useState(0)
    if (renders < 3) setRenders(renders + 1)
    const { data } = useBoundaryQuery(home ? homeQuery : hereQuery)
    return createElement('output', null, data === undefined ? 'loading' : 'loaded')
  }

  it('re-renders without new arguments, a loop or a seconds-precise time, and two screens ask the same question', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-11-10T18:00:37Z'))
    try {
      const html = renderToString(createElement(ConvexProvider, { client }, createElement(Probe, { home: true }), createElement(Probe, { home: true }), createElement(Probe, { home: false })))
      expect(html).toBe('<output>loading</output><output>loading</output><output>loading</output>')
      const asOfs = seen.map(call => (JSON.parse(call.args) as { asOf: number }).asOf)
      expect(new Set(asOfs)).toEqual(new Set([Date.parse('2026-11-10T18:00:00Z')]))
      expect(new Set(seen.map(call => `${call.path}${call.args}`)).size).toBe(2)
    } finally { vi.useRealTimers() }
  })
})
