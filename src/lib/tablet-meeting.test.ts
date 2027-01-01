// How screens show a meeting started on VenomTime, and what the tablet says and sends when one is started. Made-up data only.
import { describe, expect, test } from 'vitest'
import { titleShownInApp } from '../../convex/lib/createEventCore'
import { createKeyFor, createRequest, isPinRefusal, nameReadersText, titleHasWebAddress, webAddressNote } from '../../apps/timeclock/src/meetingFor'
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
    // Only possible once the start was moved later: a new closing time, well after the event was made.
    { name: 'a new closing time set by a Coach', event: { ...stored, _creationTime: startsAt - 3_600_000 }, signups: false, place: true, travel: true },
    { name: 'the first closing time saved again', event: { ...stored, _creationTime: startsAt + 20_000 }, signups: true, place: true, travel: true },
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

describe('the tablet says who will read the name', () => {
  test.each([
    { groups: [], says: 'Students and parents will see this name in Venom Status.' },
    { groups: ['Build'], says: 'Students in Build and their parents will see this name in Venom Status.' },
    { groups: ['Build', 'Programming'], says: 'Students in Build and Programming and their parents will see this name in Venom Status.' },
  ])('$groups', ({ groups, says }) => expect(nameReadersText(groups)).toBe(says))

  const note = (who: string) => `This name has a web address, so it won't be added to Events. ${who} can still see it on Attendance. Take the address out.`
  test.each([
    { groups: [], title: '', says: null },
    { groups: ['Build'], title: 'Robot practice', says: null },
    { groups: [], title: 'Sign in at example.com', says: note('Students and parents') },
    { groups: ['Build', 'CAD'], title: 'https://example', says: note('Students in Build and CAD and their parents') },
  ])('web address note: $groups $title', ({ groups, title, says }) => expect(webAddressNote(groups, title)).toBe(says))

  // The tablet's copy of the server's rule: every title must get the same answer from both.
  test.each(['Robot practice', 'Build 2.0', 'Meet at 5.30', 'Dr. Lee talk', 'St.Mary demo', 'Node.js lesson', 'e.g. drive team', 'www.example', 'WWW.Example.ORG', 'http://x', 'ftp://files', 'team.io signup', 'bit.ly/abc', 'photos.app', 'call.me', 'a.com', '.com', 'example.community', 'example.co.uk', 'mail me@example.net', '  example.tv  ', '', 'example.xyz/join', 'bücher.de/neu', 'and/or', 'Gr. 9/10', 'v2.0/beta', 'Dr.Lee/Ms.Kim', 'example\u200B.com', 'www\u00AD.example', 'example\uFF0Ecom', '\uFF45\uFF58\uFF41\uFF4D\uFF50\uFF4C\uFF45.\uFF43\uFF4F\uFF4D'])('web address rule agrees for %j', title => {
    expect(titleHasWebAddress(title)).toBe(!titleShownInApp(title.trim()))
  })

  test.each(['example.xyz/join', 'example\u200B.com', 'www\u00AD.example', 'example\uFF0Ecom'])('catches the disguised or unusual address %j', title => expect(titleHasWebAddress(title)).toBe(true))
})

describe('what the tablet sends to start a meeting', () => {
  test('a backend that shows meetings to families is asked to, and an earlier one gets the arguments it knows', () => {
    expect(createRequest('Robot practice', 90, [], true)).toStrictEqual({ title: 'Robot practice', durationMs: 5_400_000, showInApp: true })
    expect(createRequest('Robot practice', 90, ['CAD'], false)).toStrictEqual({ title: 'Robot practice', durationMs: 5_400_000, subteams: ['CAD'] })
  })

  test('the key stays for the same request and changes with any part of it', () => {
    let made = 0
    const newKey = () => `key-${++made}`
    const request = createRequest('Robot practice', 60, ['CAD'], true)
    const first = createKeyFor(null, request, newKey)
    expect(createKeyFor(first, { ...request }, newKey).key).toBe(first.key)
    for (const change of [createRequest('Robot practice 2', 60, ['CAD'], true), createRequest('Robot practice', 61, ['CAD'], true), createRequest('Robot practice', 60, ['Build'], true), createRequest('Robot practice', 60, ['CAD'], false)]) {
      expect(createKeyFor(first, change, newKey).key).not.toBe(first.key)
    }
  })

  test.each([['PIN_INVALID', true], ['PIN_REQUIRED', true], ['PIN_RATE_LIMITED', true], ['PIN_UNCONFIGURED', true], ['UNSCHEDULED_DAY_LIMIT', false], [undefined, false]])('%s clears the typed PIN: %s', (code, refused) => expect(isPinRefusal(code)).toBe(refused))
})
