import { useId } from 'react'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Textarea } from '../../../components/ui/textarea'
import { volunteerStaffCopy } from './copy'
import { invalidField, LIMITS } from './fieldStyles'
import { suggestNextSlot, type JobDraft } from './logic'

const copy = volunteerStaffCopy.jobForm

/**
 * The fields of one event job: title, note, people needed and (when `withSlots`) optional time slots.
 * With no time slots the job follows the event's own start and end.
 */
export function JobFields({ job, onChange, event, withSlots = true, invalid }: { job: JobDraft; onChange: (job: JobDraft) => void; event: { startsAt: number; endsAt: number } | null; withSlots?: boolean; invalid?: boolean }) {
  const id = useId()
  const patch = (change: Partial<JobDraft>) => onChange({ ...job, ...change })
  return <div className="grid gap-4">
    <label className="grid gap-2 font-semibold">{copy.title}
      <Input value={job.title} onChange={event => patch({ title: event.target.value })} maxLength={LIMITS.title} className={invalidField} aria-invalid={invalid && !job.title.trim() ? true : undefined} aria-describedby={`${id}-title`} />
      <span id={`${id}-title`} className="text-sm font-normal text-muted-foreground">{copy.titleHint}</span>
    </label>
    <label className="grid gap-2 font-semibold">{copy.note}
      <Textarea value={job.note} onChange={event => patch({ note: event.target.value })} maxLength={LIMITS.note} rows={2} className={invalidField} aria-describedby={`${id}-note`} />
      <span id={`${id}-note`} className="text-sm font-normal text-muted-foreground">{copy.noteHint}</span>
    </label>
    <label className="grid gap-2 font-semibold sm:max-w-[200px]">{copy.people}
      <Input type="number" inputMode="numeric" min={1} max={20} step={1} value={job.people} onChange={event => patch({ people: event.target.value })} aria-describedby={`${id}-people`} />
      <span id={`${id}-people`} className="text-sm font-normal text-muted-foreground">{copy.peopleHint}</span>
    </label>
    {withSlots && <fieldset className="grid gap-3">
      <legend className="font-semibold">{copy.slots}</legend>
      <p className="m-0 text-sm text-muted-foreground">{copy.slotsHint}</p>
      {job.slots.map((slot, index) => <div key={slot.id} role="group" aria-label={copy.slotLabel(index + 1)} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <label className="grid gap-1 text-sm font-semibold">{copy.slotDate}<Input type="date" value={slot.date} onChange={event => patch({ slots: job.slots.map(item => item.id === slot.id ? { ...item, date: event.target.value } : item) })} /></label>
        <label className="grid gap-1 text-sm font-semibold">{copy.slotStart}<Input type="time" value={slot.start} onChange={event => patch({ slots: job.slots.map(item => item.id === slot.id ? { ...item, start: event.target.value } : item) })} /></label>
        <label className="grid gap-1 text-sm font-semibold">{copy.slotEnd}<Input type="time" value={slot.end} onChange={event => patch({ slots: job.slots.map(item => item.id === slot.id ? { ...item, end: event.target.value } : item) })} /></label>
        <Button type="button" variant="outline" aria-label={copy.removeSlot(index + 1)} onClick={() => patch({ slots: job.slots.filter(item => item.id !== slot.id) })}>Remove</Button>
      </div>)}
      <div><Button type="button" variant="outline" onClick={() => patch({ slots: [...job.slots, suggestNextSlot(event, job.slots)] })}>{copy.addSlot}</Button></div>
    </fieldset>}
  </div>
}
