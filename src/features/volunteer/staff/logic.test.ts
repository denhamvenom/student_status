import { describe, expect, it } from 'vitest'
import { zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import { blankJob, effectiveEndDate, effectiveStartDate, emptyListDraft, familiesIssue, jobArgs, jobIssue, listCreateArgs, listStepIssue, nextMondayKey, parseCount, previewListSlots, type JobDraft, type ListContext, type ListDraft } from './logic'

// Tuesday, January 5, 2027, 9:00 AM in Chicago.
const now = zonedWallTimeToUtc('2027-01-05', '09:00')
const ctx: ListContext = { now }
const draft = (change: Partial<ListDraft> = {}): ListDraft => ({ ...emptyListDraft(), title: 'Snacks and drinks', ...change })
const job = (change: Partial<JobDraft> = {}): JobDraft => ({ ...blankJob(), title: 'Cook dinner', ...change })

describe('parseCount', () => {
  it.each([['1', 1], ['20', 20], [' 3 ', 3], ['0', null], ['21', null], ['', null], ['2.5', null], ['-1', null], ['two', null]])('%j', (text, expected) => expect(parseCount(text)).toBe(expected))
})

describe('nextMondayKey', () => {
  it.each([
    ['a Sunday', '2027-01-03', '2027-01-04'],
    ['a Monday gives the Monday after (this week has started)', '2027-01-04', '2027-01-11'],
    ['a Tuesday', '2027-01-05', '2027-01-11'],
    ['a Saturday', '2027-01-09', '2027-01-11'],
    ['across a month end', '2027-01-29', '2027-02-01'],
    ['across the year end', '2026-12-31', '2027-01-04'],
  ])('%s', (_name, today, expected) => expect(nextMondayKey(today)).toBe(expected))
})

describe('default dates', () => {
  it.each([
    ['Each week starts on the next Monday', {}, '2027-01-11'],
    ['On chosen days starts tomorrow', { repeat: 'chosenDays' }, '2027-01-06'],
    ['a date the Coach picked is kept', { startDate: '2027-02-02' }, '2027-02-02'],
  ] as const)('start: %s', (_name, change, expected) => expect(effectiveStartDate(draft(change as Partial<ListDraft>), ctx)).toBe(expected))

  it.each([
    ['nine weeks after the first week', ctx, {}, '2027-03-15'],
    ['follows a picked start date', ctx, { startDate: '2027-02-01' }, '2027-04-05'],
    ['never after the season end', { now, seasonEndsAt: zonedWallTimeToUtc('2027-02-28', '12:00') }, {}, '2027-02-28'],
    ['the season end does not shorten an earlier end', { now, seasonEndsAt: zonedWallTimeToUtc('2027-06-30', '12:00') }, {}, '2027-03-15'],
    ['a picked end date is kept even past the season (the server refuses it)', { now, seasonEndsAt: zonedWallTimeToUtc('2027-02-28', '12:00') }, { endDate: '2027-05-01' }, '2027-05-01'],
  ] as const)('end: %s', (_name, context, change, expected) => expect(effectiveEndDate(draft(change as Partial<ListDraft>), context)).toBe(expected))
})

describe('previewListSlots', () => {
  it('makes ten weekly spots by default, from the next Monday', () => {
    const preview = previewListSlots(draft(), ctx)
    expect(preview.ok && preview.labels).toHaveLength(10)
    expect(preview.ok && preview.labels[0]).toBe('Week of Mon, Jan 11')
    expect(preview.ok && preview.labels[9]).toBe('Week of Mon, Mar 15')
  })

  it('stops at the season end', () => {
    const preview = previewListSlots(draft(), { now, seasonEndsAt: zonedWallTimeToUtc('2027-02-07', '12:00') })
    expect(preview.ok && preview.labels).toEqual(['Week of Mon, Jan 11', 'Week of Mon, Jan 18', 'Week of Mon, Jan 25', 'Week of Mon, Feb 1'])
  })

  it('makes one spot per chosen day with an optional time window', () => {
    const preview = previewListSlots(draft({ repeat: 'chosenDays', weekdays: [2, 4], startDate: '2027-01-12', endDate: '2027-01-21', startTime: '16:00', endTime: '18:00' }), ctx)
    expect(preview.ok && preview.labels).toEqual(['Tue, Jan 12 · 4:00 to 6:00 PM', 'Thu, Jan 14 · 4:00 to 6:00 PM', 'Tue, Jan 19 · 4:00 to 6:00 PM', 'Thu, Jan 21 · 4:00 to 6:00 PM'])
  })

  it('keeps wall-clock times across the March daylight saving change', () => {
    const preview = previewListSlots(draft({ repeat: 'chosenDays', weekdays: [6], startDate: '2027-03-06', endDate: '2027-03-20', startTime: '09:00', endTime: '11:00' }), ctx)
    expect(preview.ok && preview.slots.map(slot => slot.startsAt)).toEqual(['2027-03-06', '2027-03-13', '2027-03-20'].map(day => zonedWallTimeToUtc(day, '09:00')))
  })

  it.each([
    ['no days chosen', { repeat: 'chosenDays', weekdays: [] }, ctx, 'Choose at least one day of the week.'],
    ['an end date before the start', { endDate: '2027-01-04' }, ctx, 'The end date is before the start date. Choose an end date on or after the start date.'],
    ['a start in the past', { startDate: '2027-01-04', endDate: '2027-02-01' }, ctx, 'The start date has already passed. Choose today or a later date.'],
    ['no spot between the dates', { repeat: 'chosenDays', weekdays: [1], startDate: '2027-01-06', endDate: '2027-01-08' }, ctx, 'No spots fall between those dates. Change the dates or the days you chose and try again.'],
    ['a first week that has already started', { startDate: '2027-01-05' }, ctx, 'The first week would already have started. Choose a start date from tomorrow on.'],
  ] as const)('says what to change for %s', (_name, change, context, message) => {
    expect(previewListSlots(draft(change as Partial<ListDraft>), context)).toEqual({ ok: false, message })
  })

  it('refuses an end date after the season ends', () => {
    const preview = previewListSlots(draft({ endDate: '2027-05-03' }), { now, seasonEndsAt: zonedWallTimeToUtc('2027-02-28', '12:00') })
    expect(!preview.ok && preview.message).toMatch(/^The end date is after this season ends on February 28, 2027\./)
  })
})

describe('listStepIssue', () => {
  it.each([
    ['what', { title: '   ' }, 'Add a title. Parents need it to know what to do.'],
    ['what', { title: 'x'.repeat(81) }, 'The title is 81 characters. Shorten it to 80 or fewer and try again.'],
    ['what', { place: 'y'.repeat(121) }, 'The place is 121 characters. Shorten it to 120 or fewer and try again.'],
    ['what', { note: 'n'.repeat(501) }, 'The note is 501 characters. Shorten it to 500 or fewer and try again.'],
    ['when', { repeat: 'chosenDays', weekdays: [1], startTime: '16:00' }, 'Give both a start time and an end time, or leave both empty for all day.'],
    ['when', { repeat: 'chosenDays', weekdays: [1], startTime: '18:00', endTime: '16:00' }, 'The end time must be after the start time. Change it and try again.'],
    ['when', { startDate: '' }, 'Choose a start date.'],
    ['when', { endDate: '' }, 'Choose an end date.'],
    ['when', { families: '0' }, 'Families per slot must be a whole number from 1 to 20. Change it and try again.'],
    ['when', { startDate: '2027-01-05' }, 'The first week would already have started. Choose a start date from tomorrow on.'],
  ] as const)('%s: %o', (step, change, message) => expect(listStepIssue(step, draft(change as Partial<ListDraft>), ctx)).toBe(message))

  it.each([['what', {}], ['when', {}], ['when', { families: '3' }], ['review', {}]] as const)('accepts a good %s step', (step, change) => {
    expect(listStepIssue(step, draft(change as Partial<ListDraft>), ctx)).toBe('')
  })

  it('checks Families per slot on its own for the edit form', () => {
    expect(familiesIssue({ families: '21' })).not.toBe('')
    expect(familiesIssue({ families: '20' })).toBe('')
  })
})

describe('listCreateArgs', () => {
  it('sends the defaulted dates and only what the server needs for an Each week list', () => {
    expect(listCreateArgs(draft({ title: '  Snacks   and drinks ', place: 'The build site', families: '2' }), ctx)).toEqual({
      title: 'Snacks and drinks', place: 'The build site', startDate: '2027-01-11', endDate: '2027-03-15', repeat: 'weekly', familiesPerSlot: 2,
    })
  })

  it('sends sorted days and the time window only when both ends are set', () => {
    const base: Partial<ListDraft> = { repeat: 'chosenDays', weekdays: [4, 2], endDate: '2027-02-01' }
    expect(listCreateArgs(draft(base), ctx)).toMatchObject({ weekdays: [2, 4], startDate: '2027-01-06' })
    expect(listCreateArgs(draft(base), ctx)).not.toHaveProperty('startTime')
    expect(listCreateArgs(draft({ ...base, startTime: '16:00', endTime: '18:00' }), ctx)).toMatchObject({ startTime: '16:00', endTime: '18:00' })
  })
})

describe('event jobs', () => {
  const slot = (change = {}) => ({ id: 's', date: '2027-01-09', start: '09:00', end: '11:00', ...change })

  it.each([
    ['a missing title', job({ title: ' ' }), 'Add a title. Parents need it to know what to do.'],
    ['people needed of 0', job({ people: '0' }), 'People needed must be a whole number from 1 to 20. Change it and try again.'],
    ['a slot with no times', job({ slots: [slot({ end: '' })] }), 'Time slot 1 needs a day, a start time and an end time.'],
    ['a slot that ends before it starts', job({ slots: [slot(), slot({ start: '12:00', end: '11:00' })] }), 'Time slot 2: the end time must be after the start time. Change it and try again.'],
    ['a slot already over', job({ slots: [slot({ date: '2027-01-04' })] }), 'Time slot 1 has already passed. Choose a time in the future.'],
  ])('refuses %s', (_name, draftJob, message) => expect(jobIssue(draftJob, now)).toBe(message))

  it('accepts a job that follows the event, and one with time slots', () => {
    expect(jobIssue(job(), now)).toBe('')
    expect(jobIssue(job({ slots: [slot()] }), now)).toBe('')
  })

  it('sends no time slots for a job that follows the event, and sorted windows otherwise', () => {
    expect(jobArgs(job({ people: '2' }))).toEqual({ title: 'Cook dinner', peopleNeeded: 2 })
    const args = jobArgs(job({ note: ' Bring a dish ', slots: [slot({ id: 'b', start: '13:00', end: '15:00' }), slot({ id: 'a' })] }))
    expect(args.note).toBe('Bring a dish')
    expect(args.timeSlots).toEqual([
      { startsAt: zonedWallTimeToUtc('2027-01-09', '09:00'), endsAt: zonedWallTimeToUtc('2027-01-09', '11:00') },
      { startsAt: zonedWallTimeToUtc('2027-01-09', '13:00'), endsAt: zonedWallTimeToUtc('2027-01-09', '15:00') },
    ])
  })
})
