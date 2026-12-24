import { useMemo } from 'react'
import { api } from '../../../convex/_generated/api'
import { useBoundaryQuery } from '../mentor-home/useBoundaryQuery'
import { useNow } from '../student-home/useNow'
import { CoachHomeView } from './CoachHomeView'
import type { CoachHomeHandlers, CoachSummary, PinnedData, TeamMoneyData, WhoIsHereData } from './contract'
import { useRetryableQuery } from './useRetryableQuery'

const summaryQuery = api.coachHome.summary
const hereQuery = api.coachHome.whoIsHere
const moneyQuery = api.dashboardReports.team
const pinnedQuery = api.announcements.pinnedForStaffHome

/**
 * The Coach's Home. The two Coach Home queries follow the server's `nextChangeAt`, not the clock (useBoundaryQuery); the screen's
 * own `now` only draws them. Each of the four lookups loads and fails on its own. Nothing is kept in browser storage.
 */
export function CoachHome({ name }: { name: string }) {
  const now = useNow()
  const summary = useBoundaryQuery<CoachSummary>(summaryQuery)
  const here = useBoundaryQuery<WhoIsHereData>(hereQuery)
  const money = useRetryableQuery<TeamMoneyData>(moneyQuery)
  const pinned = useRetryableQuery<PinnedData>(pinnedQuery)
  const handlers = useMemo<CoachHomeHandlers>(() => ({ retrySummary: summary.retry, retryHere: here.retry, retryMoney: money.retry, retryPinned: pinned.retry }), [summary.retry, here.retry, money.retry, pinned.retry])
  return <CoachHomeView name={name} now={now} summary={summary.data} here={here.data} money={money.data} pinned={pinned.data} handlers={handlers} />
}
