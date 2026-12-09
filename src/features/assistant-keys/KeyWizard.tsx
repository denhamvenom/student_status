import { userFacingError } from '@/lib/error-message'
import { useEffect, useId, useState } from 'react'
import { useMutation } from 'convex/react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { ReviewRow, StepWizard, stepWizardCopy } from '../../components/StepWizard'
import {
  ASSISTANT_EXPIRY_CHOICES, ASSISTANT_KEY_NAME_MAX,
  type AssistantConfirmationMode, type AssistantExpiryChoice, type AssistantKeySummary, type AssistantScopes,
} from '../../../shared/assistant-keys'
import { assistantKeysCopy as copy } from './copy'
import { AccessStep, ConfirmStep, choiceCard, radio } from './StepBodies'
import {
  CREATE_STEPS, EDIT_STEPS, canLeaveReveal, emptyAssistantScopes, scopeSummaryLines, stepIssue, type KeyStep,
} from './logic'
import { assistantKeyRefs } from './refs'
import { formatDate } from './time'


type Created = { token: string; expiresAt: number }

/**
 * Create a key (name, access, confirmation, expiry, review, then the key shown once), or edit one
 * (name, access, confirmation, review). Nothing is saved until the Review button.
 */
export function KeyWizard({ editing, onClose, onSaved }: { editing?: AssistantKeySummary; onClose: () => void; onSaved: (message: string) => void }) {
  const steps = editing ? EDIT_STEPS : CREATE_STEPS
  const id = useId()
  const createKey = useMutation(assistantKeyRefs.createKey)
  const updateKey = useMutation(assistantKeyRefs.updateKey)
  const [stepIndex, setStepIndex] = useState(0)
  const [name, setName] = useState(editing?.name ?? '')
  const [scopes, setScopes] = useState<AssistantScopes>(editing?.scopes ?? emptyAssistantScopes())
  const [mode, setMode] = useState<AssistantConfirmationMode>(editing?.confirmationMode ?? 'all')
  const [expiry, setExpiry] = useState<AssistantExpiryChoice>('90d')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  // The key lives only here, in memory, until the Coach leaves the screen. It is never stored or logged.
  const [created, setCreated] = useState<Created | null>(null)
  const step = steps[stepIndex]
  const numbered = steps.length

  const goTo = (index: number) => { setProblem(''); setStepIndex(index) }
  const goNext = () => {
    const found = stepIssue(step, { name, scopes })
    if (found) { setProblem(found); return }
    goTo(stepIndex + 1)
  }
  const goBack = () => goTo(stepIndex - 1)
  const jump = (target: KeyStep) => goTo(steps.indexOf(target))

  async function submit() {
    if (busy) return
    setBusy(true); setProblem('')
    try {
      if (editing) {
        await updateKey({ keyId: editing.keyId, name: name.trim(), scopes, confirmationMode: mode })
        onSaved(copy.keys.saved)
      } else {
        const result = await createKey({ name: name.trim(), scopes, confirmationMode: mode, expiry })
        setCreated({ token: result.token, expiresAt: result.expiresAt })
        setStepIndex(steps.indexOf('reveal'))
      }
    } catch (cause) { setProblem(userFacingError(cause, editing ? copy.wizard.saveFailed : copy.wizard.createFailed)) } finally { setBusy(false) }
  }

  if (step === 'reveal' && created) return <KeyReveal created={created} step={stepIndex + 1} total={numbered} onDone={() => onSaved(copy.keys.created(name.trim()))} />

  const title = editing ? copy.wizard.editTitle : copy.wizard.createTitle
  const last = step === 'review'
  const headings: Record<Exclude<KeyStep, 'reveal'>, string> = {
    name: copy.wizard.name.heading, access: copy.wizard.access.heading, confirm: copy.wizard.confirm.heading, expiry: copy.wizard.expiry.heading, review: copy.wizard.review.heading,
  }

  return <StepWizard
    title={title} step={stepIndex + 1} total={numbered} heading={headings[step as Exclude<KeyStep, 'reveal'>]}
    onNext={last ? () => void submit() : goNext}
    nextLabel={last ? (busy ? (editing ? copy.wizard.saving : copy.wizard.creating) : editing ? copy.wizard.saveChanges : copy.wizard.create) : copy.wizard.next}
    onBack={stepIndex > 0 ? goBack : undefined} onCancel={onClose} busy={busy} error={problem}
  >
    {step === 'name' && <>
      <p className="m-0">{copy.wizard.name.what}</p>
      <label className="grid gap-2 font-semibold">{copy.wizard.name.label}
        <Input value={name} maxLength={ASSISTANT_KEY_NAME_MAX} autoComplete="off" aria-describedby={`${id}-name`} aria-invalid={problem === copy.wizard.name.required || undefined} onChange={event => { setName(event.target.value); setProblem('') }} />
      </label>
      <p id={`${id}-name`} className="-mt-2 text-sm text-muted-foreground">{copy.wizard.name.hint}</p>
    </>}

    {step === 'access' && <AccessStep scopes={scopes} onChange={next => { setScopes(next); setProblem('') }} />}

    {step === 'confirm' && <ConfirmStep mode={mode} scopes={scopes} onChange={setMode} />}

    {step === 'expiry' && <>
      <p className="m-0 text-sm text-muted-foreground">{copy.wizard.expiry.hint}</p>
      <div className="grid gap-2" role="radiogroup" aria-label={copy.wizard.expiry.heading}>
        {ASSISTANT_EXPIRY_CHOICES.map(option => <label key={option} className={`${choiceCard} items-center`}>
          <input type="radio" className={`${radio} mt-0`} name={`${id}-expiry`} checked={expiry === option} onChange={() => setExpiry(option)} />
          <span className="font-semibold">{copy.wizard.expiry.options[option]}</span>
        </label>)}
      </div>
    </>}

    {step === 'review' && <>
      <dl className="m-0 grid">
        <ReviewRow label={copy.wizard.review.name} value={name.trim()} disabled={busy} onEdit={() => jump('name')} />
        <ReviewRow label={copy.wizard.review.access} value={<span className="grid gap-1">{scopeSummaryLines(scopes).map(line => <span key={line}>{line}</span>)}</span>} disabled={busy} onEdit={() => jump('access')} />
        <ReviewRow label={copy.wizard.review.confirm} value={copy.wizard.confirm.options[mode].label} disabled={busy} onEdit={() => jump('confirm')} />
        {!editing && <ReviewRow label={copy.wizard.review.expiry} value={copy.wizard.expiry.options[expiry]} disabled={busy} onEdit={() => jump('expiry')} />}
      </dl>
      <p className="m-0 text-sm text-muted-foreground">{editing ? copy.wizard.review.editNote : copy.wizard.review.createNote}</p>
    </>}
  </StepWizard>
}

/** The only time the key is shown. The Coach must copy it (or say it is saved) before leaving. */
function KeyReveal({ created, step, total, onDone }: { created: Created; step: number; total: number; onDone: () => void }) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const [savedChecked, setSavedChecked] = useState(false)
  const [copyProblem, setCopyProblem] = useState('')
  const canLeave = canLeaveReveal({ copied, savedChecked })
  // Closing the tab or reloading would lose the key for good.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  async function copyKey() {
    setCopyProblem('')
    try { await navigator.clipboard.writeText(created.token); setCopied(true) } catch { setCopied(false); setCopyProblem(copy.wizard.reveal.copyFailed) }
  }
  return <section aria-label={copy.wizard.reveal.heading} className="grid min-w-0 gap-4">
    <h3 tabIndex={-1} ref={element => element?.focus()} className="m-0 grid gap-1 text-xl font-bold focus:outline-none">
      <span className="text-sm font-semibold text-muted-foreground">{stepWizardCopy.stepOf(step, total)}<span className="sr-only">:</span></span>
      <span>{copy.wizard.reveal.heading}</span>
    </h3>
    <p role="alert" className="m-0 rounded-sm border border-destructive p-3 font-bold text-destructive">{copy.wizard.reveal.warning}</p>
    <p className="m-0">{copy.wizard.reveal.body}</p>
    <div className="grid gap-2">
      <span id={`${id}-label`} className="font-semibold">{copy.wizard.reveal.keyLabel}</span>
      <code aria-labelledby={`${id}-label`} className="block rounded-md border border-border bg-muted p-3 font-mono text-sm break-all select-all">{created.token}</code>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void copyKey()}>{copied ? copy.wizard.reveal.copied : copy.wizard.reveal.copy}</Button>
        {copied && <span role="status" className="ready-text font-semibold">{copy.wizard.reveal.copied}</span>}
      </div>
      {copyProblem && <p role="alert" className="m-0 open-text">{copyProblem}</p>}
    </div>
    <p className="m-0 text-sm text-muted-foreground">{copy.wizard.reveal.expires(formatDate(created.expiresAt))}</p>
    <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-6 accent-[var(--accent-text)]" checked={savedChecked} onChange={event => setSavedChecked(event.target.checked)} /><span>{copy.wizard.reveal.saved}</span></label>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" disabled={!canLeave} aria-describedby={canLeave ? undefined : `${id}-blocked`} onClick={onDone}>{copy.wizard.reveal.done}</Button>
      {!canLeave && <span id={`${id}-blocked`} className="text-sm text-muted-foreground">{copy.wizard.reveal.doneBlocked}</span>}
    </div>
  </section>
}
