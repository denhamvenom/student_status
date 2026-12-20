import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { describe, expect, it } from 'vitest'
import type { Id } from '../../../../convex/_generated/dataModel'
import { useEventCounts } from './OpenSpotsViews'

// A client whose queries never load: enough for useQueries to subscribe.
const watch = { onUpdate: () => () => {}, localQueryResult: () => undefined, journal: () => undefined }
const client = { watchQuery: () => watch } as unknown as ConvexReactClient

const ids = (count: number) => Array.from({ length: count }, (_, index) => `event${index}` as Id<'events'>)

/**
 * The Events list hands the counts a new id array on every render (rows.filter().map()), then re-renders whenever a query
 * answers or the clock ticks. This probe does the same: a fresh copy of the ids, re-rendered a few times.
 */
function Probe({ count }: { count: number }) {
  const [renders, setRenders] = useState(0)
  if (renders < 3) setRenders(renders + 1)
  const counts = useEventCounts([...ids(count)])
  return createElement('output', null, counts.size)
}

describe('Events list volunteer counts (regression: Coach Events showed "This page could not load")', () => {
  it.each([
    ['no events', 0],
    ['one request', 3],
    ['two requests of at most 100 events', 150],
  ])('%s: re-renders without looping', (_, count) => {
    const html = renderToString(createElement(ConvexProvider, { client }, createElement(Probe, { count })))
    expect(html).toBe('<output>0</output>')
  })
})
