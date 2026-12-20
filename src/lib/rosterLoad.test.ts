import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { describe, expect, it } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { chunkStudentIds, mergeRosterChunks, rosterRoundTrips, rosterRowsToShow, ROSTER_CHUNK_SIZE } from './rosterLoad'
import { useRosterRows } from './useRosterRows'

describe('Team roster loading', () => {
  it.each([
    ['no students', 0, 1],
    ['a small team', 12, 2],
    ['one full directory page', 100, 2],
    ['120 students: page 1; page 2 with the first 5 chunks; the last chunk', 120, 3],
    ['201 students, a third directory page', 201, 4],
  ])('%s: %i students need %i round trips in a row before the table works (directory path)', (_, students, trips) => {
    expect(rosterRoundTrips(students)).toBe(trips)
  })

  it.each([
    [0, []],
    [1, [1]],
    [20, [20]],
    [21, [20, 1]],
    [120, [20, 20, 20, 20, 20, 20]],
  ])('%i ids go out as requests of %j, in order and none above the server limit', (count, sizes) => {
    const ids = Array.from({ length: count }, (_, index) => `student${index}`)
    const chunks = chunkStudentIds(ids)
    expect(chunks.map(chunk => chunk.length)).toEqual(sizes)
    expect(chunks.flat()).toEqual(ids)
    expect(Math.max(0, ...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(ROSTER_CHUNK_SIZE)
  })

  it('holds the table back until every chunk has answered, and surfaces a failed chunk', () => {
    expect(mergeRosterChunks<string>([])).toEqual({ rows: [], ready: true, error: null })
    expect(mergeRosterChunks(['a', 'b'].map(row => [row]))).toEqual({ rows: ['a', 'b'], ready: true, error: null })
    expect(mergeRosterChunks([['a'], undefined])).toMatchObject({ rows: ['a'], ready: false, error: null })
    const failure = new Error('failed')
    expect(mergeRosterChunks([['a'], failure])).toEqual({ rows: [], ready: false, error: failure })
  })

  it.each([
    ['first load, chunks still loading: nothing is ready', { rows: ['a'], ready: false, error: null }, true, null, { rows: ['a'], ready: false, error: null }],
    ['complete: shows the new rows', { rows: ['a', 'b'], ready: true, error: null }, true, ['a'], { rows: ['a', 'b'], ready: true, error: null }],
    ['a chunk reloads after a change: keeps the last complete rows', { rows: ['a'], ready: false, error: null }, true, ['a', 'b'], { rows: ['a', 'b'], ready: true, error: null }],
    ['more directory pages load after a complete roster: keeps the last complete rows', { rows: ['a', 'b'], ready: true, error: null }, false, ['a'], { rows: ['a'], ready: true, error: null }],
    ['chunks answered but directory pages missing on first load: not settled, nothing kept', { rows: ['a'], ready: true, error: null }, false, null, { rows: ['a'], ready: true, error: null }],
  ])('%s', (_, merged, settled, lastComplete, expected) => {
    expect(rosterRowsToShow(merged, settled, lastComplete)).toEqual(expected)
  })

  it('shows a failed chunk even when an earlier complete set exists', () => {
    const failure = new Error('failed')
    expect(rosterRowsToShow({ rows: [], ready: false, error: failure }, true, ['a'])).toMatchObject({ error: failure })
  })
})

// A client whose queries never load: enough for useQueries to subscribe.
const watch = { onUpdate: () => () => {}, localQueryResult: () => undefined, journal: () => undefined }
const client = { watchQuery: () => watch } as unknown as ConvexReactClient

/** The roster rebuilds its id array on every render, then re-renders whenever a query answers; the requests must not loop. */
function Probe({ count }: { count: number }) {
  const [renders, setRenders] = useState(0)
  if (renders < 3) setRenders(renders + 1)
  const rows = useRosterRows(Array.from({ length: count }, (_, index) => `student${index}` as Id<'students'>), 100, true)
  return createElement('output', null, `${rows.rows.length}:${rows.ready}`)
}

describe('Team roster enriched rows (regression: a new useQueries object each render loops)', () => {
  it.each([
    ['no students', 0, '0:true'],
    ['120 students, six requests', 120, '0:false'],
  ])('%s: re-renders without looping', (_, count, html) => {
    expect(renderToString(createElement(ConvexProvider, { client }, createElement(Probe, { count })))).toBe(`<output>${html}</output>`)
  })
})
