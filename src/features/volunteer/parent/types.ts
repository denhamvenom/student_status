import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'

/** volunteer.openJobs: what a Parent can sign up for (counts only, never other people). */
export type OpenJobs = FunctionReturnType<typeof api.volunteer.openJobs>
export type VolunteerJob = OpenJobs['lists'][number]
export type VolunteerSlot = VolunteerJob['slots'][number]
export type EventJobs = OpenJobs['events'][number]
/** volunteer.mySignups: the Parent's own spots that have not ended. */
export type MySignup = FunctionReturnType<typeof api.volunteer.mySignups>[number]
export type SlotId = Id<'volunteerSlots'>
export type JobId = Id<'volunteerJobs'>
export type SignupId = Id<'volunteerSignups'>

type Loadable<T> = T | Error | undefined

/** What the Help needed and Your volunteer spots cards read. */
export type VolunteerData = { open: Loadable<OpenJobs>; mine: Loadable<MySignup[]> }

/** What the cards do. Both throw the server's message on failure; the cards show it with a way forward. */
export type VolunteerActions = {
  signUp: (slotIds: SlotId[]) => Promise<void>
  cancel: (signupId: SignupId) => Promise<void>
}
