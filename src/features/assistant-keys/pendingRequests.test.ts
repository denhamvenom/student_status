import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPendingRequestSummary } from '../../../shared/assistant-keys'
import { AssistantNavBadge, AssistantRequestsNotice, PendingRequests } from './AssistantKeys'
import { chicagoDayStart } from './time'

const MINUTE = 60_000
// Wednesday October 14, 2026, 10:00 AM Central.
const START = Date.parse('2026-10-14T15:00:00Z')
const request = (id: string, expiresAt: number) => ({
  requestId: id, keyId: 'key', keyName: 'Synthetic key', operation: 'announcements.create', operationLabel: `Label ${id}`, category: 'announcements',
  sensitive: false, preview: `Preview ${id}`, previewNote: [], previewLines: [], createdAt: START, expiresAt, background: false, keyPaused: false,
}) as unknown as AssistantPendingRequestSummary

let server: AssistantPendingRequestSummary[]
let args: unknown[]
// A client that answers like listPendingRequests: rows that expired before the given `now` are left out.
const client = {
  watchQuery: (_: unknown, queryArgs: { now: number }) => {
    args.push(queryArgs.now)
    return { onUpdate: () => () => {}, localQueryResult: () => server.filter(row => row.expiresAt > queryArgs.now), journal: () => undefined }
  },
  mutation: async () => null,
} as unknown as ConvexReactClient
const show = (component: () => React.ReactNode) => renderToString(createElement(ConvexProvider, { client }, createElement(MemoryRouter, null, createElement(component))))
const page = () => show(() => createElement(PendingRequests))

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START); server = []; args = [] })
afterEach(() => { vi.useRealTimers() })

describe('requests waiting for the Coach', () => {
  it('the badge, the Home notice and the page share one argument that does not change for an hour', () => {
    server = [request('a', START + 24 * 60 * MINUTE)]
    for (let minute = 0; minute <= 60; minute += 5) {
      vi.setSystemTime(START + minute * MINUTE)
      show(AssistantNavBadge); show(AssistantRequestsNotice); page()
    }
    expect(args.length).toBeGreaterThanOrEqual(39)
    expect(new Set(args)).toEqual(new Set([Date.parse('2026-10-14T05:00:00Z')]))
  })

  it('an expired request leaves the badge and the list at the next clock step, and a new one appears', () => {
    server = [request('old', START + 12 * MINUTE), request('kept', START + 24 * 60 * MINUTE)]
    expect(show(AssistantNavBadge)).toContain('aria-hidden="true">2<')
    expect(page()).toContain('Preview old')
    vi.setSystemTime(START + 15 * MINUTE)
    expect(show(AssistantNavBadge)).toContain('aria-hidden="true">1<')
    expect(page()).not.toContain('Preview old')
    expect(page()).toContain('Preview kept')
    server = [...server, request('new', START + 24 * 60 * MINUTE)]
    expect(show(AssistantNavBadge)).toContain('aria-hidden="true">2<')
    expect(show(AssistantRequestsNotice)).toContain('Preview new')
    server = [request('old', START + 12 * MINUTE)]
    expect(show(AssistantNavBadge)).toBe('')
    expect(show(AssistantRequestsNotice)).not.toContain('Preview old')
  })

  it.each([
    ['just before midnight', '2026-10-15T04:59:59Z', '2026-10-14T05:00:00Z'],
    ['at midnight', '2026-10-15T05:00:00Z', '2026-10-15T05:00:00Z'],
    ['after the clocks fall back', '2026-11-01T18:00:00Z', '2026-11-01T05:00:00Z'],
  ])('the Chicago day starts at local midnight: %s', (_, instant, start) => {
    expect(chicagoDayStart(Date.parse(instant))).toBe(Date.parse(start))
  })
})
