// Past events: who can rename a finished VenomTime meeting, what is said and what is sent. Made-up data only.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { describe, expect, test, vi } from 'vitest'
import { EVENT_CHANGED_MESSAGE } from '../../../convex/eventCalendar'
import { ArchivedEvents } from '../../ArchivedEvents'
import { canRename, canSaveName, readersLine, renameArgs, renameCopy, saveName, type PastMeeting } from './rename-past-meeting'

const fixture = vi.hoisted(() => ({ viewer: undefined as unknown, events: [] as unknown[] }))
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useQuery: (reference: Parameters<typeof getFunctionName>[0]) => getFunctionName(reference) === 'app:viewer' ? fixture.viewer : undefined,
  usePaginatedQuery: () => ({ results: fixture.events, status: 'Exhausted', loadMore: () => undefined }),
}))

const meeting: PastMeeting = { _id: 'e1', name: 'Practice', seasonId: 'now', importedFrom: 'tablet', audienceKind: 'everyone', audienceSubteams: [] }
const as = (role: string) => ({ user: { role }, season: { _id: 'now' } })

test.each([
  { name: 'a Coach', viewer: as('coach'), event: meeting, shown: true },
  { name: 'a Travel Lead', viewer: as('travelLead'), event: meeting, shown: false },
  { name: 'a Mentor', viewer: as('mentor'), event: meeting, shown: false },
  { name: 'a Coach, on an ordinary past event', viewer: as('coach'), event: { ...meeting, importedFrom: undefined }, shown: false },
  { name: 'a Coach, on last season’s meeting', viewer: as('coach'), event: { ...meeting, seasonId: 'before' }, shown: false },
  { name: 'before the viewer has loaded', viewer: undefined, event: meeting, shown: false },
])('Rename is offered to $name: $shown', ({ viewer, event, shown }) => {
  expect(canRename(event, viewer)).toBe(shown)
  fixture.viewer = viewer
  fixture.events = [{ ...event, seasonName: '2026–27', type: 'Team', startsAt: Date.UTC(2027, 0, 4, 23), endsAt: Date.UTC(2027, 0, 5), destination: '', travel: 'None', locationType: 'inPerson' }]
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ArchivedEvents, {})))
  expect(html).toContain('View past event')
  expect(html.includes('aria-label="Rename Practice, ')).toBe(shown)
})

const same = 'A new name shows there too. Clock times and what counts stay the same.'
test.each([
  [meeting, `Students and parents see this name in Attendance. ${same}`],
  [{ ...meeting, audienceKind: 'subteams', audienceSubteams: ['Build', 'CAD'] }, `Students in Build and CAD, anyone else who clocked in, and their parents see this name in Attendance. ${same}`],
  [{ ...meeting, audienceKind: 'students' }, `Students and parents who can see this meeting see this name in Attendance. ${same}`],
])('says who reads the name: %#', (event, line) => expect(readersLine(event)).toBe(line))

test.each([['', false], ['   ', false], ['Practice', false], ['  Practice  ', false], ['practice', true], ['Shop night', true]])('the name %j can be saved: %s', (typed, can) => expect(canSaveName('Practice', typed)).toBe(can))

describe('saving', () => {
  test('sends only the event, the trimmed name and the revision the dialog opened on', async () => {
    const update = vi.fn(async () => null)
    expect(await saveName(update, renameArgs('e1', '  Shop night ', 3))).toBe('')
    expect(update.mock.calls).toEqual([[{ eventId: 'e1', name: 'Shop night', expectedRevision: 3 }]])
  })

  test.each([
    ['a refusal', new ConvexError('This meeting is over, so only its title can be changed. Nothing was changed.'), 'This meeting is over, so only its title can be changed. Nothing was changed.'],
    ['a change someone saved meanwhile', new ConvexError(EVENT_CHANGED_MESSAGE), 'Someone else changed this meeting. Choose Cancel, then Rename, and try again.'],
    ['an unexplained failure', new Error('[CONVEX M(eventCalendar:update)] Server Error'), renameCopy.failed],
  ])('%s is shown in the dialog', async (_name, thrown, shown) => {
    expect(await saveName(async () => { throw thrown }, renameArgs('e1', 'Shop night', 0))).toBe(shown)
  })
})
