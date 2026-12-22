import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import { useEventPages, type EventPages } from './useEventPages'

type Page = FunctionReturnType<typeof api.app.staffEventsPage>
export type StaffEventRow = Page['rows'][number]
export type StaffEventPages = EventPages<StaffEventRow>

// A module constant: api.app.x builds a new reference on every access, which would change the hook's memo each render.
const staffPage = api.app.staffEventsPage

/**
 * The Coach and Travel Lead Events list (Mentors have none), page by page (app.staffEventsPage), with the same "Show more events" behaviour as
 * the Student and Parent list. If the first page fails (a backend from before staffEventsPage) the state is `unavailable` and the
 * screen falls back to app.listEvents.
 */
export function useStaffEventPages(enabled: boolean): StaffEventPages {
  return useEventPages<Page>(staffPage, enabled)
}
