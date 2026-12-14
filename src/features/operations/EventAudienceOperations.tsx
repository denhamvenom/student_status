import { useId, useMemo, useState } from 'react'
import { useMutation, useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { toast } from 'sonner'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import type { AudienceEventFields } from '../../../convex/lib/eventAudienceRules'
import { userFacingError } from '@/lib/error-message'
import { subteamDisplay } from '@/lib/subteams'
import { Button } from '../../components/ui/button'
import { Card, CardContent } from '../../components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { StudentChecklist } from '../event-setup/audience/AudiencePicker'
import { RadioChoice } from '../event-setup/audience/RadioChoice'
import { audienceCopy } from '../event-setup/audience/audience-copy'
import audienceStyles from '../event-setup/audience/Audience.module.css'
import type { SeriesScope } from '../event-setup/audience/types'
import { eventAudienceLabel, eventLocationTypeLabel, eventRequiredLabel, whoCopy } from '../event-setup/event-audience-wiring'
import styles from './Operations.module.css'
import { audienceDisplayLabel } from './event-page'
import { eventMentorsCopy, eventStudentsCopy } from '../mentor-invites/copy'

type AudienceEvent = AudienceEventFields & { _id: string; locationType?: string; archived?: boolean; cancelled?: boolean }

const copy = eventMentorsCopy

/**
 * Coach / Travel Lead event page: audience, required, in person or virtual. A "Specific students" event also lists its
 * students, with Edit students for people allowed to change them. The event's Mentors have their own section (EventMentorsSection).
 */
export function EventAudienceOperations({ event, editable = false }: { event: AudienceEvent; editable?: boolean }) {
  const audience = audienceDisplayLabel(event, eventAudienceLabel(event))
  const required = eventRequiredLabel(event)
  const signup = required === whoCopy.required ? copy.signupRequired : required === whoCopy.optional ? copy.signupOptional : required
  // Open from the start for people who can use Edit students, so the button needs no extra click.
  return <details className={styles.disclosure} open={editable && event.audienceKind === 'students' ? true : undefined}><summary><strong>{copy.title}</strong><span>{audience} · {eventLocationTypeLabel(event)}</span></summary><div className={styles.disclosureBody}><Card><CardContent className="space-y-4">
    <div className="detail"><span>{copy.signup}</span><strong>{signup}</strong></div>
    <div className="detail"><span>{copy.where}</span><strong>{eventLocationTypeLabel(event)}</strong></div>
    {event.audienceKind === 'students' && <EventStudents eventId={event._id as Id<'events'>} />}
  </CardContent></Card></div></details>
}

type Details = FunctionReturnType<typeof api.eventAudienceEdit.details>
const badge = (signup: Details['listed'][number]['signup']) => `badge ${signup === 'confirmed' ? 'badge-ready' : 'badge-pending'}`

/**
 * The listed students with their signup, and Edit students when this person may change them (the server says why not).
 * If the list can't load (the event moved, or access changed), a short reload message is shown in place.
 */
function EventStudents({ eventId }: { eventId: Id<'events'> }) {
  const text = eventStudentsCopy
  const results = useQueries(useMemo(() => ({ details: { query: api.eventAudienceEdit.details, args: { eventId } } }), [eventId]))
  const details = results.details as Details | Error | undefined
  const [editing, setEditing] = useState(false)
  // Students listed again who withdrew earlier: kept on screen until dismissed, since Put back on event is still needed.
  const [putBack, setPutBack] = useState<string[]>([])
  if (details === undefined) return <p className="muted" role="status">{text.loading}</p>
  if (details instanceof Error) return <p className="muted">{text.unavailable}</p>
  return <section aria-label={text.title} className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 font-semibold">{text.heading(details.listed.filter(student => !student.removing).length)}</h3>
      {!details.blocker && <Button type="button" variant="outline" onClick={() => setEditing(true)}>{text.edit}</Button>}
    </div>
    {details.blocker && <p className="muted m-0 text-sm">{details.blocker}</p>}
    {putBack.length > 0 && <div role="alert" className={`${audienceStyles.note} flex flex-wrap items-center justify-between gap-2`}>
      <span className="min-w-0">{text.needPutBack(putBack)}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => setPutBack([])}>{text.dismiss}</Button>
    </div>}
    {details.listed.length === 0 ? <p className="muted m-0">{text.none}</p> : <ul className="m-0 list-none p-0">
      {details.listed.map(student => <li key={student.studentId} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] py-2 last:border-b-0">
        <span className="min-w-0 break-words">{student.name}<span className="muted block text-sm">{subteamDisplay(student.subteam)}</span></span>
        <span className={student.removing ? 'badge badge-todo' : badge(student.signup)}>{student.stopped ? text.removalStopped : student.removing ? text.beingRemoved : text.signup[student.signup ?? 'none']}</span>
        {student.stopped && <span className="muted block w-full text-sm">{text.removalStoppedNote}</span>}
      </li>)}
    </ul>}
    {editing && <EditStudents eventId={eventId} details={details} onClose={() => setEditing(false)} onSaved={names => setPutBack(names)} />}
  </section>
}

type Preview = FunctionReturnType<typeof api.eventAudienceEdit.removalPreview>
const ids = (key: string) => (key ? key.split(',') : []) as Id<'students'>[]

/**
 * Two steps in one dialog: check the students, then review who is added and removed. A repeating meeting chooses "This
 * meeting only" or "This and all future meetings" in the review step, so the warnings (fees, payments, forms, with each
 * meeting's date) and any reason the change can't be saved come from the server for exactly the meetings that change.
 */
function EditStudents({ eventId, details, onClose, onSaved }: { eventId: Id<'events'>; details: Details; onClose: () => void; onSaved: (needPutBack: string[]) => void }) {
  const text = eventStudentsCopy
  const seriesText = audienceCopy.series
  const id = useId()
  const change = useMutation(api.eventAudienceEdit.change)
  // Students a Coach already removed (their fee is still being canceled) are not on the list and can't be chosen until that ends.
  const removing = new Set<string>(details.listed.filter(student => student.removing).map(student => student.studentId))
  const onList = details.listed.filter(student => !student.removing)
  const initial = onList.map(student => student.studentId as string)
  const [chosen, setChosen] = useState<string[]>(initial)
  const [step, setStep] = useState<'choose' | 'review'>('choose')
  const [scope, setScope] = useState<SeriesScope>('this')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const names = new Map<string, string>([...details.students, ...details.listed].map(student => [student.studentId, student.name]))
  const add = chosen.filter(studentId => !initial.includes(studentId))
  const remove = initial.filter(studentId => !chosen.includes(studentId))
  const unchanged = !add.length && !remove.length
  const options = details.students.filter(student => !removing.has(student.studentId)).map(student => ({ id: student.studentId as string, name: student.name, subteam: student.subteam }))
  // Listed students who are no longer on the active roster still show, so they can be removed.
  for (const student of onList) if (!options.some(option => option.id === student.studentId)) options.push({ id: student.studentId, name: student.name, subteam: student.subteam })
  const removeKey = remove.join(','), addKey = add.join(',')
  const previewQueries = useMemo(() => {
    const queries: Parameters<typeof useQueries>[0] = {}
    // The same checks Save runs (adds and removals), so Save is offered only when the change would be accepted.
    if (step === 'review' && (removeKey || addKey)) queries.preview = { query: api.eventAudienceEdit.removalPreview, args: { eventId, add: ids(addKey), remove: ids(removeKey), ...(details.repeating ? { scope } : {}) } }
    return queries
  }, [step, removeKey, addKey, eventId, scope, details.repeating])
  const previewResult = (useQueries(previewQueries) as { preview?: Preview | Error }).preview
  const needsPreview = !unchanged
  const preview = previewResult instanceof Error ? null : previewResult
  const previewFailed = previewResult instanceof Error
  const refusal = preview?.refusal ?? null
  const ready = !needsPreview || (!!preview && !refusal)

  async function save() {
    setBusy(true); setError('')
    try {
      const result = await change({ eventId, add: add as Id<'students'>[], remove: remove as Id<'students'>[], ...(details.repeating ? { scope } : {}) })
      toast.success(result.feesCanceling ? text.savedFeesCanceling(result.feesCanceling) : text.saved)
      onSaved(result.needPutBack)
      onClose()
    } catch (cause) {
      setError(userFacingError(cause, text.failed))
    } finally { setBusy(false) }
  }
  const list = (ids: string[]) => <ul className={audienceStyles.preview}>{ids.map(studentId => <li key={studentId}>{names.get(studentId) ?? 'Student'}</li>)}</ul>

  return <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg">
      {step === 'choose' ? <div className={audienceStyles.stack}>
        <DialogTitle>{text.editTitle}</DialogTitle>
        <DialogDescription>{details.required ? text.editRequired : text.editOptional}</DialogDescription>
        <StudentChecklist id={id} studentIds={chosen} onChange={setChosen} students={options} growOnPhone />
        {unchanged && <p id={`${id}-no-changes`} className={audienceStyles.hint}>{text.noChanges}</p>}
        <div className={audienceStyles.actions}>
          <Button type="button" variant="outline" onClick={onClose}>{text.close}</Button>
          <Button type="button" disabled={unchanged} aria-describedby={unchanged ? `${id}-no-changes` : undefined} onClick={() => { setError(''); setStep('review') }}>{text.continue}</Button>
        </div>
      </div> : <div className={audienceStyles.stack}>
        <DialogTitle>{text.reviewTitle}</DialogTitle>
        <DialogDescription>{text.reviewDescription}</DialogDescription>
        {details.repeating && <fieldset className={audienceStyles.group} disabled={busy}>
          <legend>{text.seriesDescription}</legend>
          <div className={audienceStyles.choices}>
            <RadioChoice name={`${id}-scope`} value="this" checked={scope === 'this'} label={seriesText.thisOnly.label} helper={seriesText.thisOnly.helper} onSelect={() => setScope('this')} />
            <RadioChoice name={`${id}-scope`} value="thisAndFuture" checked={scope === 'thisAndFuture'} label={text.futureWithCount(seriesText.future.label, details.futureMeetings)} helper={seriesText.future.helper} onSelect={() => setScope('thisAndFuture')} />
          </div>
        </fieldset>}
        {needsPreview && !preview && !previewFailed && <p className={audienceStyles.hint} role="status">{text.checking}</p>}
        {previewFailed && <p role="alert" className={audienceStyles.error}>{text.checkFailed}</p>}
        {refusal && <p role="alert" className={audienceStyles.note}>{refusal}</p>}
        {!refusal && preview?.notes.map(note => <p key={`${note.studentId}-${note.date ?? ''}`} className={audienceStyles.note}>{note.removal === 'money' ? text.removeFee(note.name, note.fee === 'payment', note.form, note.date) : text.removeForm(note.name, note.date)}</p>)}
        {add.length > 0 && <section aria-label={refusal ? text.notAdded(add.length) : text.adding(add.length)}>
          <h3 className="m-0 font-semibold">{refusal ? text.notAdded(add.length) : text.adding(add.length)}</h3>
          {list(add)}
          {!refusal && <p className={audienceStyles.hint}>{details.required ? text.addedRequired : text.addedOptional}</p>}
        </section>}
        {remove.length > 0 && <section aria-label={refusal ? text.staying(remove.length) : text.removing(remove.length)}>
          <h3 className="m-0 font-semibold">{refusal ? text.staying(remove.length) : text.removing(remove.length)}</h3>
          {list(remove)}
          <p className={audienceStyles.hint}>{refusal ? text.blockedNote : text.removedNote}</p>
        </section>}
        {error && <p role="alert" className={audienceStyles.error}>{error}</p>}
        <div className={audienceStyles.actions}>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setStep('choose')}>{text.back}</Button>
          <Button type="button" disabled={busy || !ready} onClick={() => void save()}>{busy ? text.saving : text.save}</Button>
        </div>
      </div>}
    </DialogContent>
  </Dialog>
}
