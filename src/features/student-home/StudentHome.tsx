import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { AskCoachButton } from '@/AskCoachButton'
import { TaskSheetEmailContext } from '@/features/student-home/tiles/TaskSheet'
import { useLiveSignupSource } from '../event-signup/wizardSource'
import { useAgendaEvents, useLegacyEvents } from './useHomeAgenda'
import type { HomeAttendance, PinnedAnnouncement, StudentHomeSummary } from './contract'
import { homeCopy } from './copy'
import { chicagoDateKey } from './format'
import { StudentHomeView } from './StudentHomeView'
import type { HomeFinance, HomeTileSource, Loadable, StudentHomeHandlers } from './types'
import { useNow } from './useNow'

const summaryQuery = api.studentHome.summary
const homeAttendanceQuery = api.dashboardReports.homeAttendance
const pinnedQuery = api.announcements.pinnedForHome

type FamilyFinance = FunctionReturnType<typeof api.dashboardReports.familyFinance>

function toHomeFinance(result: Loadable<FamilyFinance>): Loadable<HomeFinance> {
  if (result === undefined || result instanceof Error) return result
  return result.state === 'ready' ? { state: 'ready', dueCents: result.dueCents, availableCents: result.travelBalanceCents } : { state: result.state }
}

const noSources: ReadonlySet<HomeTileSource> = new Set()

/**
 * Keeps showing the last summary while the next one loads (the summary is re-read for the new day
 * after Chicago midnight), so the tiles do not flash back to skeletons. An error clears it, so
 * "Try again" after a failure shows the loading state rather than older data.
 */
function useSteadySummary(current: Loadable<StudentHomeSummary>): Loadable<StudentHomeSummary> {
  const [last, setLast] = useState<StudentHomeSummary | undefined>(undefined)
  const next = current instanceof Error ? undefined : current ?? last
  if (next !== last) setLast(next)
  return current === undefined ? last : current
}

/**
 * Loads every Home source without throwing (useQueries reports errors as values), so one failed
 * query only breaks its own tile. "Try again" drops the tile's subscriptions for a tick and
 * subscribes again, which asks the server to run the queries afresh.
 */
function useStudentHomeData(studentId: Id<'students'>, asOfDay: string) {
  const [paused, setPaused] = useState(noSources)
  useEffect(() => {
    if (paused.size === 0) return
    const timer = window.setTimeout(() => setPaused(noSources), 0)
    return () => window.clearTimeout(timer)
  }, [paused])
  const queries = useMemo(() => {
    const all = {
      summary: { query: summaryQuery, args: { asOfDay } },
      attendance: { query: homeAttendanceQuery, args: { studentId } },
      announcements: { query: pinnedQuery, args: {} },
      finance: { query: api.dashboardReports.familyFinance, args: { studentId } },
    }
    return Object.fromEntries(Object.entries(all).filter(([source]) => !paused.has(source as HomeTileSource)))
  }, [studentId, asOfDay, paused])
  const results = useQueries(queries)
  // A tile can retry several sources in one go (the hero reads the summary and the pinned messages).
  // Next up and This week read the summary's agenda, so retrying them re-runs the summary too.
  const retry = useCallback((source: HomeTileSource) => setPaused(previous => {
    const sources = source === 'events' ? ['events', 'summary'] as const : [source]
    return sources.every(item => previous.has(item)) ? previous : new Set([...previous, ...sources])
  }), [])
  const summary = useSteadySummary(results.summary as Loadable<StudentHomeSummary>)
  const legacyEvents = useLegacyEvents(summary, paused.has('events'))
  const events = useAgendaEvents(summary, legacyEvents)
  return {
    summary,
    attendance: results.attendance as Loadable<HomeAttendance>,
    announcements: results.announcements as Loadable<PinnedAnnouncement[]>,
    finance: toHomeFinance(results.finance as Loadable<FamilyFinance>),
    events,
    retry,
  }
}

/** Student Home for the signed-in Student. `studentId` is the Student's own record (viewer.students[0]). */
export function StudentHome({ studentId, email }: { studentId: Id<'students'>; email?: string }) {
  const now = useNow()
  const asOfDay = chicagoDateKey(now)
  const { summary, attendance, announcements, finance, events, retry } = useStudentHomeData(studentId, asOfDay)
  const signup = useLiveSignupSource()
  const handlers = useMemo<StudentHomeHandlers>(() => ({ signup, retry }), [signup, retry])
  // Mounted here, not in the view: the previews render the view without a backend.
  return <div className="flex min-w-0 flex-col gap-2.5 md:mx-auto md:w-full md:max-w-[720px] lg:mx-0 lg:max-w-none lg:gap-4">
    <TaskSheetEmailContext.Provider value={email}><StudentHomeView summary={summary} attendance={attendance} announcements={announcements} finance={finance} events={events} now={now} handlers={handlers} /></TaskSheetEmailContext.Provider>
    {summary && !(summary instanceof Error) && summary.eventsCut && <p className="m-0 text-[14px] text-vs-text-2">{homeCopy.agenda.cut}</p>}
    <div><AskCoachButton email={email} /></div>
  </div>
}
