import { createElement, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { getFunctionName } from 'convex/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// What the hooks hand to Convex, and what Convex answers: a first page that loads, fails (an older backend) or is still loading.
const requests: Record<string, { query: unknown; args: unknown }>[] = []
const listArgs: unknown[] = []
let pageAnswer: unknown
let listAnswer: unknown
vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, { query: unknown; args: unknown }>) => { requests.push(queries); return Object.fromEntries(Object.keys(queries).map(key => [key, pageAnswer])) },
  useQuery: (_query: unknown, args: unknown) => { listArgs.push(args); return args === 'skip' ? undefined : listAnswer },
}))

const { useEventListRows } = await import('./useEventListRows')
const nameOf = (request: { query: unknown }) => getFunctionName(request.query as Parameters<typeof getFunctionName>[0])
const pageRequests = () => requests.flatMap(request => Object.values(request))

const row = (id: string, startsAt: number) => ({ event: { _id: id, startsAt }, participation: null })
const page = (rows: ReturnType<typeof row>[]) => ({ rows, nextAfter: null, cut: false })
const listedRows = [row('listed1', 1), row('listed2', 2)]

let seen: ReturnType<typeof useEventListRows> | undefined
function Probe({ role }: { role: 'student' | 'parent' | 'coach' | 'mentor' | undefined }) {
  const [renders, setRenders] = useState(0)
  if (renders < 3) setRenders(renders + 1) // re-renders, like a ticking clock or an answering query
  seen = useEventListRows(role, null)
  return createElement('output')
}
const render = (role: 'student' | 'parent' | 'coach' | 'mentor' | undefined) => { renderToString(createElement(Probe, { role })); return seen! }

beforeEach(() => { requests.length = 0; listArgs.length = 0; seen = undefined; listAnswer = listedRows })

describe.each([
  ['coach', 'staffEventsPage'],
  ['mentor', 'staffEventsPage'],
  ['student', 'familyEventsPage'],
] as const)('Events list rows for a %s', (role, pageQuery) => {
  it('shows the loaded pages and does not ask app.listEvents', () => {
    pageAnswer = page([row('b', 20), row('a', 10)])
    const { rows, pages } = render(role)
    expect(pages.state).toBe('ready')
    expect(rows?.map(item => item.event._id)).toEqual(['a', 'b'])
    expect(new Set(listArgs)).toEqual(new Set(['skip']))
    expect(pageRequests().map(nameOf)).toEqual(Array(pageRequests().length).fill(`app:${pageQuery}`))
    expect(pageRequests().length).toBeGreaterThan(0)
  })

  it('falls back to the app.listEvents rows when the first page fails (an older backend)', () => {
    pageAnswer = new Error('Could not find public function')
    const { rows, pages } = render(role)
    expect(pages.state).toBe('unavailable')
    expect(rows).toEqual(listedRows)
    expect(listArgs.at(-1)).toEqual({})
  })

  it('waits while the first page loads', () => {
    pageAnswer = undefined
    const { rows, pages } = render(role)
    expect(pages.state).toBe('loading')
    expect(rows).toBeUndefined()
    expect(new Set(listArgs)).toEqual(new Set(['skip']))
  })
})

describe('Events list page queries', () => {
  it('hands useQueries the same object on every re-render (a new one each render would never settle)', () => {
    pageAnswer = page([row('a', 10)])
    render('coach')
    const staff = requests.filter(request => Object.keys(request).length > 0)
    expect(staff.length).toBeGreaterThanOrEqual(3)
    expect(new Set(staff).size).toBe(1)
  })

  it('asks the staff page query for no student and never for a Student or Parent list', () => {
    pageAnswer = page([])
    render('coach')
    expect(new Set(pageRequests().map(nameOf))).toEqual(new Set(['app:staffEventsPage']))
    expect(Object.keys(pageRequests()[0].args as object)).toEqual(['asOfDay'])
  })

  it('keeps app.listEvents for a viewer with no paged list', () => {
    pageAnswer = undefined
    const { rows } = render(undefined)
    expect(rows).toEqual(listedRows)
    expect(requests.every(request => Object.keys(request).length === 0)).toBe(true)
  })
})
