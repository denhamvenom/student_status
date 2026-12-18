import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { zonedWallTimeToUtc } from '../../../../../shared/chicago-time'
import type { Id } from '../../../../../convex/_generated/dataModel'
import { EventVolunteersView, type JobActions } from '../EventVolunteersView'
import { NewEventHelpStep } from '../NewEventHelpStep'
import { NewVolunteerListWizard } from '../NewVolunteerListWizard'
import { ParentSearchContext } from '../ParentPicker'
import { OpenSpotsView, useOpenSpotsWindow, VolunteerHomeCardView } from '../OpenSpotsViews'
import { countsByEvent, eventCountLine, markedSlotId, SPOT_PARAM } from '../openSpots'
import { VolunteerListDetailView, VolunteerListsView } from '../VolunteerListViews'
import { volunteerStaffCopy } from '../copy'
import type { EventJobs, ListDetail, ListSummary, OpenSpot, OpenSpotsWindow, ParentOption, SlotActions, StaffSlot } from '../types'
import { jobArgs, type JobDraft } from '../logic'

/**
 * Development-only preview of the Coach and Travel Lead volunteer screens with fictional data and no backend (main.tsx loads it
 * only when import.meta.env.DEV): /__volunteer-staff-preview?view=lists|home|new|detail|event|newEvent&theme=dark&open=1
 * Open spots: show=all (All upcoming), spots=more|empty|loading. Home card: n=<count>. A marked spot: view=detail&spot=slot-week-3.
 * The event section opens by itself; add #event-volunteers with open=0 to see it opened the way a link from Open spots does.
 * Everything works in memory: add and remove people, remove a spot, add jobs. Nothing is saved. Names are made up.
 */
const jobIdOf = (value: string) => value as Id<'volunteerJobs'>
const day = (date: string, time = '12:00') => zonedWallTimeToUtc(date, time)
const NAMES = ['Alex Rivera', 'Sam Okafor', 'Jordan Lee', 'Priya Natarajan', 'Casey Moreau', 'Taylor Brooks', 'Morgan Ellis', 'Riley Chen']
const STUDENTS = [['Jamie Rivera'], ['Quinn Okafor', 'Avery Okafor'], ['Rowan Lee'], ['Dev Natarajan'], ['Sky Moreau'], ['Parker Brooks'], ['Emery Ellis'], ['Finley Chen']]
const parents: ParentOption[] = NAMES.map((name, index) => ({ userId: `parent-${index}` as Id<'appUsers'>, name, studentNames: STUDENTS[index] }))

const WEEKS = ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22']
const slotFor = (index: number, kind: StaffSlot['kind'], startsAt: number, endsAt: number, allDay: boolean, capacity: number, names: string[]): StaffSlot => ({
  slotId: `slot-${kind}-${index}` as Id<'volunteerSlots'>, kind, startsAt, endsAt, allDay, filled: names.length, capacity, spotsLeft: Math.max(0, capacity - names.length), full: names.length >= capacity,
  volunteers: names.map((name, n) => ({ signupId: `signup-${kind}-${index}-${n}` as Id<'volunteerSignups'>, userId: `parent-${NAMES.indexOf(name)}` as Id<'appUsers'>, name, addedByStaff: n === 1 && index === 2 })),
})
// The week of Jan 25 was removed (spring break stand-in), so the dates cover ten weeks but the list has nine spots.
const weekSlots = (): StaffSlot[] => WEEKS.map((week, index) => slotFor(index, 'week', day(week, '00:00'), day(WEEKS[index + 1] ?? '2027-03-01', '00:00'), true, 2, index === 0 ? [NAMES[0], NAMES[1]] : index === 1 ? [NAMES[2]] : index === 2 ? [NAMES[3], NAMES[4]] : [])).filter((_slot, index) => index !== 5)

const listBase = { place: 'The build site', note: 'Individually wrapped snacks and water, please. No nuts. Drop off at the front door by 4 PM.', repeat: 'weekly' as const, weekdays: [], startDate: '2026-12-21', endDate: '2027-02-28', startTime: null, endTime: null, seasonEndDate: '2027-05-31' }
const detailFixture = (): ListDetail => ({ list: { jobId: jobIdOf('list-1'), title: 'Snacks and drinks', familiesPerSlot: 2, createdByName: 'Coach Dana', createdAt: day('2026-12-16'), ...listBase }, slots: weekSlots() })
const summaries = (): ListSummary[] => [
  { jobId: jobIdOf('list-1'), title: 'Snacks and drinks', ...listBase, familiesPerSlot: 2, slotCount: 9, upcomingSlotCount: 9, upcomingFilled: 5, upcomingCapacity: 18, nextSlotStartsAt: day('2026-12-21', '00:00'), lastSlotEndsAt: day('2027-03-01', '00:00'), createdByName: 'Coach Dana', createdAt: day('2026-12-16') },
  { jobId: jobIdOf('list-2'), title: 'Field Build Day lunch', place: 'Shop', note: null, repeat: 'chosenDays', weekdays: [6], startDate: '2027-01-09', endDate: '2027-02-06', startTime: '11:00', endTime: '13:00', seasonEndDate: '2027-05-31', familiesPerSlot: 3, slotCount: 5, upcomingSlotCount: 5, upcomingFilled: 15, upcomingCapacity: 15, nextSlotStartsAt: day('2027-01-09', '11:00'), lastSlotEndsAt: day('2027-02-06', '13:00'), createdByName: 'Coach Dana', createdAt: day('2026-12-14') },
]

const eventWindow = { eventId: 'event-1' as Id<'events'>, name: 'Regional Qualifier', startsAt: day('2027-03-04', '07:30'), endsAt: day('2027-03-06', '17:00'), place: 'Convention Center', canceled: false, jobsBlockedReason: null as EventJobs['event']['jobsBlockedReason'] }
const eventFixture = (reason: EventJobs['event']['jobsBlockedReason'] = null, empty = false): EventJobs => ({
  event: { ...eventWindow, jobsBlockedReason: reason, ...(reason === 'series' ? { name: 'Tuesday build meeting' } : reason === 'ended' ? { name: 'Fall Kickoff Cookout' } : {}) },
  jobs: empty ? [] : [
    { jobId: jobIdOf('job-1'), title: 'Cook dinner for the pit crew', note: 'Feeds about 25. Bring it hot to the pit area by 5:30 PM.', peopleNeeded: 1, followsEvent: false, slots: [
      slotFor(10, 'time', day('2027-03-04', '16:30'), day('2027-03-04', '19:00'), false, 1, [NAMES[5]]), slotFor(11, 'time', day('2027-03-05', '16:30'), day('2027-03-05', '19:00'), false, 1, [])] },
    { jobId: jobIdOf('job-2'), title: 'Chaperone at the hotel', note: null, peopleNeeded: 2, followsEvent: true, slots: [slotFor(12, 'event', eventWindow.startsAt, eventWindow.endsAt, false, 2, [NAMES[6]])] },
  ],
})

// Open spots fixtures. "Now" is fixed (Dec 17, 2026, 9 AM) so the Next 2 weeks filter always cuts in the same place.
const PREVIEW_NOW = day('2026-12-17', '09:00')
const openSpot = (id: string, spot: Partial<OpenSpot> & Pick<OpenSpot, 'jobTitle' | 'startsAt' | 'filled' | 'capacity'>): OpenSpot => ({
  slotId: `open-${id}` as Id<'volunteerSlots'>, jobId: jobIdOf(`open-job-${id}`), jobKind: 'list', place: null, eventId: null, eventName: null, slotKind: 'week', endsAt: spot.startsAt === null ? null : spot.startsAt + 7 * 86_400_000, allDay: true, ...spot,
})
const OPEN_SPOTS: OpenSpot[] = [
  openSpot('a', { jobTitle: 'Snacks and drinks', place: 'The build site', startsAt: day('2026-12-21', '00:00'), filled: 1, capacity: 2 }),
  openSpot('b', { jobTitle: 'Cook dinner for the pit crew', jobKind: 'eventJob', eventId: 'event-1' as Id<'events'>, eventName: 'Regional Qualifier', slotKind: 'time', startsAt: day('2026-12-30', '16:30'), endsAt: day('2026-12-30', '19:00'), allDay: false, filled: 0, capacity: 1 }),
  openSpot('c', { jobTitle: 'Snacks and drinks', place: 'The build site', startsAt: day('2026-12-28', '00:00'), filled: 0, capacity: 2 }),
  openSpot('d', { jobTitle: 'Chaperone at the hotel', jobKind: 'eventJob', eventId: 'event-2' as Id<'events'>, eventName: 'A very long event name that wraps onto a second line on a phone screen', slotKind: 'event', startsAt: day('2027-01-08', '15:00'), endsAt: day('2027-01-10', '12:00'), allDay: false, filled: 1, capacity: 3 }),
  openSpot('e', { jobTitle: 'Field Build Day lunch', place: 'Shop', slotKind: 'day', startsAt: day('2027-01-09', '11:00'), endsAt: day('2027-01-09', '13:00'), allDay: false, filled: 0, capacity: 2 }),
  openSpot('f', { jobTitle: 'Snacks and drinks', place: 'The build site', startsAt: day('2027-01-18', '00:00'), filled: 0, capacity: 2 }),
  openSpot('g', { jobTitle: 'Snacks and drinks', place: 'The build site', startsAt: day('2027-02-08', '00:00'), filled: 1, capacity: 2 }),
]
const FORTNIGHT = 14 * 86_400_000
const previewOpenSpots = (window: OpenSpotsWindow, mode: string | null) => {
  if (mode === 'empty') return { spots: [], openCount: 0, more: false }
  const spots = OPEN_SPOTS.filter(spot => spot.startsAt !== null && spot.startsAt > PREVIEW_NOW && (window === 'upcoming' || spot.startsAt <= PREVIEW_NOW + FORTNIGHT))
  return { spots, openCount: spots.reduce((total, spot) => total + spot.capacity - spot.filled, 0), more: mode === 'more' }
}
function PreviewOpenSpots({ mode }: { mode: string | null }) {
  const [window, setWindow] = useOpenSpotsWindow()
  return <OpenSpotsView result={mode === 'loading' ? undefined : previewOpenSpots(window, mode)} window={window} onWindow={setWindow} />
}

let counter = 0
function useDemo(reason: EventJobs['event']['jobsBlockedReason'], empty: boolean) {
  const [detail, setDetail] = useState(detailFixture)
  const [event, setEvent] = useState(() => eventFixture(reason, empty))
  const mapSlots = (change: (slot: StaffSlot) => StaffSlot) => {
    setDetail(prior => ({ ...prior, slots: prior.slots.map(change) }))
    setEvent(prior => ({ ...prior, jobs: prior.jobs.map(job => ({ ...job, slots: job.slots.map(change) })) }))
  }
  const refill = (slot: StaffSlot, volunteers: StaffSlot['volunteers']): StaffSlot => ({ ...slot, volunteers, filled: volunteers.length, spotsLeft: Math.max(0, slot.capacity - volunteers.length), full: volunteers.length >= slot.capacity })
  const slotActions: SlotActions = {
    addVolunteer: async (slotId, parent) => {
      await new Promise(resolve => window.setTimeout(resolve, 250))
      const all = [...detail.slots, ...event.jobs.flatMap(job => job.slots)]
      const target = all.find(slot => slot.slotId === slotId)
      if (target?.volunteers.some(person => person.userId === parent.userId)) throw new Error(`${parent.name} is already signed up for this spot. Choose another Parent.`)
      mapSlots(slot => slot.slotId === slotId ? refill(slot, [...slot.volunteers, { signupId: `new-${counter++}` as Id<'volunteerSignups'>, userId: parent.userId, name: parent.name, addedByStaff: true }]) : slot)
    },
    removeVolunteer: async signupId => { mapSlots(slot => slot.volunteers.some(person => person.signupId === signupId) ? refill(slot, slot.volunteers.filter(person => person.signupId !== signupId)) : slot) },
    removeSlot: async slotId => {
      setDetail(prior => ({ ...prior, slots: prior.slots.filter(slot => slot.slotId !== slotId) }))
      setEvent(prior => ({ ...prior, jobs: prior.jobs.map(job => ({ ...job, slots: job.slots.filter(slot => slot.slotId !== slotId) })) }))
    },
  }
  const jobActions: JobActions = {
    addJob: async args => {
      const followsEvent = !args.timeSlots
      const slots = followsEvent ? [slotFor(counter++, 'event', eventWindow.startsAt, eventWindow.endsAt, false, args.peopleNeeded, [])] : args.timeSlots!.map(window => slotFor(counter++, 'time', window.startsAt, window.endsAt, false, args.peopleNeeded, []))
      setEvent(prior => ({ ...prior, jobs: [...prior.jobs, { jobId: `job-new-${counter++}` as Id<'volunteerJobs'>, title: args.title, note: args.note ?? null, peopleNeeded: args.peopleNeeded, followsEvent, slots }] }))
    },
    updateJob: async (jobId, args) => setEvent(prior => ({ ...prior, jobs: prior.jobs.map(job => job.jobId === jobId ? { ...job, title: args.title, note: args.note || null, peopleNeeded: args.peopleNeeded } : job) })),
    removeJob: async jobId => setEvent(prior => ({ ...prior, jobs: prior.jobs.filter(job => job.jobId !== jobId) })),
    addTimeSlot: async (jobId, window) => setEvent(prior => ({ ...prior, jobs: prior.jobs.map(job => job.jobId === jobId ? { ...job, followsEvent: false, slots: [...job.slots.filter(slot => slot.kind !== 'event'), slotFor(counter++, 'time', window.startsAt, window.endsAt, false, job.peopleNeeded, [])] } : job) })),
  }
  return { detail, event, slotActions, jobActions }
}

const views = ['lists', 'home', 'new', 'detail', 'event', 'newEvent'] as const
const variants = ['normal', 'series', 'seriesEmpty', 'ended'] as const
type View = typeof views[number]

export default function VolunteerStaffPreview() {
  const [params] = useSearchParams()
  const arrivedAtVolunteers = useLocation().hash === '#event-volunteers'
  const requested = params.get('view')
  const view: View = views.includes(requested as View) ? requested as View : 'lists'
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
  const { setTheme } = useTheme()
  useEffect(() => { setTheme(theme) }, [setTheme, theme])
  const variant = variants.includes(params.get('variant') as typeof variants[number]) ? params.get('variant') as typeof variants[number] : 'normal'
  const demo = useDemo(variant === 'series' || variant === 'seriesEmpty' ? 'series' : variant === 'ended' ? 'ended' : null, variant === 'seriesEmpty')
  const now = useMemo(() => Date.now(), [])
  const [drafts, setDrafts] = useState<JobDraft[]>([])
  const useFictionalParents = (search: string) => parents.filter(parent => parent.name.toLowerCase().includes(search.toLowerCase()))
  // The event section opens by itself so a screenshot shows it.
  useEffect(() => { if (view === 'event' && !arrivedAtVolunteers) { const section = document.getElementById('event-volunteers'); if (section instanceof HTMLDetailsElement) section.open = params.get('open') !== '0' } })
  const link = (next: View, nextTheme = theme) => `?view=${next}&theme=${nextTheme}${variant === 'normal' ? '' : `&variant=${variant}`}`
  const chip = 'inline-flex min-h-11 items-center rounded-full border border-border px-3 aria-[current=page]:bg-accent'
  return <ParentSearchContext.Provider value={useFictionalParents}>
    <main className="app-content" style={{ padding: 14, maxWidth: 960, margin: '0 auto' }}>
      {view === 'lists' && <VolunteerListsView lists={summaries()} openSpots={<PreviewOpenSpots mode={params.get('spots')} />} />}
      {view === 'home' && <div className="grid gap-4"><h1>Home (staff)</h1>
        <VolunteerHomeCardView summary={{ spotCount: Number(params.get('n') ?? previewOpenSpots('twoWeeks', null).spots.length) }} />
        <p className="muted">The card above is hidden at 0. Below: an Events list card with the new count line.</p>
        <div className="card"><span className="eyebrow">Competition</span><h3>Regional Qualifier</h3><p>Thu, Mar 4 to Sat, Mar 6</p><p className="muted">Convention Center</p><p>{eventCountLine(countsByEvent([{ eventId: 'event-1' as Id<'events'>, filled: 1, capacity: 4 }]), 'event-1')}</p></div></div>}
      {view === 'new' && <div className="grid gap-4"><h1>{volunteerStaffCopy.wizard.title}</h1><div className="card"><NewVolunteerListWizard now={now} seasonEndDate={params.get('season') ?? '2027-05-31'} onCancel={() => toast('Cancel pressed')} onCreate={async args => { await new Promise(resolve => window.setTimeout(resolve, 300)); return { slotCount: args.repeat === 'weekly' ? 10 : 4, jobId: 'list-1' } }} onPosted={(title, count) => toast.success(volunteerStaffCopy.wizard.posted(title, count))} /></div></div>}
      {view === 'detail' && <VolunteerListDetailView detail={demo.detail} markedSlotId={markedSlotId(params.get(SPOT_PARAM), demo.detail.slots.map(slot => slot.slotId))} now={now} actions={demo.slotActions} onDone={message => { toast.success(message) }} onEdit={async () => undefined} onRemoveList={async () => { toast.success('Removed (preview only)') }} />}
      {view === 'event' && <div className="grid gap-4"><h1>{demo.event.event.name}</h1><EventVolunteersView data={demo.event} openOnLoad={arrivedAtVolunteers} now={now} slotActions={demo.slotActions} jobActions={demo.jobActions} onDone={message => { toast.success(message) }} /></div>}
      {view === 'newEvent' && <div className="grid gap-4"><h1>{volunteerStaffCopy.newEvent.heading}</h1><div className="card"><NewEventHelpStep jobs={drafts} onJobs={setDrafts} event={{ startsAt: eventWindow.startsAt, endsAt: eventWindow.endsAt }} onSkip={() => { setDrafts([]); toast('Skipped') }} /><p className="muted" style={{ marginTop: 12 }}>{drafts.length ? `${drafts.length} to add: ${JSON.stringify(drafts.map(job => jobArgs(job).title))}` : ''}</p></div></div>}
      <nav aria-label="Preview views" className="mt-10 flex flex-wrap gap-2 border-t border-dashed border-border pt-4 text-[12px]">
        {views.map(name => <Link key={name} to={link(name)} aria-current={name === view ? 'page' : undefined} className={chip}>{name}</Link>)}
        <Link to={link(view, theme === 'dark' ? 'light' : 'dark')} className={chip}>{theme === 'dark' ? 'Light' : 'Dark'}</Link>
        {variants.map(name => <Link key={name} to={`?view=event&theme=${theme}&variant=${name}`} aria-current={name === variant && view === 'event' ? 'page' : undefined} className={chip}>{name}</Link>)}
      </nav>
    </main>
  </ParentSearchContext.Provider>
}
