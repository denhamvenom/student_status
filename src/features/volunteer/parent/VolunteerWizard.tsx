import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Check, CircleAlert, CircleCheck, X } from 'lucide-react'
import { cn } from 'cn'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { desktopQuery, useMediaQuery } from '@/components/dashboard/useMediaQuery'
import { dashboardButtonVariants, focusRing, inset } from '@/components/dashboard/styles'
import { userFacingError } from '@/lib/error-message'
import { MAX_SLOTS_PER_SIGNUP } from '../../../../convex/lib/volunteerSlots'
import { formatCounts, formatSlotLabel } from '../format'
import { volunteerCopy } from './copy'
import { droppedPicks, failureReturnsToPicking, findJob, isSelectable, noteNeedsFold, pickedSlots, stillSelectable, toggleSlot } from './logic'
import type { JobId, OpenJobs, SlotId, VolunteerActions, VolunteerSlot } from './types'

const copy = volunteerCopy.wizard
const button = (tone: 'primary' | 'soft') => cn(dashboardButtonVariants({ tone, size: 'lg' }), 'min-h-12! lg:min-h-11!')
const errorBox = 'm-0 rounded-inset border border-vs-urgent-border bg-vs-urgent-soft p-3 text-[15px] text-vs-urgent'

/** One screen: a step count, a heading that takes focus when the step changes, the content, and the buttons pinned below. */
function Screen({ title, focusKey, step, total, onSubmit, footer, alert, children }: {
  title: string
  focusKey: string
  step?: number
  total?: number
  onSubmit?: (event: FormEvent) => void
  footer: (formId: string) => ReactNode
  alert?: { id: string; text: string } | null
  children: ReactNode
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const formId = useId()
  useEffect(() => {
    // Two frames: the sheet moves focus into itself on open; the heading takes it after that.
    let inner = 0
    const outer = window.requestAnimationFrame(() => { inner = window.requestAnimationFrame(() => headingRef.current?.focus()) })
    return () => { window.cancelAnimationFrame(outer); window.cancelAnimationFrame(inner) }
  }, [focusKey])
  const counted = step !== undefined && total !== undefined
  const body = <>
    {counted && <div aria-hidden="true" className="flex gap-1">{Array.from({ length: total }, (_, i) => <span key={i} className={cn('h-1.5 flex-1 rounded-full', i < step ? 'bg-vs-accent-text' : 'bg-vs-border')} />)}</div>}
    <h3 ref={headingRef} tabIndex={-1} className="m-0! flex flex-col gap-1 text-[22px]! leading-tight! font-bold text-vs-heading focus:outline-none">
      {counted && <span className="text-[13px] leading-normal font-semibold text-vs-muted">{copy.stepOf(step, total)}<span className="sr-only">:</span></span>}
      <span>{title}</span>
    </h3>
    {children}
  </>
  return <>
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-6">
      {onSubmit ? <form id={formId} noValidate onSubmit={onSubmit} className="flex flex-col gap-5">{body}</form> : <div className="flex flex-col gap-5">{body}</div>}
    </div>
    <div className="flex flex-col gap-2 border-t border-vs-border-subtle px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {alert && <p id={alert.id} role="alert" className={cn(errorBox, 'flex items-start gap-2 font-semibold')}><CircleAlert size={18} aria-hidden="true" className="mt-px shrink-0" />{alert.text}</p>}
      <div className="flex gap-2">{footer(formId)}</div>
    </div>
  </>
}

function Message({ text, onClose }: { text: string; onClose: () => void }) {
  return <>
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4"><p role="status" className="m-0 text-[15px] text-vs-text-2">{text}</p></div>
    <div className="flex border-t border-vs-border-subtle px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <button type="button" onClick={onClose} className={cn(button('soft'), 'flex-1')}>{copy.close}</button>
    </div>
  </>
}

/** A spot's right-hand words: Picked, You're signed up, Full, or how full it is. */
function slotStatus(slot: VolunteerSlot, on: boolean) {
  if (on) return copy.picked
  if (slot.mine) return copy.youHaveIt
  return formatCounts(slot)
}

/** The note, folded to about three lines with Show more when it is long (step 1), so the spots stay on screen. */
function NoteValue({ note, folded }: { note: string; folded: boolean }) {
  const [open, setOpen] = useState(false)
  const fold = folded && noteNeedsFold(note)
  return <>
    <span className={cn('block whitespace-pre-line', fold && !open && 'line-clamp-3')}>{note}</span>
    {fold && <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className={cn('mt-1 inline-flex min-h-11 items-center text-[15px] font-semibold text-vs-accent-text underline', focusRing)}>{open ? copy.showLess : copy.showMore}</button>}
  </>
}

function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  if (!items.length) return null
  return <dl className="m-0">{items.map(item => <div key={item.label} className="flex flex-col gap-0.5 border-b border-vs-border-subtle py-3 last:border-b-0">
    <dt className="text-[13px] leading-[1.4] font-semibold text-vs-muted">{item.label}</dt>
    <dd className="m-0 text-[16px] break-words text-vs-text">{item.value}</dd>
  </div>)}</dl>
}

type Step = 'slots' | 'confirm' | 'done'

function Steps({ jobId, open, actions, onBusyChange, onClose }: { jobId: JobId; open: OpenJobs; actions: VolunteerActions; onBusyChange: (busy: boolean) => void; onClose: () => void }) {
  const found = findJob(open, jobId)
  const [step, setStep] = useState<Step>('slots')
  const [picked, setPicked] = useState<SlotId[]>([])
  const [tried, setTried] = useState(false)
  const [busy, setBusyState] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [signedUp, setSignedUp] = useState<string[]>([])
  const latest = useRef(found?.job)
  latest.current = found?.job
  const setBusy = (next: boolean) => { setBusyState(next); onBusyChange(next) }
  const headingId = useId()
  // The data is live: spots that filled or vanished while the Parent was choosing drop out of the choices.
  // While Sign up is sending, the choices stay as they were: the live data turns them into "You're signed up" before the result lands.
  const selected = busy ? picked : found ? stillSelectable(picked, found.job) : []
  const gone = !busy && found ? droppedPicks(picked, found.job) : { labels: [], unknown: 0 }
  const goneCount = gone.labels.length + gone.unknown
  if (step === 'confirm' && goneCount > 0) { setStep('slots'); return null }
  if (step === 'done') {
    return <Screen title={copy.doneTitle} focusKey="done" footer={() => <button type="button" onClick={onClose} className={cn(button('primary'), 'flex-1')}>{copy.done}</button>}>
      <p role="status" className="m-0 flex items-start gap-2.5 rounded-inset border border-vs-success-border bg-vs-success-soft p-3.5 text-[15px] font-semibold text-vs-success"><CircleCheck size={20} aria-hidden="true" className="mt-px shrink-0" />{copy.doneBody(signedUp.length)}</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">{signedUp.map(label => <li key={label} className={cn(inset, 'px-3.5 py-2.5 text-[15px] font-bold text-vs-text')}>{label}</li>)}</ul>
      <p className="m-0 text-[15px] text-vs-text-2">{copy.doneWhere}</p>
    </Screen>
  }
  if (!found) return <Message text={copy.gone} onClose={onClose} />
  const { job, eventName, place } = found
  const chosen = pickedSlots(selected, job)
  const atLimit = selected.length >= MAX_SLOTS_PER_SIGNUP
  const issue = tried && !selected.length ? copy.nothingPicked : null
  const alert = step === 'slots' && issue ? { id: `${headingId}-issue`, text: issue } : null

  const send = async () => {
    setBusy(true); setServerError(null)
    const labels = chosen.map(slot => formatSlotLabel(slot))
    try {
      await actions.signUp(selected)
      setSignedUp(labels)
      setStep('done')
    } catch (cause) {
      const message = userFacingError(cause, copy.failed)
      const live = latest.current ? droppedPicks(picked, latest.current) : { labels: [], unknown: 0 }
      setServerError(message)
      // A dropped connection or "did not save" stays here, with the picks kept. Only a spot that filled or went away sends the Parent back to choose.
      setStep(failureReturnsToPicking(message, live.labels.length + live.unknown) ? 'slots' : 'confirm')
    } finally { setBusy(false) }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (step === 'slots') {
      if (!selected.length) { setTried(true); return }
      setServerError(null); setStep('confirm'); return
    }
    void send()
  }
  const facts = [
    ...(eventName ? [{ label: copy.event, value: eventName }] : []),
    ...(place ? [{ label: copy.where, value: place }] : []),
  ]
  const details = (folded: boolean) => job.note ? [{ label: copy.details, value: <NoteValue note={job.note} folded={folded} /> }] : []

  if (step === 'slots') {
    return <Screen title={copy.slotsTitle} focusKey="slots" step={1} total={2} onSubmit={submit} alert={alert}
      footer={formId => <button type="submit" form={formId} className={cn(button('primary'), 'flex-1')}>{copy.continue}</button>}>
      <Facts items={[...facts, ...details(true)]} />
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" aria-describedby={alert?.id}>
        <legend className="mb-2 p-0 text-[15px] font-semibold text-vs-text-2">{copy.slotsHint}</legend>
        {job.slots.map(slot => {
          const on = selected.includes(slot.slotId)
          const blocked = !on && (!isSelectable(slot) || atLimit)
          const status = slotStatus(slot, on)
          return <button key={slot.slotId} type="button" aria-pressed={on} disabled={blocked} onClick={() => setPicked(toggleSlot(selected, slot))}
            className={cn('flex min-h-14 w-full cursor-pointer items-center gap-3 rounded-inset border-2 px-3.5 py-2.5 text-left font-sans! transition-colors disabled:cursor-not-allowed disabled:opacity-55', focusRing,
              on ? 'border-vs-accent-text bg-vs-inset-raised' : 'border-vs-border bg-vs-card')}>
            <span aria-hidden="true" className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-vs-accent-text bg-vs-accent-text text-vs-card' : 'border-vs-border')}>{on && <Check size={16} strokeWidth={3} />}</span>
            <span className="min-w-0 flex-1 text-[15px] font-bold text-vs-text">{formatSlotLabel(slot)}</span>
            <span className={cn('shrink-0 text-right text-[14px] font-semibold', slot.full && !slot.mine && !on ? 'text-vs-urgent' : 'text-vs-muted')}>{status}</span>
          </button>
        })}
      </fieldset>
      {atLimit && <p role="status" className="m-0 text-[15px] text-vs-text-2">{copy.atLimit(MAX_SLOTS_PER_SIGNUP)}</p>}
      {goneCount > 0 && <div role="status" className="flex flex-col gap-1 text-[15px] font-semibold text-vs-text-2">
        {goneCount === 1 ? <p className="m-0">{copy.droppedOne(gone.labels[0] ?? null)}</p> : <>
          <p className="m-0">{copy.droppedMany}</p>
          <ul className="m-0 list-disc pl-5">{gone.labels.map(label => <li key={label}>{label}</li>)}</ul>
          {gone.unknown > 0 && <p className="m-0">{copy.droppedUnknown}</p>}
        </>}
      </div>}
      {serverError && <p role="alert" className={errorBox}>{serverError}</p>}
    </Screen>
  }

  return <Screen title={copy.confirmTitle} focusKey="confirm" step={2} total={2} onSubmit={submit}
    footer={formId => <>
      <button type="button" disabled={busy} onClick={() => setStep('slots')} className={cn(button('soft'), 'flex-1')}>{copy.back}</button>
      <button type="submit" form={formId} disabled={busy || !selected.length} className={cn(button('primary'), 'flex-[2]')}>{busy ? copy.signingUp : copy.signUp}</button>
    </>}>
    <Facts items={[...facts, ...details(false)]} />
    <section className="flex flex-col gap-2" aria-labelledby={`${headingId}-list`}>
      <p id={`${headingId}-list`} className="m-0 text-[15px] font-semibold text-vs-text-2">{copy.confirmIntro}</p>
      <p className="m-0 text-[17px] font-bold text-vs-heading">{job.title}</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">{chosen.map(slot => <li key={slot.slotId} className={cn(inset, 'px-3.5 py-2.5 text-[15px] font-bold text-vs-text')}>{formatSlotLabel(slot)}</li>)}</ul>
    </section>
    <p className="m-0 text-[15px] text-vs-text">{copy.cancelRule}</p>
    {serverError && <p role="alert" className={errorBox}>{serverError}</p>}
  </Screen>
}

/**
 * The Parent's sign-up: choose spots, check, done. Full screen on phones, a side panel on desktop. The job is already chosen
 * (each Help needed row has its own Sign up to help button). Content unmounts when closed, so each open starts fresh.
 */
export function VolunteerWizard({ jobId, title, open: data, actions, onClose }: { jobId: JobId | null; title: string; open: OpenJobs | undefined; actions: VolunteerActions; onClose: () => void }) {
  const desktop = useMediaQuery(desktopQuery)
  // While Sign up is sending, Escape, the backdrop and X do not close it: its result or error would be lost.
  const [busy, setBusy] = useState(false)
  return <Sheet open={jobId !== null} onOpenChange={next => { if (!next && !busy) onClose() }}>
    <SheetContent side={desktop ? 'right' : 'bottom'} showCloseButton={false} className={cn(
      'gap-0 border-vs-border bg-vs-card text-vs-text shadow-vs-hero',
      'data-[side=bottom]:h-dvh data-[side=bottom]:max-h-dvh data-[side=bottom]:border-t-0',
      'data-[side=right]:w-full data-[side=right]:sm:max-w-[440px]',
    )}>
      <SheetHeader className="flex-row items-start gap-2 px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-2">
        <SheetTitle className="m-0! min-w-0 flex-1 pt-2 text-[1.25rem]! leading-[1.2]! tracking-[0.02em]! text-vs-heading">{title}</SheetTitle>
        <SheetClose aria-label={copy.close} disabled={busy} className={cn(dashboardButtonVariants({ tone: 'ghost', size: 'md' }), '-mr-2 size-12 px-0')}><X size={22} aria-hidden="true" /></SheetClose>
      </SheetHeader>
      {jobId && (data ? <Steps jobId={jobId} open={data} actions={actions} onBusyChange={setBusy} onClose={onClose} /> : <Message text={copy.loading} onClose={onClose} />)}
    </SheetContent>
  </Sheet>
}
