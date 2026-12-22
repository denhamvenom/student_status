import { useMemo } from 'react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { eventPageArgs, useEventPages, type EventPages } from './useEventPages'

type Page = FunctionReturnType<typeof api.app.familyEventsPage>
export type FamilyEventRow = Page['rows'][number]
export type FamilyEventPages = EventPages<FamilyEventRow>

// A module constant: api.app.x builds a new reference on every access, which would change the hook's memo each render.
const familyPage = api.app.familyEventsPage

/** The arguments of each loaded page of the family list (see eventPageArgs). */
export function familyPageArgs(base: { asOfDay: string; studentId?: Id<'students'> }, afters: readonly number[]) {
  return eventPageArgs(base, afters)
}

/**
 * The Student and Parent Events list, page by page (app.familyEventsPage). The first page holds events starting in the next
 * 60 days (and those under way); each "Show more events" adds the next page. Every page stays subscribed, so rows stay live.
 * Pages start over when the Chicago day or the chosen student changes. `studentId` is the Parent's chosen student.
 */
export function useFamilyEventPages(enabled: boolean, studentId: Id<'students'> | null): FamilyEventPages {
  const extra = useMemo(() => (studentId ? { studentId } : null), [studentId])
  return useEventPages<Page>(familyPage, enabled, studentId ?? '', extra)
}
