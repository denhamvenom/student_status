import { userFacingError } from '@/lib/error-message'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card'
import { Input } from '../../components/ui/input'
import { ReviewRow, StepWizard } from '../../components/StepWizard'
import {
  ASSISTANT_CONNECTION_DEFAULT_LIFETIME, ASSISTANT_CONNECTION_LIFETIMES, ASSISTANT_KEY_NAME_MAX,
  type AssistantConfirmationMode, type AssistantConnectionLifetime, type AssistantScopes,
} from '../../../shared/assistant-keys'
import { assistantKeysCopy as copy } from './copy'
import { AccessStep, ConfirmStep, choiceCard, radio } from './StepBodies'
import {
  CONNECT_STEPS, accessIssue, approveConnectArgs, connectRequestExpired, connectRequestFromSearch, emptyAssistantScopes, nameIssue, scopeSummaryLines, type ConnectStep,
} from './logic'

type Ready = { appName: string; appHost: string; expiresAt: number; defaults: { name: string; lifetime: AssistantConnectionLifetime; confirmationMode: AssistantConfirmationMode; scopes: AssistantScopes } }

/** The Coach approving an app (Claude) that asked to connect to Venom Status. Reached from /connect?request=…, after sign-in. */
export default function ConnectApp() {
  const [params] = useSearchParams()
  const request = connectRequestFromSearch(`?${params.toString()}`)
  const [now] = useState(() => Date.now())
  const view = useQuery(api.assistantOAuth.getConnectRequest, request ? { request, now } : 'skip')
  const wrap = (body: React.ReactNode) => <Card><CardHeader><CardTitle>{copy.connect.title}</CardTitle></CardHeader><CardContent className="grid gap-4">{body}</CardContent></Card>
  if (!request) return wrap(<Message lead={copy.connect.noRequest} text={copy.connect.stateNextStep.notFound} />)
  if (view === undefined) return wrap(<p role="status" className="m-0 text-muted-foreground">{copy.connect.loading}</p>)
  if (view.state !== 'ready') return wrap(<Message lead={view.message} text={copy.connect.stateNextStep[view.state]} />)
  return wrap(<ConnectWizard request={request} ready={view} />)
}

function Message({ lead, text }: { lead: string; text: string }) {
  return <div role="status" className="grid gap-2"><p ref={element => element?.focus()} tabIndex={-1} className="m-0 font-semibold focus:outline-none">{lead}</p><p className="m-0">{text}</p></div>
}

function ConnectWizard({ request, ready }: { request: string; ready: Ready }) {
  const approve = useMutation(api.assistantOAuth.approveConnectRequest)
  const deny = useMutation(api.assistantOAuth.denyConnectRequest)
  const [stepIndex, setStepIndex] = useState(0)
  const [name, setName] = useState(ready.defaults.name)
  const [scopes, setScopes] = useState<AssistantScopes>(emptyAssistantScopes())
  const [mode, setMode] = useState<AssistantConfirmationMode>(ready.defaults.confirmationMode)
  const [lifetime, setLifetime] = useState<AssistantConnectionLifetime>(ASSISTANT_CONNECTION_DEFAULT_LIFETIME)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [expired, setExpired] = useState(false)
  const [returnTo, setReturnTo] = useState<{ url: string; message: string } | null>(null)
  const step: ConnectStep = CONNECT_STEPS[stepIndex]
  const last = step === 'review'
  const scopesCanChange = Object.values(scopes).some(level => level === 'write')

  const goTo = (index: number) => { setProblem(''); setStepIndex(index) }
  const goNext = () => {
    if (step === 'start') { const found = nameIssue(name); if (found) { setProblem(found); return } }
    if (step === 'access') { const found = accessIssue(scopes); if (found) { setProblem(found); return } }
    goTo(stepIndex + 1)
  }
  const leave = (url: string, message: string) => { setReturnTo({ url, message }); window.location.assign(url) }

  async function allow() {
    if (busy) return
    if (connectRequestExpired(ready.expiresAt, Date.now())) { setExpired(true); return }
    setBusy(true); setProblem('')
    try {
      const result = await approve(approveConnectArgs(request, { name, scopes, confirmationMode: mode, lifetime }))
      leave(result.redirectUrl, copy.connect.returning)
    } catch (cause) { setProblem(userFacingError(cause, copy.connect.allowFailed)); setBusy(false) }
  }
  async function cancel() {
    if (busy) return
    setBusy(true); setProblem('')
    try {
      const result = await deny({ request })
      leave(result.redirectUrl, copy.connect.declined)
    } catch (cause) { setProblem(userFacingError(cause, copy.connect.denyFailed)); setBusy(false) }
  }

  if (expired) return <Message lead={copy.connect.expiredMidway} text={copy.connect.stateNextStep.expired} />
  if (returnTo) return <div role="status" className="grid gap-2"><p ref={element => element?.focus()} tabIndex={-1} className="m-0 font-semibold focus:outline-none">{returnTo.message}</p><p className="m-0"><a href={returnTo.url}>{copy.connect.returningLink}</a></p></div>

  const headings: Record<ConnectStep, string> = {
    start: copy.connect.start.heading, access: copy.wizard.access.heading, confirm: copy.wizard.confirm.heading, lifetime: copy.connect.lifetime.heading, review: copy.connect.review.heading,
  }
  return <StepWizard
    title={copy.connect.title} step={stepIndex + 1} total={CONNECT_STEPS.length} heading={headings[step]}
    onNext={last ? () => void allow() : goNext} nextLabel={last ? (busy ? copy.connect.allowing : copy.connect.allow) : copy.connect.next}
    onBack={stepIndex > 0 ? () => goTo(stepIndex - 1) : undefined} onCancel={() => void cancel()} cancelLabel={copy.connect.cancel} busy={busy} error={problem}
  >
    {step === 'start' && <>
      <p role="note" className="m-0 rounded-md border-2 border-destructive bg-card p-4 text-base font-bold">{copy.connect.start.warningLead} {copy.connect.start.onlyIf}</p>
      <p className="m-0 text-2xl font-bold">{copy.connect.start.asked(ready.appHost)}</p>
      <p className="m-0">{copy.connect.start.what(ready.appName)}</p>
      <p className="m-0">{copy.connect.start.timeLimit}</p>
      <label className="grid gap-2 font-semibold">{copy.connect.start.label}
        <Input value={name} maxLength={ASSISTANT_KEY_NAME_MAX} autoComplete="off" aria-invalid={problem === copy.wizard.name.required || undefined} onChange={event => { setName(event.target.value); setProblem('') }} />
      </label>
      <p className="-mt-2 text-sm text-muted-foreground">{copy.connect.start.hint}</p>
    </>}
    {step === 'access' && <AccessStep scopes={scopes} onChange={setScopes} />}
    {step === 'confirm' && <ConfirmStep mode={mode} scopes={scopes} onChange={setMode} />}
    {step === 'lifetime' && <>
      <p className="m-0 text-sm text-muted-foreground">{copy.connect.lifetime.hint}</p>
      <p className="m-0 font-semibold">{copy.connect.lifetime.preselected}</p>
      <div className="grid gap-2" role="radiogroup" aria-label={copy.connect.lifetime.heading}>
        {ASSISTANT_CONNECTION_LIFETIMES.map(option => <label key={option} className={`${choiceCard} items-center`}>
          <input type="radio" className={`${radio} mt-0`} name="connect-lifetime" checked={lifetime === option} onChange={() => setLifetime(option)} />
          <span className="font-semibold">{copy.wizard.lifetimeOptions[option]}</span>
        </label>)}
      </div>
    </>}
    {step === 'review' && <>
      <p className="m-0">{copy.connect.review.intro}</p>
      {scopesCanChange && <p className="m-0 font-semibold">{mode === 'all' ? copy.connect.review.everyChange : mode === 'assistant' ? copy.connect.review.assistantChanges : copy.connect.review.sensitiveChanges}</p>}
      <dl className="m-0 grid">
        <ReviewRow label={copy.connect.review.app} value={`${ready.appName} · ${ready.appHost}`} />
        <ReviewRow label={copy.wizard.review.name} value={name.trim()} disabled={busy} onEdit={() => goTo(0)} />
        <ReviewRow label={copy.wizard.review.access} value={<span className="grid gap-1">{scopeSummaryLines(scopes).map(line => <span key={line}>{line}</span>)}</span>} disabled={busy} onEdit={() => goTo(1)} />
        <ReviewRow label={copy.wizard.review.confirm} value={copy.connect.review.confirmValue[mode]} disabled={busy} onEdit={() => goTo(2)} />
        <ReviewRow label={copy.wizard.review.expiry} value={copy.wizard.lifetimeOptions[lifetime]} disabled={busy} onEdit={() => goTo(3)} />
      </dl>
      <p className="m-0 text-sm text-muted-foreground">{copy.connect.review.note}</p>
    </>}
  </StepWizard>
}
