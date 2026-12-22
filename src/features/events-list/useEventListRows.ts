import { useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { useFamilyEventPages, type FamilyEventRow } from './useFamilyEventPages'
import { useStaffEventPages } from './useStaffEventPages'

const qListEvents = api.app.listEvents
export type EventListRow = FunctionReturnType<typeof qListEvents>[number] | FamilyEventRow

/**
 * Where the Events list gets its rows. Students and Parents read app.familyEventsPage; Coaches, Travel Leads and Mentors read
 * app.staffEventsPage (both page by page). If the first page fails (a backend from before the page queries, between a site
 * publish and the backend deploy), the list falls back to app.listEvents, which stays available for that. `undefined` while loading.
 */
export function useEventListRows(role: 'student' | 'parent' | 'coach' | 'mentor' | undefined, studentId: Id<'students'> | null) {
  const family = role === 'student' || role === 'parent'
  const staff = role === 'coach' || role === 'mentor'
  const familyPages = useFamilyEventPages(family, role === 'parent' ? studentId : null)
  const staffPages = useStaffEventPages(staff)
  const pages = family ? familyPages : staffPages
  // app.listEvents is asked only when there is no paged list for this viewer or its first page failed.
  const listed = useQuery(qListEvents, family || staff ? (pages.state === 'unavailable' ? {} : 'skip') : {})
  const rows: EventListRow[] | undefined = pages.state === 'ready' ? pages.rows : listed
  return { pages, rows }
}
