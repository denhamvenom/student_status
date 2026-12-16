import { useMemo, useState } from 'react'
import { userFacingError } from '@/lib/error-message'
import { ReviewRow, StepWizard } from '../../../components/StepWizard'
import { Checkbox } from '../../../components/ui/checkbox'
import { Input } from '../../../components/ui/input'
import { Textarea } from '../../../components/ui/textarea'
import { RadioChoice } from '../../event-setup/audience/RadioChoice'
import { volunteerStaffCopy } from './copy'
import { invalidField, LIMITS } from './fieldStyles'
import { clockLabel, dateLabel, effectiveEndDate, effectiveStartDate, emptyListDraft, LIST_STEPS, listCreateArgs, listStepIssue, previewListSlots, weekdayList, type ListContext, type ListDraft, type ListStep } from './logic'

const copy = volunteerStaffCopy.wizard
export type CreateListArgs = ReturnType<typeof listCreateArgs>

/** A refusal about the dates or spots sends the Coach back to the When step instead of leaving them on Review. */
const aboutWhen = (message: string) => /end date|start date|season|first (week|spot|day)|spots? fall|day of the week|clocks move/i.test(message)

/**
 * "New volunteer list", one question at a time: What (title, place, note), When (Each week or On chosen days, the dates, an
 * optional time window and Families per slot, with a preview of the spots it makes), then Review and post. Each week starts on
 * the next Monday and ends ten weeks later (never after the season, when the page knows it), so ten weeks of snacks is one pass.
 */
export function NewVolunteerListWizard({ now, seasonEndsAt, onCreate, onPosted, onCancel }: { now: number; seasonEndsAt?: number; onCreate: (args: CreateListArgs) => Promise<{ slotCount: number; jobId: string }>; onPosted: (title: string, slotCount: number, jobId: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<ListDraft>(emptyListDraft)
  const [step, setStep] = useState<ListStep>('what')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const ctx: ListContext = useMemo(() => ({ now, seasonEndsAt }), [now, seasonEndsAt])
  const at = LIST_STEPS.indexOf(step)
  const patch = (change: Partial<ListDraft>) => { setDraft(prior => ({ ...prior, ...change })); setProblem('') }
  const preview = useMemo(() => previewListSlots(draft, ctx), [draft, ctx])
  const go = (to: ListStep) => { setProblem(''); setStep(to) }
  async function next() {
    const found = listStepIssue(step, draft, ctx)
    if (found) { setProblem(found); return }
    if (step === 'what') { go('when'); return }
    if (step === 'when') { go('review'); return }
    setBusy(true); setProblem('')
    try {
      const result = await onCreate(listCreateArgs(draft, ctx))
      onPosted(draft.title.trim(), result.slotCount, result.jobId)
    } catch (cause) {
      const message = userFacingError(cause, 'The list was not posted. Check the answers and press Post list again. If it keeps happening, contact a Coach.')
      if (aboutWhen(message)) setStep('when')
      setProblem(message)
    } finally { setBusy(false) }
  }
  const weekly = draft.repeat === 'weekly'
  const startDate = effectiveStartDate(draft, ctx), endDate = effectiveEndDate(draft, ctx)
  const timeText = draft.repeat === 'chosenDays' && draft.startTime && draft.endTime ? `${clockLabel(draft.startTime)} to ${clockLabel(draft.endTime)}` : copy.review.allDay
  return <StepWizard title={copy.title} step={at + 1} total={LIST_STEPS.length} heading={copy.steps[step]} onNext={() => void next()} nextLabel={step === 'review' ? (busy ? copy.posting : copy.post) : copy.continue} onBack={at > 0 ? () => go(LIST_STEPS[at - 1]) : undefined} onCancel={onCancel} busy={busy} error={problem} className="mx-auto w-full max-w-2xl">
    {step === 'what' && <>
      <label className="grid gap-2 font-semibold">{copy.fields.title}
        <Input value={draft.title} onChange={event => patch({ title: event.target.value })} maxLength={LIMITS.title} required className={invalidField} aria-invalid={problem && !draft.title.trim() ? true : undefined} aria-describedby="vl-title-hint" />
        <span id="vl-title-hint" className="text-sm font-normal text-muted-foreground">{copy.fields.titleHint}</span>
      </label>
      <label className="grid gap-2 font-semibold">{copy.fields.place}
        <Input value={draft.place} onChange={event => patch({ place: event.target.value })} maxLength={LIMITS.place} className={invalidField} aria-describedby="vl-place-hint" />
        <span id="vl-place-hint" className="text-sm font-normal text-muted-foreground">{copy.fields.placeHint}</span>
      </label>
      <label className="grid gap-2 font-semibold">{copy.fields.note}
        <Textarea value={draft.note} onChange={event => patch({ note: event.target.value })} maxLength={LIMITS.note} rows={3} className={invalidField} aria-describedby="vl-note-hint" />
        <span id="vl-note-hint" className="text-sm font-normal text-muted-foreground">{copy.fields.noteHint}</span>
      </label>
    </>}
    {step === 'when' && <>
      <div role="radiogroup" aria-label={copy.fields.repeat} className="grid gap-2">
        <RadioChoice name="vl-repeat" value="weekly" checked={weekly} label={copy.fields.each} helper={copy.fields.eachHint} onSelect={() => patch({ repeat: 'weekly' })} />
        <RadioChoice name="vl-repeat" value="chosenDays" checked={!weekly} label={copy.fields.chosen} helper={copy.fields.chosenHint} onSelect={() => patch({ repeat: 'chosenDays' })} />
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <label className="grid gap-2 font-semibold">{weekly ? copy.fields.firstWeek : copy.fields.startDate}<Input type="date" value={startDate} onChange={event => patch({ startDate: event.target.value })} required className={invalidField} aria-invalid={problem && !startDate ? true : undefined} /></label>
        <label className="grid gap-2 font-semibold">{copy.fields.endDate}<Input type="date" value={endDate} min={startDate || undefined} onChange={event => patch({ endDate: event.target.value })} required className={invalidField} aria-invalid={problem && !endDate ? true : undefined} /></label>
      </div>
      {weekly && <p className="m-0 -mt-2 text-sm text-muted-foreground">{copy.fields.firstWeekHint}</p>}
      {!weekly && <>
        <fieldset className="grid gap-2"><legend className="font-semibold">{copy.fields.days}</legend>
          <div className="flex flex-wrap gap-2">{copy.weekdays.map((short, day) => <label key={short} className="checkbox-label inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 font-semibold">
            <Checkbox checked={draft.weekdays.includes(day)} onCheckedChange={checked => patch({ weekdays: checked ? [...draft.weekdays, day] : draft.weekdays.filter(item => item !== day) })} aria-label={copy.weekdayNames[day]} />{short}
          </label>)}</div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 font-semibold">{copy.fields.startTime}<Input type="time" value={draft.startTime} onChange={event => patch({ startTime: event.target.value })} /></label>
          <label className="grid gap-2 font-semibold">{copy.fields.endTime}<Input type="time" value={draft.endTime} onChange={event => patch({ endTime: event.target.value })} /></label>
        </div>
        <p className="m-0 -mt-2 text-sm text-muted-foreground">{copy.fields.timeHint}</p>
      </>}
      <label className="grid gap-2 font-semibold sm:max-w-[220px]">{copy.fields.families}
        <Input type="number" inputMode="numeric" min={1} max={20} step={1} value={draft.families} onChange={event => patch({ families: event.target.value })} aria-describedby="vl-families-hint" required className={invalidField} aria-invalid={problem === copy.errors.families ? true : undefined} />
        <span id="vl-families-hint" className="text-sm font-normal text-muted-foreground">{copy.fields.familiesHint}</span>
      </label>
      <div aria-live="polite" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3">
        {preview.ok
          ? <><strong>{copy.preview.heading(preview.labels.length)}</strong>
            <ol className="m-0 grid max-h-56 gap-0.5 overflow-auto pl-5 text-sm">{preview.labels.map((spot, index) => <li key={index}>{spot}</li>)}</ol></>
          : <><strong>{copy.preview.cannot}</strong><p className="m-0 text-sm text-muted-foreground">{preview.message}</p></>}
      </div>
    </>}
    {step === 'review' && <dl className="m-0">
      <ReviewRow label={copy.review.title} value={draft.title.trim()} onEdit={() => go('what')} disabled={busy} />
      {draft.place.trim() && <ReviewRow label={copy.review.place} value={draft.place.trim()} onEdit={() => go('what')} disabled={busy} />}
      {draft.note.trim() && <ReviewRow label={copy.review.note} value={<span className="whitespace-pre-line">{draft.note.trim()}</span>} onEdit={() => go('what')} disabled={busy} />}
      <ReviewRow label={copy.review.repeat} value={weekly ? copy.review.repeatEach : copy.review.repeatChosen(weekdayList(draft.weekdays))} onEdit={() => go('when')} disabled={busy} />
      <ReviewRow label={copy.review.dates} value={copy.review.dates_(dateLabel(startDate), dateLabel(endDate))} onEdit={() => go('when')} disabled={busy} />
      {!weekly && <ReviewRow label={copy.review.times} value={timeText} onEdit={() => go('when')} disabled={busy} />}
      <ReviewRow label={copy.review.spots} value={preview.ok ? copy.review.spotCount(preview.labels.length) : copy.review.none} onEdit={() => go('when')} disabled={busy} />
      <ReviewRow label={copy.review.families} value={draft.families} onEdit={() => go('when')} disabled={busy} />
    </dl>}
  </StepWizard>
}
