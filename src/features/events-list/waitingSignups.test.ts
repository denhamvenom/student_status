import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { describe, expect, it } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { useWaitingSignups, waitingByEvent, waitingLine } from './waitingSignups'

// A client that counts every query it is asked to watch and never answers: enough for useQueries to subscribe.
const watched: string[] = []
const watch = { onUpdate: () => () => {}, localQueryResult: () => undefined, journal: () => undefined }
const client = { watchQuery: (_query: unknown, args: { eventIds: string[] }) => { watched.push(args.eventIds.join(',')); return watch } } as unknown as ConvexReactClient

const ids = (count: number) => Array.from({ length: count }, (_, index) => `event${index}` as Id<'events'>)

/** The Events list hands over a new id array on every render and re-renders whenever a query answers. Do the same. */
function Probe({ count }: { count: number }) {
  const [renders, setRenders] = useState(0)
  if (renders < 3) setRenders(renders + 1)
  return createElement('output', null, useWaitingSignups([...ids(count)]).size)
}
const render = (count: number) => renderToString(createElement(ConvexProvider, { client }, createElement(Probe, { count })))

describe('Events list waiting counts (one request per 100 events, not one per card)', () => {
  it.each([
    ['no events', 0, 0],
    ['one request', 3, 1],
    ['two requests for 150 events', 150, 2],
    ['two requests for 200 events, not 200', 200, 2],
  ])('%s: re-renders without looping', (_, count, requests) => {
    watched.length = 0
    expect(render(count)).toBe('<output>0</output>')
    // Every render re-asks nothing new: the distinct requests are the chunks, however many times the list re-rendered.
    expect(new Set(watched).size).toBe(requests)
  })

  it.each([
    ['nobody waiting', undefined, null],
    ['three waiting', { count: 3, more: false }, '3 waiting'],
    ['over the cap', { count: 100, more: true }, '100+ waiting'],
  ])('%s', (_, row, text) => {
    expect(waitingLine(row && { eventId: 'e' as Id<'events'>, ...row })).toBe(text)
  })

  it('a failed or loading request adds nothing', () => {
    const row = { eventId: 'a' as Id<'events'>, count: 1, more: false }
    expect([...waitingByEvent([[row], new Error('x'), undefined]).keys()]).toEqual(['a'])
  })
})
