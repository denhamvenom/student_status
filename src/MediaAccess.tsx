import { Component, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { NativeSelect, NativeSelectOption } from './components/ui/native-select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/ui/dialog'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card'
import { userFacingError } from './lib/error-message'
import { accessNotice, archiveStudentNote, canSaveChoice, describeChange, mediaCopy, saveOutcomeOf, savingEndsAccessWarning, studentMediaView, type AdultFacts, type AppRole, type MediaLevel, type MediaLookupState, type MediaStatus, type MediaView, type SaveOutcome, type StudentFacts } from './lib/media-access'
import styles from './Adults.module.css'

export type MediaResult = MediaLookupState
export type MediaLookup = { user: (id: Id<'appUsers'>) => MediaResult; student: (id: Id<'students'>) => MediaResult }
const failedLookup: MediaLookup = { user: () => 'error', student: () => 'error' }

function Loaded({ userIds, studentIds, children }: { userIds: Id<'appUsers'>[]; studentIds: Id<'students'>[]; children: (lookup: MediaLookup) => ReactNode }) {
  const answer = useQuery(api.mediaAccess.statusForPeople, userIds.length + studentIds.length ? { userIds, studentIds } : 'skip')
  const lookup: MediaLookup = {
    user: id => answer?.users.find(row => row.userId === id) ?? 'loading',
    student: id => answer?.students.find(row => row.studentId === id) ?? 'loading',
  }
  return <>{children(lookup)}</>
}

/** Venom Media is an extra on screens that already work: if its answer cannot load, the screen keeps working and says so in place. */
class Gate extends Component<{ userIds: Id<'appUsers'>[]; studentIds: Id<'students'>[]; children: (lookup: MediaLookup) => ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.children(failedLookup) : <Loaded {...this.props}/> }
}

/**
 * Loads Venom Media status for up to 50 people (adults by account, students by record) and hands the screen a lookup.
 * The gate is keyed by the people it covers, so a group that failed starts fresh when its people change (another filter, more rows),
 * while a group whose people are unchanged keeps what it has.
 */
export function MediaStatusGate({ userIds = [], studentIds = [], children }: { userIds?: Id<'appUsers'>[]; studentIds?: Id<'students'>[]; children: (lookup: MediaLookup) => ReactNode }) {
  return <Gate key={`${userIds.join(',')}|${studentIds.join(',')}`} userIds={userIds} studentIds={studentIds}>{children}</Gate>
}

/** Splits a list into groups of at most 50, the most one lookup answers. */
export function inGroupsOf50<T>(items: T[]): T[][] {
  const groups: T[][] = []
  for (let index = 0; index < items.length; index += 50) groups.push(items.slice(index, index + 50))
  return groups
}

/** Tells the edit form what saving will do to Venom Media access, so the form can show the notice after the save. */
function ReportOutcome({ outcome, onOutcome }: { outcome: SaveOutcome; onOutcome?: (outcome: SaveOutcome) => void }) {
  useEffect(() => { onOutcome?.(outcome) }, [outcome, onOutcome])
  return null
}

/**
 * The warning on an edit form that ends Venom Media access when saved. Put it directly above the Save button.
 * It names the level the person has now. It sits in a live region so a late answer is announced.
 * While the answer loads it is a plain muted line, not a panel: nothing is wrong yet.
 */
export function EditAccessWarning({ userId, name, storedRole, newRole, onOutcome }: { userId: Id<'appUsers'>; name: string; storedRole: AppRole; newRole: AppRole; onOutcome?: (outcome: SaveOutcome) => void }) {
  return <MediaStatusGate userIds={[userId]}>{lookup => {
    const warning = savingEndsAccessWarning({ name, storedRole, newRole, status: lookup.user(userId) })
    return <div role="status" className={styles.liveSlot}>
      <ReportOutcome outcome={saveOutcomeOf(warning)} onOutcome={onOutcome}/>
      {warning && (warning.tone === 'warning' ? <div className={`${styles.callout} ${styles.strong}`}><p>{warning.text}</p></div> : <p className="muted">{warning.text}</p>)}
    </div>
  }}</MediaStatusGate>
}

/**
 * One sentence in the Archive student confirm, shown only when the student has Venom Media access that archiving will end.
 * It sits in a status region so a late answer is announced; with no access it renders nothing, and the confirm reads as before.
 */
export function ArchiveStudentMediaNote({ studentId }: { studentId: Id<'students'> }) {
  return <MediaStatusGate studentIds={[studentId]}>{lookup => {
    const note = archiveStudentNote(lookup.student(studentId))
    return <div role="status">{note && <p>{note}</p>}</div>
  }}</MediaStatusGate>
}

/** Who a save may have ended Venom Media access for, with the facts as they were saved (the list the Coach is on may no longer show them). */
export type EndedFor = { userId: Id<'appUsers'>; name: string; outcome: Exclude<SaveOutcome, 'unchanged'>; facts: AdultFacts }

/** Set on the notice so a dialog can tell it is on the page. */
const noticeMark = 'data-access-notice'
/**
 * For a dialog's `finalFocus`: when the dialog's save put up the notice, leave focus on the notice (it took focus when it appeared).
 * The dialog would otherwise move focus to the first button inside it, not the notice itself. With no notice (Cancel), focus goes back to the trigger as usual.
 * It looks only in the card's own notices area (`box`): another card on the page may show a notice of its own.
 */
export const returnFocusUnlessNotice = (box: { current: HTMLElement | null }) => () => box.current?.querySelector(`[${noticeMark}]`) == null

/**
 * Shown on the list after a save that ended someone's Venom Media access: it says so and offers the way back (the same dialog as Change).
 * It decides from the facts that were saved, so it works when the person has moved to the other list. It takes focus when it appears
 * (the Edit access button that opened the form sits below it). It sits inside the page's status area, which announces it.
 */
export function AccessEndedNotice({ ended, savedText, onGiveAgain }: { ended: EndedFor; savedText: string; onGiveAgain: (target: MediaTarget) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  const { userId, name } = ended
  return <MediaStatusGate userIds={[userId]}>{lookup => {
    const status = lookup.user(userId)
    const notice = accessNotice({ name, outcome: ended.outcome, facts: ended.facts, status })
    // Nothing ended after all (they never had access): just the plain saved message. The box stays, so focus does not fall to the page.
    if (!notice) return <div ref={box} tabIndex={-1} {...{ [noticeMark]: '' }}><p className="ready-text">{savedText}</p></div>
    const give = notice.give
    return <div ref={box} tabIndex={-1} {...{ [noticeMark]: '' }} className={styles.callout}>
      <p><strong>{notice.headline}</strong>{notice.next && <> {notice.next}</>}</p>
      {give && typeof status === 'object' && <Button type="button" variant="outline" onClick={() => onGiveAgain({ kind: 'adult', userId, name, status, view: give })}>{mediaCopy.giveAccessAgain}</Button>}
    </div>
  }}</MediaStatusGate>
}

export type MediaTarget = { name: string; status: MediaStatus; view: MediaView } & ({ kind: 'adult'; userId: Id<'appUsers'> } | { kind: 'student'; studentId: Id<'students'> })

function ChangeForm({ target, onDone, onCancel, onBusy }: { target: MediaTarget; onDone: () => void; onCancel: () => void; onBusy: (busy: boolean) => void }) {
  const setAdult = useMutation(api.mediaAccess.setMediaRoleForAdult)
  const setStudent = useMutation(api.mediaAccess.setMediaRoleForStudent)
  const { view, status } = target
  const [choice, setChoice] = useState<MediaLevel>(view.choice)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !reason.trim() || !canSaveChoice(view, status, choice)) return
    if (target.kind === 'student' && choice === 'admin') { setError(mediaCopy.studentNotAdmin); return }
    setBusy(true); onBusy(true); setError('')
    try {
      if (target.kind === 'adult') await setAdult({ userId: target.userId, role: choice, expectedRevision: status.revision, reason: reason.trim() })
      else if (choice !== 'admin') await setStudent({ studentId: target.studentId, role: choice, expectedRevision: status.revision, reason: reason.trim() })
      onDone()
    } catch (cause) { setError(userFacingError(cause, mediaCopy.failed)) } finally { setBusy(false); onBusy(false) }
  }
  const unchanged = !canSaveChoice(view, status, choice)
  return <form className={styles.form} onSubmit={event => void submit(event)}>
    <label>{mediaCopy.choose}<NativeSelect value={choice} disabled={busy} onChange={event => setChoice(event.target.value as MediaLevel)}>{view.options.map(level => <NativeSelectOption key={level} value={level}>{mediaCopy.levels[level]}</NativeSelectOption>)}</NativeSelect></label>
    <p className="muted">{mediaCopy.levelHelp[choice]}</p>
    <label>{mediaCopy.reason}<Input value={reason} disabled={busy} required maxLength={1000} onChange={event => setReason(event.target.value)}/></label>
    {!unchanged && <p>{describeChange(target.name, choice)}</p>}
    {view.endsNote && <p className="muted tiny">{view.endsNote}</p>}
    {error && <p role="alert" className="open-text">{error}</p>}
    <div className={styles.actions}><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{mediaCopy.cancel}</Button><Button type="submit" disabled={busy || unchanged || !reason.trim()}>{busy ? mediaCopy.saving : view.givesAgain && choice === status.role ? mediaCopy.giveAgain : mediaCopy.save}</Button></div>
  </form>
}

const personOf = (target: MediaTarget) => target.kind === 'adult' ? target.userId : target.studentId

/**
 * Pick a level, give a reason, confirm. The title and sentence name the person. Closing is blocked while saving.
 * When it closes, focus goes to that person's Change button, even if the button that opened it (such as the notice after a save) is gone.
 * `fallbackFocus` says where focus goes when that person has no Change button on the page.
 */
export function MediaAccessDialog({ target, onClose, onSaved, fallbackFocus }: { target: MediaTarget | null; onClose: () => void; onSaved: (name: string) => void; fallbackFocus?: () => HTMLElement | null }) {
  const [busy, setBusy] = useState(false)
  const lastPerson = useRef<string | null>(null)
  if (target) lastPerson.current = personOf(target)
  const backToPerson = () => {
    const person = lastPerson.current
    const button = person ? Array.from(document.querySelectorAll<HTMLElement>('[data-media-person]')).find(element => element.dataset.mediaPerson === person) : undefined
    return button ?? fallbackFocus?.() ?? null
  }
  return <Dialog open={target !== null} onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent showCloseButton={!busy} className={styles.dialog} finalFocus={backToPerson}><DialogHeader><DialogTitle>{mediaCopy.heading}{target ? `: ${target.name}` : ''}</DialogTitle><DialogDescription>{target?.view.message ?? mediaCopy.chooseIntro}</DialogDescription></DialogHeader>{target && <ChangeForm key={`${target.status.revision}:${target.status.role}`} target={target} onBusy={setBusy} onCancel={onClose} onDone={() => onSaved(target.name)}/>}</DialogContent></Dialog>
}

/**
 * One table cell: the access, and Change when there is something to change, or the reason there is not.
 * `announce` goes on one cell per table: it says once that Venom Media access is loading (the other cells show Loading… without announcing).
 */
export function MediaAccessCell({ name, result, build, identify, onChange, announce = false }: { name: string; result: MediaResult; build: (status: MediaStatus) => MediaView; identify: { kind: 'adult'; userId: Id<'appUsers'> } | { kind: 'student'; studentId: Id<'students'> }; onChange: (target: MediaTarget) => void; announce?: boolean }) {
  const note = announce ? <span className="sr-only" role="status">{result === 'loading' ? mediaCopy.loadingAll : ''}</span> : null
  if (result === 'loading') return <>{note}<span>{mediaCopy.loading}</span></>
  if (result === 'error') return <>{note}<span className="open-text">{mediaCopy.loadFailedShort}</span></>
  const view = build(result)
  const label = view.givesAgain ? mediaCopy.giveAgain : mediaCopy.change
  return <>
    {note}
    <span>{view.label}</span>
    {view.options.length === 0 && view.message && view.state !== 'coach' && <span className="muted tiny">{view.message}</span>}
    {view.options.length > 0 && <Button type="button" variant="outline" data-media-person={identify.kind === 'adult' ? identify.userId : identify.studentId} aria-label={`${label}: ${mediaCopy.columnHeading} for ${name}`} onClick={() => onChange({ ...identify, name, status: result, view })}>{label}</Button>}
  </>
}

/** The Venom Media card on a student record (Coach only). */
export function StudentMediaAccess({ studentId, name, facts }: { studentId: Id<'students'>; name: string; facts: StudentFacts }) {
  const [target, setTarget] = useState<MediaTarget | null>(null)
  const [saved, setSaved] = useState('')
  return <Card><CardHeader><CardTitle>{mediaCopy.heading}</CardTitle><CardDescription>{mediaCopy.studentIntro}</CardDescription></CardHeader><CardContent>
    <MediaStatusGate studentIds={[studentId]}>{lookup => {
      const result = lookup.student(studentId)
      if (result === 'loading') return <p role="status">{mediaCopy.loading}</p>
      if (result === 'error') return <p className="open-text">{mediaCopy.loadFailed}</p>
      const view = studentMediaView(facts, result)
      return <div className={styles.form}>
        <p>{mediaCopy.accessPrefix} <strong>{view.label}</strong></p>
        {view.message && view.options.length === 0 && <p className="muted">{view.message}</p>}
        {view.options.length > 0 && <div className={styles.actions}><Button type="button" variant="outline" onClick={() => { setSaved(''); setTarget({ kind: 'student', studentId, name, status: result, view }) }}>{view.givesAgain ? mediaCopy.giveAgain : mediaCopy.change}</Button></div>}
        {view.message && view.options.length > 0 && <p className="muted">{view.message}</p>}
      </div>
    }}</MediaStatusGate>
    {saved && <p role="status" className="ready-text">{saved}</p>}
    <MediaAccessDialog target={target} onClose={() => setTarget(null)} onSaved={who => { setTarget(null); setSaved(mediaCopy.savedFor(who)) }}/>
  </CardContent></Card>
}
