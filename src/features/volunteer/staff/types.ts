import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../../convex/_generated/api'

export type StaffSlot = FunctionReturnType<typeof api.volunteerStaff.getList>['slots'][number]
export type ListSummary = FunctionReturnType<typeof api.volunteerStaff.listLists>[number]
export type ListDetail = FunctionReturnType<typeof api.volunteerStaff.getList>
export type EventJobs = FunctionReturnType<typeof api.volunteerStaff.eventJobs>
export type EventJob = EventJobs['jobs'][number]
export type ParentOption = FunctionReturnType<typeof api.volunteerStaff.searchParents>[number]

/** What the slot rows can do. Each one throws a ConvexError (shown to the person) when the server refuses. */
export type SlotActions = {
  addVolunteer: (slotId: StaffSlot['slotId'], parent: ParentOption) => Promise<void>
  removeVolunteer: (signupId: StaffSlot['volunteers'][number]['signupId'], name: string) => Promise<void>
  /** Omitted when the slot can't be removed on its own (the only one left, or a job that follows the event). */
  removeSlot?: (slotId: StaffSlot['slotId']) => Promise<void>
}

export type OpenSpotsResult = FunctionReturnType<typeof api.volunteerStaff.openSpots>
export type OpenSpot = OpenSpotsResult['spots'][number]
/** "twoWeeks" is Next 2 weeks (the default); "upcoming" is All upcoming. */
export type OpenSpotsWindow = 'twoWeeks' | 'upcoming'
export type EventCount = FunctionReturnType<typeof api.volunteerStaff.eventCounts>[number]
