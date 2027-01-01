import { describe, expect, it } from 'vitest'
import { parseChicagoInput } from '../../../lib/chicago-time'
import { WINDOW_DAYS } from '../../../../convex/lib/seriesGenerate'
import { seriesCreateArgs } from '../series-support'
import { ADDED_AHEAD_DAYS, someOnlyText, laterText, notifyLines, invitesMentors, startHint, chooseType, checkRows, createLabel, dateRange, eventArgs, firstMeetingDate, firstOccurrence, helpJobs, isPast, initialAnswers, problems, read, seasonEndDate, serverProblem, shortWarning, steps, whenText, type Answers, type Context, type MentorContext } from './answers'

// Today is Thursday, Dec 31, 2026. 2027 kickoff is Saturday, Jan 9: Tuesday is the regular day before it, Monday from it.
const NOW = parseChicagoInput('2026-12-31T10:00')
const coach: Context = { role: 'coach', backend: 'new', year: 2027, now: NOW }
const lead: Context = { ...coach, role: 'travelLead' }
const mentor: Context = { ...coach, role: 'mentor', backend: 'old' }
const old: Context = { ...coach, backend: 'old' }
const mentors: MentorContext = { options: [{ id: 'm1', name: 'Sam Rivers', subteams: ['Build'] }], available: true, unavailableMessage: 'unavailable' }
const at = (input: string) => parseChicagoInput(input)

const answers = (patch: Partial<Answers> = {}): Answers => ({ ...initialAnswers(), ...patch })
const args = (patch: Partial<Answers>, ctx: Context = coach) => eventArgs(read(answers(patch), ctx), mentors.options)
const found = (patch: Partial<Answers>, ctx: Context = coach) => problems(read(answers(patch), ctx), mentors).map(issue => [issue.screen, issue.field])
const on = (date: string, patch: Partial<Answers> = {}): Partial<Answers> => ({ startDate: date, ...patch })
const weekly = (weekdays: number[], patch: Partial<Answers['repeat']> = {}) => ({ ...initialAnswers().repeat, repeats: true, weekdays: weekdays as Answers['repeat']['weekdays'], ...patch })
const competition: Partial<Answers> = { type: 'Competition', name: 'Lake Invitational', startDate: '2027-03-04', startTime: '15:00', endDate: '2027-03-06', endTime: '20:00', destination: 'Lake Arena', travel: 'Charter Bus', fee: '0' }

/** What today's form sends for a plain team meeting at our shop. */
const plainMeeting = {
  name: 'Team meeting', type: 'Team', startsAt: at('2026-12-31T18:00'), endsAt: at('2026-12-31T20:00'), destination: 'On site', travel: 'On site', overnight: false, roomingEnabled: false, onsite: true,
  feeCents: 0, locationType: 'inPerson', signupMode: 'open', audienceKind: 'everyone', mandatory: false, allowWithdrawal: true, permissionRequired: false, firstRequired: false,
  requirements: [], mediaSupportRequested: false, calendarChoice: { kind: 'create' },
}

describe('a team meeting', () => {
  it('starts on Team meeting, today at 6 to 8 PM, with two screens', () => {
    const view = read(initialAnswers(), coach)
    expect([view.type, view.name, view.start, view.end, view.where]).toEqual(['Team', 'Team meeting', '2026-12-31T18:00', '2026-12-31T20:00', 'shop'])
    expect(steps(view, false)).toEqual(['basics', 'check'])
    expect(problems(view, mentors)).toEqual([])
  })

  it('sends what today’s form sends, plus the Attendance answer', () => {
    expect(args({})).toEqual({ ...plainMeeting, countsRequired: false })
  })

  it('starts on tomorrow once today’s meeting time has passed', () => {
    expect(firstMeetingDate(at('2026-12-31T19:00'))).toBe('2027-01-01')
    expect(firstMeetingDate(at('2026-12-31T17:59'))).toBe('2026-12-31')
  })

  it('leaves the Attendance answer out on a backend that does not save it, and keeps today’s Team Calendar start', () => {
    expect(args({}, old)).toEqual(plainMeeting)
    expect(args(on('2027-01-05'), old)).toMatchObject({ calendarChoice: { kind: 'none' } })
    expect(args(on('2027-01-05'), old)).not.toHaveProperty('countsRequired')
    expect(read(answers(on('2027-01-05')), old).attendance).toBe('none')
  })

  it.each([
    ['Tuesday before kickoff', '2027-01-05', true],
    ['Monday before kickoff', '2027-01-04', false],
    ['Monday from kickoff', '2027-01-11', true],
    ['Tuesday from kickoff', '2027-01-12', false],
    ['another day', '2027-01-07', false],
  ])('starts Attendance for a meeting on %s', (_label, date, required) => {
    expect(args(on(date))).toMatchObject({ countsRequired: required, calendarChoice: { kind: 'create' } })
  })

  it('keeps an Attendance answer chosen by hand when the day changes', () => {
    expect(args(on('2027-01-07', { required: true }))).toMatchObject({ countsRequired: true })
    expect(args(on('2027-01-05', { required: false }))).toMatchObject({ countsRequired: false })
  })

  it('warns when a Required meeting is planned for 1 hour or less', () => {
    expect(shortWarning(read(answers({ required: true, endTime: '19:00' }), coach))).toContain('This meeting is planned for 1 hour or less.')
    expect(shortWarning(read(answers({ required: false, endTime: '19:00' }), coach))).toBe('')
    expect(shortWarning(read(answers({ required: true }), coach))).toBe('')
  })

  it('does not ask a Travel Lead about Attendance, sends nothing and leaves a whole-team meeting on a regular day off Team Calendar', () => {
    const view = read(answers(on('2027-01-05')), lead)
    expect(view.attendance).toBe('coachOnly')
    expect(eventArgs(view, [])).not.toHaveProperty('countsRequired')
    expect([view.calendar, view.calendarOff]).toEqual(['none', 'Tuesday'])
    expect(read(answers(on('2027-01-07')), lead).calendar).toBe('create')
  })

  it('never lets a Travel Lead sign Travel Team up', () => {
    const view = read(answers({ who: { travelTeam: true, audience: { kind: 'everyone', subteams: [], studentIds: [], required: false } } }), lead)
    expect(view.travelTeam).toBe(false)
    expect(read(answers(competition), lead).travelTeam).toBe(false)
  })

  it.each([
    ['subteams', { kind: 'subteams' as const, subteams: ['Programming'], studentIds: [], required: false }, { audienceKind: 'subteams', audienceSubteams: ['Programming'] }],
    ['specific students', { kind: 'students' as const, subteams: [], studentIds: ['s1'], required: true }, { audienceKind: 'students', audienceStudentIds: ['s1'], mandatory: true, allowWithdrawal: false }],
  ])('for %s has no Required choice and starts on Team Calendar on any day', (_label, audience, sent) => {
    const view = read(answers(on('2027-01-05', { who: { travelTeam: false, audience } })), coach)
    expect(view.attendance).toBe('someOnly')
    expect(eventArgs(view, [])).toMatchObject({ ...sent, calendarChoice: { kind: 'create' } })
    expect(eventArgs(view, [])).not.toHaveProperty('countsRequired')
  })

  it.each([[{ name: 'Outreach planning' }], [{ parts: { outreach: true } }]])('can’t make Outreach Required (%o)', patch => {
    const view = read(answers(on('2027-01-05', { required: true, ...patch })), coach)
    expect(view.attendance).toBe('outreach')
    expect(eventArgs(view, [])).toMatchObject({ countsRequired: false })
  })

  it('keeps Travel Team, Mentors only, the participant limit and mentor invitations', () => {
    const audience = { kind: 'everyone' as const, subteams: [], studentIds: [], required: false }
    expect(args({ who: { travelTeam: true, audience } })).toMatchObject({ signupMode: 'assigned', assignmentScope: 'travelTeam', allowWithdrawal: false })
    expect(args({ who: { travelTeam: false, audience: { ...audience, kind: 'mentors' } }, mentors: { mentorIds: ['m1'], includeSubteamMentors: false } })).toMatchObject({ audienceKind: 'mentorsOnly', mandatory: false, mentorInviteUserIds: ['m1'] })
    expect(args({ capacity: '12' })).toMatchObject({ capacity: 12 })
    expect(args({ capacity: '12', who: { travelTeam: false, audience: { ...audience, required: true } } })).not.toHaveProperty('capacity')
    expect(found({ capacity: '1.5' })).toEqual([['who', 'event-capacity']])
    expect(found({ who: { travelTeam: false, audience: { ...audience, kind: 'mentors' } } })).toEqual([['who', 'event-mentors-mentors']])
    expect(found({ who: { travelTeam: false, audience: { ...audience, kind: 'subteams' } } })).toEqual([['who', 'event-audience-subteams']])
  })

  it('somewhere else asks for the place and adds the Travel screen', () => {
    const view = read(answers({ where: 'elsewhere' }), coach)
    expect(steps(view, false)).toEqual(['basics', 'travel', 'check'])
    expect(problems(view, mentors).map(issue => [issue.screen, issue.field])).toEqual([['where', 'event-destination'], ['travel', 'event-travel']])
    expect(args({ where: 'elsewhere', destination: ' Town Library ', travel: 'Team Carpool' })).toMatchObject({ destination: 'Town Library', travel: 'Team Carpool' })
    expect(args({ where: 'elsewhere', destination: 'Town Library', travel: 'Team Carpool' })).not.toHaveProperty('onsite')
  })

  it('in Discord needs no travel or permission form', () => {
    const view = read(answers({ where: 'virtual', parts: { permission: true } }), coach)
    expect(eventArgs(view, [])).toMatchObject({ destination: 'Virtual (Discord)', travel: 'None', locationType: 'virtual', permissionRequired: false })
    expect(eventArgs(view, [])).not.toHaveProperty('onsite')
  })

  it('can end on a later day', () => {
    expect(args({ endDate: '2027-01-01', endTime: '08:00' })).toMatchObject({ endsAt: at('2027-01-01T08:00') })
  })

  it('points out a time that has already passed, without refusing it', () => {
    expect(isPast(read(answers(on('2026-12-30')), coach))).toBe(true)
    expect(isPast(read(initialAnswers(), coach))).toBe(false)
    expect(found(on('2026-12-30'))).toEqual([])
    expect(found(on('2027-02-30'))).toEqual([['basics', 'event-start']])
  })

  it('does not let a Travel Lead require signup for a group', () => {
    expect(found({ who: { travelTeam: false, audience: { kind: 'subteams', subteams: ['Programming'], studentIds: [], required: true } } }, lead)).toEqual([['who', 'event-audience-required']])
  })

  it('checks the name and the times', () => {
    expect(found({ name: ' ' })).toEqual([['basics', 'event-name']])
    expect(found({ startTime: '' })).toEqual([['basics', 'event-start']])
    expect(found({ endTime: '17:00' })).toEqual([['basics', 'event-end']])
  })
})

describe('a repeating meeting', () => {
  const mondays = (patch: Partial<Answers> = {}) => answers(on('2027-01-11', { repeat: weekly([1]), ...patch }))

  it.each([
    ['2026-11-03', '2027-05-31'],
    ['2027-01-15', '2027-05-31'],
    ['2027-05-31', '2027-05-31'],
    ['2027-06-01', '2028-05-31'],
    ['2027-07-31', '2028-05-31'],
  ])('a series starting %s ends at season end %s', (date, expected) => {
    expect(seasonEndDate(date)).toBe(expected)
  })

  it('refuses a season or a last date that makes too many meetings, on that choice', () => {
    expect(found(on('2027-01-11', { repeat: weekly([1, 2, 3, 4, 5, 6]) }))).toEqual([['basics', 'event-repeat-ends']])
    expect(found(on('2027-01-11', { repeat: weekly([1], { ends: 'onDate' }), seasonEnd: false }))).toEqual([['basics', 'event-repeat-end-date']])
    expect(found(on('2027-01-11', { repeat: weekly([1], { ends: 'onDate', endDate: '2027-01-04' }), seasonEnd: false }))).toEqual([['basics', 'event-repeat-end-date']])
  })

  it('shows the years when the meetings span two', () => {
    expect(dateRange(['2026-11-03', '2027-05-25'])).toBe('Nov 3, 2026 – May 25, 2027')
    expect(dateRange(['2026-11-03'])).toBe('Nov 3')
  })

  it('ends at season end (May 31) unless another end is chosen', () => {
    const view = read(mondays(), coach)
    expect([view.dates.length, view.dates.at(-1)]).toEqual([21, '2027-05-31'])
    expect(whenText(view)).toBe('Mondays, Jan 11 – May 31 · 6:00 – 8:00 PM')
    expect(createLabel(view)).toBe('Create 21 meetings')
  })

  it('stays off Team Calendar and starts Required only when every meeting is on the regular day', () => {
    const view = read(mondays(), coach)
    expect([view.required, view.calendar]).toEqual([true, 'none'])
    expect(read(mondays({ repeat: weekly([1, 3]) }), coach).required).toBe(false)
    // Tuesdays run past kickoff, when the regular day becomes Monday.
    expect(read(answers(on('2027-01-05', { repeat: weekly([2]) })), coach).required).toBe(false)
    expect(read(answers(on('2027-01-05', { repeat: weekly([2], { count: 1 }), seasonEnd: false })), coach).required).toBe(true)
  })

  it('sends the series today’s form sends, with the Attendance answer', () => {
    const view = read(mondays({ startDate: '2027-01-07' }), coach)
    const occurrence = firstOccurrence(view)
    expect(occurrence.startInput).toBe('2027-01-11T18:00')
    expect(seriesCreateArgs(eventArgs(view, []), view.repeat, occurrence.startInput)).toEqual({
      name: 'Team meeting', type: 'Team', destination: 'On site', travel: 'On site', overnight: false, roomingEnabled: false, onsite: true, feeCents: 0, signupMode: 'open', allowWithdrawal: true,
      permissionRequired: false, firstRequired: false, mediaSupportRequested: false, audienceKind: 'everyone', mandatory: false, locationType: 'inPerson', addToCalendar: false, countsRequired: true,
      rule: { startDate: '2027-01-11', weekdays: [1], intervalWeeks: 1, localStartTime: '18:00', durationMinutes: 120, untilDate: '2027-05-31' },
    })
  })

  it('keeps every 2 weeks, a last date, a number of meetings and adding to Team Calendar', () => {
    const view = read(mondays({ repeat: weekly([1], { intervalWeeks: 2, count: 4 }), seasonEnd: false, calendar: 'create' }), coach)
    expect(seriesCreateArgs(eventArgs(view, []), view.repeat, firstOccurrence(view).startInput)).toMatchObject({ addToCalendar: true, rule: { intervalWeeks: 2, count: 4 } })
    const dated = read(mondays({ repeat: weekly([1], { ends: 'onDate', endDate: '2027-02-01' }), seasonEnd: false }), coach)
    expect(seriesCreateArgs(eventArgs(dated, []), dated.repeat, firstOccurrence(dated).startInput).rule).toMatchObject({ untilDate: '2027-02-01' })
    expect(whenText(view)).toBe('Repeats every 2 weeks on Monday · Jan 11 – Feb 22 · 6:00 – 8:00 PM')
  })

  it('leaves the Attendance answer out on the old backend', () => {
    const view = read(mondays(), old)
    expect(seriesCreateArgs(eventArgs(view, []), view.repeat, firstOccurrence(view).startInput)).not.toHaveProperty('countsRequired')
  })

  it('checks the days and the end, and refuses what a series can’t have', () => {
    expect(found({ repeat: weekly([]), daysTapped: true })).toEqual([['basics', 'event-repeat-days']])
    expect(found({ repeat: weekly([1], { count: 0 }), seasonEnd: false })).toEqual([['basics', 'event-repeat-count']])
    expect(found({ repeat: weekly([1]), who: { travelTeam: true, audience: { kind: 'everyone', subteams: [], studentIds: [], required: false } } })).toEqual([['who', 'event-who']])
    expect(found({ repeat: weekly([1]), parts: { slots: true } })).toEqual([['needs', 'new-event-needs']])
    expect(found({ repeat: weekly([1]), calendar: 'gcal-1' })).toEqual([['calendar', 'event-calendar']])
  })

  it('has no time slots ticked for a repeating fundraiser', () => {
    expect(read(answers({ type: 'Fundraiser', repeat: weekly([6]) }), coach).parts.slots).toBe(false)
  })
})

describe('the other types', () => {
  it('start empty, somewhere else or at the shop, with today’s ticks', () => {
    const view = read(chooseType(initialAnswers(), 'Competition', coach), coach)
    expect([view.name, view.start, view.where, view.travelTeam]).toEqual(['', '', 'elsewhere', true])
    expect(view.parts).toMatchObject({ permission: true, first: true, travel: true, fee: true, slots: false })
    expect(steps(view, false)).toEqual(['basics', 'who', 'needs', 'travel', 'fee', 'check'])
    expect(read(answers({ type: 'Outreach' }), coach).parts).toMatchObject({ permission: true, first: true, fee: false, slots: false })
    const fundraiser = read(answers({ type: 'Fundraiser' }), coach)
    expect([fundraiser.where, fundraiser.parts.slots, fundraiser.parts.permission]).toEqual(['shop', true, false])
  })

  it('keeps a date and name already entered when the type changes', () => {
    const next = chooseType(answers({ name: 'Kickoff watch', startDate: '2027-01-09' }), 'Outreach', coach)
    expect([read(next, coach).name, read(next, coach).start, read(next, coach).end]).toEqual(['Kickoff watch', '2027-01-09T18:00', '2027-01-09T20:00'])
    expect(read(chooseType(next, 'Team', coach), coach).a.endDate).toBeNull()
  })

  it('leaves an end not filled in yet to the meeting’s own start when going back to Team meeting', () => {
    const started = { ...chooseType(initialAnswers(), 'Competition', coach), startDate: '2027-01-09', startTime: '09:00' }
    const view = read(chooseType(started, 'Team', coach), coach)
    expect([view.start, view.end, view.a.endDate]).toEqual(['2027-01-09T09:00', '2027-01-09T20:00', null])
  })

  it('sends a travel competition as today’s form does, saving Not required', () => {
    expect(args({ ...competition, fee: '150', overnight: true, rooming: true, roomDeadline: '2027-02-12T18:00' })).toEqual({
      name: 'Lake Invitational', type: 'Competition', startsAt: at('2027-03-04T15:00'), endsAt: at('2027-03-06T20:00'), destination: 'Lake Arena', travel: 'Charter Bus', overnight: true, roomingEnabled: true,
      roomDeadline: at('2027-02-12T18:00'), feeCents: 15000, locationType: 'inPerson', signupMode: 'assigned', assignmentScope: 'travelTeam', allowWithdrawal: false, permissionRequired: true, firstRequired: true,
      requirements: [], mediaSupportRequested: false, calendarChoice: { kind: 'create' }, countsRequired: false,
    })
  })

  it.each(['Competition', 'Outreach', 'Fundraiser'] as const)('a Coach’s %s saves Not required, a Travel Lead’s sends nothing', type => {
    expect(args({ ...competition, type })).toMatchObject({ type, countsRequired: false })
    expect(args({ ...competition, type }, lead)).not.toHaveProperty('countsRequired')
    expect(args({ ...competition, type }, old)).not.toHaveProperty('countsRequired')
  })

  it('unticked parts are not sent, and unticked Travel means families drive', () => {
    const sent = args({ ...competition, fee: '150', overnight: true, parts: { travel: false, fee: false, permission: false } })
    expect(sent).toMatchObject({ travel: 'Provide your Own', overnight: false, roomingEnabled: false, feeCents: 0, permissionRequired: false, firstRequired: true })
    expect(found({ ...competition, travel: '', parts: { travel: false } })).toEqual([])
    expect(found({ ...competition, travel: '' })).toEqual([['travel', 'event-travel']])
  })

  it('keeps shifts, questions, things students must do, Media and Outreach', () => {
    const shift = { shiftId: 'slot-1', label: ' Setup ', startsAt: at('2027-03-04T15:00'), endsAt: at('2027-03-04T17:00'), capacity: 4 }
    const question = { id: 'q1', kind: 'shortText' as const, prompt: ' Shirt size ', options: [], required: true }
    const requirement = { id: 'r1', label: 'Waiver', instructions: '', url: '', dueAt: '' }
    const patch: Partial<Answers> = { ...competition, shifts: [shift], questions: [question], requirements: [requirement], parts: { slots: true, questions: true, requirements: true, media: true, outreach: true, first: false } }
    expect(args(patch)).toMatchObject({
      shiftsEnabled: true, shifts: [{ label: 'Setup', startsAt: shift.startsAt, endsAt: shift.endsAt, capacity: 4 }], maxShiftsPerStudent: 1, minShiftsPerStudent: 1,
      questions: [{ kind: 'shortText', prompt: 'Shirt size', required: true }], requirements: [{ key: 'waiver', label: 'Waiver' }], mediaSupportRequested: true, isOutreach: true,
    })
    expect(steps(read(answers(patch), coach), false)).toEqual(['basics', 'who', 'needs', 'slots', 'travel', 'fee', 'questions', 'requirements', 'check'])
    const off = args({ ...patch, parts: { slots: false } })
    expect(off.requirements).toEqual([])
    expect(off).not.toHaveProperty('questions')
    expect(off).not.toHaveProperty('shiftsEnabled')
  })

  it('checks the fee, shift limits, drafts and volunteer jobs only while ticked', () => {
    expect(found({ ...competition, fee: '-1' })).toEqual([['fee', 'event-fee']])
    expect(found({ ...competition, fee: '-1', parts: { fee: false } })).toEqual([])
    expect(found({ ...competition, minShifts: '3', maxShifts: '2', parts: { slots: true } })[0][0]).toBe('slots')
    const blankQuestion = { id: 'q1', kind: 'shortText' as const, prompt: '', options: [], required: true }
    expect(found({ ...competition, questions: [blankQuestion], parts: { questions: true } })).toEqual([['questions', 'new-event-question-q1']])
    expect(found({ ...competition, questions: [blankQuestion] })).toEqual([])
    const job = { id: 'j1', title: '', note: '', people: '1', slots: [] }
    expect(found({ ...competition, jobs: [job], parts: { help: true } })).toEqual([['help', 'new-event-help']])
    expect(found({ ...competition, jobs: [job] })).toEqual([])
  })

  it('connects a matching Team Calendar entry instead of making one', () => {
    expect(args({ ...competition, destination: '', calendar: 'gcal-1' })).toMatchObject({ calendarChoice: { kind: 'link', eventId: 'gcal-1' } })
    expect(found({ ...competition, destination: '', calendar: 'gcal-1' })).toEqual([])
  })

  it.each(['Competition', 'Outreach', 'Fundraiser'] as const)('a %s for Everyone can still repeat', type => {
    const everyone = { travelTeam: false, audience: { kind: 'everyone' as const, subteams: [], studentIds: [], required: false } }
    const patch: Partial<Answers> = { ...competition, type, who: everyone, endDate: '2027-03-04', repeat: weekly([4], { ends: 'afterCount', count: 3 }), parts: { slots: false } }
    const view = read(answers(patch), coach)
    expect(found(patch)).toEqual([])
    expect(createLabel(view)).toContain('Create 3 events')
    expect(seriesCreateArgs(args(patch), view.repeat, firstOccurrence(view).startInput)).toMatchObject({
      type, addToCalendar: false, countsRequired: false, rule: { intervalWeeks: 1, weekdays: [4], count: 3 },
    })
  })

  it('adds volunteer jobs only while Help needed is ticked on a one-time event', () => {
    const jobs = [{ id: 'j1', title: 'Snacks', note: '', people: '2', slots: [] }]
    expect(helpJobs(read(answers({ ...competition, jobs, parts: { help: true } }), coach))).toEqual(jobs)
    expect(helpJobs(read(answers({ ...competition, jobs }), coach))).toEqual([])
    expect(helpJobs(read(answers({ ...competition, jobs, parts: { help: true }, repeat: weekly([4], { count: 2 }) }), coach))).toEqual([])
  })

  it('a meeting that needs more gets only the ticked screens', () => {
    const view = read(answers({ parts: { fee: true, help: true } }), coach)
    expect(steps(view, true)).toEqual(['basics', 'needs', 'fee', 'help', 'check'])
  })
})

describe('a Mentor’s meeting', () => {
  it('is Basics then Check and create, with no parts, Required choice or Travel Team', () => {
    const view = read(answers({ type: 'Competition', parts: { fee: true }, who: { travelTeam: true, audience: { kind: 'everyone', subteams: [], studentIds: [], required: false } } }), mentor)
    expect([view.type, view.travelTeam, view.attendance, view.parts.fee, view.helpAvailable]).toEqual(['Team', false, 'none', false, false])
    expect(steps(view, true)).toEqual(['basics', 'check'])
  })

  it('keeps today’s Team Calendar start', () => {
    expect(read(answers(on('2027-01-05')), mentor).calendar).toBe('none')
    expect(read(answers(on('2027-01-07')), mentor).calendar).toBe('create')
  })
})

describe('Check and create', () => {
  const lines = (patch: Partial<Answers>, ctx: Context = coach) => {
    const { about, more } = checkRows(read(answers(patch), ctx), { mentorText: '' })
    return Object.fromEntries([...about, ...more].map(row => [row.key, row.value]))
  }

  it('lists a plain meeting in a few lines', () => {
    expect(lines(on('2027-01-07'))).toEqual({ event: 'Team meeting · Thu, Jan 7 · 6:00 – 8:00 PM', who: 'Everyone', signup: 'Students choose', where: 'At our shop', calendar: 'Will be added to Team Calendar' })
  })

  it('says what a competition needs', () => {
    expect(lines({ ...competition, fee: '150', overnight: true, rooming: true, roomDeadline: '2027-02-12T18:00' })).toMatchObject({
      event: 'Lake Invitational · Thu, Mar 4 · 3:00 PM – Sat, Mar 6 · 8:00 PM', who: 'Travel Team', signup: 'Signed up automatically', where: 'Lake Arena', calendar: 'Will be added to Team Calendar',
      forms: 'On · FIRST registration required', travel: 'Charter Bus · overnight · rooms by Fri, Feb 12', fee: '$150.00',
    })
  })

  it('says why help is not added to a repeating event', () => {
    const job = { id: 'j1', title: 'Snacks', note: '', people: '2', slots: [] }
    expect(lines({ repeat: weekly([1]), jobs: [job], parts: { help: true } }).help).toContain('repeat')
    expect(lines({ jobs: [job], parts: { help: true } })).toHaveProperty('help')
  })

  it('names the final button after what it does', () => {
    expect(createLabel(read(initialAnswers(), coach))).toBe('Create meeting')
    expect(createLabel(read(answers(competition), coach))).toBe('Create event and sign up students')
  })

  it('sends a server refusal to the screen that fixes it, and a Required refusal stays on Check and create', () => {
    const view = read(answers(competition), coach)
    expect(serverProblem('"Lake Invitational" is an Outreach meeting. Nothing was created. Choose Not required, then try again.', view)).toBeNull()
    expect(serverProblem('The fee must be a whole number of cents.', view)).toEqual({ screen: 'fee', field: 'event-fee' })
    expect(serverProblem('Choose who the event is for.', view)).toEqual({ screen: 'who', field: 'event-who' })
    expect(serverProblem('The Calendar entry is already connected.', read(initialAnswers(), coach))).toEqual({ screen: 'calendar', field: 'event-calendar' })
  })
})

const repeatOn = () => ({ ...initialAnswers().repeat, repeats: true })
const everyoneRequired = { kind: 'everyone' as const, subteams: [], studentIds: [], required: false }
const slot = { shiftId: 'slot-1', label: 'Setup', startsAt: at('2027-01-09T09:00'), endsAt: at('2027-01-09T11:00'), capacity: 4 }

describe('the days a repeating event starts on', () => {
  it.each([['2027-01-07', 4], ['2027-01-08', 5]])('follow the start date %s until a day is tapped', (date, weekday) => {
    const view = read(answers(on(date, { repeat: repeatOn() })), coach)
    expect([view.repeat.weekdays, view.daysPreset]).toEqual([[weekday], true])
  })

  it('stay as tapped, even when every day is tapped off', () => {
    expect(read(answers(on('2027-01-07', { repeat: weekly([1]), daysTapped: true })), coach).repeat.weekdays).toEqual([1])
    expect(found(on('2027-01-07', { repeat: weekly([]), daysTapped: true }))).toEqual([['basics', 'event-repeat-days']])
  })
})

describe('why Attendance starts where it does', () => {
  const hint = (patch: Partial<Answers>) => startHint(read(answers(patch), coach))

  it.each<[string, Partial<Answers>, string | null]>([
    ['the regular day', on('2027-01-05'), 'Starts on Required because this is the regular meeting day.'],
    ['another day', on('2027-01-07'), 'Starts on Not required. Only the regular meeting day (Tuesday before kickoff, Monday from kickoff) starts on Required.'],
    ['a series on some regular days', on('2027-01-11', { repeat: weekly([1, 3]), daysTapped: true }), 'Starts on Not required because only some of these dates are the regular meeting day.'],
    ['the starting answer tapped again', on('2027-01-05', { required: true }), 'Starts on Required because this is the regular meeting day.'],
    ['Not required chosen on the regular day', on('2027-01-05', { required: false }), null],
    ['Required chosen on another day', on('2027-01-07', { required: true }), null],
  ])('%s', (_label, patch, words) => {
    expect(hint(patch)).toBe(words)
  })
})

describe('a meeting that counts without a Coach’s choice', () => {
  // Tuesday, Jan 5 is the regular day; a meeting for everyone on Team Calendar that day counts (convex/lib/requiredChoice.ts).
  it.each<[string, Context, Partial<Answers>, string]>([
    ['a Travel Lead’s meeting put on Team Calendar', lead, on('2027-01-05', { calendar: 'create' }), 'counts'],
    ['a Travel Lead’s meeting connected to an entry', lead, on('2027-01-05', { calendar: 'gcal-1' }), 'counts'],
    ['the same meeting left off', lead, on('2027-01-05'), 'coachOnly'],
    ['another day', lead, on('2027-01-07'), 'coachOnly'],
    ['a Travel Lead’s competition that starts on a Tuesday', lead, { ...competition, startDate: '2027-02-09', endDate: '2027-02-09', who: { travelTeam: false, audience: everyoneRequired } }, 'none'],
    ['a Travel Lead’s competition that starts on a Monday', lead, { ...competition, startDate: '2027-02-08', endDate: '2027-02-08', who: { travelTeam: false, audience: everyoneRequired } }, 'counts'],
    ['a Travel Lead’s outreach', lead, { ...competition, type: 'Outreach', startDate: '2027-02-08', endDate: '2027-02-08', who: { travelTeam: false, audience: everyoneRequired } }, 'none'],
    ['a Mentor’s meeting added to Team Calendar', mentor, on('2027-01-05', { calendar: 'create' }), 'counts'],
    ['a Mentor’s meeting left off', mentor, on('2027-01-05'), 'none'],
    ['a Mentor’s repeating meeting, which is never added', mentor, on('2027-01-05', { repeat: weekly([2]), calendar: 'create' }), 'none'],
  ])('%s', (_label, ctx, patch, attendance) => {
    expect(read(answers(patch), ctx).attendance).toBe(attendance)
  })

  it('says only some dates count when only some of a series are on the regular day', () => {
    const view = read(answers(on('2027-01-11', { repeat: weekly([1, 3]), daysTapped: true, calendar: 'create' })), lead)
    expect([view.attendance, view.counts]).toEqual(['counts', 'some'])
  })

  it('holds the answer for a Coach whose check failed', () => {
    expect(read(initialAnswers(), { ...coach, backend: 'failed' }).attendance).toBe('failed')
  })

  // Only a Coach has an Attendance choice to lose, so nobody else waits for the check.
  it.each(['checking', 'old', 'failed', 'skipped'] as const)('tells a Travel Lead what will count while the backend is %s', backend => {
    const attendance = (patch: Partial<Answers>) => read(answers(patch), { ...lead, backend }).attendance
    expect([attendance(on('2027-01-05', { calendar: 'create' })), attendance(on('2027-01-07'))]).toEqual(['counts', 'none'])
  })

  // After "Go on without it" nothing about attendance is sent, so the backend's calendar rule decides.
  it.each<[string, Partial<Answers>, 'all' | 'some' | null]>([
    ['the regular day, on Team Calendar', on('2027-01-05', { calendar: 'create' }), 'all'],
    ['another day', on('2027-01-07'), null],
    ['left off Team Calendar', on('2027-01-05', { calendar: 'none' }), null],
    ['some of a series', on('2027-01-11', { repeat: weekly([1, 3]), daysTapped: true, calendar: 'create' }), 'some'],
  ])('tells a Coach who went on without the choice what will count: %s', (_label, patch, counts) => {
    const view = read(answers(patch), { ...coach, backend: 'skipped' })
    expect([view.attendance, view.counts]).toEqual(['skipped', counts])
    expect(eventArgs(view, [])).not.toHaveProperty('countsRequired')
  })
})

describe('the event fee', () => {
  it('starts empty, so a competition asks for it', () => {
    const view = read(chooseType(initialAnswers(), 'Competition', coach), coach)
    expect([view.parts.fee, view.a.fee]).toEqual([true, ''])
    expect(found({ ...competition, fee: '' })).toEqual([['fee', 'event-fee']])
    expect(found({ ...competition, fee: '0' })).toEqual([])
  })

  it('stays ticked and sent when the type changes after it was typed', () => {
    const typed = answers({ ...competition, fee: '150' })
    for (const type of ['Team', 'Outreach', 'Fundraiser'] as const) {
      const view = read(chooseType(typed, type, coach), coach)
      expect([type, view.parts.fee, eventArgs(view, []).feeCents]).toEqual([type, true, 15000])
    }
  })

  it('is left out when unticked by hand', () => {
    expect(args({ ...competition, fee: '150', parts: { fee: false } })).toMatchObject({ feeCents: 0 })
  })
})

describe('time slots already added', () => {
  it.each<[string, Partial<Answers>]>([
    ['repeating is turned on', { type: 'Fundraiser', repeat: weekly([6]) }],
    ['the type changes', { type: 'Outreach' }],
    ['a meeting is chosen', { type: 'Team' }],
  ])('stay ticked when %s', (_label, patch) => {
    expect(read(answers({ shifts: [slot], ...patch }), coach).parts.slots).toBe(true)
  })

  it('are explained on a repeating event, not dropped', () => {
    expect(problems(read(answers({ type: 'Fundraiser', repeat: weekly([6]), shifts: [slot] }), coach), mentors).map(problem => problem.message).join(' ')).toContain('Repeating meetings can’t have time slots')
  })
})

describe('why a meeting for some people has no Required choice', () => {
  const SUBTEAMS = 'Meetings for certain subteams count toward subteam attendance, not the 80% goal.'
  const SHORT = 'Subteam meetings under 45 minutes don’t count toward subteam attendance.'
  const OTHERS = 'Only a meeting for everyone can be Required. This one doesn’t count toward the team’s 80% goal.'
  const subteams = { kind: 'subteams' as const, subteams: ['Programming'], studentIds: [], required: false }
  const of = (audience: NonNullable<Answers['who']>['audience'], travelTeam = false) => ({ who: { travelTeam, audience } })

  it.each<[string, Partial<Answers>, string[]]>([
    ['certain subteams', of(subteams), [SUBTEAMS]],
    ['certain subteams for 45 minutes', { ...of(subteams), endTime: '18:45' }, [SUBTEAMS]],
    ['certain subteams for less than 45 minutes', { ...of(subteams), endTime: '18:44' }, [SUBTEAMS, SHORT]],
    ['certain subteams with no end yet', { ...of(subteams), endTime: '' }, [SUBTEAMS]],
    ['specific students', of({ kind: 'students', subteams: [], studentIds: ['s1'], required: false }), [OTHERS]],
    ['Mentors only', of({ kind: 'mentors', subteams: [], studentIds: [], required: false }), [OTHERS]],
    ['Travel Team, for a short time', { ...of(subteams, true), endTime: '18:30' }, [OTHERS]],
  ])('says what is true for %s', (_label, patch, lines) => {
    const view = read(answers(patch), coach)
    expect([view.attendance, someOnlyText(view)]).toEqual(['someOnly', lines.join(' ')])
  })
})

describe('Team Calendar when Google already lists the time', () => {
  const calendarProblem = (patch: Partial<Answers>, matches: number, ctx: Context = coach) => problems(read(answers(patch), ctx), mentors, matches).filter(problem => problem.field === 'event-calendar').length

  it('asks for a choice, and accepts any answer', () => {
    expect(calendarProblem({}, 1)).toBe(1)
    expect(calendarProblem({ calendar: 'create' }, 1)).toBe(0)
    expect(calendarProblem({ calendar: 'none' }, 1)).toBe(0)
    expect(calendarProblem({}, 0)).toBe(0)
    expect(calendarProblem({ repeat: weekly([4]) }, 1)).toBe(0)
    expect(calendarProblem({}, 1, mentor)).toBe(0)
  })
})

describe('words that follow the choices', () => {
  const rows = (patch: Partial<Answers>, ctx: Context = coach) => {
    const { about, more } = checkRows(read(answers(patch), ctx), { mentorText: '' })
    return [...about, ...more]
  }
  const row = (key: string, patch: Partial<Answers>, ctx: Context = coach) => rows(patch, ctx).find(item => item.key === key)!

  it('never says a Mentor’s repeating meeting was added to Team Calendar', () => {
    expect(row('calendar', { repeat: weekly([4]), calendar: 'create' }, mentor).value).toBe('Won’t be added. Repeating meetings aren’t added to Team Calendar.')
  })

  it.each<[string, Partial<Answers>, string]>([
    ['a new entry', {}, 'Will be added to Team Calendar'],
    ['left off', { calendar: 'none' }, 'Won’t be added'],
    ['a series', { repeat: weekly([4]) }, 'Won’t be added. Repeating meetings are added only if you choose it.'],
    ['a series of another type', { ...competition, repeat: weekly([4]) }, 'Won’t be added. Repeating events are added only if you choose it.'],
    ['a connected entry', { calendar: 'gcal-1' }, 'Will connect to “Shop night”'],
  ])('says before creating what will happen on Team Calendar: %s', (_label, patch, words) => {
    const { more } = checkRows(read(answers(patch), coach), { mentorText: '', linkedTitle: 'Shop night' })
    expect(more.find(item => item.key === 'calendar')!.value).toBe(words)
  })

  it('asks who a meeting is for', () => {
    expect(row('who', {}).label).toBe('Who is this meeting for?')
    expect(row('who', competition).label).toBe('Who is this event for?')
  })

  it.each<[string, Context, Partial<Answers>, boolean]>([
    ['a Coach', coach, {}, true],
    ['a Mentor', mentor, {}, false],
    ['a Travel Lead with a group', lead, {}, false],
    ['a Travel Lead with specific students', lead, { who: { travelTeam: false, audience: { kind: 'students', subteams: [], studentIds: ['s1'], required: false } } }, true],
  ])('offers to change how students sign up to %s only where it can change', (_label, ctx, patch, canChange) => {
    expect(row('signup', patch, ctx).screen).toBe(canChange ? 'who' : undefined)
  })

  it('starts an Outreach event marked as Outreach', () => {
    expect(args({ ...competition, type: 'Outreach' })).toMatchObject({ isOutreach: true })
    expect(args({ ...competition, type: 'Outreach', parts: { outreach: false } })).not.toHaveProperty('isOutreach')
  })

  it.each([['18:30', '2027-01-01'], ['19:00', '2027-01-01'], ['20:00', '2026-12-31']])('opened at 7 PM, an untouched date follows a start of %s', (startTime, date) => {
    expect(read(answers({ startTime }), { ...coach, now: at('2026-12-31T19:00') }).startDate).toBe(date)
  })

  it.each<[string, Partial<Answers>, string | null]>([
    ['one meeting', {}, null],
    ['a series inside 8 weeks', on('2027-01-11', { repeat: weekly([1], { count: 4 }), seasonEnd: false }), null],
    ['a longer series', on('2027-01-11', { repeat: weekly([1]) }), 'The next 8 weeks are added now, and the rest as they get closer.'],
    ['a series that starts later than that', on('2027-03-01', { repeat: weekly([1]) }), 'The first meeting is added now, and the rest as they get closer.'],
  ])('says when %s is added', (_label, patch, words) => {
    expect(laterText(read(answers(patch), coach))).toBe(words)
  })

  it('uses the backend’s 8 weeks', () => {
    expect(ADDED_AHEAD_DAYS).toBe(WINDOW_DAYS)
  })

  const students = { travelTeam: false, audience: { ...everyoneRequired, required: true } }
  const mentorsOnly = { travelTeam: false, audience: { ...everyoneRequired, kind: 'mentors' as const } }
  const build = { travelTeam: false, audience: { kind: 'subteams' as const, subteams: ['Build'], studentIds: [], required: false } }
  const invite = { mentorIds: ['m1'], includeSubteamMentors: false }
  const bySubteam = { mentorIds: [], includeSubteamMentors: true }
  const chosen = 'Students who can sign up, and their Parents, are notified as soon as you create this.'
  const automatic = 'Students are signed up, and they and their Parents are notified, as soon as you create this.'
  const invited = 'Invited Mentors are notified as soon as you create this.'
  it.each<[string, Context, Partial<Answers>, string[]]>([
    ['students choose', coach, {}, [chosen]],
    ['signed up automatically', coach, { who: students }, [automatic]],
    ['Travel Team', coach, competition, [automatic]],
    ['a series', coach, { repeat: weekly([4]) }, [chosen]],
    ['a Mentor’s meeting', mentor, {}, [chosen]],
    ['Mentors only, none invited', coach, { who: mentorsOnly }, []],
    ['Mentors only', coach, { who: mentorsOnly, mentors: invite }, [invited]],
    ['students and a picked Mentor', coach, { mentors: invite }, [chosen, invited]],
    ['a subteam’s Mentors', coach, { who: build, mentors: bySubteam }, [chosen, invited]],
    ['a subteam tick left over on Everyone', coach, { mentors: bySubteam }, [chosen]],
    ['an event that has ended', coach, on('2026-12-30'), []],
    ['an event that has ended, with a Mentor', coach, on('2026-12-30', { mentors: invite }), [invited]],
  ])('says who is told: %s', (_label, ctx, patch, words) => {
    const view = read(answers(patch), ctx)
    expect(notifyLines(view, invitesMentors(view, mentors))).toEqual(words)
  })

  it('counts a subteam invitation from a Mentor who can’t see the Mentor list', () => {
    const view = read(answers({ who: build, mentors: bySubteam }), mentor)
    expect(invitesMentors(view, { options: [], available: false, unavailableMessage: '' })).toBe(true)
  })
})
