import { ConvexError } from 'convex/values'
import { describe, expect, test } from 'vitest'
import { backendKnowsSubteams, endingNowNote, lengthNote, meetingForText, ranFor, subteamArgs, toggleMeetingGroup } from '../../../apps/timeclock/src/meetingFor'
import { subteamCopy as copy } from './copy'
import { changeEffects, reviewText, chosen, isChange, lineText, lockedReason, sortMembers, shortText, startingChoice, stateMessage, toggleGroup, unchangedText, whoFor, type MeetingFor, type Member } from './logic'

const member = (name: string, percentage: number | null): Member => ({ studentId: name, name, current: true, attended: 0, held: percentage === null ? 0 : 10, percentage })

describe('a group line', () => {
  test.each([
    [{ attended: 7, held: 9, percentage: 78 }, 'Build: 7 of 9 meetings (78%)'],
    [{ attended: 1, held: 1, percentage: 100 }, 'Build: 1 of 1 meeting (100%)'],
    [{ attended: 0, held: 2, percentage: 0 }, 'Build: 0 of 2 meetings (0%)'],
    [{ attended: 0, held: 0, percentage: null }, 'No Build meetings to count yet.'],
  ])('%o', (counts, text) => expect(lineText('Build', counts)).toBe(text))
})

test('numbers that leave meetings out are not shown', () => {
  expect(stateMessage('ready', copy.lines)).toBeNull()
  expect(stateMessage('updating', copy.lines)).toBe(copy.lines.updating)
  expect(stateMessage('failed', copy.lines)).toBe(copy.lines.failed)
})

test('members sort by name, or by percentage with no meetings last', () => {
  const members = [member('Cy', null), member('Bo', 40), member('Di', 90), member('Al', 40), member('Ed', 0)]
  expect(sortMembers(members, 'name').map(m => m.name)).toEqual(['Al', 'Bo', 'Cy', 'Di', 'Ed'])
  expect(sortMembers(members, 'percentage').map(m => m.name)).toEqual(['Di', 'Al', 'Bo', 'Ed', 'Cy'])
})

test.each<[MeetingFor, string]>([
  [{ forWhom: 'everyone', subteams: [] }, 'Whole team'],
  [{ forWhom: 'subteams', subteams: ['Build'] }, 'Build'],
  [{ forWhom: 'subteams', subteams: ['Build', 'CAD'] }, 'Build and CAD'],
  [{ forWhom: 'students', subteams: [] }, 'Specific students'],
  [{ forWhom: 'mentorsOnly', subteams: [] }, 'Mentors only'],
])('who a meeting was for: %o', (meeting, text) => expect(whoFor(meeting)).toBe(text))

test('a meeting that cannot be changed says why', () => {
  expect(lockedReason({ state: 'closed', canChooseSubteams: true })).toBeNull()
  expect(lockedReason({ state: 'cancelled', canChooseSubteams: false })).toBe(copy.meetings.canceledReason)
  expect(lockedReason({ state: 'closed', canChooseSubteams: false })).toBe(copy.meetings.noRecordReason)
})

describe('changing who a meeting was for', () => {
  const build: MeetingFor = { forWhom: 'subteams', subteams: ['Build'] }
  const team: MeetingFor = { forWhom: 'everyone', subteams: [] }
  const students: MeetingFor = { forWhom: 'students', subteams: [] }

  test('nothing is picked for a meeting that is neither the whole team nor subteams', () => {
    expect(startingChoice(students)).toEqual({ wholeTeam: null, groups: [] })
    expect(chosen(startingChoice(students))).toBeNull()
  })

  test('certain subteams needs at least one group', () => {
    expect(chosen({ wholeTeam: false, groups: [] })).toBeNull()
    expect(chosen({ wholeTeam: true, groups: ['Build'] })).toEqual([])
    expect(chosen({ wholeTeam: false, groups: ['CAD'] })).toEqual(['CAD'])
  })

  test('only a different answer is a change', () => {
    expect(isChange(build, ['Build'])).toBe(false)
    expect(isChange(build, [])).toBe(true)
    expect(isChange(build, ['Build', 'CAD'])).toBe(true)
    expect(isChange(team, [])).toBe(false)
    expect(isChange(students, [])).toBe(false)
    expect(isChange(students, ['CAD'])).toBe(true)
    expect(isChange(team, null)).toBe(false)
  })

  test('groups keep the app order whichever is tapped first', () => {
    expect(toggleGroup(toggleGroup([], 'Leadership'), 'Build')).toEqual(['Build', 'Leadership'])
    expect(toggleGroup(['Build', 'CAD'], 'Build')).toEqual(['CAD'])
  })

  const notRequired = { required: false, requiredIfWholeTeam: false, short: false, scheduledStart: 0, scheduledEnd: 7_200_000 }
  test('the check step says what changes', () => {
    expect(changeEffects({ ...team, ...notRequired, state: 'open', needsReview: false }, ['Build', 'CAD'])).toEqual([
      'It will count toward subteam attendance for the students who were in Build or CAD when it was opened and there at least 30 minutes in a row.',
      copy.change.notRequired, copy.change.inProgress, copy.change.clockTimes,
    ])
    expect(changeEffects({ ...build, ...notRequired, state: 'closed', needsReview: false }, [])).toEqual([copy.change.willStop, copy.change.staysNotRequired, copy.change.clockTimes])
  })

  test('the check step says when required attendance changes', () => {
    const closed = { state: 'closed', needsReview: false, short: false, scheduledStart: 0, scheduledEnd: 7_200_000 } as const
    expect(changeEffects({ ...team, ...closed, required: true, requiredIfWholeTeam: true }, ['Build'])[1]).toBe('It is Required now. It will become Not required, so it stops counting toward required attendance for every student.')
    expect(changeEffects({ ...build, ...closed, required: false, requiredIfWholeTeam: true }, [])[1]).toBe('It will be Required, so it counts toward required attendance for every student.')
  })

  test('the check step never promises that a short meeting counts', () => {
    const short = { ...team, required: true, requiredIfWholeTeam: true, needsReview: false, short: true, scheduledStart: 0, scheduledEnd: 7_200_000 }
    expect(changeEffects({ ...short, state: 'closed' }, ['Build'])).toEqual(['It won’t count toward subteam attendance: it ran under 45 minutes.', copy.change.stopsRequired, copy.change.clockTimes])
    expect(changeEffects({ ...short, state: 'open' }, ['Build'])[0]).toBe('Subteam meetings under 45 minutes don’t count toward subteam attendance.')
    expect(changeEffects({ ...short, ...build, state: 'closed' }, [])).toEqual([copy.change.willStop, copy.change.becomesRequired, copy.change.clockTimes])
  })

  test('the check step warns only when a meeting planned for 1 hour or less becomes Required', () => {
    const hour = { ...build, state: 'closed', needsReview: false, short: false, required: false, requiredIfWholeTeam: true, scheduledStart: 0, scheduledEnd: 3_600_000 } as const
    const warning = 'This meeting is planned for 1 hour or less. Students need 1 hour in a row during the planned time to get credit, so most or all will be marked down as missing it.'
    expect(changeEffects(hour, [])).toEqual([copy.change.willStop, copy.change.becomesRequired, warning, copy.change.clockTimes])
    for (const [meeting, next] of [[{ ...hour, scheduledEnd: 3_660_000 }, []], [{ ...hour, requiredIfWholeTeam: false }, []], [hour, ['CAD']]] as const) expect(changeEffects(meeting, [...next])).not.toContain(warning)
  })

  test.each<[string, MeetingFor, string[], string]>([
    ['other subteams', build, ['Build', 'CAD'], 'Venom Status will show this meeting to students in Build and CAD and their parents.'],
    ['the whole team', build, [], 'Venom Status will show this meeting to all students and parents.'],
  ])('the check step says who will see a meeting whose event follows: %s', (_name, meeting, next, sentence) => {
    const row = { ...meeting, ...notRequired, state: 'closed', needsReview: false } as const
    expect(changeEffects({ ...row, hasEvent: true, eventFollows: true }, next)).toContain(sentence)
    expect(changeEffects(row, next).join(' ')).not.toContain('Venom Status will show')
  })

  test.each<[string, { hasEvent?: true; eventFollows?: true }, boolean]>([
    ['an event that does not follow', { hasEvent: true }, true], ['an event that follows', { hasEvent: true, eventFollows: true }, false], ['no event', {}, false],
  ])('the check step says the event stays as it is only for %s', (_name, event, said) => {
    const lines = changeEffects({ ...build, ...notRequired, state: 'closed', needsReview: false, ...event }, ['CAD'])
    expect(lines.includes('Its event stays visible to the same people.')).toBe(said)
  })

  test.each([
    [{ there: true, short: false }, 'There at least 30 minutes in a row, so it’s enough for subteam attendance.'],
    [{ there: false, short: false }, 'Not there for 30 minutes in a row, so it’s not enough for subteam attendance.'],
    [{ there: true, short: true }, 'Not counted: it ran under 45 minutes.'],
  ])('the clock corrections view says the subteam rule: %j', (rule, expected) => expect(reviewText(rule)).toBe(expected))

  test('only a subteam meeting that ended and could have counted is called not counted', () => {
    const row = { ...build, state: 'closed', short: true, needsReview: false, canChooseSubteams: true } as const
    expect(shortText(row)).toBe('Not counted: it ran under 45 minutes.')
    for (const change of [{ short: false }, team, { state: 'open' }, { state: 'cancelled' }, { needsReview: true }, { canChooseSubteams: false }] as const) expect(shortText({ ...row, ...change })).toBeNull()
  })

  test.each(['open', 'closed'] as const)('a meeting being reviewed (%s) is not promised to count', state => {
    const lines = changeEffects({ ...team, ...notRequired, state, needsReview: true }, ['CAD'])
    expect(lines).toContain('It is being reviewed, so it does not count yet.')
    expect(lines).not.toContain(copy.change.inProgress)
  })

  test.each<[string, MeetingFor, string]>([
    ['specific students', students, 'This meeting already counts for no subteam. To count it, choose Certain subteams.'],
    ['Mentors only', { forWhom: 'mentorsOnly', subteams: [] }, 'This meeting already counts for no subteam. To count it, choose Certain subteams.'],
    ['the whole team', team, 'Choose something different to continue.'],
  ])('choosing Whole team changes nothing for %s', (_name, meeting, text) => expect(unchangedText(meeting, [])).toBe(text))
})

describe('the VenomTime question', () => {
  test('a whole-team meeting sends no subteams argument', () => {
    expect(subteamArgs([])).toEqual({})
    expect(subteamArgs(['Build'])).toEqual({ subteams: ['Build'] })
  })

  test('names who the meeting is for', () => {
    expect(meetingForText([])).toBe('Whole team')
    expect(meetingForText(toggleMeetingGroup(toggleMeetingGroup([], 'CAD'), 'Electrical'))).toBe('Electrical and CAD')
  })

  test.each([
    ['answers', () => Promise.resolve({}), true],
    ['refuses on purpose', () => Promise.reject(new ConvexError('Choose a student to see their attendance.')), true],
    ['has no such function', () => Promise.reject(new Error('[CONVEX Q(subteamAttendance:student)] Server Error')), false],
  ])('a backend that %s', async (_name, probe, ready) => expect(await backendKnowsSubteams(probe)).toBe(ready))
})

describe('VenomTime says when a subteam meeting is too short to count', () => {
  const MIN = 60_000, short = 'Subteam meetings under 45 minutes don\'t count toward subteam attendance.'
  test.each([[['Build'], 44, short], [['Build'], 45, null], [['Build'], 0, null], [[], 44, null]])('for %j, %i minutes long', (groups, minutes, expected) => expect(lengthNote(groups, minutes)).toBe(expected))
  test.each([
    [true, 45 * MIN - 1, ' It has run for less than 45 minutes, so it won\'t count toward subteam attendance.'], [true, 45 * MIN, ''],
    [false, 45 * MIN, ' It has run for less than 1 hour, so nobody will be counted as having attended.'], [false, 60 * MIN, ''], [false, null, ''], [true, -MIN, ''],
  ])('ending it (for subteams: %s) %s ms after the start', (forSubteams, startedAgo, expected) => expect(endingNowNote(forSubteams, startedAgo)).toBe(expected))
  // Ending 60 minutes after the planned start.
  test.each([
    ['opened 30 minutes late', 30 * MIN, 30 * MIN], ['opened early', -10 * MIN, 60 * MIN], ['on a backend that does not say when', undefined, 60 * MIN],
  ])('a meeting %s has run for as long as the server counts', (_name, openedAt, ran) => expect(ranFor({ scheduledStart: 0, openedAt }, 60 * MIN)).toBe(ran))
})
