import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { userFacingError } from '@/lib/error-message'
import { Button } from './components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Checkbox } from './components/ui/checkbox'
import { Input } from './components/ui/input'
import { NativeSelect, NativeSelectOption } from './components/ui/native-select'
import { ContactAdminFor } from './ContactAdminButton'
import { accountCopy } from './lib/account-copy'
import { adultInviteTemplateCsv, decodeCsvFile, parseAdultInviteCsv, reviewAdultInviteDrafts, type AdultInviteDraft } from './lib/adult-invite-csv'
import { downloadInviteCsv, MAX_INVITE_CSV_BYTES } from './lib/bulk-invite-csv'
import styles from './Adults.module.css'

const copy = accountCopy.adults
const text = copy.bulk
type Step = 'choose' | 'review' | 'done'
type RowState = 'fix' | 'checking' | 'skipped' | 'ready'

/** Coach-only wizard: choose a file, then review and send. The server checks every row again when it sends. */
export function BulkAdultInvite() {
  const create = useMutation(api.adultBulkInvites.create)
  const [step, setStep] = useState<Step>('choose')
  const [drafts, setDrafts] = useState<AdultInviteDraft[]>([])
  const [asOf, setAsOf] = useState(0)
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID())
  const [fileError, setFileError] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [batchId, setBatchId] = useState<Id<'adultInviteBatches'> | null>(null)
  const [reviewSkipped, setReviewSkipped] = useState<Array<{ email: string; reason: string }>>([])
  const heading = useRef<HTMLHeadingElement>(null)
  const summary = useRef<HTMLParagraphElement>(null)
  const shownStep = useRef(step)
  const refocusSummary = useRef(false)
  const reasonId = useId()
  const leadOnlyId = useId()
  // Moving to another step puts the screen reader on the new step's heading. Comparing with the step already shown (rather than
  // skipping the first run) keeps the page from jumping on load, even when React runs effects twice in development.
  useEffect(() => { if (shownStep.current === step) return; shownStep.current = step; heading.current?.focus() }, [step])
  // After rows are removed, focus moves to the summary line (or the step heading if no rows are left) instead of dropping to the page.
  useEffect(() => { if (!refocusSummary.current) return; refocusSummary.current = false; (summary.current ?? heading.current)?.focus() }, [drafts])

  const reviews = useMemo(() => reviewAdultInviteDrafts(drafts), [drafts])
  const emails = useMemo(() => [...new Set(reviews.filter(review => review.problem === null).map(review => review.email))], [reviews])
  const skips = useQuery(api.adultBulkInvites.preview, step === 'review' ? { emails, asOf } : 'skip')
  const skipReason = useMemo(() => new Map((skips?.rows ?? []).filter(row => row.skip).map(row => [row.email.trim().toLowerCase(), row.reason ?? ''])), [skips])
  const emailOff = skips?.emailReady === false
  const states: RowState[] = reviews.map(review => review.problem !== null ? 'fix' : skips === undefined ? 'checking' : skipReason.has(review.email) ? 'skipped' : 'ready')
  const count = (state: RowState) => states.filter(item => item === state).length
  const ready = count('ready'), needFix = count('fix'), skipped = count('skipped'), checking = count('checking')
  const whyDisabled = emailOff ? text.emailOff : needFix > 0 ? text.whyFix(needFix) : checking > 0 ? text.checking : ready === 0 ? text.whyNobody : null
  // Nothing to fix and nothing still checking, but nobody is ready: every row is skipped, so the only way forward is another file.
  const nobodyToSend = needFix === 0 && checking === 0 && ready === 0
  const grants = drafts.flatMap((row, index) => states[index] === 'ready' && row.role === 'travelLead'
    ? [text.grantLine(row.name ? `${row.name} (${reviews[index].email})` : reviews[index].email, [text.travelLeadAccess, ...(row.financialEdit ? [copy.finance] : []), ...(row.healthExport ? [copy.health] : [])])]
    : [])

  const change = (id: number, patch: Partial<AdultInviteDraft>) => { setError(null); setDrafts(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row)) }
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target; const file = input.files?.[0]
    setFileError(''); setError(null)
    if (!file) return
    try {
      if (file.size > MAX_INVITE_CSV_BYTES) throw new Error(text.fileTooLarge)
      setDrafts(parseAdultInviteCsv(decodeCsvFile(await file.arrayBuffer())))
      setAsOf(Date.now()); setIdempotencyKey(crypto.randomUUID()); setStep('review')
    } catch (cause) { setFileError(userFacingError(cause, text.fileFailed)) }
    input.value = ''
  }
  const send = async () => {
    if (busy || whyDisabled) return
    setBusy(true); setError(null)
    try {
      const rows = drafts.filter((_, index) => states[index] === 'ready').map(row => ({ name: row.name, email: row.email, role: row.role, financialEdit: row.financialEdit, healthExport: row.healthExport }))
      const outcome = await create({ rows, idempotencyKey })
      setReviewSkipped(drafts.flatMap((_, index) => states[index] === 'skipped' ? [{ email: reviews[index].email, reason: skipReason.get(reviews[index].email) ?? '' }] : []))
      setBatchId(outcome.batchId); setStep('done')
    } catch (cause) { setError(cause) } finally { setBusy(false) }
  }
  const startOver = () => { setDrafts([]); setBatchId(null); setReviewSkipped([]); setError(null); setFileError(''); setStep('choose') }
  const stepHeading = step === 'choose' ? text.step(1, text.stepChoose) : step === 'review' ? text.step(2, text.stepReview) : text.doneTitle

  return <Card className={`${styles.surface} ${styles.wizard}`}><CardHeader><CardTitle>{text.title}</CardTitle></CardHeader><CardContent className={styles.bulk}>
    <h3 ref={heading} tabIndex={-1} className={styles.stepHeading}>{stepHeading}</h3>
    {step === 'choose' && <>
      <p>{text.intro}</p><p className="muted">{text.chooseHelp}</p><p className="muted tiny">{text.saveHelp}</p><p className="muted tiny">{text.columnsHelp}</p>
      <div className={styles.bulkActions}><Button variant="outline" onClick={() => downloadInviteCsv(text.templateFile, adultInviteTemplateCsv())}>{text.template}</Button></div>
      <label className={styles.fileChoice}>{text.uploadLabel}<Input type="file" accept=".csv,text/csv" onChange={event => void choose(event)}/></label>
      {fileError && <p role="alert" className="open-text">{fileError}</p>}
    </>}
    {step === 'review' && <>
      {drafts.length === 0 ? <><p className="muted">{text.noRows}</p><div className={styles.bulkActions}><Button onClick={startOver}>{text.chooseAnother}</Button></div></> : <>
        <p className="muted">{text.reviewHelp}</p>
        <p role="status" ref={summary} tabIndex={-1} className={styles.summaryLine}><strong>{text.summary(ready, needFix, skipped)}</strong>{checking > 0 && <span className="muted"> · {text.checking}</span>}</p>
        {emailOff && <p className="open-text">{text.emailOff}</p>}
        {needFix > 0 && <div className={styles.bulkActions}><Button variant="outline" onClick={() => { refocusSummary.current = true; setDrafts(rows => rows.filter((_, index) => states[index] !== 'fix')) }}>{text.removeFix(needFix)}</Button></div>}
        <div className={styles.reviewTable} role="region" tabIndex={0} aria-label={text.reviewTable}><table><caption className="sr-only">{text.reviewTable}</caption><thead><tr><th>{text.colRow}</th><th>{text.colName}</th><th>{text.colEmail}</th><th>{text.colRole}</th><th>{text.colAccess}{drafts.some(row => row.role !== 'travelLead') && <span id={leadOnlyId} className={styles.accessHint}>{text.leadOnly}</span>}</th><th>{text.colStatus}</th><th><span className="sr-only">{text.remove}</span></th></tr></thead><tbody>{drafts.map((row, index) => {
          const state = states[index]
          const lead = row.role === 'travelLead'
          return <tr key={row.id} className={lead ? styles.grantRow : undefined}>
            <td data-label={text.colRow} className={styles.cellRow}>{row.line}</td>
            <td data-label={text.colName} className={styles.cellName}><Input aria-label={text.nameFor(row.line)} value={row.name} maxLength={200} onChange={event => change(row.id, { name: event.target.value })}/></td>
            <td data-label={text.colEmail} className={`${styles.cellMore} ${styles.cellEmail}`}><Input type="email" autoComplete="off" aria-label={text.emailFor(row.line)} title={row.email} value={row.email} maxLength={254} onChange={event => change(row.id, { email: event.target.value })}/></td>
            <td data-label={text.colRole} className={`${styles.cellMore} ${styles.cellRole}`}><NativeSelect aria-label={text.roleFor(row.line)} value={row.role === 'coach' ? '' : row.role} onChange={event => change(row.id, { role: event.target.value as AdultInviteDraft['role'] })}><NativeSelectOption value="">{text.chooseRoleOption}</NativeSelectOption><NativeSelectOption value="mentor">{copy.mentor}</NativeSelectOption><NativeSelectOption value="travelLead">{copy.mentorLead}</NativeSelectOption></NativeSelect>{lead && <span className={styles.grantMark}>{text.extraAccess}</span>}</td>
            <td data-label={text.colAccess} className={`${styles.cellMore} ${styles.cellAccess}`}>
              {/* A ticked box stays tickable so it can be turned off; an unticked one opens only for a Travel Lead. */}
              {!lead && <span aria-hidden="true" className={styles.accessHintCard}>{text.leadOnly}</span>}
              <label className={styles.check}><Checkbox aria-label={text.moneyFor(row.line)} checked={row.financialEdit} disabled={!lead && !row.financialEdit} aria-describedby={lead ? undefined : leadOnlyId} onCheckedChange={value => change(row.id, { financialEdit: value, unclearYesNo: { ...row.unclearYesNo, financialEdit: false } })}/><span>{copy.finance}</span></label>
              <label className={styles.check}><Checkbox aria-label={text.healthFor(row.line)} checked={row.healthExport} disabled={!lead && !row.healthExport} aria-describedby={lead ? undefined : leadOnlyId} onCheckedChange={value => change(row.id, { healthExport: value, unclearYesNo: { ...row.unclearYesNo, healthExport: false } })}/><span>{copy.health}</span></label>
            </td>
            <td data-label={text.colStatus} className={styles.cellStatus}>{state === 'fix' ? <span className="open-text">{reviews[index].problem}</span> : state === 'skipped' ? <span className="muted">{skipReason.get(reviews[index].email)}</span> : state === 'ready' ? <span className="ready-text">{text.ready}</span> : <span className="muted">{text.checking}</span>}</td>
            <td className={styles.cellRemove}><Button variant="outline" aria-label={text.removeFor(row.line)} onClick={() => setDrafts(rows => rows.filter(item => item.id !== row.id))}>{text.remove}</Button></td>
          </tr>
        })}</tbody></table></div>
        {grants.length > 0 && <section aria-labelledby={`${reasonId}-grants`} className={styles.grants}><h4 id={`${reasonId}-grants`}>{text.grantTitle}</h4><p className="muted">{text.grantHelp}</p><ul>{grants.map(line => <li key={line}>{line}</li>)}</ul></section>}
        {ready > 0 && !emailOff && <p>{text.confirm(ready)}</p>}
        {skipped > 0 && <p className="muted">{text.skippedNote(skipped)}</p>}
        {error !== null && <><p role="alert" className="open-text">{userFacingError(error, text.failed)}</p><ContactAdminFor error={error}/></>}
        <div className={`${styles.bulkActions} ${styles.bar}`}>{whyDisabled && <p id={reasonId} role="status" className={`muted ${styles.barReason}`}>{emailOff ? text.emailOffShort : whyDisabled}</p>}<Button variant={nobodyToSend ? 'default' : 'outline'} disabled={busy} onClick={startOver}>{text.chooseAnother}</Button><Button disabled={busy || whyDisabled !== null} aria-describedby={whyDisabled ? reasonId : undefined} onClick={() => void send()}>{busy ? text.sending : text.send(ready)}</Button></div>
      </>}
    </>}
    {step === 'done' && batchId && <BulkResult batchId={batchId} reviewSkipped={reviewSkipped} onAnother={startOver}/>}
  </CardContent></Card>
}

function BulkResult({ batchId, reviewSkipped, onAnother }: { batchId: Id<'adultInviteBatches'>; reviewSkipped: Array<{ email: string; reason: string }>; onAnother: () => void }) {
  const result = useQuery(api.adultBulkInvites.result, { batchId })
  if (result === undefined) return <p role="status">{text.loadingResult}</p>
  if (result === null) return <><p role="status">{text.resultGone}</p><div className={styles.bulkActions}><Button onClick={onAnother}>{text.another}</Button></div></>
  const rows = [
    ...(result?.rows ?? []).map(row => ({ email: row.email, status: row.outcome === 'skipped' ? 'skipped' as const : row.emailStatus === 'sent' ? 'sent' as const : row.emailStatus === 'queued' ? 'sending' as const : 'failed' as const, reason: row.reason })),
    ...reviewSkipped.map(row => ({ email: row.email, status: 'skipped' as const, reason: row.reason })),
  ]
  const of = (status: 'sent' | 'sending' | 'failed' | 'skipped') => rows.filter(row => row.status === status).length
  const labels = { sent: text.sent, sending: text.sendingStatus, failed: text.failedStatus, skipped: text.skippedStatus }
  const summary = text.counts(of('sent'), of('sending'), of('failed'), of('skipped'))
  return <>
    <p><strong>{summary}</strong></p>
    {/* Read out once, when every email has been sent or has failed, rather than at each change. */}
    <p role="status" className="sr-only">{of('sending') === 0 ? summary : ''}</p>
    <p className="muted">{text.doneHelp}</p>
    <div className={styles.invites}>{rows.map(row => <div key={`${row.status}:${row.email}`}><div><strong>{row.email}</strong><p className={row.status === 'failed' ? 'open-text' : row.status === 'sent' ? 'ready-text' : 'muted'}>{labels[row.status]}{row.status === 'skipped' && row.reason ? ` · ${row.reason}` : ''}{row.status === 'failed' ? ` · ${text.emailFailed}` : ''}</p></div></div>)}</div>
    <div className={styles.bulkActions}><Button onClick={onAnother}>{text.another}</Button></div>
  </>
}
