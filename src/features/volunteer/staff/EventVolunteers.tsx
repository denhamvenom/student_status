import { useMemo, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'
import type { Id } from '../../../../convex/_generated/dataModel'
import { api } from '../../../../convex/_generated/api'
import { EventVolunteersView, type JobActions } from './EventVolunteersView'
import { useSlotActions } from './VolunteerListPages'

/**
 * "Volunteers" on the staff event page (Coaches and Travel Leads). Jobs Parents can sign up for at this event, with names.
 * The server says when jobs can't be added (a repeating meeting, an event that is over, canceled or in Past events). Mentors-only events don't show it.
 */
export function EventVolunteers({ eventId }: { eventId: Id<'events'> }) {
  const data = useQuery(api.volunteerStaff.eventJobs, { eventId })
  const addJob = useMutation(api.volunteerStaff.addEventJob)
  const updateJob = useMutation(api.volunteerStaff.updateEventJob)
  const removeJob = useMutation(api.volunteerStaff.removeEventJob)
  const addTimeSlot = useMutation(api.volunteerStaff.addJobTimeSlot)
  const slotActions = useSlotActions()
  const [now] = useState(() => Date.now())
  const openOnLoad = useLocation().hash === '#event-volunteers'
  const jobActions = useMemo<JobActions>(() => ({
    addJob: async args => { await addJob({ eventId, ...args }) },
    updateJob: async (jobId, args) => { await updateJob({ jobId, ...args }) },
    removeJob: async jobId => { await removeJob({ jobId }) },
    addTimeSlot: async (jobId, window) => { await addTimeSlot({ jobId, ...window }) },
  }), [eventId, addJob, updateJob, removeJob, addTimeSlot])
  // Parents can't see a Mentors-only event, so there is nothing to staff.
  if (data && data.event.jobsBlockedReason === 'mentorsOnly') return null
  return <EventVolunteersView data={data} now={now} slotActions={slotActions} jobActions={jobActions} openOnLoad={openOnLoad} onDone={message => { toast.success(message) }} />
}
