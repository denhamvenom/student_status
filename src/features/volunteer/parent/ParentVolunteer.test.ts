import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ParentVolunteer } from './ParentVolunteer'

/**
 * A client that records every subscription (function and arguments). Home's other state re-renders this card often (the clock, queries
 * answering); the volunteer queries' arguments must not move with those renders, or Convex re-runs them each time.
 */
function recordingClient() {
  const watched: { name: string; args: string }[] = []
  const client = {
    watchQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const name = getFunctionName(reference)
      watched.push({ name, args: JSON.stringify(args) })
      return { onUpdate: () => () => {}, localQueryResult: () => name === 'volunteer:access' ? { canSignUp: true } : undefined, journal: () => undefined }
    },
  } as unknown as ConvexReactClient
  return { client, watched }
}

describe('ParentVolunteer query arguments', () => {
  it('asks Help needed and Your volunteer spots with the same time', () => {
    const { client, watched } = recordingClient()
    renderToString(createElement(MemoryRouter, null, createElement(ConvexProvider, { client }, createElement(ParentVolunteer))))
    // Both queries are asked with the same time `asOf`, taken once when the card opens (it moves later only when the server's next change time passes).
    const asOfs = watched.filter(entry => entry.name === 'volunteer:openJobs' || entry.name === 'volunteer:mySignups')
    expect(asOfs.length).toBeGreaterThan(0)
    for (const name of ['volunteer:openJobs', 'volunteer:mySignups']) expect(asOfs.some(entry => entry.name === name)).toBe(true)
    const openTimes = new Set(asOfs.filter(entry => entry.name === 'volunteer:openJobs').map(entry => entry.args))
    const mineTimes = new Set(asOfs.filter(entry => entry.name === 'volunteer:mySignups').map(entry => entry.args))
    expect(openTimes.size).toBe(1)
    expect([...openTimes]).toEqual([...mineTimes])
  })
})
