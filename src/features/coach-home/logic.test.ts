import { describe, expect, it } from 'vitest'
import { at } from '../student-home/fixtures'
import { coachHomeFixtures, comingUp, NOW, openHouse, pinned, summary, teamMoney, whoIsHere } from './fixtures'
import {
  daysUntil, dayPart, eventRow, formsChipTone, formsPlan, greetingName, hereView, keyDateRows, moneyNeedsReview, moneyView, needsView, pinnedRows,
  reminderRows, shortName, splitLead, summaryCells, urgencyOf, volunteerRow,
} from './logic'
import type { FormsDueEvent } from './contract'

const due = (key: string, startsAt: number, missing: number): FormsDueEvent => ({ ...openHouse, eventId: key as FormsDueEvent['eventId'], name: key, startsAt, forms: { missing, turnedIn: 10, total: 10 + missing } })
const day = (n: number) => NOW + n * 86_400_000

describe('urgency windows', () => {
  it.each([[-1, 'red'], [0, 'red'], [2, 'red'], [7, 'red'], [8, 'gold'], [12, 'gold'], [14, 'gold'], [15, 'neutral'], [77, 'neutral']] as const)('%i days away is %s', (days, expected) => {
    expect(urgencyOf(days)).toBe(expected)
  })
  it('counts Chicago calendar days, not 24-hour blocks', () => {
    expect(daysUntil(at('2026-12-19T10:00'), at('2026-12-17T23:50'))).toBe(2)
    expect(daysUntil(at('2026-12-18T00:10'), at('2026-12-17T23:50'))).toBe(1)
    expect(daysUntil(NOW, NOW)).toBe(0)
  })
})

describe('the red budget', () => {
  it('makes one urgent card from one blocked event within 7 days', () => {
    const plan = formsPlan([due('a', day(2), 4)], NOW)
    expect(plan.urgent?.events).toHaveLength(1)
    expect(plan.redEventId).toBe('a')
  })
  it('combines two blocked events within 7 days into one card and keeps only the soonest chip red', () => {
    const plan = formsPlan([due('late', day(5), 3), due('soon', day(2), 4)], NOW)
    expect(plan.urgent).toMatchObject({ missing: 7 })
    expect(plan.urgent?.events.map(event => event.eventId)).toEqual(['soon', 'late'])
    expect(plan.redEventId).toBe('soon')
    expect(formsChipTone(2, 'soon', plan)).toBe('urgent')
    expect(formsChipTone(5, 'late', plan)).toBe('warning')
  })
  it('gives events 8 to 14 days away a gold row and a gold chip, and beyond that a neutral chip', () => {
    const plan = formsPlan([due('gold', day(12), 3), due('far', day(30), 3)], NOW)
    expect(plan.urgent).toBeNull()
    expect(plan.gold.map(item => item.event.eventId)).toEqual(['gold'])
    expect(formsChipTone(12, 'gold', plan)).toBe('warning')
    expect(formsChipTone(30, 'far', plan)).toBe('calm')
  })
  it('ignores events with no forms missing', () => {
    expect(formsPlan([due('done', day(2), 0)], NOW).urgent).toBeNull()
  })
  it('words the card by event, count and signing state', () => {
    const one = needsView(summary(), false, NOW).urgent
    expect(one?.title).toBe('4 permission forms missing for Robotics Open House (Sat, Dec 19)')
    expect(one?.badge).toBe('In 2 days')
    expect(one?.fact).toBe('18 of 22 permission forms are turned in.')
    const combined = needsView(coachHomeFixtures.twoBlocked.summary, false, NOW).urgent
    expect(combined?.title).toBe('7 permission forms missing for 2 events this week')
    expect(combined?.fact).toBeNull()
    const paused = needsView(coachHomeFixtures.paused.summary, false, NOW).urgent
    expect(paused?.title).toBe('4 permission forms not open yet for Robotics Open House (Sat, Dec 19)')
    expect(paused?.fact).toBeNull()
  })
})

describe('Needs you rows', () => {
  it('lists the board rows in order and hides every zero', () => {
    const view = needsView(summary(), false, NOW)
    expect(view.rows.map(row => row.text)).toEqual([
      '2 join requests to review', '1 withdrawal request to review', '3 account connection requests to review', '1 assistant request waiting for approval',
    ])
    expect(view.allClear).toBe(false)
  })
  it('puts gold forms rows first, with the day badge, and adds the other kinds when they are not zero', () => {
    const view = needsView(coachHomeFixtures.twoBlocked.summary, true, NOW)
    expect(view.rows[0]).toMatchObject({ text: '3 permission forms missing for Build Season Prep (Tue, Dec 29)', badge: { tone: 'warning', text: 'In 12 days' } })
    expect(view.rows.map(row => row.text)).toEqual(expect.arrayContaining([
      '100+ join requests to review', '1 Whole Team leave notice to read', 'Team Calendar didn’t update for 2 events', 'VenomTime calendar stopped updating', 'Some student money accounts need review',
    ]))
  })
  it('is all caught up when nothing waits', () => {
    expect(needsView(coachHomeFixtures.calm.summary, false, NOW)).toMatchObject({ urgent: null, rows: [], allClear: true })
  })
  it('takes the money-accounts row from the team money failed state only', () => {
    expect(moneyNeedsReview(coachHomeFixtures.moneyFailed.money)).toBe(true)
    expect(moneyNeedsReview(teamMoney())).toBe(false)
    expect(moneyNeedsReview(undefined)).toBe(false)
    expect(moneyNeedsReview(new Error('x'))).toBe(false)
  })
  it('bolds the leading count only', () => {
    expect(splitLead('100+ join requests to review')).toEqual({ lead: '100+', rest: ' join requests to review' })
    expect(splitLead('Team Calendar didn’t update for 2 events')).toBeNull()
  })
})

describe('Coming up rows', () => {
  const plan = formsPlan(summary().needsYou.formsDue.events, NOW)
  it('builds the Robotics Open House row and its details from the data', () => {
    const row = eventRow(openHouse, NOW, plan, false)
    expect(row.meta).toBe('Outreach · 10:00 AM · Denham Springs High School gym')
    expect(row.date).toEqual({ weekday: 'Sat', day: '19', month: 'Dec' })
    expect(row.chips.map(chip => [chip.text, chip.tone])).toEqual([['22 signed up', 'calm'], ['4 permission forms missing', 'urgent']])
    expect(row.details?.meter).toMatchObject({ pct: 82, label: '18 of 22 permission forms turned in' })
    expect(row.details?.chips.map(chip => chip.text)).toEqual(['Drivers set'])
    expect(row.details?.volunteers).toEqual({ text: '9 of 14 volunteer slots filled', to: `/events/${openHouse.eventId}#event-volunteers` })
  })
  it('shows details only for events within 7 days', () => {
    const far = comingUp('Far', day(20), { forms: { missing: 2, turnedIn: 5, total: 7 }, volunteerSlots: { filled: 1, capacity: 4 } })
    expect(eventRow(far, NOW, plan, false).details).toBeNull()
    expect(eventRow(far, NOW, plan, false).chips[1].tone).toBe('calm')
  })
  it('puts Repeats in the meta line and leaves out the details an event does not need', () => {
    const row = eventRow(coachHomeFixtures.busy.summary.comingUp[1], NOW, plan, false)
    expect(row.meta).toBe('Team activity · 6:00 PM · Robotics room · Repeats')
    expect(row.details).toBeNull()
  })
  it('names open seats and rooms that are not final, and words forms as not open yet while signing is paused', () => {
    const event = comingUp('Trip', day(3), { transport: { state: 'open', seatsNeeded: 3 }, rooms: 'notFinal', forms: { missing: 2, turnedIn: 1, total: 3 } })
    const row = eventRow(event, NOW, plan, true)
    expect(row.details?.chips.map(chip => chip.text)).toEqual(['3 more seats needed', 'Rooms not final'])
    expect(row.details?.meter).toBeNull()
    expect(row.chips[1].text).toBe('2 permission forms not open yet')
  })
})

describe('key dates', () => {
  const keyDates = summary().keyDates
  it('skips an event already in Coming up and a kickoff that is already listed', () => {
    const listedRegional = [comingUp('Week 1 Regional', at('2027-03-04T09:00'))]
    expect(keyDateRows(keyDates, listedRegional, NOW).map(row => row.key)).toEqual(['kickoff'])
    expect(keyDateRows({ ...keyDates, nextCompetition: { ...keyDates.nextCompetition!, eventId: listedRegional[0].eventId } }, listedRegional, NOW).map(row => row.key)).toEqual(['kickoff'])
    expect(keyDateRows(keyDates, summary().comingUp, NOW).map(row => row.key)).toEqual(['competition'])
  })
  it('shows the next competition with its date and days away', () => {
    expect(keyDateRows(keyDates, [], NOW).find(row => row.key === 'competition')).toMatchObject({ title: 'Week 1 Regional', when: 'Thu, Mar 4 · in 77 days' })
  })
  it('hides everything when no date is known and drops a kickoff that has passed', () => {
    expect(keyDateRows({ kickoffAt: null, nextCompetition: null }, [], NOW)).toEqual([])
    expect(keyDateRows({ kickoffAt: day(-3), nextCompetition: null }, [], NOW)).toEqual([])
  })
})

describe('volunteer rows', () => {
  const [greeters, concession, snacks] = summary().volunteerNeeds.items
  it('names an event job with its event and links lists and event jobs to different pages', () => {
    expect(volunteerRow(snacks, NOW)).toMatchObject({ title: 'Pit snacks for Week 1 Regional', label: '2 of 8 slots filled', pct: 25, to: `/events/${snacks.eventId}#event-volunteers` })
    expect(volunteerRow(greeters, NOW)).toMatchObject({ title: 'Open House greeters', nextSlot: 'Next slot Sat, Dec 19', to: `/volunteer-lists/${greeters.jobId}` })
  })
  it.each([
    ['under half and starting in 2 days', { ...concession, filled: 3 }, 'Starts in 2 days'],
    ['half full', { ...concession, filled: 5 }, null],
    ['under half but far off', { ...snacks }, null],
    ['under half and starting today', { ...concession, filled: 1, nextSlotStartsAt: NOW + 3_600_000 }, 'Starts today'],
  ])('%s', (_name, item, badge) => {
    expect(volunteerRow(item, NOW).badge).toBe(badge)
  })
})

describe("Who's here now", () => {
  it.each([['Avery Parker', 'Avery P.'], ['Avery P.', 'Avery P.'], ['Sam', 'Sam'], ['maya del rio', 'maya R.'], ['', '']])('shortens %j to %j', (name, expected) => {
    expect(shortName(name)).toBe(expected)
  })
  it('shows five initials, "+9 more" and the spoken list', () => {
    const view = hereView(whoIsHere(14))
    expect(view.avatars.map(avatar => avatar.initials)).toEqual(['AP', 'JK', 'MR', 'SL', 'DT'])
    expect(view.more).toBe(9)
    expect(view.label).toBe('14 students clocked in: Avery P., Jordan K., Maya R., Sam L., Devin T. and 9 more')
    expect(view.firstClockIn).toBe('First clock-in 3:05 PM')
  })
  it('lists everyone with "and" when nobody is left out, and has no list when empty', () => {
    expect(hereView(whoIsHere(3)).label).toBe('3 students clocked in: Avery P., Jordan K. and Maya R.')
    expect(hereView(whoIsHere(1)).label).toBe('1 student clocked in: Avery P.')
    expect(hereView(whoIsHere(0))).toMatchObject({ label: '0 students clocked in', firstClockIn: null, more: 0 })
  })
  it('marks a count that stopped at the read cap', () => {
    expect(hereView(whoIsHere(20, undefined, true)).label.startsWith('20+ students clocked in')).toBe(true)
  })
})

describe('team money and the summary row', () => {
  it('formats money as whole dollars when there are no cents', () => {
    expect(moneyView(teamMoney())).toEqual({ kind: 'ready', raised: '$8,915', travelTeam: '24 students', updated: 'Updated 2:14 PM', due: '$3,420' })
    expect(moneyView(teamMoney({ dueCents: 1250 }))).toMatchObject({ due: '$12.50' })
  })
  it('keeps "Not ready yet" for an unknown raised total and hides a missing update time', () => {
    expect(moneyView(teamMoney({ raisedCents: null, updatedAt: null }))).toMatchObject({ raised: null, updated: null })
  })
  it('reports each state of the money query', () => {
    expect(moneyView(undefined).kind).toBe('loading')
    expect(moneyView(new Error('x')).kind).toBe('error')
    expect(moneyView(coachHomeFixtures.moneyUpdating.money).kind).toBe('updating')
    expect(moneyView(coachHomeFixtures.moneyFailed.money).kind).toBe('failed')
  })
  it('builds the three summary cells from their own sources', () => {
    expect(summaryCells(whoIsHere(14), teamMoney(), summary()).map(cell => `${cell.value} ${cell.label}`)).toEqual(['14 students clocked in', '$3,420 balance due', '11 volunteer slots open'])
    expect(summaryCells(whoIsHere(1), teamMoney(), summary({ volunteerNeeds: { items: [], openSlots: 1, truncated: false } })).map(cell => cell.label)).toEqual(['student clocked in', 'balance due', 'volunteer slot open'])
  })
  it('shows zero as 0, "Updating…" while money updates and a placeholder for a source that has not loaded', () => {
    expect(summaryCells(whoIsHere(0), coachHomeFixtures.moneyUpdating.money, summary({ volunteerNeeds: { items: [], openSlots: 0, truncated: false } })).map(cell => cell.value)).toEqual(['0', 'Updating…', '0'])
    expect(summaryCells(undefined, undefined, undefined).map(cell => cell.value)).toEqual(['…', '…', '…'])
    expect(summaryCells(new Error('x'), new Error('x'), new Error('x')).map(cell => cell.value)).toEqual(['—', '—', '—'])
  })
})

describe('pinned announcements', () => {
  it('shows the urgent one first with its first line and author', () => {
    expect(pinnedRows(pinned, NOW)).toEqual([
      { id: 'fixture_pin_parking', urgent: true, title: 'Open House parking change', first: 'Park in the north lot; the gym lot is closed.', by: 'By Coach Rivera' },
      { id: 'fixture_pin_shop', urgent: false, title: 'Shop closed Dec 24 to Jan 1', first: 'The shop is closed for winter break.', by: 'By Coach Rivera' },
    ])
  })
  it('drops expired messages, caps at three and uses the message when there is no title', () => {
    const base = pinned[1]
    const many = [0, 1, 2, 3].map(i => ({ ...base, id: `p${i}` as typeof base.id, title: i === 0 ? null : `T${i}`, body: 'Line one\nLine two', pinnedAt: 100 - i, urgent: false }))
    const rows = pinnedRows([...many, { ...base, id: 'old' as typeof base.id, showUntil: NOW - 1 }], NOW)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ title: 'Line one', first: null })
    expect(rows[1].first).toBe('Line one')
  })
})

describe('season reminders', () => {
  const kickoffAt = at('2027-01-09T00:00')
  const plan = { state: 'reviewing', targetStartDate: '2027-05-01' } as const
  it.each([
    ['not started, with a plan', { attendanceRecalc: 'uninitialized', nextSeasonPlan: plan }, ['Recalculate attendance before kickoff|Before Sat, Jan 9', 'Review returning students for next season|Starts May 1']],
    ['running', { attendanceRecalc: 'running', nextSeasonPlan: plan }, ['Attendance is recalculating|Check back in a few minutes.', 'Review returning students for next season|Starts May 1']],
    ['failed, with no plan', { attendanceRecalc: 'failed', nextSeasonPlan: null }, ['Attendance recalculation didn’t finish|Open Attendance fixes to try again', 'Plan next season|']],
    ['complete, with no plan', { attendanceRecalc: 'complete', nextSeasonPlan: null }, ['Plan next season|']],
    ['complete, plan finished', { attendanceRecalc: 'complete', nextSeasonPlan: { state: 'complete', targetStartDate: '2027-05-01' } }, []],
  ] as const)('%s', (_name, reminders, expected) => {
    expect(reminderRows(reminders, kickoffAt, NOW).map(row => `${row.title}|${row.detail ?? ''}`)).toEqual(expected)
  })
  it('drops the date from the recalculate row when the kickoff is unknown or past', () => {
    const reminders = { attendanceRecalc: 'uninitialized', nextSeasonPlan: null } as const
    expect(reminderRows(reminders, null, NOW)[0].detail).toBeNull()
    expect(reminderRows(reminders, day(-2), NOW)[0].detail).toBeNull()
  })
})

describe('greeting', () => {
  it.each([['Casey Rivera', 'Coach Rivera'], ['Coach Rivera', 'Coach Rivera'], ['Rivera', 'Coach Rivera'], ['Coach', 'Coach'], ['  ', 'Coach']])('names %j as %j', (name, expected) => {
    expect(greetingName(name)).toBe(expected)
  })
  it.each([['2026-12-17T08:00', 'morning'], ['2026-12-17T11:59', 'morning'], ['2026-12-17T12:00', 'afternoon'], ['2026-12-17T16:59', 'afternoon'], ['2026-12-17T17:00', 'evening'], ['2026-12-17T00:10', 'morning']] as const)('%s is %s', (time, expected) => {
    expect(dayPart(at(time))).toBe(expected)
  })
})
