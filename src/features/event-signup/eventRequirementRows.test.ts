// The event page's "Open" requirement rows must not re-ask the server with each 30-second tick of the clock: the arguments
// stay the same until the server's nextChangeAt passes or the Chicago day changes. Synthetic data only.
import { act, createElement } from 'react'
import { getFunctionName } from 'convex/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { installMiniDom } from '../events-list/miniDom'

const container = installMiniDom()
const { createRoot } = await import('react-dom/client')

type Args = { asOfDay: string; asOf?: number; studentId?: string }
const sent: { name: string; args: Args }[] = []
let holding: boolean // new arguments get no answer, as in Convex before the server replies
let nextChangeAt: number
// Like Convex, an answer keeps its identity until the server sends another.
const answered = new Map<string, unknown>()

const paymentDue = { key: 'payment', kind: 'requiredPayment', owner: 'coach', eventId: null, eventName: null, label: null, dueAt: null, href: null }
// The second child's payment is for the Student to act on, so their row reads differently from the first child's.
const whatsLeftFor = (studentId?: string) => [studentId === 'student2' ? { ...paymentDue, owner: 'student' } : paymentDue]

vi.mock('convex/react', () => ({
  useMutation: () => () => Promise.resolve(null),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: Args | 'skip') => {
    if (args === 'skip') return undefined
    const name = getFunctionName(query)
    sent.push({ name, args })
    const id = `${name} ${JSON.stringify(args)}`
    if (holding && !answered.has(id)) return undefined
    if (!answered.has(id)) answered.set(id, { studentId: args.studentId, whatsLeft: whatsLeftFor(args.studentId), nextChangeAt })
    return answered.get(id)
  },
}))

// The closed task sheet needs a real DOM and is not under test.
vi.mock('../student-home/tiles/TaskSheet', () => ({ TaskSheet: () => null }))

const { EventRequirementRows } = await import('./EventRequirementRows')

const HOUR = 3_600_000
const MINUTE = 60_000
// 2:00 PM Chicago on November 7, 2026; Chicago midnight is 10 hours later.
const START = Date.parse('2026-11-07T20:00:00.000Z')
const MIDNIGHT = Date.parse('2026-11-08T06:00:00.000Z')

let root: ReturnType<typeof createRoot>
const mount = (reader: 'student' | 'parent', studentId = 'student1', studentName = 'Riley') => act(async () => root.render(createElement(MemoryRouter, null, createElement(EventRequirementRows, {
  reader, eventId: 'event1' as Id<'events'>, eventName: 'Kickoff', studentId: studentId as Id<'students'>, studentName,
  open: ['Required payment'], openLabel: 'Open',
}))))
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const distinct = () => [...new Set(sent.map(request => `${request.name} ${JSON.stringify(request.args)}`))]
const latest = () => sent[sent.length - 1].args

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  sent.length = 0
  answered.clear()
  holding = false
  // The mini DOM's window is the global object, so useNow's window.setInterval is the faked one.
  root = createRoot(container as unknown as Element)
})
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers() })

describe('EventRequirementRows query arguments', () => {
  it('a Parent: the same across clock ticks, moved once when the next change passes', async () => {
    nextChangeAt = START + 2 * HOUR
    await mount('parent')
    await wait(2 * HOUR - MINUTE)
    expect(distinct()).toHaveLength(1)
    expect(latest()).toEqual({ studentId: 'student1', asOfDay: '2026-11-07', asOf: START })

    nextChangeAt = MIDNIGHT
    await wait(2 * MINUTE)
    expect(distinct()).toHaveLength(2)
    expect(latest()).toEqual({ studentId: 'student1', asOfDay: '2026-11-07', asOf: START + 2 * HOUR })
  })

  it('a Parent: the new Chicago day is asked for at midnight', async () => {
    nextChangeAt = MIDNIGHT
    await mount('parent')
    await wait(MIDNIGHT - START - MINUTE)
    expect(distinct()).toHaveLength(1)

    nextChangeAt = MIDNIGHT + 24 * HOUR
    await wait(2 * MINUTE)
    expect(distinct()).toHaveLength(2)
    expect(latest()).toEqual({ studentId: 'student1', asOfDay: '2026-11-08', asOf: MIDNIGHT })
  })

  it('a Parent: the row stays as it was while the answer for a new time loads', async () => {
    nextChangeAt = START + HOUR
    await mount('parent')
    const before = container.textContent
    expect(before).toContain('Waiting for Coach approval')
    holding = true
    await wait(HOUR + MINUTE)
    expect(latest().asOf).toBe(START + HOUR)
    expect(container.textContent).toBe(before)
  })

  it('a Parent: another child never shows the first child\'s rows, even before the answer arrives', async () => {
    nextChangeAt = MIDNIGHT
    await mount('parent')
    expect(container.textContent).toContain('Waiting for Coach approval')

    holding = true
    await mount('parent', 'student2', 'Sam')
    expect(latest().studentId).toBe('student2')
    // Without an answer the row has its usual owner, the Parent.
    expect(container.textContent).not.toContain('Waiting for Coach approval')
    expect(container.textContent).toContain('Your turn')

    holding = false
    await mount('parent', 'student2', 'Sam')
    expect(container.textContent).toContain('Waiting for Sam')
    expect(container.textContent).not.toContain('Waiting for Coach approval')
  })

  it('a Student: the same across clock ticks, the new day at midnight', async () => {
    await mount('student')
    await wait(MIDNIGHT - START - MINUTE)
    expect(distinct()).toHaveLength(1)
    await wait(2 * MINUTE)
    expect(distinct()).toEqual(['studentHome:summary {"asOfDay":"2026-11-07"}', 'studentHome:summary {"asOfDay":"2026-11-08"}'])
  })
})
