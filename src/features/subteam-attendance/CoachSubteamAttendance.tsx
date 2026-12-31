import { useId, useRef, useState, type ReactNode } from 'react'
import { useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import { toast } from 'sonner'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import { userFacingError } from '@/lib/error-message'
import { StepWizard } from '@/components/StepWizard'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import styles from '../operations/Operations.module.css'
import { meetingDay } from '../operations/required-meetings'
import { subteamCopy } from './copy'
import { GroupButtons } from './GroupButtons'
import { changeEffects, chosen, groupList, isChange, lockedReason, shortText, sortMembers, startingChoice, stateMessage, unchangedText, whoFor, type Choice, type SortBy } from './logic'
import { OptionalBlock } from './OptionalBlock'

type Group = FunctionReturnType<typeof api.subteamAttendance.overview>['groups'][number]
type Meeting = FunctionReturnType<typeof api.subteamAttendance.meetings>['page'][number]
const PER_PAGE = 25
const tag = 'rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-bold text-foreground'

function Card({ title, headingRef, children }: { title: string; headingRef?: React.Ref<HTMLHeadingElement>; children: ReactNode }) {
  const id = useId()
  return <section className="card" aria-labelledby={id}><h2 id={id} ref={headingRef} tabIndex={-1}>{title}</h2>{children}</section>
}

function GroupSection({ group, sortBy }: { group: Group; sortBy: SortBy }) {
  const copy = subteamCopy.overview
  return <details className="rounded-lg border border-border">
    <summary className="flex min-h-12 cursor-pointer flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 wrap-anywhere">
      <strong>{group.group}</strong><span className="text-sm text-muted-foreground">{copy.held(group.held)}</span>
    </summary>
    <div className="px-3 pb-2">
      {group.held === 0 ? <p className="m-0 border-t border-border py-2">{subteamCopy.lines.none(group.group)}</p>
        : !group.members.length ? <p className="m-0 border-t border-border py-2">{copy.noMembers(group.group)}</p>
          : <ul aria-label={copy.members(group.group)} className="m-0! list-none p-0!">
            {sortMembers(group.members, sortBy).map(member => <li key={member.studentId} className="flex items-start justify-between gap-3 border-t border-border py-2">
              <span className="min-w-0 wrap-anywhere">{member.name} {!member.current && <span className={`inline-block ${tag}`}>{copy.notInNow(group.group)}</span>}</span>
              <span className="shrink-0 text-right tabular-nums">
                {member.percentage === null ? <span className="text-sm text-muted-foreground">{copy.noneYet}</span>
                  : <><strong className="block">{copy.percentage(member.percentage)}</strong><span className="block text-sm text-muted-foreground">{copy.attendedOf(member.attended, member.held)}</span></>}
              </span>
            </li>)}
          </ul>}
    </div>
  </details>
}

function Overview() {
  const copy = subteamCopy.overview
  const data = useQuery(api.subteamAttendance.overview, {})
  const [sortBy, setSortBy] = useState<SortBy>('name')
  const sortId = useId()
  if (!data) return null
  const message = stateMessage(data.state, copy)
  return <Card title={copy.title}>
    <p className="mb-3">{copy.intro}</p>
    {message ? <p role="status" className="m-0">{message}</p> : <>
      <div role="group" aria-labelledby={sortId} className="mb-3 flex flex-wrap items-center gap-2">
        <span id={sortId} className="text-sm font-semibold">{copy.sortBy}</span>
        {(['name', 'percentage'] as const).map(by => <Button key={by} type="button" variant={sortBy === by ? 'default' : 'outline'} aria-pressed={sortBy === by} onClick={() => setSortBy(by)}>{by === 'name' ? copy.byName : copy.byPercentage}</Button>)}
      </div>
      <div className="grid gap-2">{data.groups.map(group => <GroupSection key={group.group} group={group} sortBy={sortBy} />)}</div>
    </>}
  </Card>
}

/** Two steps: pick who it was for, then read what will change. */
function ChangeMeeting({ meeting, onClose }: { meeting: Meeting; onClose: () => void }) {
  const copy = subteamCopy.change
  const save = useMutation(api.subteamAttendance.setMeetingSubteams)
  const [choice, setChoice] = useState<Choice>(() => startingChoice(meeting))
  const [step, setStep] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A second press can arrive before `busy` is on screen.
  const saving = useRef(false)
  const next = chosen(choice)
  const changes = isChange(meeting, next)

  async function confirm() {
    if (!next || saving.current) return
    saving.current = true
    setBusy(true); setError('')
    try {
      const result = await save({ sessionId: meeting.sessionId, subteams: next, expectedSubteams: meeting.subteams, expectedRequired: meeting.required })
      toast.success(result.changed ? copy.saved : copy.nothingChanged)
      onClose()
    } catch (cause) {
      setError(userFacingError(cause, copy.failed))
    } finally { saving.current = false; setBusy(false) }
  }

  return <>
    <DialogTitle className="wrap-anywhere">{meeting.title}</DialogTitle>
    <DialogDescription>{meetingDay(meeting.scheduledStart)}</DialogDescription>
    {step === 1 ? <StepWizard title={copy.question} step={1} total={2} heading={copy.question} nextLabel={copy.continue} nextDisabled={!changes} onNext={() => setStep(2)} onCancel={onClose}>
      <GroupButtons choice={choice} onChange={setChoice} />
      {next !== null && !changes && <p role="status" className="m-0 text-muted-foreground">{unchangedText(meeting, next)}</p>}
    </StepWizard> : <StepWizard title={copy.check} step={2} total={2} heading={copy.check} nextLabel={busy ? copy.saving : copy.save} busy={busy} error={error} onNext={() => void confirm()} onBack={() => { setError(''); setStep(1) }} onCancel={onClose}>
      <dl className="m-0 grid gap-2 wrap-anywhere">
        <div><dt className="text-muted-foreground">{copy.wasFor}</dt><dd className="m-0 font-semibold">{whoFor(meeting)}</dd></div>
        <div><dt className="text-muted-foreground">{copy.willBeFor}</dt><dd className="m-0 font-semibold">{next?.length ? groupList(next) : subteamCopy.choice.wholeTeam}</dd></div>
      </dl>
      <ul className="m-0 grid list-disc gap-1 pl-5">{changeEffects(meeting, next ?? []).map(line => <li key={line}>{line}</li>)}</ul>
    </StepWizard>}
  </>
}

function Meetings() {
  const copy = subteamCopy.meetings
  const { results, status, loadMore } = usePaginatedQuery(api.subteamAttendance.meetings, {}, { initialNumItems: PER_PAGE })
  // Frozen when the dialog opens, so what is saved is what was read.
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  // Separate from `meeting` so the dialog keeps its words while it closes.
  const [open, setOpen] = useState(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  if (status === 'LoadingFirstPage') return null
  return <Card title={copy.title}>
    <p className="mb-3">{copy.intro}</p>
    {!results.length && status === 'Exhausted' ? <p className="m-0">{copy.none}</p> : <ul aria-label={copy.listName} className={`${styles.meetingList} m-0! p-0!`}>{results.map(row => {
      const reason = lockedReason(row), short = shortText(row)
      const day = meetingDay(row.scheduledStart)
      return <li key={row.sessionId} className="flex items-start justify-between gap-3 border-t border-border py-3">
        <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
          <strong>{row.title}</strong>
          <span className="text-sm text-muted-foreground">{day}</span>
          <span>{copy.for(whoFor(row))}</span>
          <span className="flex flex-wrap gap-1">
            {row.state === 'open' && <span className={tag}>{copy.inProgress}</span>}
            {row.state === 'cancelled' && <span className={tag}>{copy.canceled}</span>}
          </span>
          {row.needsReview && row.state !== 'cancelled' && <span className="text-sm text-muted-foreground">{copy.underReview}</span>}
          {short && <span className="text-sm text-muted-foreground">{short}</span>}
          {reason && <span className="text-sm text-muted-foreground">{reason}</span>}
        </span>
        {!reason && <Button type="button" variant="outline" className="shrink-0" aria-label={copy.changeName(row.title, day)} onClick={event => { returnFocus.current = event.currentTarget; setMeeting(row); setOpen(true) }}>{copy.change}</Button>}
      </li>
    })}</ul>}
    {status !== 'Exhausted' && <Button type="button" variant="outline" className="mt-3" disabled={status === 'LoadingMore'} onClick={() => loadMore(PER_PAGE)}>{status === 'LoadingMore' ? copy.loadingMore : copy.showMore}</Button>}
    <Dialog open={open} disablePointerDismissal onOpenChange={value => { if (!value) setOpen(false) }}>
      <DialogContent showCloseButton={false} finalFocus={() => returnFocus.current} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        {meeting && <ChangeMeeting key={meeting.sessionId} meeting={meeting} onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  </Card>
}

/** The Attendance page's subteam attendance and the list of who each meeting was for. */
export function CoachSubteamAttendance() {
  const show = (title: string) => function Message(message: string) { return <Card title={title}><p role="alert" className="m-0">{message}</p></Card> }
  return <>
    <OptionalBlock show={show(subteamCopy.overview.title)}><Overview /></OptionalBlock>
    <OptionalBlock show={show(subteamCopy.meetings.title)}><Meetings /></OptionalBlock>
  </>
}
