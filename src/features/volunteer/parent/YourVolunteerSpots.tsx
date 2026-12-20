import { useEffect, useId, useRef, useState } from 'react'
import { cn } from 'cn'
import { DashboardTile, TileTitle } from '@/components/dashboard/DashboardTile'
import { dashboardButtonVariants, inset } from '@/components/dashboard/styles'
import { reducedMotionQuery } from '@/components/dashboard/useMediaQuery'
import { userFacingError } from '@/lib/error-message'
import { formatCancelBy, formatSlotLabel } from '../format'
import { volunteerCopy } from './copy'
import type { MySignup } from './types'

const copy = volunteerCopy.mine

const slotLabel = (signup: MySignup) => formatSlotLabel({ kind: signup.slotKind, startsAt: signup.startsAt, endsAt: signup.endsAt, allDay: signup.allDay })
/** "Snacks, Week of Mon, Nov 23": what the confirm question and the Canceled toast call a spot. */
export const spotName = (signup: MySignup) => `${signup.title}, ${slotLabel(signup)}`

/**
 * Cancel my spot with one "are you sure". Inside 48 hours there is no button, only who to ask. The question takes focus and
 * is scrolled clear of the bottom bar (the button it replaces is gone), and Keep my spot puts focus back on Cancel my spot.
 */
function CancelSpot({ signup, onCancel }: { signup: MySignup; onCancel: (signup: MySignup) => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const question = useRef<HTMLDivElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (asking) {
      question.current?.focus({ preventScroll: true })
      question.current?.scrollIntoView({ block: 'center', behavior: window.matchMedia(reducedMotionQuery).matches ? 'auto' : 'smooth' })
    } else if (restoreFocus.current) {
      restoreFocus.current = false
      cancelButton.current?.focus()
    }
  }, [asking])
  if (!signup.canCancel) return <p className="m-0 text-[15px] font-semibold text-vs-text">{copy.tooLate}</p>
  const confirm = async () => {
    setBusy(true); setError(null)
    try { await onCancel(signup) } catch (cause) { setError(userFacingError(cause, copy.cancelFailed)); setBusy(false) }
  }
  return <div className="flex flex-col gap-2">
    <p className="m-0 text-[15px] text-vs-text-2">{copy.cancelUntil(formatCancelBy(signup.cancelBy))}</p>
    {error && <p role="alert" className="m-0 rounded-inset border border-vs-urgent-border bg-vs-urgent-soft p-3 text-[15px] text-vs-urgent">{error}</p>}
    {asking
      ? <div ref={question} tabIndex={-1} role="group" aria-label={copy.confirmCancel(spotName(signup))} className="flex scroll-mb-28 flex-col gap-2 focus:outline-none">
        <p className="m-0 text-[15px] font-semibold text-vs-text">{copy.confirmCancel(spotName(signup))}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => { restoreFocus.current = true; setAsking(false); setError(null) }} className={cn(dashboardButtonVariants({ tone: 'soft', size: 'lg' }))}>{copy.keep}</button>
          <button type="button" disabled={busy} onClick={() => void confirm()} className={cn(dashboardButtonVariants({ tone: 'urgent', size: 'lg' }))}>{busy ? copy.canceling : copy.yesCancel}</button>
        </div>
      </div>
      : <button ref={cancelButton} type="button" aria-label={`${copy.cancel}: ${spotName(signup)}`} onClick={() => setAsking(true)} className={cn(dashboardButtonVariants({ tone: 'soft', size: 'lg' }), 'self-start')}>{copy.cancel}</button>}
  </div>
}

/** The Parent's own spots with dates, soonest first (the server sorts them). Never anyone else's. */
export function YourVolunteerSpots({ spots, onCancel }: { spots: MySignup[]; onCancel: (signup: MySignup) => Promise<void> }) {
  const id = useId()
  return <DashboardTile tone="quiet" aria-labelledby={id} className="gap-3">
    <TileTitle id={id}>{copy.title}</TileTitle>
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {spots.map(signup => {
        const where = [signup.event?.name, signup.event?.place ?? signup.place].filter(Boolean).join(' · ')
        return <li key={signup.signupId} className={cn(inset, 'flex flex-col gap-1.5 rounded-lg px-3 py-3')}>
          <span className="text-[16px] font-bold text-vs-heading">{signup.title}</span>
          <span className="text-[15px] font-semibold text-vs-text">{slotLabel(signup)}</span>
          {where && <span className="text-[15px] text-vs-text-2">{where}</span>}
          {signup.note && <span className="text-[15px] whitespace-pre-line text-vs-text-2">{signup.note}</span>}
          {signup.eventCanceled && <span className="text-[15px] font-semibold text-vs-urgent">{copy.eventCanceled}</span>}
          {signup.addedByStaff && <span className="text-[15px] text-vs-text-2">{copy.addedByStaff}</span>}
          <div className="mt-1"><CancelSpot signup={signup} onCancel={onCancel} /></div>
        </li>
      })}
    </ul>
  </DashboardTile>
}
