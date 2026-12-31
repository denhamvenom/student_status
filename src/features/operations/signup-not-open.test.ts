// The event page of a meeting started on VenomTime: who is told how to open sign-up. Made-up data only.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { expect, test, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { operationsCopy, operationsText } from '@/lib/operations-copy'
import { EventOperations } from './EventOperations'

const fixture = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('convex/react', () => ({ useMutation: () => vi.fn(), useQuery: () => fixture.data }))
// The other sections of the event page load their own data.
vi.mock('./EventCalendarOperations', () => ({ EventCalendarOperations: () => null }))
vi.mock('./EventAudienceOperations', () => ({ EventAudienceOperations: () => null }))
vi.mock('./EventMentorsSection', () => ({ EventMentorsSection: () => null }))
vi.mock('../volunteer/staff/EventVolunteers', () => ({ EventVolunteers: () => null }))

const startsAt = Date.UTC(2027, 0, 4, 23)
const meeting = { name: 'Practice', startsAt, signupClosesAt: startsAt, signupMode: 'open', mandatory: false, importedFrom: 'tablet', audienceKind: 'everyone' }

function page(canEdit: boolean, event: object) {
  fixture.data = { event, canEdit, reserved: 0, available: null, participants: [], waitlist: [], requirements: [], questionCount: 0, shiftSettings: { shiftsEnabled: false, shiftCount: 0 } }
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EventOperations, { eventId: 'e1' as Id<'events'> })))
}

test.each([
  { name: 'a Coach', canEdit: true, event: meeting, says: [operationsText.event.openSignupHint], not: [operationsText.event.openSignupCoach] },
  { name: 'a Travel Lead', canEdit: false, event: meeting, says: [operationsText.event.openSignupCoach], not: [operationsText.event.openSignupHint] },
  { name: 'anyone on an ordinary event', canEdit: false, event: { ...meeting, importedFrom: undefined }, says: [], not: [operationsText.event.openSignupCoach, operationsText.event.signupNotOpen] },
])('$name', ({ canEdit, event, says, not }) => {
  const html = page(canEdit, event)
  for (const text of says) expect(html).toContain(text)
  for (const text of not) expect(html).not.toContain(text)
})

test('the hint names the field, section and button as the page labels them', () => {
  const html = page(true, meeting)
  for (const label of [operationsCopy.event.signupClosesLocal, operationsCopy.event.eventSettings, operationsCopy.event.saveSettings]) {
    expect(operationsText.event.openSignupHint).toContain(label)
    expect(html.split(label).length).toBeGreaterThan(2) // in the hint and on the form
  }
})
