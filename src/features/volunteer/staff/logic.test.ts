import { describe, expect, it } from 'vitest'
import { zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import { blankJob, dateRangeLabel, effectiveEndDate, effectiveStartDate, emptyListDraft, endForWeeks, endIsCapped, expectedSpotCount, familiesIssue, jobArgs, jobIssue, listCreateArgs, listStepIssue, listStepProblems, nextMondayKey, parseCount, parseWeeks, previewListSlots, suggestNextSlot, weeksBetween, weeksShown, type JobDraft, type ListContext, type ListDraft } from './logic'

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
    ['ten weeks end on the Sunday of the tenth week', ctx, {}, '2027-03-21'],
    ['follows a picked start date', ctx, { startDate: '2027-02-01' }, '2027-04-11'],
    ['follows How many weeks', ctx, { weeks: '8' }, '2027-03-07'],
    ['falls back to ten weeks while How many weeks is not a number', ctx, { weeks: '' }, '2027-03-21'],
    ['never after the season end', { now, seasonEndDate: '2027-02-28' }, {}, '2027-02-28'],
    ['the season end does not shorten an earlier end', { now, seasonEndDate: '2027-06-30' }, {}, '2027-03-21'],
    ['a typed end date is kept even past the season (the server refuses it)', { now, seasonEndDate: '2027-02-28' }, { endDate: '2027-05-01' }, '2027-05-01'],
  ] as const)('end: %s', (_name, context, change, expected) => expect(effectiveEndDate(draft(change as Partial<ListDraft>), context)).toBe(expected))

  it.each([
    ['inside the season', { now, seasonEndDate: '2027-06-30' }, {}, false],
    ['past the season end', { now, seasonEndDate: '2027-02-28' }, {}, true],
    ['a typed end date is never "capped"', { now, seasonEndDate: '2027-02-28' }, { endDate: '2027-05-01' }, false],
    ['no season end known', ctx, { weeks: '60' }, false],
  ] as const)('capped: %s', (_name, context, change, expected) => expect(endIsCapped(draft(change as Partial<ListDraft>), context)).toBe(expected))
})

describe('How many weeks and the end date follow each other', () => {
  it.each([
    ['one week', '2027-01-11', 1, '2027-01-17'],
    ['eight weeks', '2026-12-21', 8, '2027-02-14'],
    ['sixty weeks', '2027-01-11', 60, '2028-03-05'],
  ])('%s from %s', (_name, start, weeks, end) => {
    expect(endForWeeks(start, weeks)).toBe(end)
    expect(weeksBetween(start, end)).toBe(weeks)
  })

  it.each([
    ['a part week counts as a week', '2027-01-11', '2027-01-18', 2],
    ['the same day is one week', '2027-01-11', '2027-01-11', 1],
    ['an end before the start is none', '2027-01-11', '2027-01-10', 0],
    ['a missing date is none', '2027-01-11', '', 0],
  ])('%s', (_name, start, end, weeks) => expect(weeksBetween(start, end)).toBe(weeks))

  it.each([['8', 8], ['60', 60], ['0', null], ['61', null], ['', null], ['2.5', null]])('parseWeeks %j', (text, expected) => expect(parseWeeks(text)).toBe(expected))

  it('shows what was typed, or the weeks a typed end date covers', () => {
    expect(weeksShown(draft({ weeks: '8' }), ctx)).toBe('8')
    expect(weeksShown(draft({ endDate: '2027-02-14', startDate: '2026-12-21' }), ctx)).toBe('8')
    expect(weeksShown(draft({ endDate: '' }), ctx)).toBe('')
  })
})

describe('previewListSlots', () => {
  it('makes ten weekly spots by default, from the next Monday', () => {
    const preview = previewListSlots(draft(), ctx)
    expect(preview.ok && preview.labels).toHaveLength(10)
    expect(preview.ok && preview.labels[0]).toBe('Week of Mon, Jan 11')
    expect(preview.ok && preview.labels[9]).toBe('Week of Mon, Mar 15')
  })

  it('makes as many weekly spots as How many weeks asks for', () => {
    const preview = previewListSlots(draft({ weeks: '8' }), ctx)
    expect(preview.ok && preview.labels).toHaveLength(8)
    expect(preview.ok && preview.labels[7]).toBe('Week of Mon, Mar 1')
  })

  it('stops at the season end', () => {
    const preview = previewListSlots(draft(), { now, seasonEndDate: '2027-02-07' })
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
    ['no days chosen', { repeat: 'chosenDays', weekdays: [] }, ctx, 'Choose at least one day of the week.', 'days'],
    ['an end date before the start', { endDate: '2027-01-04' }, ctx, 'The end date is before the start date. Choose an end date on or after the start date.', 'endDate'],
    ['a start in the past', { startDate: '2027-01-04', endDate: '2027-02-01' }, ctx, 'The start date has already passed. Choose today or a later date.', 'startDate'],
    ['no spot between the dates', { repeat: 'chosenDays', weekdays: [1], startDate: '2027-01-06', endDate: '2027-01-08' }, ctx, 'No spots fall between those dates. Change the dates or the days you chose and try again.', 'days'],
    ['a first week that has already started', { startDate: '2027-01-05' }, ctx, 'The first week would already have started. Choose a start date from tomorrow on.', 'startDate'],
  ] as const)('says what to change for %s, and which field it is about', (_name, change, context, message, field) => {
    expect(previewListSlots(draft(change as Partial<ListDraft>), context)).toEqual({ ok: false, message, field })
  })

  it('refuses an end date after the season ends', () => {
    const preview = previewListSlots(draft({ endDate: '2027-05-03' }), { now, seasonEndDate: '2027-02-28' })
    expect(!preview.ok && preview.field).toBe('endDate')
    expect(!preview.ok && preview.message).toMatch(/^The end date is after this season ends on February 28, 2027\./)
  })
})

describe('listStepProblems', () => {
  const fields = (step: 'what' | 'when', change: Partial<ListDraft>) => listStepProblems(step, draft(change), ctx).map(problem => problem.field)

  it.each([
    ['What: title, place and note at once', 'what', { title: ' ', place: 'y'.repeat(121), note: 'n'.repeat(501) }, ['title', 'place', 'note']],
    ['What: only the title', 'what', { title: '' }, ['title']],
    ['When: How many weeks and Families per slot at once', 'when', { weeks: '0', families: '0' }, ['weeks', 'families']],
    ['When: no days and half a time window', 'when', { repeat: 'chosenDays', weekdays: [], startTime: '16:00' }, ['days', 'times']],
    ['When: a refused date is listed once, with the field it is about', 'when', { startDate: '2027-01-05' }, ['startDate']],
    ['When: a refused date plus Families per slot', 'when', { startDate: '2027-01-05', families: '99' }, ['startDate', 'families']],
    ['When: an emptied end date is not also run through the preview', 'when', { endDate: '' }, ['endDate']],
    ['When: all good', 'when', {}, []],
  ] as const)('%s', (_name, step, change, expected) => expect(fields(step, change as Partial<ListDraft>)).toEqual(expected))

  it('never lists the same message twice', () => {
    const messages = listStepProblems('when', draft({ repeat: 'chosenDays', weekdays: [], startTime: '18:00', endTime: '16:00', families: '0', weeks: 'x' }), ctx).map(problem => problem.message)
    expect(new Set(messages).size).toBe(messages.length)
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
    ['when', { weeks: '61' }, 'How many weeks must be a whole number from 1 to 60. Change it and try again.'],
    ['when', { families: '0' }, 'Families per slot must be a whole number from 1 to 20. Change it and try again.'],
  ] as const)('%s: %o', (step, change, message) => expect(listStepIssue(step, draft(change as Partial<ListDraft>), ctx)).toBe(message))

  it.each([['what', {}], ['when', {}], ['when', { families: '3' }], ['review', {}]] as const)('accepts a good %s step', (step, change) => {
    expect(listStepIssue(step, draft(change as Partial<ListDraft>), ctx)).toBe('')
  })

  it('checks Families per slot on its own for the edit form', () => {
    expect(familiesIssue({ families: '21' })).not.toBe('')
    expect(familiesIssue({ families: '20' })).toBe('')
  })
})

describe('expectedSpotCount', () => {
  it.each([
    ['weekly, ten weeks', { repeat: 'weekly', weekdays: [], startDate: '2026-12-21', endDate: '2027-02-28' }, 10],
    ['weekly, one week', { repeat: 'weekly', weekdays: [], startDate: '2027-01-11', endDate: '2027-01-17' }, 1],
    ['chosen days', { repeat: 'chosenDays', weekdays: [2, 4], startDate: '2027-01-12', endDate: '2027-01-21' }, 4],
    ['an end before the start', { repeat: 'weekly', weekdays: [], startDate: '2027-01-12', endDate: '2027-01-01' }, null],
    ['missing dates', { repeat: 'weekly', weekdays: [], startDate: null, endDate: null }, null],
  ] as const)('%s', (_name, list, expected) => expect(expectedSpotCount({ ...list, weekdays: [...list.weekdays] })).toBe(expected))
})

describe('date ranges', () => {
  it.each([
    ['inside one year, no year', '2027-01-12', '2027-03-16', false, 'Tue, Jan 12 to Tue, Mar 16'],
    ['across a year end, both years', '2026-12-21', '2027-02-14', false, 'Mon, Dec 21, 2026 to Sun, Feb 14, 2027'],
    ['always with the year on Review', '2027-01-12', '2027-03-16', true, 'Tue, Jan 12, 2027 to Tue, Mar 16, 2027'],
  ])('%s', (_name, start, end, always, expected) => expect(dateRangeLabel(start, end, always)).toBe(expected))
})

describe('listCreateArgs', () => {
  it('sends the defaulted dates and only what the server needs for an Each week list', () => {
    expect(listCreateArgs(draft({ title: '  Snacks   and drinks ', place: 'The build site', families: '2' }), ctx)).toEqual({
      title: 'Snacks and drinks', place: 'The build site', startDate: '2027-01-11', endDate: '2027-03-21', repeat: 'weekly', familiesPerSlot: 2,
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

describe('suggestNextSlot', () => {
  const event = { startsAt: zonedWallTimeToUtc('2027-01-06', '10:00'), endsAt: zonedWallTimeToUtc('2027-01-06', '15:00') }
  const slot = (start: string, end: string, date = '2027-01-06') => ({ id: 's', date, start, end })
  const times = (suggested: { date: string; start: string; end: string }) => [suggested.date, suggested.start, suggested.end]

  it.each([
    ['the first slot is one hour from the event start', [], ['2027-01-06', '10:00', '11:00']],
    ['the next starts where the last ended, same length', [slot('10:00', '11:00')], ['2027-01-06', '11:00', '12:00']],
    ['it keeps a longer length', [slot('10:00', '11:30')], ['2027-01-06', '11:30', '13:00']],
    ['it uses the last slot, not the first', [slot('10:00', '11:00'), slot('12:00', '13:00')], ['2027-01-06', '13:00', '14:00']],
    ['it stops at the event end', [slot('13:30', '14:30')], ['2027-01-06', '14:30', '15:00']],
    ['with no time left it comes back empty to fill in', [slot('14:00', '15:00')], ['2027-01-06', '', '']],
    ['an unfinished slot is skipped', [slot('10:00', '11:00'), slot('', '')], ['2027-01-06', '11:00', '12:00']],
  ])('%s', (_name, slots, expected) => expect(times(suggestNextSlot(event, slots))).toEqual(expected))

  it('stops at midnight on a night event and carries on the next day', () => {
    const night = { startsAt: zonedWallTimeToUtc('2027-01-06', '22:00'), endsAt: zonedWallTimeToUtc('2027-01-07', '08:00') }
    const first = suggestNextSlot(night, [])
    expect(times(first)).toEqual(['2027-01-06', '22:00', '23:00'])
    expect(times(suggestNextSlot(night, [first]))).toEqual(['2027-01-06', '23:00', '23:59'])
  })

  it('is one hour or the whole event, whichever is shorter', () => {
    expect(times(suggestNextSlot({ startsAt: zonedWallTimeToUtc('2027-01-06', '10:00'), endsAt: zonedWallTimeToUtc('2027-01-06', '10:30') }, []))).toEqual(['2027-01-06', '10:00', '10:30'])
  })

  it('is empty when the event is not known', () => expect(times(suggestNextSlot(null, []))).toEqual(['', '', '']))
})
