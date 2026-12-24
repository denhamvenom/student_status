import { userFacingError } from '@/lib/error-message'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useMutation, useQuery } from 'convex/react'
import { ConfirmAction } from '../../ConfirmAction'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card'
import { ASSISTANT_KEYS_PATH, type AssistantConnectionLifetime, type AssistantKeySummary, type AssistantOtherKeySummary, type AssistantPendingRequestSummary } from '../../../shared/assistant-keys'
import { NotificationsBoundary } from '../../notifications/NotificationsBoundary'
import { assistantKeysCopy as copy } from './copy'
import { KeyWizard } from './KeyWizard'
import { previewLinesToShow, renewChoices, scopeSummaryLines } from './logic'
import { assistantKeyRefs } from './refs'
import { chicagoDayStart, formatDate, formatDateTime, useCoarseNow } from './time'

/**
 * The requests waiting for this Coach; undefined while loading. The menu badge, the Home notice and the requests page share
 * one live query: its argument changes once a day, and requests that expired since are hidden here by the
 * coarse clock, less than 10 minutes after they expire (see useCoarseNow).
 */
export function usePendingRequests(): AssistantPendingRequestSummary[] | undefined {
  const now = useCoarseNow()
  return useQuery(assistantKeyRefs.listPendingRequests, { now: chicagoDayStart(now) })?.filter(item => item.expiresAt > now)
}

/** A count next to the Assistant keys menu link. Renders nothing when nothing is waiting, or if the backend does not have assistant keys yet. */
export function AssistantNavBadge() {
  return <NotificationsBoundary><NavBadge /></NotificationsBoundary>
}
function NavBadge() {
  const count = usePendingRequests()?.length ?? 0
  if (count === 0) return null
  return <span className="badge badge-open ml-1.5"><span className="sr-only"> {copy.waiting.count(count)}</span><span aria-hidden="true">{count}</span></span>
}

/** The waiting requests on the Coach's Home, with Approve and Deny right there. Renders nothing when nothing waits. */
export function AssistantRequestsNotice() {
  return <NotificationsBoundary><div className="mb-5 empty:hidden"><PendingRequests onHome /></div></NotificationsBoundary>
}

type Mode = { kind: 'list' } | { kind: 'create' } | { kind: 'edit'; key: AssistantKeySummary }

/** The Coach's Assistant keys page: requests waiting for approval, then the keys, with the create and edit wizard. */
export function AssistantKeys() {
  const now = useCoarseNow()
  const keys = useQuery(assistantKeyRefs.listKeys, { now })
  const feature = useQuery(assistantKeyRefs.featureState, {})
  const off = feature?.enabled === false
  const [mode, setMode] = useState<Mode>({ kind: 'list' })
  const [message, setMessage] = useState('')
  const finish = (text: string) => { setMessage(text); setMode({ kind: 'list' }) }
  const working = keys?.filter(key => key.state !== 'revoked') ?? []
  const revoked = keys?.filter(key => key.state === 'revoked') ?? []
  return <div className="grid gap-5">
    {off && <p role="status" className="m-0 rounded-md border border-border p-3 font-semibold">{copy.off}</p>}
    <PendingRequests />
    <Card>
      <CardHeader><CardTitle>{copy.keys.heading}</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        {message && mode.kind === 'list' && <p role="status" className="m-0 ready-text font-semibold">{message}</p>}
        {mode.kind === 'create' && <KeyWizard onClose={() => setMode({ kind: 'list' })} onSaved={finish} />}
        {mode.kind === 'edit' && <KeyWizard key={mode.key.keyId} editing={mode.key} onClose={() => setMode({ kind: 'list' })} onSaved={finish} />}
        {mode.kind === 'list' && <>
          <div><Button type="button" disabled={off} onClick={() => { setMessage(''); setMode({ kind: 'create' }) }}>{copy.keys.create}</Button></div>
          {keys === undefined ? <p role="status" className="m-0 text-muted-foreground">{copy.loading}</p>
            : keys.length === 0 ? <p className="m-0 text-muted-foreground">{copy.keys.empty}</p>
            : <ul className="m-0 grid list-none gap-3 p-0">
              {working.map(key => <KeyRow key={key.keyId} item={key} onEdit={() => { setMessage(''); setMode({ kind: 'edit', key }) }} onMessage={setMessage} />)}
              {revoked.map(key => <KeyRow key={key.keyId} item={key} onEdit={() => undefined} onMessage={setMessage} />)}
            </ul>}
        </>}
      </CardContent>
    </Card>
    <OtherCoachesKeys onMessage={setMessage} />
  </div>
}

/** Working keys of other Coaches: any Coach can revoke one that should stop working (owner decision, December 2, 2026). */
function OtherCoachesKeys({ onMessage }: { onMessage: (message: string) => void }) {
  const now = useCoarseNow()
  const others = useQuery(assistantKeyRefs.otherCoachesKeys, { now })
  const revoke = useMutation(assistantKeyRefs.revokeKey)
  const pause = useMutation(assistantKeyRefs.pauseKey)
  const resume = useMutation(assistantKeyRefs.resumeKey)
  const [problem, setProblem] = useState('')
  const change = async (item: AssistantOtherKeySummary) => {
    setProblem('')
    try {
      if (item.pausedAt === null) { await pause({ keyId: item.keyId }); onMessage(copy.keys.pausedDone(item.name)) } else { await resume({ keyId: item.keyId }); onMessage(copy.keys.resumedDone(item.name)) }
    } catch (cause) { setProblem(userFacingError(cause, copy.keys.pauseFailed)) }
  }
  if (!others || others.length === 0) return null
  return <Card>
    <CardHeader><CardTitle>{copy.others.heading}</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      <p className="m-0 text-sm text-muted-foreground">{copy.others.hint}</p>
      {problem && <p role="alert" className="m-0 open-text">{problem}</p>}
      <ul className="m-0 grid list-none gap-3 p-0">
        {others.map((item: AssistantOtherKeySummary) => <li key={item.keyId} className="grid gap-1 rounded-md border border-border p-4">
          <div className="flex flex-wrap items-center gap-2"><h3 className="m-0 min-w-0 break-words">{item.name}</h3>{item.pausedAt !== null && <span className="badge badge-todo">{copy.keys.paused}</span>}</div>
          <p className="m-0 text-sm text-muted-foreground">{copy.others.owner(item.coachName)} · {copy.keys.startsWith(item.prefix)}</p>
          <p className="m-0 text-sm text-muted-foreground">{copy.keys.expires(formatDate(item.expiresAt))} · {item.lastUsedAt === null ? copy.keys.neverUsed : copy.keys.lastUsed(formatDateTime(item.lastUsedAt))}</p>
          <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => void change(item)}>{item.pausedAt === null ? copy.keys.pause : copy.keys.resume}<span className="sr-only"> {item.name}</span></Button><ConfirmAction title={copy.keys.revokeTitle(item.name)} description={copy.others.revokeBody} confirmLabel={copy.keys.revokeConfirm} onConfirm={async () => { await revoke({ keyId: item.keyId }); onMessage(copy.keys.revoked(item.name)) }}>
            <>{copy.keys.revoke}<span className="sr-only"> {item.name}</span></>
          </ConfirmAction></div>
        </li>)}
      </ul>
    </CardContent>
  </Card>
}

/** One key's latest answered and expired requests and the changes it made right away, each with its question and outcome. */
function KeyActivity({ keyId }: { keyId: string }) {
  const now = useCoarseNow()
  const items = useQuery(assistantKeyRefs.keyActivity, { keyId, now })
  if (items === undefined) return <p role="status" className="m-0 text-sm text-muted-foreground">{copy.loading}</p>
  if (items.length === 0) return <p className="m-0 text-sm text-muted-foreground">{copy.activity.none}</p>
  return <ul className="m-0 grid list-none gap-2 p-0">
    {items.map(item => item.kind === 'alert'
      ? <li key={item.alertId} className="grid gap-0.5 border-l-2 border-primary pl-3">
        <span className="text-sm text-muted-foreground">{copy.activity.alert} · {formatDateTime(item.at)}</span>
        <span className="break-words">{item.message}</span>
      </li>
      : <li key={item.requestId} className="grid gap-0.5 border-l-2 border-border pl-3">
        <span className="text-sm text-muted-foreground">{copy.activity.status[item.status]} · {formatDateTime(item.at)}</span>
        <span className="break-words">{item.preview}</span>
        {item.failureMessage && <span className="text-sm text-muted-foreground break-words">{item.failureMessage}</span>}
      </li>)}
  </ul>
}

function KeyRow({ item, onEdit, onMessage }: { item: AssistantKeySummary; onEdit: () => void; onMessage: (message: string) => void }) {
  const renew = useMutation(assistantKeyRefs.renewKey)
  const revoke = useMutation(assistantKeyRefs.revokeKey)
  const pause = useMutation(assistantKeyRefs.pauseKey)
  const resume = useMutation(assistantKeyRefs.resumeKey)
  const [renewing, setRenewing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [showActivity, setShowActivity] = useState(false)
  const connector = item.source === 'connector'
  const reconnect = connector && item.needsReconnect && item.state !== 'revoked'
  const context = <span className="sr-only"> {item.name}</span>
  const stateBadge = item.state === 'active' ? 'badge-ready' : item.state === 'expired' ? 'badge-todo' : 'badge-open'

  const paused = item.state !== 'revoked' && item.pausedAt !== null

  async function togglePause() {
    setBusy(true); setProblem('')
    try {
      if (paused) { await resume({ keyId: item.keyId }); onMessage(copy.keys.resumedDone(item.name)) } else { await pause({ keyId: item.keyId }); onMessage(copy.keys.pausedDone(item.name)) }
    } catch (cause) { setProblem(userFacingError(cause, copy.keys.pauseFailed)) } finally { setBusy(false) }
  }

  async function renewFor(expiry: AssistantConnectionLifetime) {
    setBusy(true); setProblem('')
    try { const result = await renew({ keyId: item.keyId, expiry }); setRenewing(false); onMessage(copy.keys.renewed(formatDate(result.expiresAt))) } catch (cause) { setProblem(userFacingError(cause, copy.keys.renewFailed)) } finally { setBusy(false) }
  }

  return <li className={`grid gap-2 rounded-md border border-border p-4 ${item.state === 'revoked' ? 'opacity-70' : ''}`}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="m-0 min-w-0 break-words">{item.name}</h3>
      <span className={`badge ${stateBadge}`}>{copy.keys.states[item.state]}</span>
      {connector && <span className="badge badge-ready">{copy.keys.connectedApp}</span>}
      {reconnect && <span className="badge badge-open">{copy.keys.needsReconnect}</span>}
      {paused && <span className="badge badge-todo">{copy.keys.paused}</span>}
    </div>
    {reconnect && <p role="status" className="m-0 font-semibold">{copy.keys.needsReconnectLine}</p>}
    {paused && <p role="status" className="m-0 font-semibold">{item.pausedBy ? copy.keys.pausedBy(item.pausedBy) : copy.keys.pausedAuto(item.pausedReason ?? '')}</p>}
    <p className="m-0 text-sm text-muted-foreground">{connector ? `${copy.keys.connectedTo(item.prefix)}. ${copy.keys.connectedNote}` : copy.keys.startsWith(item.prefix)}</p>
    <div className="grid gap-1">
      {scopeSummaryLines(item.scopes).map(line => <p key={line} className="m-0">{line}</p>)}
      <p className="m-0">{copy.keys.confirmation[item.confirmationMode]}</p>
    </div>
    <p className="m-0 text-sm text-muted-foreground">
      {item.state === 'revoked' && item.revokedAt !== null ? copy.keys.revokedOn(formatDate(item.revokedAt)) : item.state === 'expired' ? copy.keys.expiredOn(formatDate(item.expiresAt)) : copy.keys.expires(formatDate(item.expiresAt))}
      {' · '}{item.lastUsedAt === null ? copy.keys.neverUsed : copy.keys.lastUsed(formatDateTime(item.lastUsedAt))}
    </p>
    <div><Button type="button" variant="link" size="sm" className="px-0" aria-expanded={showActivity} onClick={() => setShowActivity(open => !open)}>{showActivity ? copy.activity.hide : copy.activity.show}{context}</Button></div>
    {showActivity && <KeyActivity keyId={item.keyId} />}
    {problem && <p role="alert" className="m-0 open-text">{problem}</p>}
    {item.state !== 'revoked' && (renewing
      ? <div className="grid gap-2" role="group" aria-label={`${copy.keys.renewFor}${item.name ? `: ${item.name}` : ''}`}>
        <p className="m-0 text-sm text-muted-foreground">{copy.keys.renewFor}: {copy.keys.renewNote}</p>
        <div className="flex flex-wrap gap-2">
          {renewChoices().map(choice => <Button key={choice} type="button" variant="outline" disabled={busy} onClick={() => void renewFor(choice)}>{copy.wizard.lifetimeOptions[choice]}</Button>)}
          <Button type="button" variant="outline" disabled={busy} onClick={() => setRenewing(false)}>{copy.keys.cancel}</Button>
        </div>
      </div>
      : <div className="flex flex-wrap gap-2">
        {!reconnect && <Button type="button" variant="outline" disabled={busy} onClick={() => { setProblem(''); setRenewing(true) }}>{copy.keys.renew}{context}</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={onEdit}>{copy.keys.edit}{context}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void togglePause()}>{paused ? copy.keys.resume : copy.keys.pause}{context}</Button>
        <ConfirmAction title={copy.keys.revokeTitle(item.name)} description={connector ? copy.keys.revokeBodyConnector : copy.keys.revokeBody} confirmLabel={connector ? copy.keys.revokeConfirmConnector : copy.keys.revokeConfirm} onConfirm={async () => { await revoke({ keyId: item.keyId }); onMessage(copy.keys.revoked(item.name)) }}>
          <>{copy.keys.revoke}{context}</>
        </ConfirmAction>
      </div>)}
  </li>
}

type Outcome = { id: string; tone: 'ready' | 'open'; text: string; keyName: string; label: string }

/** Requests from this Coach's keys that wait for a yes or no. Approving makes exactly the change shown, as the Coach. */
export function PendingRequests({ onHome = false }: { onHome?: boolean }) {
  const pending = usePendingRequests()
  const [params] = useSearchParams()
  const highlight = params.get('request')
  const [outcomes, setOutcomes] = useState<Outcome[]>([])
  const record = (outcome: Outcome) => setOutcomes(current => [outcome, ...current.filter(item => item.id !== outcome.id)])
  const missing = highlight !== null && pending !== undefined && !pending.some(item => item.requestId === highlight) && !outcomes.some(item => item.id === highlight)
  // Home shows this card only while something waits, or right after the Coach answered the last one.
  if (onHome && (pending === undefined || pending.length === 0) && outcomes.length === 0) return null
  return <Card>
    <CardHeader><CardTitle>{copy.waiting.heading}{pending && pending.length > 0 && <span className="badge badge-open ml-2 align-middle"><span className="sr-only">{copy.waiting.count(pending.length)}</span><span aria-hidden="true">{pending.length}</span></span>}</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      {missing && !onHome && <p role="status" className="m-0 text-muted-foreground">{copy.waiting.notFound}</p>}
      <div aria-live="polite" className="grid gap-2">
        {outcomes.map(outcome => <div key={outcome.id} role="status" className={`flex flex-wrap items-start justify-between gap-2 rounded-md border border-border p-3 ${outcome.tone === 'ready' ? 'ready-text' : 'open-text'}`}>
          <p className="m-0 min-w-0 font-semibold"><span className="block text-sm text-muted-foreground">{outcome.label} · {outcome.keyName}</span>{outcome.text}</p>
          <Button type="button" variant="outline" onClick={() => setOutcomes(current => current.filter(item => item.id !== outcome.id))}>{copy.waiting.dismiss}<span className="sr-only">: {outcome.label}</span></Button>
        </div>)}
      </div>
      {pending === undefined ? <p role="status" className="m-0 text-muted-foreground">{copy.loading}</p>
        : pending.length === 0 ? <p className="m-0 text-muted-foreground">{copy.waiting.none}</p>
        : <ul className="m-0 grid list-none gap-3 p-0">{pending.map(item => <RequestItem key={item.requestId} item={item} highlighted={item.requestId === highlight} onOutcome={record} />)}</ul>}
      {onHome && <p className="m-0 text-sm"><Link to={ASSISTANT_KEYS_PATH}>{copy.waiting.homeLink}</Link></p>}
    </CardContent>
  </Card>
}

function RequestItem({ item, highlighted, onOutcome }: { item: AssistantPendingRequestSummary; highlighted: boolean; onOutcome: (outcome: Outcome) => void }) {
  const approve = useMutation(assistantKeyRefs.approvePendingRequest)
  const deny = useMutation(assistantKeyRefs.denyPendingRequest)
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null)
  const [problem, setProblem] = useState('')
  const [expanded, setExpanded] = useState(false)
  const itemRef = useRef<HTMLLIElement>(null)
  // A notification opens this page with ?request=<id>: bring that request into view.
  useEffect(() => { if (highlighted) itemRef.current?.scrollIntoView({ block: 'center' }) }, [highlighted])
  const lines = previewLinesToShow(item.previewLines, expanded)
  const linesId = `assistant-request-lines-${item.requestId}`
  const base = { id: item.requestId, keyName: item.keyName, label: item.operationLabel }
  const [showDetails, setShowDetails] = useState(false)
  const context = <span className="sr-only">{copy.waiting.context(item.operationLabel)}</span>

  async function decide(kind: 'approve' | 'deny') {
    setBusy(kind); setProblem('')
    try {
      if (kind === 'deny') { await deny({ requestId: item.requestId }); onOutcome({ ...base, tone: 'ready', text: copy.waiting.denied }); return }
      const result = await approve({ requestId: item.requestId })
      if (result.status === 'approved') onOutcome({ ...base, tone: 'ready', text: item.background ? copy.waiting.approvedBackground : copy.waiting.approved(item.preview) })
      else if (result.status === 'expired') onOutcome({ ...base, tone: 'open', text: copy.waiting.expired })
      else onOutcome({ ...base, tone: 'open', text: result.failureMessage ? copy.waiting.failed(result.failureMessage) : copy.waiting.failedNoReason })
    } catch (cause) { setProblem(userFacingError(cause, copy.waiting.decideFailed)) } finally { setBusy(null) }
  }

  return <li ref={itemRef} className={`grid gap-2 rounded-md border p-4 ${highlighted ? 'border-primary ring-2 ring-ring' : 'border-border'}`} aria-current={highlighted ? 'true' : undefined}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="m-0 text-sm text-muted-foreground">{item.operationLabel}</h3>
      {item.sensitive && <><span className="badge badge-todo">{copy.waiting.sensitive}</span><span className="text-sm text-muted-foreground">{copy.waiting.sensitiveHint}</span></>}
    </div>
    <p className="m-0 break-words text-lg font-semibold">{item.preview}</p>
    {item.previewNote.length > 0 && <div className="grid gap-1">{item.previewNote.map((line, index) => <p key={index} className="m-0 break-words">{line}</p>)}</div>}
    {item.previewLines.length > 0 && <div className="grid gap-1">
      <div><Button type="button" variant="link" size="sm" className="px-0" aria-expanded={showDetails} aria-controls={linesId} onClick={() => setShowDetails(open => !open)}>{showDetails ? copy.waiting.hideDetails : copy.waiting.showDetails(item.previewLines.length)}</Button></div>
      {showDetails && <>
        <ul id={linesId} className="m-0 grid list-disc gap-0.5 pl-5">{lines.shown.map((line, index) => <li key={index} className="break-words">{line}</li>)}</ul>
        {lines.hiddenCount > 0 && <p className="m-0 text-muted-foreground">{copy.waiting.more(lines.hiddenCount)}</p>}
        {lines.canToggle && <div><Button type="button" variant="link" size="sm" className="px-0" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>{expanded ? copy.waiting.showFewer : copy.waiting.showAll(item.previewLines.length)}</Button></div>}
      </>}
    </div>}
    <p className="m-0 text-sm text-muted-foreground">{copy.waiting.askedBy(item.keyName)} · {formatDateTime(item.createdAt)} · {copy.waiting.expires(formatDateTime(item.expiresAt))}</p>
    {item.keyPaused && <p role="status" className="m-0 font-semibold">{copy.waiting.keyPaused}</p>}
    {problem && <p role="alert" className="m-0 open-text">{problem}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" size="lg" className="min-w-40" disabled={busy !== null || item.keyPaused} onClick={() => void decide('approve')}>{busy === 'approve' ? copy.waiting.working : copy.waiting.approve}{context}</Button>
      <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void decide('deny')}>{busy === 'deny' ? copy.waiting.working : copy.waiting.deny}{context}</Button>
    </div>
  </li>
}
