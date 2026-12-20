import type { Id } from '../../../convex/_generated/dataModel'
import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { HomeAgendaRow, HomeAttendance, PinnedAnnouncement, WhatsLeftItem } from '../student-home/contract'

/** studentHome.parentSummary: one active student linked to the signed-in parent. */
export type ParentHomeSummary = {
  studentId: Id<'students'>
  whatsLeft: WhatsLeftItem[]
  nextEvent: {
    eventId: Id<'events'>
    name: string
    startsAt: number
    location: string | null
    status: 'pending' | 'confirmed' | 'waitlist'
  } | null
  /** The earliest moment `nextEvent` can change on its own (it starts, or the Chicago day ends). Absent from an older backend. */
  nextChangeAt?: number
  /** Next and This week rows for the signed-in Parent (events for any linked student). Absent for staff and from an older backend. */
  agenda?: HomeAgendaRow[]
  /** True when more events end in Home's 60-day window than Home reads; Home then says so. */
  eventsCut?: boolean
}

/** dashboardReports.homeAttendance, scoped to one linked student. */
export type ParentHomeAttendance = HomeAttendance

/** announcements.pinnedForParentHome. */
export type ParentPinnedAnnouncement = PinnedAnnouncement

/** dashboardReports.familyFinance: total fees are chargedCents; available funds are personalAvailableCents + fundraisingAvailableCents. */
export type ParentHomeFinance = FunctionReturnType<typeof api.dashboardReports.familyFinance>
