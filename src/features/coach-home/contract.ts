import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'

/** coachHome.summary: counts, forms due, Coming up, volunteer needs, key dates and season reminders (Coach only). */
export type CoachSummary = FunctionReturnType<typeof api.coachHome.summary>

type WhoIsHereReturn = FunctionReturnType<typeof api.coachHome.whoIsHere>

/**
 * coachHome.whoIsHere: students clocked in now, team-wide, with at most five short names. `firstClockInAt` is null when nobody is
 * clocked in (the server's validator says so; the type read from its handler does not).
 */
export type WhoIsHereData = Omit<WhoIsHereReturn, 'firstClockInAt'> & { firstClockInAt: number | null }

/** dashboardReports.team: team money totals, or the updating / failed state. */
export type TeamMoneyData = FunctionReturnType<typeof api.dashboardReports.team>

/** announcements.pinnedForStaffHome: pinned messages for staff Home. */
export type PinnedData = FunctionReturnType<typeof api.announcements.pinnedForStaffHome>

export type ComingUpEvent = CoachSummary['comingUp'][number]
export type FormsDueEvent = CoachSummary['needsYou']['formsDue']['events'][number]
export type VolunteerItem = CoachSummary['volunteerNeeds']['items'][number]
export type PinnedMessage = PinnedData[number]

/** What a block's data is right now: still loading (undefined), failed (an Error) or loaded. */
export type Loadable<T> = T | Error | undefined

/** A block's own Try again: re-subscribes that block's query only. */
export type CoachHomeHandlers = {
  retrySummary: () => void
  retryHere: () => void
  retryMoney: () => void
  retryPinned: () => void
}
