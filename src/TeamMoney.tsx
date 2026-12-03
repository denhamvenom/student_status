import { useRef, useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { userFacingError } from '@/lib/error-message'
import { Card, CardTitle } from './components/ui/card'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/ui/dialog'
import { chargeCurrency, parseChargeTarget } from './lib/charge-money'
import { fundraisingCopy } from './lib/fundraising-copy'
import styles from './Fundraising.module.css'

const copy = fundraisingCopy.teamMoney
type Line = FunctionReturnType<typeof api.fundraisers.teamLines>['lines'][number]
const when = (time: number) => new Date(time).toLocaleString('en-US', { timeZone: 'America/Chicago' })

/** Team money on one fundraiser: money from sponsors, mentors or others that belongs to the team and never to a student. Shown to Coaches and Travel Leads only. */
export function TeamMoney({ fundraiserId, state, revision, canEdit }: { fundraiserId: Id<'fundraisers'>; state: string; revision: number; canEdit: boolean }) {
  const data = useQuery(api.fundraisers.teamLines, { fundraiserId })
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Line | null>(null)
  if (!data) return <Card className={styles.card}><CardTitle>{copy.title}</CardTitle><p>{fundraisingCopy.loading}</p></Card>
  const active = data.lines.filter(line => line.removedAt === undefined)
  const blocked = state === 'closed' ? copy.closed : ['posting', 'failed', 'held'].includes(state) ? copy.busy : !canEdit ? copy.viewOnly : null
  return <Card className={styles.card}>
    <CardTitle>{copy.title}</CardTitle>
    <p className={styles.muted}>{copy.helper}</p>
    {active.length === 0 ? <p>{copy.none}</p> : <>
      {active.map(line => <div key={line._id} className={styles.historyRow}>
        <strong>{line.label} · {chargeCurrency(line.amountCents)}</strong>
        {line.note && <p className={styles.muted}>{line.note}</p>}
        {!blocked && <Button variant="outline" onClick={() => setRemoving(line)}>{copy.remove}<span className="sr-only"> {line.label}</span></Button>}
      </div>)}
      <dl className={styles.details}><dt>{copy.total}</dt><dd>{chargeCurrency(data.totalCents)}</dd></dl>
    </>}
    {blocked ? <p className={styles.muted}>{blocked}</p> : <div className={styles.actions}><Button onClick={() => setAdding(true)}>{copy.add}</Button></div>}
    {data.lines.length > 0 && <details>
      <summary>{copy.history}</summary>
      {data.lines.map(line => <div key={line._id} className={styles.historyRow}>
        <strong>{line.label} · {chargeCurrency(line.amountCents)}</strong>
        <p className={styles.muted}>Added by {line.recordedByName} on {when(line.recordedAt)}: {line.reason}</p>
        {line.removedAt !== undefined && <p className={styles.notice}>Removed by {line.removedByName ?? 'someone'} on {when(line.removedAt)}: {line.removeReason}</p>}
      </div>)}
    </details>}
    {adding && <AddTeamMoney fundraiserId={fundraiserId} revision={revision} close={() => setAdding(false)} />}
    {removing && <RemoveTeamMoney line={removing} close={() => setRemoving(null)} />}
  </Card>
}

function AddTeamMoney({ fundraiserId, revision, close }: { fundraiserId: Id<'fundraisers'>; revision: number; close: () => void }) {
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
  async function submit() {
    if (busy || !nameOk || cents === null || cents < 1 || reason.trim().length < 8) return
    const command = { fundraiserId, expectedRevision: revision, lines: [{ label: label.trim(), amountCents: cents, ...(note.trim() ? { note: note.trim() } : {}) }], reason: reason.trim() }
    const fingerprint = JSON.stringify(command)
    if (intent.current?.fingerprint !== fingerprint) intent.current = { fingerprint, key: crypto.randomUUID() }
    setBusy(true); setError('')
    try { await add({ ...command, idempotencyKey: intent.current.key }); close() }
    catch (cause) { setError(userFacingError(cause, copy.failed)) }
    finally { setBusy(false) }
  }
  return <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{copy.add}</DialogTitle><DialogDescription>{copy.stepOf(step, 3)} · {step === 1 ? copy.stepWho : step === 2 ? copy.stepWhy : copy.stepReview}</DialogDescription></DialogHeader>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); if (step === 3) void submit() }}>
        {step === 1 && <>
          <label className={styles.field}>{copy.name}<Input value={label} maxLength={100} onChange={event => setLabel(event.target.value)} aria-invalid={label !== '' && !nameOk} /></label>
          <label className={styles.field}>{copy.amount}<Input inputMode="decimal" maxLength={24} value={amount} onChange={event => setAmount(event.target.value)} aria-invalid={amount !== '' && !amountOk} /></label>
          {amount !== '' && !amountOk && <p className={styles.error}>{copy.amountError}</p>}
        </>}
        {step === 2 && <>
          <label className={styles.field}>{copy.reason}<Input value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} /></label>
          <label className={styles.field}>{copy.note}<Input value={note} maxLength={500} onChange={event => setNote(event.target.value)} /></label>
        </>}
        {step === 3 && <>
          <dl className={styles.details}><dt>{label.trim()}</dt><dd>{cents !== null ? chargeCurrency(cents) : ''}</dd></dl>
          {note.trim() && <p className={styles.muted}>{note.trim()}</p>}
          <p className={styles.muted}>{reason.trim()}</p>
          <p className={styles.notice}>{copy.noStudent}</p>
        </>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.actions}>
          {step > 1 ? <Button type="button" variant="outline" disabled={busy} onClick={() => setStep(step - 1)}>{copy.back}</Button> : <Button type="button" variant="outline" onClick={close}>{copy.cancel}</Button>}
          {step < 3 ? <Button type="button" disabled={step === 1 ? !nameOk || !amountOk : reason.trim().length < 8} onClick={() => setStep(step + 1)}>{copy.next}</Button> : <Button type="submit" disabled={busy}>{busy ? 'Adding…' : copy.confirmAdd}</Button>}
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
    catch (cause) { setError(userFacingError(cause, copy.failed)) }
    finally { setBusy(false) }
  }
  return <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{copy.removeTitle}</DialogTitle><DialogDescription>{line.label} · {chargeCurrency(line.amountCents)}. {copy.removeNote}</DialogDescription></DialogHeader>
      <form className={styles.form} onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className={styles.field}>{copy.removeReason}<Input value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} /></label>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.actions}>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>{copy.cancel}</Button>
          <Button type="submit" disabled={busy || reason.trim().length < 8}>{busy ? 'Removing…' : copy.removeConfirm}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
