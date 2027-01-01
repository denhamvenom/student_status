// The Required meetings list: which meetings it may change, and that Undo sends back only what the server changed.
// Synthetic data only. The dialog, checkbox and button are stand-ins; the mini DOM cannot run Base UI.
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { MAX_REQUIRED_CHANGES } from '../../../convex/attendanceOperations'
import type { Id } from '../../../convex/_generated/dataModel'
import { installMiniDom, MiniNode } from '../events-list/miniDom'
import { changeFor, listedMeetings, MAX_AT_ONCE, meetingDay, meetingsToChange, undoArgs, type ListedMeeting, type Meeting } from './required-meetings'

const container = installMiniDom()
;(MiniNode.prototype as unknown as { focus: () => void }).focus = () => {}
const { createRoot } = await import('react-dom/client')

const mocks = vi.hoisted(() => ({ unfinished: undefined as unknown, setRequired: vi.fn(), retry: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('convex/react', () => ({
  useQueries: () => ({ unfinished: mocks.unfinished }),
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => getFunctionName(reference).endsWith(':retry') ? mocks.retry : mocks.setRequired,
}))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))
vi.mock('../../components/ui/button', async () => {
  const react = await import('react')
  return { Button: ({ variant: _variant, ...props }: Record<string, unknown>) => react.createElement('button', props) }
})
vi.mock('../../components/ui/checkbox', async () => {
  const react = await import('react')
  return { Checkbox: ({ checked, onCheckedChange, ...props }: { checked: boolean; onCheckedChange: (on: boolean) => void }) => react.createElement('button', { ...props, role: 'checkbox', onClick: () => onCheckedChange(!checked) }) }
})
vi.mock('../../components/ui/dialog', async () => {
  const react = await import('react')
  const box = ({ children }: { children?: ReactNode }) => react.createElement('div', null, children)
  return { Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) => open ? react.createElement('div', null, children) : null, DialogContent: box, DialogTitle: box, DialogDescription: box }
})

const { RequiredMeetings } = await import('./RequiredMeetings')

const id = (name: string) => name as Id<'timeclockSessions'>
// 6 PM Central on Tuesday, November 10, 2026.
const TUESDAY = Date.parse('2026-11-11T00:00:00.000Z')
const meeting = (name: string, over: Partial<Meeting> = {}): Meeting => ({ sessionId: id(name), title: name, state: 'closed', scheduledStart: TUESDAY, required: true, outreach: false, ...over })

describe('Required meetings rules', () => {
  it.each<[string, Meeting[], string[] | null]>([
    ['no meetings yet hides the section', [], null],
    ['an older backend without the marks hides the section', [meeting('a', { required: undefined, outreach: undefined })], null],
    ['one row without a mark hides it too', [meeting('a'), meeting('b', { outreach: undefined })], null],
    ['canceled meetings are left out', [meeting('a'), meeting('b', { state: 'cancelled' }), meeting('c', { state: 'open' })], ['a', 'c']],
  ])('%s', (_name, rows, expected) => {
    expect(listedMeetings(rows)?.map(row => row.sessionId) ?? null).toEqual(expected)
  })

  const listed = [meeting('required'), meeting('other', { required: false }), meeting('outreach', { required: false, outreach: true })] as ListedMeeting[]
  const everything = new Set(['required', 'other', 'outreach', 'gone'])
  it.each<[string, ReadonlySet<string>, boolean, string[]]>([
    ['not required changes only the Required ones', everything, false, ['required']],
    ['required changes only the others, never Outreach', everything, true, ['other']],
    ['nothing chosen changes nothing', new Set(), true, []],
  ])('%s', (_name, chosen, required, expected) => {
    expect(meetingsToChange(listed, chosen, required).map(row => row.sessionId)).toEqual(expected)
  })

  it.each<[string, number, number, boolean]>([
    ['7 to change is allowed', 7, 0, false],
    ['8 to change is too many', 8, 0, true],
    ['11 chosen where 4 would change is allowed', 4, 7, false],
  ])('%s', (_name, differ, same, tooMany) => {
    const rows = [...Array.from({ length: differ }, (_, n) => meeting(`d${n}`)), ...Array.from({ length: same }, (_, n) => meeting(`s${n}`, { required: false }))] as ListedMeeting[]
    const change = changeFor(rows, new Set(rows.map(row => row.sessionId)), false)
    expect([change.changes.length, change.tooMany]).toEqual([differ, tooMany])
  })

  it.each([
    ['undoing Not required', [id('a')], false, { sessionIds: ['a'], required: true }],
    ['undoing Required', [id('a'), id('b')], true, { sessionIds: ['a', 'b'], required: false }],
    ['nothing changed, nothing to undo', [], true, null],
  ])('%s', (_name, changed, required, expected) => {
    expect(undoArgs(changed, required, [])).toEqual(expected)
  })

  it.each<[string, boolean, string[] | null]>([
    ['Undo leaves out a meeting that can\'t be Required again', false, ['b']],
    ['undoing Required is always possible', true, ['a', 'b']],
  ])('%s', (_name, required, expected) => {
    expect(undoArgs([id('a'), id('b')], required, [id('a')])?.sessionIds).toEqual(expected)
    expect(undoArgs([id('a')], required, [id('a')]) === null).toBe(!required)
  })

  it('offers no more at once than the server takes, and shows the Central Time day', () => {
    expect(MAX_AT_ONCE).toBe(MAX_REQUIRED_CHANGES)
    expect(meetingDay(TUESDAY)).toBe('Tue, Nov 10, 2026')
  })
})

describe('Required meetings section', () => {
  let root: ReturnType<typeof createRoot>
  const mount = (sessions: Meeting[]) => act(async () => root.render(createElement(RequiredMeetings, { sessions, status: 'Exhausted', onShowMore: () => {} })))
  const button = (name: string) => container.all('button').find(node => node.textContent === name || node.getAttribute('aria-label')?.startsWith(`${name},`))!
  const props = (node: MiniNode) => (node as unknown as Record<string, { onClick: (event: unknown) => void; disabled?: boolean }>)[Object.keys(node).find(key => key.startsWith('__reactProps'))!]
  const press = (name: string) => act(async () => props(button(name)).onClick({ currentTarget: button(name) }))

  beforeEach(() => { vi.clearAllMocks(); mocks.unfinished = undefined; root = createRoot(container as unknown as Element) })
  afterEach(async () => { await act(async () => root.unmount()) })

  it('saves what was confirmed, and Undo sets back only what the server changed', async () => {
    mocks.setRequired.mockResolvedValueOnce({ changedSessionIds: ['b'] }).mockRejectedValueOnce(new ConvexError('That meeting was canceled.'))
    await mount([meeting('a'), meeting('b'), meeting('c', { required: false })])
    await press('a')
    await press('b')
    await press('c')
    await press('Mark not required (2)')
    expect(mocks.setRequired).not.toHaveBeenCalled()
    await press('Mark not required')
    expect(mocks.setRequired).toHaveBeenLastCalledWith({ sessionIds: ['a', 'b'], required: false })

    const [message, options] = mocks.success.mock.calls[0]
    expect(message).toContain('1 meeting marked Not required')
    // The list as the server would now send it.
    await mount(['a', 'b', 'c'].map(name => meeting(name, { required: false })))
    await act(async () => options.action.onClick())
    expect(mocks.setRequired).toHaveBeenLastCalledWith({ sessionIds: ['b'], required: true })
    expect(container.textContent).toContain("The change wasn't undone. That meeting was canceled. To change it back, choose the meeting, then select Mark required.")
    // Only what Undo was for is chosen again, so one press sends just that.
    expect(button('Mark required (1)')).toBeDefined()
  })

  it("says which meetings can't be changed back, and offers no Undo for them", async () => {
    mocks.setRequired.mockResolvedValue({ changedSessionIds: ['a'] })
    await mount([meeting('a', { oneWay: true }), meeting('b')])
    await press('a')
    await press('b')
    await press('Mark not required (2)')
    expect(container.textContent).toContain("a, Tue, Nov 10, 2026 (can't be changed back)")
    expect(container.textContent).not.toContain("b, Tue, Nov 10, 2026 (can't")
    expect(container.textContent).toContain("1 of these meetings can't be changed back: it is Outreach or only for some people, so it can't be Required again.")
    await press('Mark not required')
    expect(mocks.success.mock.calls[0]).toEqual([expect.stringContaining('1 meeting marked Not required'), { duration: 8_000 }])
  })

  const HOUR = 60 * 60_000
  it('warns before a meeting planned for 1 hour or less becomes Required, and names it', async () => {
    await mount([meeting('short', { required: false, scheduledEnd: TUESDAY + HOUR }), meeting('longer', { required: false, scheduledEnd: TUESDAY + HOUR + 60_000 }), meeting('unknown', { required: false }), meeting('on', { scheduledEnd: TUESDAY + HOUR })])
    await press('longer')
    await press('unknown')
    await press('Mark required (2)')
    expect(container.textContent).not.toContain('1 hour or less')
    await press('Cancel')
    await press('short')
    await press('Mark required (3)')
    expect(container.textContent).toContain('short, Tue, Nov 10, 2026 (1 hour or less)')
    expect(container.textContent).toContain('1 of these meetings is planned for 1 hour or less. Students need 1 hour in a row during the planned time to get credit, so most or all will be marked down as missing it.')
    await press('Cancel')
    await press('on')
    await press('Mark not required (1)')
    expect(container.textContent).not.toContain('1 hour or less')
  })

  it('never names or counts a meeting that can\'t be Required in the short warning', async () => {
    const short = { required: false, scheduledEnd: TUESDAY + HOUR }
    await mount([meeting('build', { ...short, neverRequired: true }), meeting('team', short)])
    await press('build')
    await press('Mark required (1)')
    expect(container.textContent).not.toContain('1 hour or less')
    await press('Cancel')
    await press('team')
    await press('Mark required (2)')
    expect(container.textContent).not.toContain('build, Tue, Nov 10, 2026 (1 hour or less)')
    expect(container.textContent).toContain('1 of these meetings is planned for 1 hour or less.')
  })

  const change = { jobId: 'job1', name: 'Shop night', scope: 'series', required: true, state: 'failed', total: 40, done: 14, changed: 14, skipped: 0, error: null, canRetry: true, updatedAt: 1 }
  it.each<[string, unknown]>([['loading', undefined], ['a backend without it yet', new Error('Could not find public function for requiredMeetings:unfinishedChanges')], ['none unfinished', []]])('looks as before: %s', async (_name, answer) => {
    mocks.unfinished = answer
    await mount([])
    expect(container.textContent).toBe('')
    await mount([meeting('a')])
    const text = container.textContent
    expect(text).not.toContain('Try again')
    mocks.unfinished = [change]
    await mount([meeting('a')])
    expect(container.textContent).not.toBe(text)
  })

  it('shows a change that stopped, also with no held meeting to list, and Try again sends it', async () => {
    mocks.unfinished = [change, { ...change, jobId: 'job2', state: 'running', required: false, updatedAt: Date.now() }]
    mocks.retry.mockResolvedValue(null)
    await mount([])
    expect(container.textContent).toContain('The change of “Shop night” to Required stopped: 14 of 40 meetings done. Select Try again to finish.')
    expect(container.textContent).toContain('Changing “Shop night” to Not required: 14 of 40 meetings done.')
    expect(container.all('button').filter(node => node.textContent === 'Try again')).toHaveLength(1)
    await press('Try again')
    expect(mocks.retry).toHaveBeenCalledWith({ jobId: 'job1' })
  })

  it('blocks only the button that would change more than 7', async () => {
    const required = Array.from({ length: 8 }, (_, n) => meeting(`r${n}`))
    await mount([...required, meeting('other', { required: false })])
    for (const row of required) await press(row.title)
    await press('other')
    expect(container.textContent).toContain('Mark not required would change 8 meetings. Choose 7 or fewer at a time.')
    expect(props(button('Mark not required (8)')).disabled).toBe(true)
    expect(props(button('Mark required (1)')).disabled).toBe(false)
  })

  it('sends one request for a double press, keeping the button focusable while saving', async () => {
    let finish!: (result: { changedSessionIds: string[] }) => void
    mocks.setRequired.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await mount([meeting('a', { state: 'open' })])
    expect(container.textContent).toContain('In progress')
    await press('a')
    await press('Mark not required (1)')
    const confirm = props(button('Mark not required'))
    await act(async () => { confirm.onClick({}); confirm.onClick({}) })
    expect(mocks.setRequired).toHaveBeenCalledTimes(1)
    expect(props(button('Saving…'))).toMatchObject({ 'aria-disabled': true })
    expect(props(button('Saving…')).disabled).toBeUndefined()
    await act(async () => finish({ changedSessionIds: ['a'] }))
  })
})
