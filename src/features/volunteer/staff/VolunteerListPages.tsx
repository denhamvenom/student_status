import { useMemo, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { Id } from '../../../../convex/_generated/dataModel'
import { api } from '../../../../convex/_generated/api'
import { volunteerStaffCopy } from './copy'
import { NewVolunteerListWizard } from './NewVolunteerListWizard'
import { OpenSpotsSection } from './OpenSpotsViews'
import { markedSlotId, SPOT_PARAM } from './openSpots'
import { LISTS_PATH, PageHead, VolunteerListDetailView, VolunteerListsView } from './VolunteerListViews'
import type { SlotActions } from './types'

/** Minute-rounded "now", fixed for the life of the page so the queries that take it don't re-subscribe every render. */
const useStartedAt = () => useState(() => Math.floor(Date.now() / 60_000) * 60_000)[0]

/** Slot actions shared by the Volunteer lists detail and the event page: add or remove a volunteer, remove a spot. */
export function useSlotActions(withRemoveSlot = true): SlotActions {
  const add = useMutation(api.volunteerStaff.addVolunteer)
  const removeVolunteer = useMutation(api.volunteerStaff.removeVolunteer)
  const removeSlot = useMutation(api.volunteerStaff.removeSlot)
  return useMemo(() => ({
    addVolunteer: async (slotId, parent) => { await add({ slotId, userId: parent.userId }) },
    removeVolunteer: async signupId => { await removeVolunteer({ signupId }) },
    ...(withRemoveSlot ? { removeSlot: async (slotId: Id<'volunteerSlots'>) => { await removeSlot({ slotId }) } } : {}),
  }), [add, removeVolunteer, removeSlot, withRemoveSlot])
}

const say = (message: string) => { toast.success(message) }

/** /volunteer-lists, shown as "Volunteers": Open spots, then the lists. */
function VolunteerListsPage() {
  const asOf = useStartedAt()
  const lists = useQuery(api.volunteerStaff.listLists, { asOf })
  return <VolunteerListsView lists={lists} openSpots={<OpenSpotsSection />} />
}

/** /volunteer-lists/new */
function NewVolunteerListPage() {
  const create = useMutation(api.volunteerStaff.createList)
  const navigate = useNavigate()
  const now = useStartedAt()
  // The wizard waits for the season's last day, so its default end date never runs past it.
  const season = useQuery(api.volunteerStaff.seasonEnd, { asOf: now })
  return <div className="grid gap-4">
    <PageHead title={volunteerStaffCopy.wizard.title} />
    {season === undefined ? <p role="status">{volunteerStaffCopy.wizard.loading}</p> : <div className="card">
      <NewVolunteerListWizard now={now} seasonEndDate={season.seasonEndDate} onCancel={() => navigate(LISTS_PATH)}
        onCreate={args => create(args)}
        onPosted={(title, count, jobId) => { toast.success(volunteerStaffCopy.wizard.posted(title, count)); navigate(`${LISTS_PATH}/${jobId}`) }} />
    </div>}
  </div>
}

/** /volunteer-lists/:jobId */
function VolunteerListDetailPage({ jobId }: { jobId: Id<'volunteerJobs'> }) {
  const navigate = useNavigate()
  const now = useStartedAt()
  const detail = useQuery(api.volunteerStaff.getList, { jobId })
  // ?spot= (from Open spots) names the spot to mark; it counts only when it is one of this list's spots.
  const [params] = useSearchParams()
  const marked = detail ? markedSlotId(params.get(SPOT_PARAM), detail.slots.map(slot => slot.slotId)) : null
  const update = useMutation(api.volunteerStaff.updateList)
  const removeList = useMutation(api.volunteerStaff.removeList)
  const actions = useSlotActions()
  // Once the list is removed its query would throw; stop reading it first.
  const [leaving, setLeaving] = useState(false)
  if (leaving) return <p role="status">{volunteerStaffCopy.detail.loading}</p>
  return <VolunteerListDetailView detail={detail} now={now} actions={actions} onDone={say} markedSlotId={marked}
    onEdit={async args => { await update({ jobId, title: args.title, place: args.place, note: args.note, familiesPerSlot: args.familiesPerSlot }) }}
    onRemoveList={async () => {
      setLeaving(true)
      try { await removeList({ jobId }) } catch (cause) { setLeaving(false); throw cause }
      toast.success(volunteerStaffCopy.detail.removed(detail?.list.title ?? 'The list')); navigate(LISTS_PATH)
    }} />
}

/** True for /volunteer-lists, /volunteer-lists/new and /volunteer-lists/{id}. */
export const isVolunteerListPath = (path: string) => /^\/volunteer-lists(\/[^/]+)?$/.test(path)

/** The Volunteer lists pages for a path that isVolunteerListPath. Coaches and Travel Leads only: the caller checks. */
export function VolunteerListRoutes({ path }: { path: string }) {
  if (path === LISTS_PATH) return <VolunteerListsPage />
  if (path === `${LISTS_PATH}/new`) return <NewVolunteerListPage />
  const match = /^\/volunteer-lists\/([^/]+)$/.exec(path)
  if (match) return <VolunteerListDetailPage key={match[1]} jobId={match[1] as Id<'volunteerJobs'>} />
  return null
}
