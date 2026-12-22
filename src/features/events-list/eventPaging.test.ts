// The Events list across "Show more events", a new day and another student: rows already on screen stay until the new pages
// answer. The server here answers by the page's arguments, and (like Convex) a page with new arguments is `undefined` until
// the server replies, while pages that stay subscribed keep answering. Synthetic data only.
import { act, createElement, Fragment, useState, type ReactNode } from 'react'
import { getFunctionName } from 'convex/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { installMiniDom, press, type MiniNode } from './miniDom'

const container = installMiniDom()
const { createRoot } = await import('react-dom/client')

type Args = { asOfDay: string; after?: number; through?: number; studentId?: string }
type TestEvent = { _id: string; name: string; type: string; startsAt: number; endsAt: number; destination: string }

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-10-27T18:00:00.000Z')
let events: TestEvent[]
let holding: boolean // new arguments get no answer until release()
let failing: (args: Args) => boolean
let cut: boolean
let role: 'student' | 'parent' | 'coach'
const answered = new Set<string>() // `name args` of the pages that have answered and are still subscribed
const sent: Args[] = []

/** The page the server would send: the 60-day window first, then two events at a time; a `through` page keeps its bounds. */
function serve(args: Args) {
  const through = args.through ?? (args.after === undefined ? Date.parse(`${args.asOfDay}T12:00:00.000Z`) + 60 * DAY_MS : undefined)
  let rows = events.filter(event => event.startsAt > (args.after ?? -Infinity) && event.startsAt <= (through ?? Infinity))
  if (through === undefined) rows = rows.slice(0, 2)
  const end = through ?? rows[rows.length - 1]?.startsAt
  return { rows: rows.map(event => ({ event: args.studentId ? { ...event, name: `${event.name} for ${args.studentId}` } : event, participation: null })), nextAfter: end !== undefined && events.some(event => event.startsAt > end) ? end : null, cut }
}

vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: Args }>) => {
    const entries = Object.entries(queries)
    if (!entries.length) return {}
    const name = getFunctionName(entries[0][1].query)
    // Answers belong to the arguments, never to the request key, so new arguments under an old key are unanswered too.
    const idOf = (args: Args) => `${name} ${JSON.stringify(args)}`
    const subscribed = new Set(entries.map(([, { args }]) => idOf(args)))
    for (const id of answered) if (id.startsWith(`${name} `) && !subscribed.has(id)) answered.delete(id)
    return Object.fromEntries(entries.map(([key, { args }]) => {
      sent.push(args)
      const id = idOf(args)
      if (holding && !answered.has(id)) return [key, undefined]
      answered.add(id)
      return [key, failing(args) ? new Error('Synthetic failure') : serve(args)]
    }))
  },
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(query) === 'app:viewer') return { user: { role } }
    return args === 'skip' ? undefined : events.map(event => ({ event: { ...event, name: `Listed ${event.name}` }, participation: null }))
  },
}))
vi.mock('../../components/ui/button', () => ({ Button: (props: { children?: ReactNode }) => createElement('button', { ...props, variant: undefined, size: undefined }) }))

const { useEventListRows } = await import('./useEventListRows')
const { EventListSections } = await import('./EventListSections')
const { EventsMore } = await import('./EventsMore')

let rerender: (studentId?: string) => void
let state: ReturnType<typeof useEventListRows>
/** The Events list as LiveApp puts it together: "Loading events…" until there are rows, then the sections and the paging lines. */
function EventList() {
  const [props, setProps] = useState<{ studentId?: string; tick: number }>({ studentId: role === 'parent' ? 'riley' : undefined, tick: 0 })
  rerender = studentId => setProps(previous => ({ studentId: studentId ?? previous.studentId, tick: previous.tick + 1 }))
  state = useEventListRows(role, (props.studentId ?? null) as Id<'students'> | null)
  const { pages, rows } = state
  if (!rows) return createElement('p', null, 'Loading events…')
  return createElement(Fragment, null,
    createElement(EventListSections<(typeof rows)[number]>, { rows, moreToLoad: pages.state === 'ready' && (pages.more || pages.moreFailed), types: ['Competition', 'Outreach', 'Team', 'Fundraiser'], sectionTitle: type => type, renderSeriesExtras: () => null, renderCard: row => createElement('h3', null, row.event.name) }),
    pages.state === 'ready' ? createElement(EventsMore, { pages, staff: role === 'coach' }) : null)
}

let root: ReturnType<typeof createRoot>
const mount = async () => { root = createRoot(container as unknown as Element); await act(async () => root.render(createElement(MemoryRouter, null, createElement(EventList)))) }
const text = () => container.textContent
const names = () => container.all('h3').map(node => node.textContent)
const button = (label: string): MiniNode | undefined => container.all('button').find(node => node.textContent === label)
const more = () => button('Show more events')
const click = (node: MiniNode) => act(async () => press(node))
const release = () => act(async () => { holding = false; rerender() })

const event = (name: string, day: number, type = 'Team'): TestEvent => ({ _id: name, name, type, startsAt: NOW + day * DAY_MS, endsAt: NOW + day * DAY_MS + 3_600_000, destination: 'Synthetic lab' })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  events = [event('A', 1), event('B', 2, 'Competition'), event('C', 70), event('D', 80, 'Competition'), event('E', 90), event('F', 100)]
  holding = false
  failing = () => false
  cut = false
  role = 'coach'
  answered.clear()
  sent.length = 0
})
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers() })

describe.each(['coach', 'student', 'parent'] as const)('"Show more events" for a %s', who => {
  it('keeps the rows and the button while each next page loads', async () => {
    role = who
    await mount()
    const shown = names()
    expect(shown).toHaveLength(2)
    const pressed = more()!
    for (const expected of [4, 6]) {
      const before = names()
      holding = true
      await click(more()!)
      expect(names()).toEqual(before)
      expect(text()).not.toContain('Loading events…')
      expect(text()).toContain('Loading more events…')
      expect(state.pages).toMatchObject({ state: 'ready', loadingMore: true, more: true })
      // The same button stays mounted (focus is kept), marked and ignoring presses.
      expect(more()).toBe(pressed)
      expect(more()!.getAttribute('aria-disabled')).toBe('true')
      const requests = sent.length
      await click(more()!)
      expect(sent.length).toBe(requests)
      await release()
      expect(names()).toHaveLength(expected)
      expect(state.pages).toMatchObject({ loadingMore: false })
    }
    expect(more()).toBeUndefined()
    expect(text()).not.toContain('Later events are not shown yet.')
  })
})

describe('rows that must stay or go', () => {
  it('keeps the chosen type filter across a press', async () => {
    await mount()
    await click(button('Meetings')!)
    holding = true
    await click(more()!)
    expect(button('Meetings')!.getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['A'])
    await release()
    expect(button('Meetings')!.getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['A', 'C'])
  })

  it('keeps the rows when the Chicago day changes, until the new first page answers', async () => {
    await mount()
    await click(more()!)
    const before = names()
    holding = true
    await act(async () => { vi.setSystemTime(NOW + DAY_MS); vi.advanceTimersByTime(30_000) })
    expect(sent.at(-1)!.asOfDay).toBeDefined()
    expect(sent.some(args => args.asOfDay === '2026-10-28')).toBe(true)
    expect(names()).toEqual(before)
    expect(state.pages).toMatchObject({ state: 'ready', loadingMore: true })
    await release()
    // Pages start over: the new day's window only.
    expect(names()).toEqual(['A', 'B'])
    expect(state.pages).toMatchObject({ loadingMore: false })
  })

  it('clears the rows at once when a Parent chooses another student', async () => {
    role = 'parent'
    await mount()
    await click(more()!)
    expect(names()).toContain('A for riley')
    holding = true
    await act(async () => rerender('jordan'))
    expect(names()).toEqual([])
    expect(text()).toContain('Loading events…')
    await release()
    expect(names()).toEqual(['A for jordan', 'B for jordan'])
  })

  it('shows no staff rows once the list is a family list', async () => {
    await mount()
    holding = true
    role = 'student'
    await act(async () => rerender())
    expect(names()).toEqual([])
    expect(text()).toContain('Loading events…')
  })

  it('falls back to app.listEvents when the first page fails, at first and after a press', async () => {
    failing = () => true
    await mount()
    expect(state.pages.state).toBe('unavailable')
    expect(names()[0]).toBe('Listed A')
    await act(async () => root.unmount())
    failing = args => args.after === undefined && args.through !== undefined
    await mount()
    await click(more()!)
    expect(state.pages.state).toBe('unavailable')
    expect(names()[0]).toBe('Listed A')
  })

  it('says more events could not load when a page that is not the last fails', async () => {
    await mount()
    await click(more()!)
    failing = args => args.after !== undefined && args.through !== undefined
    await click(more()!)
    expect(state.pages).toMatchObject({ state: 'ready', moreFailed: true, loadingMore: false })
    expect(text()).toContain('More events could not load. Reload the page and try again.')
  })
})

describe('lines and chips while later events are not loaded', () => {
  it.each(['coach', 'student', 'parent'] as const)('says so to a %s instead of "No events to show."', async who => {
    role = who
    events = [event('Later', 70)]
    await mount()
    expect(text()).toContain('Later events are not shown yet.')
    expect(text()).not.toContain('No events to show.')
    expect(more()).toBeDefined()
    await click(more()!)
    expect(text()).not.toContain('Later events are not shown yet.')
  })

  it('shows all four type chips to staff until everything is loaded, and keeps the chosen one after', async () => {
    events = [event('A', 1), event('C', 70, 'Competition')]
    await mount()
    for (const label of ['All', 'Competitions', 'Meetings', 'Outreach', 'Fundraisers']) expect(button(label)).toBeDefined()
    await click(button('Outreach')!)
    expect(text()).not.toContain('No events to show.')
    await click(more()!)
    expect(button('Fundraisers')).toBeUndefined()
    expect(button('Outreach')!.getAttribute('aria-pressed')).toBe('true')
    expect(text()).toContain('No events to show.')
    await click(button('All')!)
    expect(button('Outreach')).toBeUndefined()
    expect(names()).toEqual(['A', 'C'])
  })

  it.each([
    ['coach', 'Some events could not be shown here. Reload the page.'],
    ['student', 'Some events could not be shown here. Reload the page, or ask a Coach for the full list.'],
  ] as const)('tells a %s when some events are missing', async (who, line) => {
    role = who
    cut = true
    await mount()
    expect(container.all('p').map(node => node.textContent)).toContain(line)
  })
})
