import { useRef, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { userFacingError } from '@/lib/error-message'
import { nameThrough } from '@/lib/assistant-history'
import { Card, CardTitle } from './components/ui/card'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/ui/dialog'
import { chargeCurrency, parseChargeTarget } from './lib/charge-money'
import { fundraisingCopy } from './lib/fundraising-copy'
import styles from './Fundraising.module.css'

const copy = fundraisingCopy.teamMoney
type Line = FunctionReturnType<typeof api.fundraisers.teamLines>['lines'][number]
const when = (time: number) => new Date(time).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' })

/** Team money on one fundraiser: money from sponsors, mentors or others that belongs to the team and never to a student. Shown to Coaches and Travel Leads only. */
export function TeamMoney({ fundraiserId, fundraiserName, state, revision, canEdit }: { fundraiserId: Id<'fundraisers'>; fundraiserName: string; state: string; revision: number; canEdit: boolean }) {
  const data = useQuery(api.fundraisers.teamLines, { fundraiserId })
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Line | null>(null)
  if (!data) return <Card className={styles.card}><CardTitle>{copy.title}</CardTitle><p>{fundraisingCopy.loading}</p></Card>
  const active = data.lines.filter(line => line.removedAt === null)
  const blocked = state === 'closed' ? copy.closed : ['posting', 'failed', 'held'].includes(state) ? copy.busy : !canEdit ? copy.viewOnly : null
  return <Card className={styles.card}>
    <CardTitle>{copy.title}</CardTitle>
    <p className={styles.muted}>{copy.helper}</p>
    {active.length === 0 ? <p>{copy.none}{!blocked && ` ${copy.noneCanAdd}`}</p> : <>
      {active.map(line => <div key={line._id} className={styles.historyRow}>
        <strong>{line.label} · {chargeCurrency(line.amountCents)}</strong>
        {line.note && <p className={styles.muted}>{line.note}</p>}
        {!blocked && <Button className={styles.rowAction} variant="outline" onClick={() => setRemoving(line)}>{copy.remove}<span className="sr-only"> {line.label}</span></Button>}
      </div>)}
      <dl className={styles.details}><dt>{copy.total}</dt><dd>{chargeCurrency(data.totalCents)}</dd></dl>
    </>}
    {blocked ? <p className={styles.muted}>{blocked}</p> : <div className={styles.actions}><Button onClick={() => setAdding(true)}>{copy.add}</Button></div>}
    {data.lines.length > 0 && <details>
      <summary>{copy.history}</summary>
      {data.lines.map(line => <div key={line._id} className={styles.historyRow}>
        <strong>{line.label} · {chargeCurrency(line.amountCents)}</strong>
        {line.note && <p className={styles.muted}>{line.note}</p>}
        <p className={styles.muted}>Added by {nameThrough(line.recordedByName, line)}, {when(line.recordedAt)}. Reason: {line.reason}</p>
        {line.removedAt !== null && <p className={styles.notice}>Removed by {nameThrough(line.removedByName ?? 'someone', { assistantKeyName: line.removedAssistantKeyName, assistantApproval: line.removedAssistantApproval })}, {when(line.removedAt)}. Reason: {line.removeReason}</p>}
      </div>)}
    </details>}
    {adding && <AddTeamMoney fundraiserId={fundraiserId} fundraiserName={fundraiserName} revision={revision} close={() => setAdding(false)} />}
    {removing && <RemoveTeamMoney line={removing} close={() => setRemoving(null)} />}
  </Card>
}

function AddTeamMoney({ fundraiserId, fundraiserName, revision, close }: { fundraiserId: Id<'fundraisers'>; fundraiserName: string; revision: number; close: () => void }) {
  const add = useMutation(api.fundraisers.addTeamAmounts)
  const [step, setStep] = useState(1)
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const intent = useRef<{ fingerprint: string; key: string } | null>(null)
  const cents = parseChargeTarget(amount)
  const nameOk = label.trim().length >= 1 && label.trim().length <= 100
  const amountOk = cents !== null && cents > 0
  const reasonOk = reason.trim() === '' || reason.trim().length >= 8
  const stepOneOk = nameOk && amountOk && reasonOk
  async function submit() {
    if (busy || !stepOneOk || cents === null) return
    // The retry key depends on what is being added, not on the revision, so a retry after an unseen success is recognized as the same request.
    const what = { fundraiserId, lines: [{ label: label.trim(), amountCents: cents, ...(note.trim() ? { note: note.trim() } : {}) }], ...(reason.trim() ? { reason: reason.trim() } : {}) }
    const fingerprint = JSON.stringify(what)
    if (intent.current?.fingerprint !== fingerprint) intent.current = { fingerprint, key: crypto.randomUUID() }
    setBusy(true); setError('')
    try { await add({ ...what, expectedRevision: revision, idempotencyKey: intent.current.key }); close() }
    catch (cause) { setError(userFacingError(cause, copy.failed)) }
    finally { setBusy(false) }
  }
  return <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{copy.add}</DialogTitle><DialogDescription>{copy.stepOf(step, 2)} · {step === 1 ? copy.stepWho : copy.stepReview}</DialogDescription></DialogHeader>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); if (step === 1) { if (stepOneOk) setStep(2) } else void submit() }}>
        {step === 1 && <>
          <label className={styles.field}>{copy.name}<Input autoFocus autoComplete="off" value={label} maxLength={100} onChange={event => setLabel(event.target.value)} aria-invalid={label !== '' && !nameOk} /></label>
          <label className={styles.field}>{copy.amount}<Input inputMode="decimal" autoComplete="off" maxLength={24} value={amount} onChange={event => setAmount(event.target.value)} aria-invalid={amount !== '' && !amountOk} aria-describedby={amount !== '' && !amountOk ? 'team-money-amount-error' : undefined} /></label>
          {amount !== '' && !amountOk && <p id="team-money-amount-error" className={styles.error}>{copy.amountError}</p>}
          <label className={styles.field}>{copy.note}<Input autoComplete="off" value={note} maxLength={500} onChange={event => setNote(event.target.value)} /></label>
          <label className={styles.field}>{copy.reason}<Input autoComplete="off" value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} aria-invalid={!reasonOk} /></label>
          {!reasonOk && <p className={styles.error}>{copy.reasonError}</p>}
        </>}
        {step === 2 && <>
          <dl className={styles.details}>
            <dt>{copy.fundraiser}</dt><dd>{fundraiserName}</dd>
            <dt>Name</dt><dd>{label.trim()}</dd>
            <dt>Amount</dt><dd>{cents !== null ? chargeCurrency(cents) : ''}</dd>
            {note.trim() && <><dt>Note</dt><dd>{note.trim()}</dd></>}
          </dl>
          <p className={styles.notice}>{copy.noStudent}</p>
        </>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.dialogActions}>
          {step > 1 ? <Button type="button" variant="outline" disabled={busy} onClick={() => setStep(1)}>{copy.back}</Button> : <Button type="button" variant="outline" onClick={close}>{copy.cancel}</Button>}
          {step === 1 ? <Button type="submit" disabled={!stepOneOk}>{copy.next}</Button> : <Button type="submit" autoFocus disabled={busy}>{busy ? 'Adding…' : copy.confirmAdd}</Button>}
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function RemoveTeamMoney({ line, close }: { line: Line; close: () => void }) {
  const remove = useMutation(api.fundraisers.removeTeamAmount)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    if (busy || reason.trim().length < 8) return
    setBusy(true); setError('')
    try { await remove({ lineId: line._id, reason: reason.trim() }); close() }
    catch (cause) { setError(userFacingError(cause, copy.removeFailed)) }
    finally { setBusy(false) }
  }
  return <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{copy.removeTitle(line.label, chargeCurrency(line.amountCents))}</DialogTitle><DialogDescription>{copy.removeNote}</DialogDescription></DialogHeader>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className={styles.field}>{copy.removeReason}<Input autoFocus autoComplete="off" value={reason} maxLength={1000} aria-describedby="team-money-remove-help" onChange={event => setReason(event.target.value)} /></label>
        <p id="team-money-remove-help" className={styles.muted}>{copy.removeReasonHelp}</p>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.dialogActions}>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>{copy.cancel}</Button>
          <Button type="submit" disabled={busy || reason.trim().length < 8}>{busy ? 'Removing…' : copy.removeConfirm}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
