import { useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQueries } from 'convex/react'
import { toast } from 'sonner'
import { api } from '../../../convex/_generated/api'
import { userFacingError } from '@/lib/error-message'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { operationsCopy, operationsText } from '../../lib/operations-copy'
import { shortMeetingWarning } from '../../../shared/short-meetings'
import type { UnfinishedJob } from './required-choice'
import { UnfinishedChange } from './UnfinishedChange'
import { changeFor, isShort, listedMeetings, MAX_AT_ONCE, meetingDay, selectable, undoArgs, type ListedMeeting, type Meeting } from './required-meetings'
import styles from './Operations.module.css'

const copy = operationsCopy.requiredMeetings
const text = operationsText.requiredMeetings

/** The Coach's list for marking meetings Required or Not required, including ones already held. */
export function RequiredMeetings({ sessions, status, onShowMore }: { sessions: readonly Meeting[]; status: 'LoadingFirstPage' | 'CanLoadMore' | 'LoadingMore' | 'Exhausted'; onShowMore: () => void }) {
  // The site publishes before the backend, so a missing query is a value (useQueries) and the section stays as it was.
  const queries = useMemo(() => ({ unfinished: { query: api.requiredMeetings.unfinishedChanges, args: {} } }), [])
  const answer = useQueries(queries).unfinished as UnfinishedJob[] | undefined | Error
  const unfinished = Array.isArray(answer) ? answer : []
  const setRequired = useMutation(api.attendanceOperations.setRequired)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  // Frozen when the dialog opens, so what is saved is what was read.
  const [review, setReview] = useState<{ required: boolean; meetings: ListedMeeting[] } | null>(null)
  // Separate from `review` so the dialog keeps its words while it closes.
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [undoError, setUndoError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  // A second press can arrive before `busy` is on screen.
  const saving = useRef(false)
  const id = useId()

  // A change that stopped is shown even when no meeting has been opened yet.
  const meetings = listedMeetings(sessions) ?? (unfinished.length ? [] : null)
  if (!meetings) return null
  const buttons = [false, true].map(required => ({ required, ...changeFor(meetings, chosen, required) }))

  function toggle(sessionId: string, on: boolean) {
    const next = new Set(chosen)
    if (on) next.add(sessionId); else next.delete(sessionId)
    setChosen(next)
  }

  async function undo(args: NonNullable<ReturnType<typeof undoArgs>>) {
    const { sessionIds: changed } = args, required = !args.required
    setBusy(true); setUndoError('')
    try {
      await setRequired(args)
      toast.success(text.undone(args.required, changed.length))
    } catch (cause) {
      // Choose them again, so one press undoes it.
      setChosen(new Set(changed))
      const message = text.undoFailed(required, changed.length, userFacingError(cause, copy.somethingWentWrong))
      setUndoError(message)
      toast.error(message)
    } finally { setBusy(false) }
  }

  async function confirm() {
    if (!review || busy || saving.current) return
    const { required } = review
    saving.current = true
    setBusy(true); setSaveError('')
    try {
      const { changedSessionIds } = await setRequired({ sessionIds: review.meetings.map(meeting => meeting.sessionId), required })
      // The button that opened the dialog is now disabled, so focus goes to the section heading.
      returnFocus.current = heading.current
      setOpen(false)
      setChosen(new Set())
      const back = undoArgs(changedSessionIds, required, review.meetings.filter(meeting => meeting.oneWay).map(meeting => meeting.sessionId))
      if (changedSessionIds.length) toast.success(text.saved(required, changedSessionIds.length), { duration: 8_000, ...(back ? { action: { label: copy.undo, onClick: () => void undo(back) } } : {}) })
      else toast.success(copy.nothingChanged)
    } catch (cause) {
      setSaveError(userFacingError(cause, text.saveFailed(required)))
    } finally { saving.current = false; setBusy(false) }
  }

  return <section className="card" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>{copy.heading}</h2>
    <p>{copy.intro}</p>
    {unfinished.map(job => <UnfinishedChange key={job.jobId} job={job} onRetried={() => heading.current?.focus()} />)}
    {!meetings.length ? <p>{copy.noMeetings}</p> : <ul className={styles.meetingList} aria-label={copy.listName}>{meetings.map(meeting => {
      const day = meetingDay(meeting.scheduledStart)
      const mark = meeting.outreach ? copy.outreach : meeting.required ? copy.required : copy.notRequired
      const progress = meeting.state === 'open' ? `${id}-${meeting.sessionId}-open` : undefined
      const reason = meeting.outreach ? `${id}-${meeting.sessionId}-outreach` : undefined
      return <li key={meeting.sessionId}><label className={styles.meetingRow}>
        <Checkbox aria-label={`${meeting.title}, ${day}, ${mark}`} aria-describedby={[progress, reason].filter(Boolean).join(' ') || undefined} disabled={busy || !selectable(meeting)} checked={selectable(meeting) && chosen.has(meeting.sessionId)} onCheckedChange={on => toggle(meeting.sessionId, on)} />
        <span className={styles.meetingText}><strong>{meeting.title}</strong><span>{day}</span>{progress && <span id={progress} className="muted">{copy.inProgress}</span>}{reason && <span id={reason} className="muted">{copy.outreachReason}</span>}</span>
        <span className={meeting.required ? 'badge badge-done' : 'badge badge-pending'}>{mark}</span>
      </label></li>
    })}</ul>}
    {status !== 'Exhausted' && <Button type="button" variant="outline" disabled={status === 'LoadingMore'} onClick={onShowMore}>{status === 'LoadingMore' ? operationsCopy.attendance.loadingMoreMeetings : operationsCopy.attendance.showMoreMeetings}</Button>}
    <div role="status">{buttons.filter(button => button.tooMany).map(({ required, changes }) => <p key={String(required)} id={`${id}-limit-${required}`} className="m-0">{text.tooMany(required, changes.length, MAX_AT_ONCE)}</p>)}</div>
    <div className={styles.meetingActions}>{buttons.map(({ required, changes, tooMany }) => <Button key={String(required)} type="button" variant="outline" disabled={busy || tooMany || !changes.length} aria-describedby={tooMany ? `${id}-limit-${required}` : undefined}
      onClick={event => { returnFocus.current = event.currentTarget; setSaveError(''); setUndoError(''); setReview({ required, meetings: changes }); setOpen(true) }}>{text.action(required, changes.length)}</Button>)}</div>
    {undoError && <p role="alert" className="open-text">{undoError}</p>}
    <Dialog open={open} disablePointerDismissal onOpenChange={next => { if (!next && !busy) setOpen(false) }}>
      <DialogContent showCloseButton={false} finalFocus={() => returnFocus.current} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">{review && <>
        <DialogTitle>{text.confirmTitle(review.required, review.meetings.length)}</DialogTitle>
        <ul className="m-0 grid list-disc gap-1 pl-5">{review.meetings.map(meeting => <li key={meeting.sessionId} className="wrap-anywhere">{meeting.title}, {meetingDay(meeting.scheduledStart)}{!review.required && meeting.oneWay ? text.notBack : review.required && isShort(meeting) ? text.short : ''}</li>)}</ul>
        <DialogDescription render={<div />}>{[...text.effects(review.required, review.meetings.length), ...(review.required ? [shortMeetingWarning(review.meetings.filter(isShort).length, review.meetings.length)].filter(Boolean) : text.oneWay(review.meetings.filter(meeting => meeting.oneWay).length, review.meetings.length))].map(line => <p key={line}>{line}</p>)}</DialogDescription>
        {saveError && <p role="alert" className="open-text wrap-anywhere">{saveError}</p>}
        <div className="flex flex-wrap gap-2">
          {/* aria-disabled, not disabled: a disabled button drops focus out of the dialog. */}
          <Button type="button" aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={() => void confirm()}>{busy ? copy.saving : text.action(review.required, 0)}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{copy.cancel}</Button>
        </div>
      </>}</DialogContent>
    </Dialog>
  </section>
}
