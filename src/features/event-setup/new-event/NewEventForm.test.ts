// The New event form on screen: the backend check, the Team Calendar look-up, saving, discarding and the repeat days.
// Synthetic data only. The dialog, button, checkbox, input and select are stand-ins; the mini DOM cannot run Base UI.
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { parseChicagoInput } from '../../../lib/chicago-time'
import { installMiniDom, MiniNode } from '../../events-list/miniDom'

const container = installMiniDom()
Object.assign(MiniNode.prototype, { focus() {}, scrollIntoView() {} })
Object.assign(globalThis.document, { getElementById: () => null })
const { createRoot } = await import('react-dom/client')

const mocks = vi.hoisted(() => ({ probe: [] as unknown, asked: 0, create: vi.fn(), createSeries: vi.fn(), find: vi.fn(), navigate: vi.fn() }))
vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, unknown>) => {
    if (!('probe' in queries)) return {}
    mocks.asked++
    return { probe: mocks.probe }
  },
  useQuery: () => undefined,
  useAction: () => mocks.find,
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(reference)
    return name === 'admin:createEvent' ? mocks.create : name === 'eventSeries:create' ? mocks.createSeries : vi.fn()
  },
}))
vi.mock('react-router', () => ({ useNavigate: () => mocks.navigate, useLocation: () => ({ key: 'default' }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))
vi.mock('@base-ui/react/dialog', async () => {
  const react = await import('react')
  return { Dialog: { Popup: ({ children }: { children?: ReactNode }) => react.createElement('div', null, children) } }
})
vi.mock('../../../components/ui/dialog', async () => {
  const react = await import('react')
  const box = ({ children }: { children?: ReactNode }) => react.createElement('div', null, children)
  return { Dialog: box, DialogPortal: box, DialogTitle: box, DialogOverlay: () => null }
})
vi.mock('../../../components/ui/button', async () => {
  const react = await import('react')
  return { Button: ({ variant, ...props }: Record<string, unknown>) => react.createElement('button', { ...props, 'data-variant': (variant as string) ?? 'default' }) }
})
vi.mock('../../../components/ui/checkbox', async () => {
  const react = await import('react')
  return { Checkbox: ({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (on: boolean) => void }) => react.createElement('button', { type: 'button', role: 'checkbox', 'aria-checked': checked, onClick: () => onCheckedChange(!checked) }) }
})
vi.mock('../../../components/ui/input', async () => {
  const react = await import('react')
  return { Input: (props: Record<string, unknown>) => react.createElement('input', props) }
})
vi.mock('../../../components/ui/native-select', async () => {
  const react = await import('react')
  const box = ({ children }: { children?: ReactNode }) => react.createElement('div', null, children)
  return { NativeSelect: box, NativeSelectOption: box }
})

const { NewEventForm } = await import('./NewEventForm')

type Props = { onClick: (event: unknown) => void; onChange: (event: unknown) => void; onSubmit: (event: unknown) => void; disabled?: boolean; checked?: boolean; name?: string; value?: string }
const props = (node: MiniNode) => (node as unknown as Record<string, Props>)[Object.keys(node).find(key => key.startsWith('__reactProps'))!]
const text = () => container.textContent
const times = (words: string) => text().split(words).length - 1
const find = (tag: string, test: (node: MiniNode) => boolean) => container.all(tag).find(test)
const button = (name: string) => find('button', node => node.textContent === name || node.getAttribute('aria-label') === name)!
// React sets an input's name and value as properties, so they are read from its props.
const radio = (name: string, value: string) => find('input', node => props(node).name === name && props(node).value === value)!
const submitButton = () => find('button', node => node.getAttribute('type') === 'submit')!
const event = { preventDefault() {}, currentTarget: null }
const press = (name: string) => act(async () => props(button(name)).onClick(event))
const choose = (name: string, value: string) => act(async () => props(radio(name, value)).onChange(event))
const submit = () => act(async () => props(find('form', () => true)!).onSubmit(event))
const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(400) })

const missing = new Error('[CONVEX Q(requiredMeetings:unfinishedChanges)] Server Error\nCould not find public function for \'requiredMeetings:unfinishedChanges\'.')
const redacted = new Error('[CONVEX Q(requiredMeetings:unfinishedChanges)] [Request ID: 0000] Server Error')
const entry = { id: 'gcal-1', title: 'Shop night', location: 'On site', startsAt: parseChicagoInput('2026-12-31T18:00'), endsAt: parseChicagoInput('2026-12-31T20:00'), recurring: false, allDay: false }

let root: ReturnType<typeof createRoot>
const render = () => act(async () => root.render(createElement(NewEventForm, { role: 'coach', year: 2027, children: null })))
/** Opens the form and goes on to Check and create, with the Team Calendar look-up answered. */
const openCheck = async () => { await render(); await wait(); await submit() }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(parseChicagoInput('2026-12-31T10:00'))
  mocks.probe = []
  mocks.asked = 0
  for (const mock of [mocks.create, mocks.createSeries, mocks.find, mocks.navigate]) mock.mockReset()
  mocks.create.mockResolvedValue('event1')
  mocks.find.mockResolvedValue({ items: [], error: null })
  root = createRoot(container as unknown as Element)
})
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers() })

describe('the check for Attendance choices', () => {
  it('asks a Coach when it answers, and sends the choice', async () => {
    await openCheck()
    await choose('event-attendance', 'required')
    await submit()
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ countsRequired: true })
  })

  it('is an older backend when the function is missing: no question, and nothing about it is sent', async () => {
    mocks.probe = missing
    await openCheck()
    expect(radio('event-attendance', 'required')).toBeUndefined()
    await submit()
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('countsRequired')
  })

  it('holds Create on any other error, and Try again asks again', async () => {
    mocks.probe = redacted
    await openCheck()
    expect(props(submitButton()).disabled).toBe(true)
    expect(text()).toContain('Couldn’t load the Attendance choice.')
    await submit()
    expect(mocks.create).not.toHaveBeenCalled()
    mocks.probe = []
    const before = mocks.asked
    await press('Try again')
    expect(mocks.asked).toBeGreaterThan(before)
    expect(radio('event-attendance', 'required')).toBeDefined()
    expect(props(submitButton()).disabled).toBe(false)
  })

  it('lets the person go on without the choice after an error', async () => {
    mocks.probe = redacted
    await openCheck()
    await press('Go on without it')
    await submit()
    expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('countsRequired')
  })

  it('still says what will count after going on, with Try again', async () => {
    mocks.probe = redacted
    await openCheck()
    await press('Go on without it')
    expect(text()).toContain('Won’t count as Required')
    mocks.probe = []
    await press('Try again')
    expect(radio('event-attendance', 'required')).toBeDefined()
  })

  it('keeps a Coach’s answer when the check fails after it has answered', async () => {
    await openCheck()
    await choose('event-attendance', 'required')
    mocks.probe = redacted
    await render()
    await submit()
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ countsRequired: true })
  })
})

describe('the Team Calendar look-up', () => {
  it('holds Create while it loads, until the person chooses', async () => {
    mocks.find.mockReturnValue(new Promise(() => {}))
    await openCheck()
    expect(text()).toContain('Checking Calendar for events at this time…')
    expect(props(submitButton()).disabled).toBe(true)
    await submit()
    expect(mocks.create).not.toHaveBeenCalled()
    await choose('calendar-choice', 'none')
    expect(props(submitButton()).disabled).toBe(false)
  })

  it.each<[string, () => void]>([
    ['the call fails', () => mocks.find.mockRejectedValue(new Error('offline'))],
    ['Google answers with an error', () => mocks.find.mockResolvedValue({ items: [], error: 'unreachable' })],
  ])('says so and lets the person go on when %s', async (_label, fail) => {
    fail()
    await openCheck()
    expect(text()).toContain('Couldn’t check Team Calendar. You can still create the event.')
    expect(props(submitButton()).disabled).toBe(false)
  })

  it('chooses nothing when Google already lists the time, and lists it as a problem only once Create is tapped', async () => {
    mocks.find.mockResolvedValue({ items: [entry], error: null })
    await openCheck()
    expect(text()).toContain('Team Calendar has something at this time. If it’s the same event, choose it to connect, so it isn’t listed twice.')
    expect(['gcal-1', 'create', 'none'].map(value => props(radio('calendar-choice', value)).checked)).toEqual([false, false, false])
    expect(text()).not.toContain('Fix these before you create it.')
    expect(props(submitButton()).disabled).toBe(false)
    await submit()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(text()).toContain('Fix these before you create it.')
    await choose('calendar-choice', 'gcal-1')
    await wait()
    await submit()
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ name: 'Shop night', calendarChoice: { kind: 'link', eventId: 'gcal-1' } })
  })
})

describe('saving', () => {
  it('creates once however many times Create is tapped', async () => {
    let finish: (id: string) => void = () => {}
    mocks.create.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await openCheck()
    const form = find('form', () => true)!
    await act(async () => { props(form).onSubmit(event); props(form).onSubmit(event) })
    await submit()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    await act(async () => finish('event1'))
    expect(mocks.navigate).toHaveBeenCalledWith('/events/event1')
  })

  it('shows a refusal and can try again', async () => {
    mocks.create.mockRejectedValueOnce(new ConvexError('Only a Coach or Travel Lead can create events.'))
    await openCheck()
    await submit()
    expect(text()).toContain('Only a Coach or Travel Lead can create events.')
    expect(mocks.navigate).not.toHaveBeenCalled()
    await submit()
    expect(mocks.navigate).toHaveBeenCalledWith('/events/event1')
  })

  it.each([
    ['beside the field it belongs to', 'The event needs a name.'],
    ['above the buttons when no field on the screen has it', 'Only a Coach or Travel Lead can create events.'],
  ])('says a refusal once, %s', async (_label, message) => {
    mocks.create.mockRejectedValue(new ConvexError(message))
    await openCheck()
    await submit()
    expect(times(message)).toBe(1)
  })
})

describe('leaving', () => {
  it('leaves at once when nothing was entered', async () => {
    await render()
    await press('Cancel')
    expect(mocks.navigate).toHaveBeenCalledWith('/events', expect.anything())
  })

  it('asks first after an answer, with Keep editing as the main button', async () => {
    await render()
    await press('Outreach')
    await press('Cancel')
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(button('Keep editing').getAttribute('data-variant')).toBe('default')
    expect(button('Discard').getAttribute('data-variant')).toBe('outline')
    await press('Keep editing')
    expect(button('Discard')).toBeUndefined()
    await press('Cancel')
    await press('Discard')
    expect(mocks.navigate).toHaveBeenCalledWith('/events', expect.anything())
  })

  it('keeps the footer’s tab order the same as what is seen', async () => {
    await openCheck()
    const footer = submitButton().parentNode!
    expect(footer.childNodes.map(node => node.textContent)).toEqual(['Cancel', 'Back', 'Create meeting'])
  })
})

describe('repeating', () => {
  const pressed = () => container.all('button').filter(node => node.getAttribute('aria-pressed') === 'true' && node.getAttribute('aria-label')).map(node => node.getAttribute('aria-label'))

  it('starts on the start date’s day, and the first day tapped replaces it', async () => {
    await render()
    await choose('event-repeat-repeats', 'yes')
    expect(pressed()).toEqual(['Thursday'])
    await act(async () => props(find('input', node => node.getAttribute('id') === 'event-start')!).onChange({ target: { value: '2027-01-08' } }))
    expect(pressed()).toEqual(['Friday'])
    await press('Monday')
    expect(pressed()).toEqual(['Monday'])
    await press('Wednesday')
    expect(pressed()).toEqual(['Monday', 'Wednesday'])
  })

  it('drops a Team Calendar entry picked for one meeting', async () => {
    mocks.createSeries.mockResolvedValue({ firstEventId: 'event1' })
    await openCheck()
    await press('Change Team Calendar')
    await choose('calendar-choice', 'create')
    await submit()
    await press('Change Team meeting or activity')
    await choose('event-repeat-repeats', 'yes')
    await submit()
    expect(text()).toContain('Won’t be added. Repeating meetings are added only if you choose it.')
    await submit()
    expect(mocks.createSeries.mock.calls[0][0]).toMatchObject({ addToCalendar: false })
  })
})
