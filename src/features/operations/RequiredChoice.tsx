import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQueries } from 'convex/react'
import { toast } from 'sonner'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { userFacingError } from '@/lib/error-message'
import { stepWizardCopy, StepWizard } from '../../components/StepWizard'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { RadioChoice } from '../event-setup/audience/RadioChoice'
import {
  blocked, canSave, changeCountText, checkText, jobNotice, lineSentences, offersChange, pickScope, requiredChoiceCopy as copy, requiredUnavailable,
  scopesFor, splitText, STALLED_AFTER, stepsFor, unfinished, type ChangeStep, type RequiredDetails, type RequiredScope,
} from './required-choice'
import styles from './Operations.module.css'

type Props = { eventId: Id<'events'>; eventName: string; when: string; isCoach: boolean }

/**
 * The event page's Attendance line, for Coaches and Travel Leads. The site publishes before the backend, so a missing or
 * refused query is a value (useQueries), and the line is then left out.
 */
export function EventAttendance(props: Props) {
  const { eventId } = props
  const queries = useMemo(() => ({ attendance: { query: api.requiredMeetings.forEvent, args: { eventId } } }), [eventId])
  const details = useQueries(queries).attendance as RequiredDetails | null | undefined | Error
  if (!details || details instanceof Error) return null
  return <AttendanceLine {...props} details={details} />
}

function AttendanceLine({ eventId, eventName, when, isCoach, details }: Props & { details: RequiredDetails }) {
  const id = useId()
  const retry = useMutation(api.requiredMeetings.retry)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  // The unfinished change this screen has seen, so its end is still reported, and a finished one that is now out of date.
  const [seen, setSeen] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLSpanElement>(null)
  const { job } = details
  if (job && unfinished(job) && seen !== job.jobId) setSeen(job.jobId)

  // A change that stops without saying so sends nothing new, so look at the clock once when it would count as stopped.
  const staleAt = job?.state === 'running' ? job.updatedAt + STALLED_AFTER : null
  useEffect(() => {
    if (staleAt === null) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, staleAt - Date.now()) + 1000)
    return () => window.clearTimeout(timer)
  }, [staleAt])

  const notice = job && dismissed !== job.jobId ? jobNotice(job, { now, coach: isCoach && details.canChange, seen: seen === job.jobId }) : null

  async function tryAgain() {
    if (!job || retrying) return
    setRetrying(true); setRetryError('')
    try {
      await retry({ jobId: job.jobId })
      // The button goes away once it runs again.
      heading.current?.focus()
    } catch (cause) { setRetryError(userFacingError(cause, copy.retryFailed)) }
    finally { setRetrying(false) }
  }

  return <div className={styles.attendance} role="group" aria-labelledby={`${id}-label`}>
    <div className="detail"><span id={`${id}-label`} ref={heading} tabIndex={-1}>{copy.label}</span><strong>{copy.word(details.required)}</strong></div>
    {lineSentences(details).map(line => <p key={line} className="muted">{line}</p>)}
    {isCoach && !details.canChange && details.blocker && <p className="muted">{details.blocker}</p>}
    <div role="status">{notice && <>
      <p>{notice.text}</p>
      {notice.kind !== 'finished' && job && <div className="progress-track" role="progressbar" aria-label={copy.progressName} aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done}><div style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} /></div>}
    </>}</div>
    {retryError && <p role="alert" className="open-text">{retryError}</p>}
    <div className={styles.attendanceActions}>
      {notice?.kind === 'stopped' && notice.retry && <Button type="button" aria-disabled={retrying || undefined} className="aria-disabled:opacity-50" onClick={() => void tryAgain()}>{retrying ? copy.trying : copy.tryAgain}</Button>}
      {isCoach && offersChange(details) && <Button ref={button} type="button" variant="outline" aria-label={copy.changeName} onClick={() => setOpen(true)}>{copy.change}</Button>}
    </div>
    <Dialog open={open} disablePointerDismissal onOpenChange={next => { if (!next && !busy) setOpen(false) }}>
      {/* The form mounts each time the dialog opens, so it starts at the first step with nothing chosen. */}
      <DialogContent showCloseButton={false} finalFocus={() => button.current ?? heading.current} className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto overscroll-contain wrap-anywhere sm:max-w-lg">
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>{eventName} · {when}</DialogDescription>
        <ChangeForm eventId={eventId} details={details} busy={busy} setBusy={setBusy} onClose={() => setOpen(false)} onSaved={(required, scope, jobId) => {
          setOpen(false)
          setRetryError('')
          if (jobId) { setSeen(jobId); return }
          // An earlier change's "Saved for the series" would now be out of date.
          if (job) setDismissed(job.jobId)
          toast.success(scope === 'this' ? copy.savedOne(required) : copy.savedSeries(required))
        }} />
      </DialogContent>
    </Dialog>
  </div>
}

function ChangeForm({ eventId, details, busy, setBusy, onClose, onSaved }: {
  eventId: Id<'events'>; details: RequiredDetails; busy: boolean; setBusy: (busy: boolean) => void; onClose: () => void
  onSaved: (required: boolean, scope: RequiredScope, jobId: string | null) => void
}) {
  const id = useId()
  const save = useMutation(api.requiredMeetings.setForEvent)
  const [wanted, setWanted] = useState<ChangeStep>('choice')
  const [required, setRequired] = useState<boolean | null>(null)
  const [chosenScope, setChosenScope] = useState<RequiredScope | null>(null)
  const [error, setError] = useState('')
  // A second press can arrive before `busy` is on screen.
  const saving = useRef(false)

  const steps = stepsFor(details)
  const unavailable = requiredUnavailable(details)
  // The meeting can change while the dialog is open: Required, once chosen, may stop being possible.
  const choice = required && unavailable ? null : required
  const step = choice !== null && steps.includes(wanted) ? wanted : 'choice'
  const at = steps.indexOf(step)
  const scope = pickScope(details, choice ?? false, chosenScope)
  const last = step === 'check'
  const saves = last && choice !== null && canSave(details, choice, scope)
  const reasons = choice ? [...new Set(scopesFor(details).flatMap(({ counts }) => counts.requiredBlocker ? [counts.requiredBlocker] : []))] : []

  async function submit() {
    if (choice === null || saving.current) return
    saving.current = true
    setBusy(true); setError('')
    try {
      const { jobId } = await save({ eventId, required: choice, scope })
      onSaved(choice, scope, jobId)
    } catch (cause) { setError(userFacingError(cause, copy.saveFailed)) }
    finally { saving.current = false; setBusy(false) }
  }

  return <StepWizard title={copy.title} step={at + 1} total={steps.length} heading={copy.steps[step]} className="min-w-0"
    onNext={() => { if (saves) void submit(); else if (!last) setWanted(steps[at + 1]) }}
    nextLabel={last ? (busy ? copy.saving : copy.save) : copy.continue} nextDisabled={choice === null || (last && !saves)} hideNext={last && !saves}
    onBack={at > 0 ? () => { setError(''); setWanted(steps[at - 1]) } : undefined} onCancel={onClose} cancelLabel={last && !saves ? copy.close : stepWizardCopy.cancel} busy={busy} error={error}>
    {step === 'choice' && <>
      <div role="radiogroup" aria-label={copy.steps.choice} className="grid gap-2">
        <RadioChoice name={`${id}-required`} value="yes" checked={choice === true} disabled={!!unavailable} label={copy.choices.required.label} helper={copy.choices.required.helper} describedBy={unavailable ? `${id}-unavailable` : undefined} onSelect={() => setRequired(true)} />
        <RadioChoice name={`${id}-required`} value="no" checked={choice === false} label={copy.choices.notRequired.label} helper={copy.choices.notRequired.helper} onSelect={() => setRequired(false)} />
      </div>
      {unavailable && <p id={`${id}-unavailable`} className="m-0 text-muted-foreground">{unavailable}</p>}
    </>}
    {step === 'which' && choice !== null && <>
      <div role="radiogroup" aria-label={copy.scopeLegend} className="grid gap-2">
        {scopesFor(details).map(({ scope: value, counts }) => <RadioChoice key={value} name={`${id}-scope`} value={value} checked={scope === value} disabled={blocked(counts, choice)}
          label={copy.scopes[value]} helper={blocked(counts, choice) ? copy.cannotChoose : changeCountText(details, choice, value)} describedBy={blocked(counts, choice) ? `${id}-reasons` : undefined} onSelect={() => setChosenScope(value)} />)}
      </div>
      {reasons.length > 0 && <div id={`${id}-reasons`} className="grid gap-1 text-muted-foreground">{reasons.map(reason => <p key={reason} className="m-0">{reason}</p>)}</div>}
      {splitText(details).map(line => <p key={line} className="m-0 text-muted-foreground">{line}</p>)}
      {details.seriesBlocker && <p className="m-0 text-muted-foreground">{details.seriesBlocker}</p>}
    </>}
    {last && choice !== null && <div className="grid gap-2 text-base">
      <p className="m-0 font-bold">{steps.includes('which') ? `${copy.word(choice)}: ${copy.scopes[scope]}` : copy.word(choice)}</p>
      {checkText(details, choice, scope).map(line => <p key={line} className="m-0">{line}</p>)}
    </div>}
  </StepWizard>
}
