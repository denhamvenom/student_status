import { useEffect, useRef, useState } from 'react'
import { userFacingError } from '@/lib/error-message'
import { Button } from '../../../components/ui/button'
import { Card, CardContent } from '../../../components/ui/card'
import { Input } from '../../../components/ui/input'
import operationsStyles from '../../operations/Operations.module.css'
import { Link } from 'react-router'
import { formatCounts } from '../format'
import { volunteerStaffCopy } from './copy'
import { JobFields } from './JobFields'
import { blankJob, jobArgs, jobIssue, parseCount, slotDraftOf, slotWindow, suggestNextSlot, type JobDraft, type JobSlotDraft } from './logic'
import { StaffConfirm } from './StaffConfirm'
import { StaffSlotRow } from './StaffSlots'
import type { EventJob, EventJobs, SlotActions } from './types'

const copy = volunteerStaffCopy.job

export type JobActions = {
  addJob: (args: ReturnType<typeof jobArgs>) => Promise<void>
  updateJob: (jobId: EventJob['jobId'], args: { title: string; note: string; peopleNeeded: number }) => Promise<void>
  removeJob: (jobId: EventJob['jobId']) => Promise<void>
  addTimeSlot: (jobId: EventJob['jobId'], window: { startsAt: number; endsAt: number }) => Promise<void>
}

function JobEditor({ initial, withSlots, event, saveLabel, onSave, onCancel }: { initial: JobDraft; withSlots: boolean; event: { startsAt: number; endsAt: number } | null; saveLabel: string; onSave: (job: JobDraft) => Promise<void>; onCancel: () => void }) {
  const [job, setJob] = useState(initial)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  async function save() {
    const found = jobIssue(job, Date.now())
    if (found) { setProblem(found); return }
    setBusy(true); setProblem('')
    try { await onSave(job) } catch (cause) { setProblem(userFacingError(cause)) } finally { setBusy(false) }
  }
  return <form noValidate aria-label={saveLabel} onSubmit={event => { event.preventDefault(); void save() }} className="grid gap-4 rounded-lg border border-border bg-muted/40 p-3">
    <JobFields job={job} onChange={next => { setJob(next); setProblem('') }} event={event} withSlots={withSlots} invalid={!!problem} />
    {problem && <p role="alert" className="m-0 rounded-sm border border-destructive p-3 text-sm font-semibold text-destructive">{problem}</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy ? volunteerStaffCopy.jobForm.saving : saveLabel}</Button><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{volunteerStaffCopy.jobForm.cancel}</Button></div>
  </form>
}

function AddTimeSlot({ job, event, onAdd, onCancel }: { job: EventJob; event: { startsAt: number; endsAt: number }; onAdd: (window: { startsAt: number; endsAt: number }) => Promise<void>; onCancel: () => void }) {
  const fields = volunteerStaffCopy.jobForm
  // One hour from the event's start, or the next one after the job's last time slot, the same length, stopping at the event's end.
  const [slot, setSlot] = useState<JobSlotDraft>(() => suggestNextSlot(event, job.slots.filter(item => item.kind === 'time' && item.startsAt !== null && item.endsAt !== null).sort((a, b) => a.startsAt! - b.startsAt!).map(item => slotDraftOf(item.startsAt!, item.endsAt!))))
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  async function save() {
    const found = jobIssue({ ...blankJob(), title: job.title, people: '1', slots: [slot] }, Date.now())
    if (found) { setProblem(found.replace('Time slot 1', 'This time slot')); return }
    const window = slotWindow(slot)!
    setBusy(true); setProblem('')
    try { await onAdd(window) } catch (cause) { setProblem(userFacingError(cause)) } finally { setBusy(false) }
  }
  return <form noValidate aria-label={copy.addSlotTitle(job.title)} onSubmit={e => { e.preventDefault(); void save() }} className="grid gap-3 rounded-lg border border-border bg-muted/40 p-3">
    <strong>{copy.addSlotTitle(job.title)}</strong>
    {job.followsEvent && <p className="m-0 text-sm text-muted-foreground">{copy.slotFollowWarning}</p>}
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="grid gap-1 text-sm font-semibold">{fields.slotDate}<Input type="date" value={slot.date} onChange={e => { setSlot({ ...slot, date: e.target.value }); setProblem('') }} /></label>
      <label className="grid gap-1 text-sm font-semibold">{fields.slotStart}<Input type="time" value={slot.start} onChange={e => { setSlot({ ...slot, start: e.target.value }); setProblem('') }} /></label>
      <label className="grid gap-1 text-sm font-semibold">{fields.slotEnd}<Input type="time" value={slot.end} onChange={e => { setSlot({ ...slot, end: e.target.value }); setProblem('') }} /></label>
    </div>
    {problem && <p role="alert" className="m-0 rounded-sm border border-destructive p-3 text-sm font-semibold text-destructive">{problem}</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy ? fields.saving : copy.addTimeSlot}</Button><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{fields.cancel}</Button></div>
  </form>
}

function JobCard({ job, event, now, slotActions, jobActions, onDone, editable, canAdd }: { job: EventJob; event: { startsAt: number; endsAt: number }; now: number; slotActions: SlotActions; jobActions: JobActions; onDone: (message: string) => void; /** Edit, Add a time slot and Remove job. Off once the event is over, canceled or in Past events. */ editable: boolean; /** Add a Parent. Off once the event is closed. */ canAdd: boolean }) {
  const [mode, setMode] = useState<'edit' | 'slot' | null>(null)
  const volunteerCount = job.slots.reduce((total, slot) => total + slot.filled, 0)
  const rowActions: SlotActions = !editable || job.followsEvent || job.slots.length <= 1 ? { addVolunteer: slotActions.addVolunteer, removeVolunteer: slotActions.removeVolunteer } : slotActions
  const filled = job.slots.reduce((total, slot) => total + slot.filled, 0), needed = job.slots.reduce((total, slot) => total + slot.capacity, 0)
  return <section aria-label={job.title} className="grid gap-3 rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0"><h3 className="m-0! break-words">{job.title}</h3><p className="m-0 text-sm text-muted-foreground">{[job.followsEvent ? copy.peopleNeeded(job.peopleNeeded) : copy.peopleNeededEach(job.peopleNeeded), job.followsEvent ? copy.followsEvent : ''].filter(Boolean).join(' · ')}</p></div>
      <span className="text-sm font-bold text-muted-foreground">{formatCounts({ filled, capacity: needed })}</span>
    </div>
    {job.note && <p className="m-0 whitespace-pre-line text-sm">{job.note}</p>}
    <ul aria-label={`${volunteerStaffCopy.detail.spots}, ${job.title}`} className="m-0 grid list-none gap-3 p-0">{job.slots.map(slot => <StaffSlotRow key={slot.slotId} slot={slot} now={now} actions={rowActions} onDone={onDone} canAdd={canAdd} raiseLabel={volunteerStaffCopy.jobForm.people} />)}</ul>
    {mode === 'edit' && <JobEditor initial={{ id: job.jobId, title: job.title, note: job.note ?? '', people: String(job.peopleNeeded), slots: [] }} withSlots={false} event={event} saveLabel={volunteerStaffCopy.jobForm.saveEdit} onCancel={() => setMode(null)}
      onSave={async draft => { await jobActions.updateJob(job.jobId, { title: draft.title, note: draft.note, peopleNeeded: parseCount(draft.people) ?? 1 }); setMode(null); onDone(copy.jobSaved) }} />}
    {mode === 'slot' && <AddTimeSlot job={job} event={event} onCancel={() => setMode(null)} onAdd={async window => { await jobActions.addTimeSlot(job.jobId, window); setMode(null); onDone(copy.slotAdded) }} />}
    {editable && mode === null && <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={() => setMode('edit')}>{copy.editJob}<span className="sr-only"> {job.title}</span></Button>
      <Button type="button" variant="outline" onClick={() => setMode('slot')}>{copy.addTimeSlot}<span className="sr-only"> to {job.title}</span></Button>
      <StaffConfirm title={copy.removeJobTitle(job.title)} description={copy.removeJobBody(volunteerCount)} confirmLabel={copy.removeJob} onConfirm={async () => { await jobActions.removeJob(job.jobId); onDone(copy.jobRemoved(job.title)) }}>{copy.removeJob}<span className="sr-only"> {job.title}</span></StaffConfirm>
    </div>}
  </section>
}

/** Why new jobs can't be added to an event, and whether the jobs it already has can still be changed. `null` means nothing blocks. */
export type JobsBlockedReason = EventJobs['event']['jobsBlockedReason']

/**
 * The "Volunteers" section of the staff event page: each job with filled/needed and the volunteers' names, Add a job, Add a Parent,
 * Remove, and edit or remove a job. The server says (`event.jobsBlockedReason`) when jobs can't be added: a meeting that repeats
 * points to Volunteer lists; an event that is over, canceled or in Past events is read-only, but volunteers can still be removed.
 */
export function EventVolunteersView({ data, now, slotActions, jobActions, onDone, openOnLoad = false }: { /** True when the page was opened at #event-volunteers (from Open spots): the section opens and scrolls into view. */ openOnLoad?: boolean; data: EventJobs | undefined | Error; now: number; slotActions: SlotActions; jobActions: JobActions; onDone: (message: string) => void }) {
  const [adding, setAdding] = useState(false)
  const section = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (!openOnLoad || !section.current) return
    section.current.open = true
    section.current.scrollIntoView({ block: 'start' })
  }, [openOnLoad])
  const ready = data !== undefined && !(data instanceof Error) ? data : null
  const reason = ready?.event.jobsBlockedReason ?? null
  const closed = reason === 'ended' || reason === 'canceled' || reason === 'archived'
  const canAddJob = reason === null
  const jobCount = ready?.jobs.length ?? 0
  const filled = ready?.jobs.reduce((total, job) => total + job.slots.reduce((sum, slot) => sum + slot.filled, 0), 0) ?? 0
  const needed = ready?.jobs.reduce((total, job) => total + job.slots.reduce((sum, slot) => sum + slot.capacity, 0), 0) ?? 0
  const summary = ready ? (jobCount ? copy.summaryFill(jobCount, filled, needed) : copy.summary(0)) : ''
  return <details id="event-volunteers" ref={section} className={operationsStyles.disclosure}>
    <summary><strong>{copy.section}</strong><span>{summary}</span></summary>
    <div className={operationsStyles.disclosureBody}><Card><CardContent className="space-y-4">
      <p className="m-0 text-sm text-muted-foreground">{copy.intro}</p>
      {data === undefined && <p role="status">{copy.loading}</p>}
      {data instanceof Error && <p role="alert" className="open-text">{userFacingError(data, copy.loadFailed)}</p>}
      {ready && <>
        {reason === 'series' && <p role="status" className="m-0 rounded-lg border border-border bg-muted/40 p-3 text-sm font-semibold">{copy.blocked.seriesBefore}<Link to="/volunteer-lists/new">{copy.blocked.seriesLink}</Link>{copy.blocked.seriesAfter}</p>}
        {closed && <p role="status" className="m-0 rounded-lg border border-border bg-muted/40 p-3 text-sm font-semibold">{copy.blocked[reason]}</p>}
        {ready.jobs.length === 0 && !adding && canAddJob && <p className="m-0">{copy.none}</p>}
        {ready.jobs.map(job => <JobCard key={job.jobId} job={job} event={ready.event} now={now} slotActions={slotActions} jobActions={jobActions} onDone={onDone} editable={!closed} canAdd={!closed} />)}
        {adding && <JobEditor initial={blankJob()} withSlots event={ready.event} saveLabel={volunteerStaffCopy.jobForm.save} onCancel={() => setAdding(false)}
          onSave={async draft => { await jobActions.addJob(jobArgs(draft)); setAdding(false); onDone(copy.jobAdded(draft.title.trim())) }} />}
        {canAddJob && !adding && <div><Button type="button" variant="outline" onClick={() => setAdding(true)}>{ready.jobs.length ? copy.addAnother : copy.add}</Button></div>}
      </>}
    </CardContent></Card></div>
  </details>
}
