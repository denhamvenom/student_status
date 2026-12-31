// The event page's Attendance line: its words, when Change and Save are offered, what is reported about a change to a series,
// and what the screen sends. Synthetic data only. The dialog and button are stand-ins; the mini DOM cannot run Base UI.
import { act, createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import type { Id } from '../../../convex/_generated/dataModel'
import { installMiniDom, MiniNode } from '../events-list/miniDom'
import {
  canSave, changeCountText, checkText, jobNotice, lineSentences, meaningSentence, offersChange, pickScope, requiredUnavailable, SHOW_FINISHED_FOR, STALLED_AFTER, stepsFor,
  splitText, type ChoiceJob, type RequiredDetails, type RequiredScope, type ScopeCounts,
} from './required-choice'

const container = installMiniDom()
;(MiniNode.prototype as unknown as { focus: () => void }).focus = () => {}
const { createRoot } = await import('react-dom/client')

const mocks = vi.hoisted(() => ({ answer: undefined as unknown, save: vi.fn(), retry: vi.fn(), success: vi.fn() }))
vi.mock('convex/react', () => ({
  useQueries: () => ({ attendance: mocks.answer }),
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => getFunctionName(reference).endsWith(':retry') ? mocks.retry : mocks.save,
}))
vi.mock('sonner', () => ({ toast: { success: mocks.success } }))
vi.mock('../../components/ui/button', async () => {
  const react = await import('react')
  return { Button: ({ variant: _variant, ...props }: Record<string, unknown>) => react.createElement('button', props) }
})
vi.mock('../../components/ui/dialog', async () => {
  const react = await import('react')
  const box = ({ children }: { children?: ReactNode }) => react.createElement('div', null, children)
  return { Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) => open ? react.createElement('div', null, children) : null, DialogContent: box, DialogTitle: box, DialogDescription: box }
})

const { EventAttendance } = await import('./RequiredChoice')

const counts = (over: Partial<ScopeCounts> = {}): ScopeCounts => ({ meetings: 1, held: 0, toRequired: 1, toRequiredHeld: 0, toNotRequired: 0, toNotRequiredHeld: 0, cannotBeRequired: 0, oneWay: 0, requiredBlocker: null, ...over })
const details = (over: Partial<RequiredDetails> = {}): RequiredDetails => ({
  choice: null, required: false, state: 'upcoming', decidedBy: 'weekday', canChange: true, blocker: null, thisMeeting: counts(), thisAndLater: null, series: null, seriesBlocker: null, later: null, splitBefore: null, splitAfter: null, job: null, ...over,
})
const series = (over: Partial<RequiredDetails> = {}) => details({ thisAndLater: counts({ meetings: 8, toRequired: 8 }), series: counts({ meetings: 12, held: 4, toRequired: 10, toRequiredHeld: 3 }), later: { choice: null }, ...over })
const job = (over: Partial<ChoiceJob> = {}): ChoiceJob => ({ jobId: 'job1' as ChoiceJob['jobId'], scope: 'series', required: true, state: 'running', total: 12, done: 3, changed: 3, skipped: 0, error: null, canRetry: false, updatedAt: 1_000_000, ...over })
const OUTREACH = '“Food drive” is an Outreach meeting, and Outreach is never Required.'
const CANCELED = '“Team meeting” was canceled, so it never counts.'
const before = "This series was split on November 10, 2026. Meetings before that day are a separate series and don't change here. To change them, open an upcoming one. For ones already held, go to Attendance, then Required meetings."
const after = "This series was split on December 1, 2026. Meetings from that day on are a separate series and don't change here. To change them, open an upcoming one. For ones already held, go to Attendance, then Required meetings."
const SHORT_ONE = 'This meeting is planned for 1 hour or less. Students need 1 full hour in the planned time to get credit, so most will be marked down as missing it.'
const blockedCounts = (reason: string) => counts({ toRequired: 0, requiredBlocker: reason })

describe('the Attendance line', () => {
  it.each<[string, Partial<RequiredDetails>, string]>([
    ['chosen Required', { choice: true, required: true, decidedBy: 'choice' }, 'It counts toward required attendance and the 80% goal.'],
    ['chosen Not required', { choice: false, decidedBy: 'choice' }, "It doesn't count toward required attendance."],
    ['the usual day', { required: true }, 'It counts toward required attendance because it is on the usual meeting day (Tuesday, or Monday from kickoff).'],
    ['another day', {}, "It doesn't count toward required attendance, because only the usual meeting day (Tuesday, or Monday from kickoff) is Required on its own."],
    ['not on Team Calendar', { decidedBy: 'notOnTeamCalendar' }, "It doesn't count toward required attendance, because a meeting that isn't on Team Calendar starts as Not required."],
  ])('says what it means: %s', (_name, over, sentence) => {
    expect(meaningSentence(details(over))).toBe(sentence)
  })

  it.each<[string, Partial<RequiredDetails>, string[]]>([
    ['Outreach adds the server’s reason', { decidedBy: 'outreach', thisMeeting: blockedCounts(OUTREACH) }, ["It doesn't count toward required attendance.", OUTREACH]],
    ['a canceled meeting only says why', { state: 'canceled', decidedBy: 'doesNotCount', thisMeeting: blockedCounts(CANCELED) }, [CANCELED]],
  ])('%s', (_name, over, lines) => {
    expect(lineSentences(details(over))).toEqual(lines)
  })

  it.each<[string, RequiredDetails, boolean]>([
    ['a meeting that can change', details(), true],
    ['a Travel Lead or a locked season', details({ canChange: false }), false],
    ['one Outreach meeting', details({ thisMeeting: blockedCounts(OUTREACH) }), false],
    ['a canceled meeting of a series', details({ thisMeeting: blockedCounts(CANCELED), thisAndLater: counts(), series: counts() }), true],
  ])('offers Change: %s', (_name, value, offered) => {
    expect(offersChange(value)).toBe(offered)
  })
})

describe('the Change dialog', () => {
  it('asks which meetings only for a repeating one', () => {
    expect(stepsFor(details())).toEqual(['choice', 'check'])
    expect(stepsFor(series())).toEqual(['choice', 'which', 'check'])
    expect(stepsFor(details({ seriesBlocker: 'Too many.' }))).toEqual(['choice', 'which', 'check'])
  })

  it('takes Required away only when no choice of meetings can have it', () => {
    expect(requiredUnavailable(details({ thisMeeting: blockedCounts(OUTREACH) }))).toBe(OUTREACH)
    const canceled = series({ thisMeeting: blockedCounts(CANCELED) })
    expect(requiredUnavailable(canceled)).toBeNull()
    expect(pickScope(canceled, true, null)).toBe('thisAndLater')
    expect(pickScope(canceled, true, 'this')).toBe('thisAndLater')
    expect(pickScope(canceled, false, null)).toBe('this')
  })

  it.each<[number, number, string]>([
    [0, 0, 'No meeting would change.'],
    [1, 0, "1 meeting would change. It hasn't been held yet."],
    [1, 1, '1 meeting would change. It has already started.'],
    [5, 0, '5 meetings would change. None were held yet.'],
    [5, 1, '5 meetings would change. 1 was already held.'],
    [5, 5, '5 meetings would change. All were already held.'],
  ])('counts %i changing, %i held', (toRequired, toRequiredHeld, text) => {
    expect(changeCountText(details({ series: counts({ toRequired, toRequiredHeld }) }), true, 'series')).toBe(text)
  })

  it('says when only meetings added later would change', () => {
    const value = series({ series: counts({ meetings: 12, toRequired: 0 }) })
    expect(changeCountText(value, true, 'series')).toBe('Only meetings added later would change.')
    expect(changeCountText({ ...value, later: { choice: true } }, true, 'series')).toBe('No meeting would change.')
    expect(changeCountText({ ...value, later: null }, true, 'series')).toBe('No meeting would change.')
  })

  it.each<[RequiredScope | undefined, string[]]>([[undefined, [before, after]], ['this', []], ['thisAndLater', [after]], ['series', [before, after]]])('says where the series was split: %s', (scope, lines) => {
    const value = series({ splitBefore: '2026-11-10', splitAfter: '2026-12-01' })
    expect(splitText(value, scope)).toEqual(lines)
    if (scope) expect(checkText(value, true, scope).slice(2)).toEqual(lines)
  })

  const unchanged = "Clock times and signups don't change, and nobody gets a notice."
  it.each<[string, RequiredDetails, boolean, RequiredScope, boolean, string[]]>([
    ['one upcoming meeting', details(), true, 'this', true, ['This meeting will count toward required attendance for every student.', unchanged]],
    ['one held meeting, Required', details({ state: 'held', thisMeeting: counts({ held: 1, toRequiredHeld: 1 }) }), true, 'this', true,
      ["Students who weren't there, or were there less than 1 hour, will be marked down as missing this meeting. Students there at least 1 hour get credit.", unchanged]],
    ['one short meeting', details({ thisMeeting: counts({ toRequiredShort: 1 }) }), true, 'this', true, ['This meeting will count toward required attendance for every student.', SHORT_ONE, unchanged]],
    ['one short meeting, Not required', details({ required: true, thisMeeting: counts({ toRequired: 0, toNotRequired: 1, toRequiredShort: 0 }) }), false, 'this', true, ["This meeting won't count toward required attendance for any student.", unchanged]],
    ['a series where only later meetings differ, all short', series({ later: { choice: false, short: true }, series: counts({ meetings: 12, toRequired: 0 }) }), true, 'series', true,
      ['Only meetings added to the series later are affected: they will be Required. No meeting there now changes.', SHORT_ONE.replace('This meeting is', 'Meetings added to the series later are').replace('missing it', 'missing them'), unchanged]],
    ['one held meeting, Not required', details({ required: true, state: 'held', thisMeeting: counts({ held: 1, toRequired: 0, toNotRequired: 1, toNotRequiredHeld: 1 }) }), false, 'this', true,
      ['Students who missed this meeting are no longer marked down, and students who came lose their required attendance credit for it.', unchanged]],
    ['a whole series with held meetings and some that cannot be', series({ series: counts({ meetings: 12, held: 4, toRequired: 10, toRequiredHeld: 3, cannotBeRequired: 2 }) }), true, 'series', true,
      ["10 meetings will change to Required for every student, and meetings added to the series later will be Required too. This changes students' attendance percentages. 3 were already held: students absent or there less than 1 hour are marked down, and students there at least 1 hour get credit.", unchanged, "2 meetings can't be Required (Outreach, or only for some people), so they stay Not required."]],
    ['already so', details({ required: true, thisMeeting: counts({ toRequired: 0, toNotRequired: 1 }) }), true, 'this', false, ['Nothing would change. This meeting already counts as Required.']],
    ['a series already so', series({ later: { choice: true }, splitAfter: '2026-12-01', series: counts({ meetings: 12, toRequired: 0 }) }), true, 'series', false, ['Nothing would change. All 12 meetings already count as Required.', after]],
    ['a series where only later meetings differ', series({ later: { choice: false }, series: counts({ meetings: 12, toRequired: 0 }) }), true, 'series', true,
      ['Only meetings added to the series later are affected: they will be Required. No meeting there now changes.', unchanged]],
    ['one held meeting that can never go back', details({ required: true, state: 'held', thisMeeting: counts({ held: 1, toRequired: 0, toNotRequired: 1, toNotRequiredHeld: 1, oneWay: 1 }) }), false, 'this', true,
      ['Students who missed this meeting are no longer marked down, and students who came lose their required attendance credit for it.', "This can't be changed back: the meeting is Outreach or only for some people, so it can't be Required again.", unchanged]],
    ['several, of which two can never go back', series({ later: { choice: true }, series: counts({ meetings: 5, toNotRequired: 5, oneWay: 2 }) }), false, 'series', true,
      ['5 meetings will change to Not required for every student, and meetings added to the series later will be Not required too. This changes students\' attendance percentages.', "2 of these meetings can't be changed back: they are Outreach or only for some people, so they can't be Required again.", unchanged]],
    ['stopping an unfinished change', series({ later: { choice: false }, job: job({ state: 'failed' }), series: counts({ meetings: 12, toNotRequired: 0 }) }), false, 'series', true,
      ['No meeting counts differently, and the unfinished change stops for the meetings you chose.', unchanged]],
  ])('says what saving does: %s', (_name, value, required, scope, saves, lines) => {
    expect(canSave(value, required, scope)).toBe(saves)
    expect(checkText(value, required, scope)).toEqual(lines)
  })
})

describe('the progress of a change to a series', () => {
  const now = 1_000_000 + 1_000
  it.each<[string, ChoiceJob, { now?: number; coach?: boolean; seen?: boolean; name?: string }, unknown]>([
    ['running', job(), {}, { kind: 'running', text: 'Changing meetings to Required: 3 of 12 meetings done.' }],
    ['not moved for two minutes', job(), { now: 1_000_000 + STALLED_AFTER + 1 }, { kind: 'stopped', text: 'The change to Required stopped: 3 of 12 meetings done. Select Try again to finish.', retry: true }],
    ['answered while it had stopped, but it has moved since', job({ canRetry: true }), {}, { kind: 'running', text: 'Changing meetings to Required: 3 of 12 meetings done.' }],
    ['running, Not required', job({ required: false }), {}, { kind: 'running', text: 'Changing meetings to Not required: 3 of 12 meetings done.' }],
    ['failed', job({ state: 'failed', canRetry: true, error: 'Some meetings were not changed. Choose Try again to finish the rest.' }), {},
      { kind: 'stopped', text: 'The change to Required stopped: 3 of 12 meetings done. Some meetings were not changed. Choose Try again to finish the rest.', retry: true }],
    ['failed, for a Travel Lead', job({ state: 'failed', canRetry: true, error: 'Choose Try again.' }), { coach: false },
      { kind: 'stopped', text: 'The change to Required stopped: 3 of 12 meetings done. A Coach can try again.', retry: false }],
    ['finished', job({ state: 'complete', done: 12, changed: 1, skipped: 2 }), {}, { kind: 'finished', text: 'Saved. 1 meeting changed to Required. 2 meetings were left as they were.' }],
    ['finished long ago', job({ state: 'complete' }), { now: 1_000_000 + SHOW_FINISHED_FOR + 1 }, null],
    ['finished long ago, but watched here', job({ state: 'complete', changed: 0 }), { now: 1_000_000 + SHOW_FINISHED_FOR + 1, seen: true }, { kind: 'finished', text: 'Saved. No meeting needed to change.' }],
    ['running, on the Attendance page', job(), { name: 'Shop night' }, { kind: 'running', text: 'Changing “Shop night” to Required: 3 of 12 meetings done.' }],
    ['stopped, on the Attendance page', job({ state: 'failed', error: null }), { name: 'Shop night' }, { kind: 'stopped', text: 'The change of “Shop night” to Required stopped: 3 of 12 meetings done. Select Try again to finish.', retry: true }],
  ])('%s', (_name, value, over, notice) => {
    expect(jobNotice(value, { now, coach: true, seen: false, ...over })).toEqual(notice)
  })
})

describe('on the event page', () => {
  let root: ReturnType<typeof createRoot> | undefined
  const eventId = 'event1' as Id<'events'>
  const show = (answer: unknown, isCoach = true) => {
    mocks.answer = answer
    root ??= createRoot(container as unknown as Element)
    return act(async () => root!.render(createElement(EventAttendance, { eventId, eventName: 'Team meeting', when: 'Tue, Nov 10', isCoach })))
  }
  const props = (node: MiniNode) => (node as unknown as Record<string, Record<string, (event?: unknown) => void>>)[Object.keys(node).find(key => key.startsWith('__reactProps'))!]
  const buttons = () => container.all('button').map(node => node.textContent)
  const press = (label: string) => act(async () => { props(container.all('button').find(node => node.textContent === label)!).onClick() })
  const choose = (index: number) => act(async () => { props(container.all('input')[index]).onChange() })
  const submit = () => act(async () => { props(container.all('form')[0]).onSubmit({ preventDefault: () => {} }) })

  beforeEach(() => { mocks.save.mockReset().mockResolvedValue({ meetings: 1, jobId: null }); mocks.retry.mockReset().mockResolvedValue(null); mocks.success.mockReset() })
  afterEach(async () => { await act(async () => root?.unmount()); root = undefined })

  it.each<[string, unknown]>([
    ['loading', undefined],
    ['a backend without it yet', new Error('Could not find public function for requiredMeetings:forEvent')],
    ['not allowed or gone', null],
  ])('shows nothing: %s', async (_name, answer) => {
    await show(answer)
    expect(container.textContent).toBe('')
  })

  it('gives a Travel Lead the line without Change', async () => {
    await show(details({ canChange: false, blocker: 'Only a Coach can change whether a meeting is Required.' }), false)
    expect(container.textContent).toContain('AttendanceNot required')
    expect(container.textContent).not.toContain('Only a Coach')
    expect(buttons()).toEqual([])
  })

  it('sends the choice and the meetings the Coach picked', async () => {
    await show(series())
    await press('Change')
    await choose(0)
    await submit()
    await choose(2)
    await submit()
    expect(mocks.save).not.toHaveBeenCalled()
    await submit()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ eventId, required: true, scope: 'series' })
    expect(mocks.success).toHaveBeenCalledWith('Saved. Meetings added to the series later will be Required.')
  })

  it('has no Save when nothing would change', async () => {
    await show(details({ thisMeeting: counts({ toRequired: 0 }) }))
    await press('Change')
    await choose(0)
    await submit()
    expect(container.textContent).toContain('Nothing would change.')
    expect(buttons()).toEqual(['Change', 'Back', 'Close'])
  })

  it('offers Try again on an open page once a change has stopped moving', async () => {
    vi.useFakeTimers()
    ;(globalThis.window as unknown as { setTimeout: unknown }).setTimeout = setTimeout
    try {
      await show(series({ job: job({ updatedAt: Date.now() }) }))
      expect(buttons()).toEqual(['Change'])
      await act(async () => { vi.advanceTimersByTime(STALLED_AFTER + 2_000) })
      expect(buttons()).toEqual(['Try again', 'Change'])
      // It moves on, and stops again.
      await show(series({ job: job({ done: 6, updatedAt: Date.now() }) }))
      expect(buttons()).toEqual(['Change'])
      await act(async () => { vi.advanceTimersByTime(STALLED_AFTER + 2_000) })
      expect(buttons()).toEqual(['Try again', 'Change'])
    } finally { vi.useRealTimers() }
  })

  it('saves the choice for meetings added later when nothing else changes', async () => {
    await show(series({ later: { choice: false }, splitAfter: '2026-12-01', series: counts({ meetings: 12, toRequired: 0 }) }))
    await press('Change')
    await choose(0)
    await submit()
    expect(container.textContent).toContain(after)
    await choose(2)
    await submit()
    expect(container.textContent).toContain('Only meetings added to the series later are affected')
    await submit()
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ eventId, required: true, scope: 'series' })
  })

  it('tries a stopped change again', async () => {
    await show(series({ job: job({ state: 'failed', canRetry: true }) }))
    await press('Try again')
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith({ jobId: 'job1' })
  })
})
