import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { userFacingError } from '@/lib/error-message'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Textarea } from '../../../components/ui/textarea'
import { formatCounts, formatDay } from '../format'
import { volunteerStaffCopy } from './copy'
import { invalidField, LIMITS } from './fieldStyles'
import { spotElementId } from './openSpots'
import { dateRangeLabel, expectedSpotCount, familiesIssue, listStepProblems, parseCount, weekdayList, type ListDraft, type ListField } from './logic'
import { StaffConfirm } from './StaffConfirm'
import { StaffSlotRow } from './StaffSlots'
import type { ListDetail, ListSummary, SlotActions } from './types'

const copy = volunteerStaffCopy
export const LISTS_PATH = '/volunteer-lists'

export function PageHead({ title, description }: { title: string; description?: string }) {
  return <div className="page-head"><div><h1>{title}</h1>{description && <p className="muted lead">{description}</p>}</div></div>
}

type Shape = Pick<ListSummary, 'repeat' | 'weekdays' | 'startDate' | 'endDate'>
const unitOf = (list: Shape) => list.repeat === 'chosenDays' ? 'days' as const : 'weeks' as const

/** "Each week · Dec 21 to Feb 14", then "1 week removed" when a spot was taken out of the dates. */
const repeatLine = (list: Shape, liveSpots?: number) => {
  const how = list.repeat === 'weekly' ? copy.detail.repeatEach : list.repeat === 'chosenDays' ? copy.detail.repeatChosen(weekdayList(list.weekdays)) : ''
  const dates = list.startDate && list.endDate ? dateRangeLabel(list.startDate, list.endDate) : ''
  const expected = liveSpots === undefined ? null : expectedSpotCount(list)
  const removed = expected !== null && liveSpots !== undefined && expected > liveSpots ? copy.detail.removedNote(expected - liveSpots, unitOf(list)) : ''
  return [how, dates, removed].filter(Boolean).join(' · ')
}

/** Volunteers: Open spots first (`openSpots`), then every Volunteer list this season with how full it is. Coaches and Travel Leads only. */
export function VolunteerListsView({ lists, openSpots }: { lists: ListSummary[] | undefined | Error; openSpots?: ReactNode }) {
  const text = copy.list
  let body: ReactNode
  if (lists === undefined) body = <p role="status">{text.loading}</p>
  else if (lists instanceof Error) body = <p role="alert" className="open-text">{userFacingError(lists, text.loadFailed)}</p>
  else if (lists.length === 0) body = <section className="card grid gap-2"><h2 className="m-0">{text.emptyTitle}</h2><p className="m-0 muted">{text.emptyBody}</p><div><Button render={<Link to={`${LISTS_PATH}/new`} />} nativeButton={false}>{text.newButton}</Button></div></section>
  else body = <ul className="m-0 grid list-none gap-3 p-0">{lists.map(list => <li key={list.jobId}>
    <Link to={`${LISTS_PATH}/${list.jobId}`} aria-label={text.viewing(list.title)} className="grid min-h-11 gap-1 rounded-lg border border-border bg-card p-4 no-underline shadow-sm hover:border-primary">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><strong className="text-base break-words text-foreground">{list.title}</strong>
        <span className="text-sm font-bold text-muted-foreground">{list.upcomingSlotCount === 0 ? text.noUpcoming : formatCounts({ filled: list.upcomingFilled, capacity: list.upcomingCapacity })}</span></span>
      <span className="text-sm text-muted-foreground">{[repeatLine(list, list.slotCount), list.place ? text.place(list.place) : ''].filter(Boolean).join(' · ')}</span>
      {list.nextSlotStartsAt !== null && <span className="text-sm text-muted-foreground">{text.nextSpot(formatDay(list.nextSlotStartsAt))}</span>}
    </Link></li>)}</ul>
  return <div className="grid gap-4">
    <PageHead title={text.title} description={text.description} />
    {openSpots}
    <h2 className="m-0 pt-4">{text.listsHeading}</h2>
    {lists && !(lists instanceof Error) && lists.length > 0 && <div><Button render={<Link to={`${LISTS_PATH}/new`} />} nativeButton={false}>{text.newButton}</Button></div>}
    {body}
  </div>
}

export type ListEditArgs = { title: string; place: string; note: string; familiesPerSlot: number }

/** Edit a list's title, place, note and families per slot. Dates and days stay fixed; remove a spot or the list instead. */
function EditListForm({ list, onSave, onCancel }: { list: ListDetail['list']; onSave: (args: ListEditArgs) => Promise<void>; onCancel: () => void }) {
  const text = copy.editList, fields = copy.wizard.fields
  const [draft, setDraft] = useState({ title: list.title, place: list.place ?? '', note: list.note ?? '', families: String(list.familiesPerSlot) })
  const [problems, setProblems] = useState<{ field: ListField; message: string }[]>([])
  const [serverProblem, setServerProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const patch = (change: Partial<typeof draft>) => { setDraft(prior => ({ ...prior, ...change })); setProblems([]); setServerProblem('') }
  async function save() {
    const asDraft = { title: draft.title, place: draft.place, note: draft.note, families: draft.families } as ListDraft
    const found = [...listStepProblems('what', asDraft, { now: Date.now() }), ...(familiesIssue(asDraft) ? [{ field: 'families' as ListField, message: familiesIssue(asDraft) }] : [])]
    if (found.length) { setProblems(found); window.setTimeout(() => document.getElementById(`edit-${found[0].field}`)?.focus(), 0); return }
    setBusy(true); setServerProblem('')
    try { await onSave({ title: draft.title, place: draft.place, note: draft.note, familiesPerSlot: parseCount(draft.families) ?? 1 }) } catch (cause) { setServerProblem(userFacingError(cause)) } finally { setBusy(false) }
  }
  const messageFor = (field: ListField) => problems.find(problem => problem.field === field)?.message
  const tie = (field: ListField) => ({ id: `edit-${field}`, className: invalidField, 'aria-invalid': messageFor(field) ? true : undefined, 'aria-describedby': messageFor(field) ? `edit-${field}-error` : undefined } as const)
  const message = (field: ListField) => messageFor(field) ? <span id={`edit-${field}-error`} role="alert" className="text-sm font-semibold text-[var(--stop-dot)]">{messageFor(field)}</span> : null
  return <form noValidate aria-label={text.title} onSubmit={event => { event.preventDefault(); void save() }} className="card grid gap-4">
    <h2 className="m-0">{text.title}</h2>
    <label className="grid gap-2 font-semibold">{fields.title}<Input value={draft.title} onChange={event => patch({ title: event.target.value })} maxLength={LIMITS.title} {...tie('title')} />{message('title')}</label>
    <label className="grid gap-2 font-semibold">{fields.place}<Input value={draft.place} onChange={event => patch({ place: event.target.value })} maxLength={LIMITS.place} {...tie('place')} />{message('place')}</label>
    <label className="grid gap-2 font-semibold">{fields.note}<Textarea value={draft.note} onChange={event => patch({ note: event.target.value })} maxLength={LIMITS.note} rows={3} {...tie('note')} />{message('note')}</label>
    <label className="grid gap-2 font-semibold sm:max-w-[220px]">{fields.families}<Input type="number" inputMode="numeric" min={1} max={20} step={1} value={draft.families} onChange={event => patch({ families: event.target.value })} {...tie('families')} />{message('families')}</label>
    <p className="m-0 text-sm text-muted-foreground">{text.dateNote}</p>
    {serverProblem && <p role="alert" className="m-0 rounded-sm border border-destructive p-3 text-sm font-semibold text-destructive">{serverProblem}</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy ? text.saving : text.save}</Button><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{text.cancel}</Button></div>
  </form>
}

/** One list: its details, every spot with filled/needed and the volunteers' names, and Edit / Remove list. */
export function VolunteerListDetailView({ detail, now, actions, onEdit, onRemoveList, onDone, markedSlotId = null }: { markedSlotId?: string | null; detail: ListDetail | undefined; now: number; actions: SlotActions; onEdit: (args: ListEditArgs) => Promise<void>; onRemoveList: () => Promise<void>; onDone: (message: string) => void }) {
  const text = copy.detail
  const [editing, setEditing] = useState(false)
  const back = <Link className="back" to={LISTS_PATH}>{text.back}</Link>
  // Coming from Open spots: bring the named spot into view and move focus to it (once the list has loaded).
  const loaded = detail !== undefined
  useEffect(() => {
    if (!loaded || !markedSlotId) return
    const row = document.getElementById(spotElementId(markedSlotId))
    row?.scrollIntoView({ block: 'center' })
    row?.focus({ preventScroll: true })
  }, [loaded, markedSlotId])
  if (detail === undefined) return <>{back}<p role="status">{text.loading}</p></>
  const { list, slots } = detail
  const volunteerCount = slots.reduce((total, slot) => total + slot.filled, 0)
  const rowActions = (): SlotActions => slots.length > 1 ? actions : { addVolunteer: actions.addVolunteer, removeVolunteer: actions.removeVolunteer }
  return <div className="grid gap-4">
    {back}
    <PageHead title={list.title} description={[list.place ? copy.list.place(list.place) : '', repeatLine(list, slots.length)].filter(Boolean).join(' · ')} />
    {list.note && <p className="m-0 whitespace-pre-line">{list.note}</p>}
    <p className="m-0 text-sm text-muted-foreground">{text.stats(slots.length, unitOf(list), list.familiesPerSlot, volunteerCount)}</p>
    <p className="m-0 text-sm text-muted-foreground">{text.createdBy(list.createdByName)}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" aria-expanded={editing} onClick={() => setEditing(open => !open)}>{text.edit}</Button>
      <StaffConfirm title={text.removeListTitle(list.title)} description={text.removeListBody(volunteerCount)} confirmLabel={text.removeList} onConfirm={onRemoveList}>{text.removeList}</StaffConfirm>
    </div>
    {editing && <EditListForm list={list} onCancel={() => setEditing(false)} onSave={async args => { await onEdit(args); setEditing(false); onDone(text.saved) }} />}
    {slots.length === 1 && <p className="m-0 text-sm text-muted-foreground">{text.lastSpotHint}</p>}
    <ul aria-label={text.spots} className="m-0 grid list-none gap-3 p-0">{slots.map(slot => <StaffSlotRow key={slot.slotId} slot={slot} now={now} actions={rowActions()} onDone={onDone} marked={slot.slotId === markedSlotId} />)}</ul>
  </div>
}
