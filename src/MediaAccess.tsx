import { Component, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { NativeSelect, NativeSelectOption } from './components/ui/native-select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/ui/dialog'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card'
import { userFacingError } from './lib/error-message'
import { adultMediaView, canSaveChoice, describeChange, mediaCopy, savingEndsAccessWarning, studentMediaView, type AdultFacts, type AppRole, type MediaLevel, type MediaLookupState, type MediaStatus, type MediaView, type StudentFacts } from './lib/media-access'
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

/** Tells the edit form whether saving will end access, so the form can show the notice after the save. */
function ReportEnds({ ends, onEnds }: { ends: boolean; onEnds?: (ends: boolean) => void }) {
  useEffect(() => { onEnds?.(ends) }, [ends, onEnds])
  return null
}

/**
 * The warning on an edit form that ends Venom Media access when saved. Put it directly above the Save button.
 * It names the level the person has now. It sits in a live region so a late answer is announced.
 */
export function EditAccessWarning({ userId, name, storedRole, newRole, onEnds }: { userId: Id<'appUsers'>; name: string; storedRole: AppRole; newRole: AppRole; onEnds?: (ends: boolean) => void }) {
  return <MediaStatusGate userIds={[userId]}>{lookup => {
    const warning = savingEndsAccessWarning({ name, storedRole, newRole, status: lookup.user(userId) })
    return <div role="status" className={styles.liveSlot}>
      <ReportEnds ends={warning?.ends ?? false} onEnds={onEnds}/>
      {warning && <div className={warning.tone === 'warning' ? `${styles.callout} ${styles.strong}` : styles.callout}><p>{warning.text}</p></div>}
    </div>
  }}</MediaStatusGate>
}

/**
 * Shown on the list after a save that ended someone's Venom Media access: it says so and offers the way back (the same dialog as Change).
 * `facts` are the person's current account facts from the list; when they are not on the page, the notice still says access ended.
 */
export function AccessEndedNotice({ userId, name, facts, onGiveAgain }: { userId: Id<'appUsers'>; name: string; facts: AdultFacts | null; onGiveAgain: (target: MediaTarget) => void }) {
  return <MediaStatusGate userIds={[userId]}>{lookup => {
    const status = lookup.user(userId)
    const view = facts && typeof status === 'object' ? adultMediaView(facts, status) : null
    const canGive = view !== null && typeof status === 'object' && view.options.some(level => level !== 'none')
    return <div role="status" className={`${styles.callout} ${styles.strong}`}>
      <p><strong>{mediaCopy.endedNotice(name)}</strong> {canGive ? mediaCopy.endedNext : view?.message ?? mediaCopy.endedCheck}</p>
      {canGive && view && typeof status === 'object' && <Button type="button" variant="outline" onClick={() => onGiveAgain({ kind: 'adult', userId, name, status, view })}>{mediaCopy.giveAccessAgain}</Button>}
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

/** Pick a level, give a reason, confirm. The title and sentence name the person. Closing is blocked while saving. */
export function MediaAccessDialog({ target, onClose, onSaved }: { target: MediaTarget | null; onClose: () => void; onSaved: (name: string) => void }) {
  const [busy, setBusy] = useState(false)
  return <Dialog open={target !== null} onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent showCloseButton={!busy} className={styles.dialog}><DialogHeader><DialogTitle>{mediaCopy.heading}{target ? `: ${target.name}` : ''}</DialogTitle><DialogDescription>{target?.view.message ?? mediaCopy.chooseIntro}</DialogDescription></DialogHeader>{target && <ChangeForm key={`${target.status.revision}:${target.status.role}`} target={target} onBusy={setBusy} onCancel={onClose} onDone={() => onSaved(target.name)}/>}</DialogContent></Dialog>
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
    {view.options.length > 0 && <Button type="button" variant="outline" aria-label={`${label}: ${mediaCopy.columnHeading} for ${name}`} onClick={() => onChange({ ...identify, name, status: result, view })}>{label}</Button>}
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
