// How screens show a meeting started on VenomTime, and the tablet's line about who will read its title. Made-up data only.
import { describe, expect, test } from 'vitest'
import { titleShownInApp } from '../../convex/lib/createEventCore'
import { titleHasWebAddress, titleReadersText } from '../../apps/timeclock/src/meetingFor'
import { eventRow, type FormsPlan } from '@/features/coach-home/logic'
import { meetingLine, meetingPlace } from '@/features/mentor-home/logic'
import { agendaLine, toAgendaEvents, type ListedEventRow } from '@/features/student-home/agenda'
import { eventBadges } from '@/features/event-setup/event-audience-wiring'
import { noPlaceYet, noSignups, noTravelYet, scheduleAndPlace } from './tablet-meeting'

const startsAt = Date.UTC(2027, 0, 4, 23)
/** A meeting as the tablet saves it, seen by staff (the stored event). */
const stored = { importedFrom: 'tablet' as const, signupClosesAt: startsAt, signupMode: 'open', mandatory: false, destination: '', travel: 'None', locationType: 'inPerson' }
/** The same meeting as families get it: no deadline, `asksForSignups: false` instead. */
const family = { ...stored, signupClosesAt: undefined, asksForSignups: false }

describe('which lines a meeting leaves out', () => {
  test.each([
    { name: 'as the tablet saved it (staff)', event: stored, signups: true, place: true, travel: true },
    { name: 'as the tablet saved it (family)', event: family, signups: true, place: true, travel: true },
    // Absent asksForSignups and no deadline: a Coach opened sign-up (staff), or a backend that sends neither.
    { name: 'sign-up opened by a Coach', event: { ...stored, signupClosesAt: undefined }, signups: false, place: true, travel: true },
    { name: 'made required by a Coach', event: { ...family, mandatory: true }, signups: false, place: true, travel: true },
    { name: 'students added by a Coach', event: { ...family, signupMode: 'assigned' }, signups: false, place: true, travel: true },
    { name: 'a place added later', event: { ...stored, destination: 'Example library' }, signups: true, place: false, travel: false },
    { name: 'made on site later', event: { ...stored, onsite: true, destination: 'On site', travel: 'On site' }, signups: true, place: false, travel: false },
    { name: 'made virtual later', event: { ...stored, locationType: 'virtual' }, signups: true, place: false, travel: false },
    { name: 'a ride added before the place', event: { ...stored, travel: 'Bus' }, signups: true, place: true, travel: false },
    { name: 'an ordinary event with no place', event: { ...stored, importedFrom: undefined }, signups: false, place: false, travel: false },
    { name: 'a backend from before tablet meetings', event: { destination: '', travel: 'None' }, signups: false, place: false, travel: false },
  ])('$name', ({ event, signups, place, travel }) => {
    expect([noSignups(event), noPlaceYet(event), noTravelYet(event)]).toEqual([signups, place, travel])
  })

  test('the schedule keeps no dot for a place that is not there', () => {
    expect(scheduleAndPlace('Mon Jan 4, 5–6 PM', '')).toBe('Mon Jan 4, 5–6 PM')
    expect(scheduleAndPlace('Mon Jan 4, 5–6 PM', 'Example library')).toBe('Mon Jan 4, 5–6 PM · Example library')
  })
})

test.each([
  { name: 'tablet meeting (staff)', event: stored, badges: ['Everyone'] },
  { name: 'tablet meeting (family)', event: family, badges: ['Everyone'] },
  { name: 'sign-up opened later', event: { ...stored, signupClosesAt: undefined }, badges: ['Everyone', 'Optional signup'] },
  { name: 'made required later', event: { ...stored, mandatory: true }, badges: ['Everyone', 'Required signup'] },
])('badges: $name', ({ event, badges }) => {
  expect(eventBadges({ ...event, audienceKind: 'everyone' })).toEqual(badges)
})

describe('Home pages', () => {
  const row = (fields: object, participation: string | null = null) => ({ event: { _id: 'e1', name: 'Practice', startsAt, endsAt: startsAt + 3_600_000, destination: '', locationType: 'inPerson', feeCents: 0, signupMode: 'open', audienceKind: 'everyone', mandatory: false, ...fields }, participation }) as unknown as ListedEventRow

  test.each([
    { name: 'tablet meeting', fields: family, participation: null, noSignups: true, line: 'Mon Jan 4, 5–6 PM · Free' },
    { name: 'tablet meeting with a place added', fields: { ...family, destination: 'Example library' }, participation: null, noSignups: true, line: 'Mon Jan 4, 5–6 PM · Example library · Free' },
    { name: 'tablet meeting the Student is signed up for', fields: family, participation: 'confirmed', noSignups: undefined, line: 'Mon Jan 4, 5–6 PM · Free · Signed up' },
    { name: 'from a backend without the fields', fields: {}, participation: null, noSignups: undefined, line: 'Mon Jan 4, 5–6 PM · Free' },
  ])('$name', ({ fields, participation, noSignups: quiet, line }) => {
    const [event] = toAgendaEvents([row(fields, participation)])
    expect(event.noSignups).toBe(quiet)
    expect(agendaLine(event)).toBe(line)
  })

  const comingUp = (fields: object, signedUp = 0) => eventRow({ eventId: 'e1', name: 'Practice', type: 'Team', startsAt, location: null, repeats: false, forms: null, transport: null, rooms: null, signedUp, volunteerSpots: null, ...fields } as unknown as Parameters<typeof eventRow>[0], startsAt - 1000, {} as FormsPlan, false)

  test.each([
    { name: 'tablet meeting', fields: { importedFrom: 'tablet', asksForSignups: false }, signedUp: 0, chips: [] },
    { name: 'sign-up opened later', fields: { importedFrom: 'tablet' }, signedUp: 0, chips: ['0 signed up'] },
    { name: 'students on it', fields: { importedFrom: 'tablet', asksForSignups: false }, signedUp: 2, chips: ['2 signed up'] },
    { name: 'ordinary event', fields: {}, signedUp: 0, chips: ['0 signed up'] },
  ])('Coach Home: $name', ({ fields, signedUp, chips }) => {
    const shown = comingUp(fields, signedUp)
    expect(shown.chips.map(chip => chip.text)).toEqual(chips)
    expect(shown.details).toBeNull()
  })

  test.each([
    { name: 'tablet meeting', meeting: { place: '', virtual: false, importedFrom: 'tablet' as const }, place: '', line: 'Mon Jan 4, 5–6 PM' },
    { name: 'tablet meeting with a place added', meeting: { place: 'Example library', virtual: false, importedFrom: 'tablet' as const }, place: 'Example library', line: 'Mon Jan 4, 5–6 PM · Example library' },
    { name: 'ordinary meeting with no place', meeting: { place: '', virtual: false }, place: 'Place not set yet', line: 'Mon Jan 4, 5–6 PM · Place not set yet' },
  ])('Mentor Home: $name', ({ meeting, place, line }) => {
    expect(meetingPlace(meeting)).toBe(place)
    expect(meetingLine({ ...meeting, startsAt, endsAt: startsAt + 3_600_000 })).toBe(line)
  })
})

describe('the tablet says who will read the title', () => {
  const address = "Venom Status won't show this meeting because the title has a web address. Take the address out to show it."
  test.each([
    { groups: [], title: '', says: 'Students and parents will see this title in Venom Status.' },
    { groups: ['Build'], title: '', says: 'Students in Build and their parents will see this title in Venom Status.' },
    { groups: ['Build', 'Programming'], title: 'Robot practice', says: 'Students in Build and Programming and their parents will see this title in Venom Status.' },
    { groups: [], title: 'Sign in at example.com', says: address },
    { groups: ['Build'], title: 'https://example', says: address },
  ])('$groups $title', ({ groups, title, says }) => {
    expect(titleReadersText(groups, title)).toBe(says)
  })

  // The tablet's copy of the server's rule: every title must get the same answer from both.
  test.each(['Robot practice', 'Build 2.0', 'Meet at 5.30', 'Dr. Lee talk', 'St.Mary demo', 'Node.js lesson', 'e.g. drive team', 'www.example', 'WWW.Example.ORG', 'http://x', 'ftp://files', 'team.io signup', 'bit.ly/abc', 'photos.app', 'call.me', 'a.com', '.com', 'example.community', 'example.co.uk', 'mail me@example.net', '  example.tv  ', ''])('web address rule agrees for %j', title => {
    expect(titleHasWebAddress(title)).toBe(!titleShownInApp(title.trim()))
  })
})
