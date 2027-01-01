// New event: one form for every type that asks little for a meeting and more only when the event needs it. The answers
// and the rules are in answers.ts; this file reads the lists, moves between screens and saves.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAction, useMutation, useQuery } from 'convex/react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { Button } from '../../../components/ui/button'
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from '../../../components/ui/dialog'
import { StepWizard } from '../../../components/StepWizard'
import { mentorHomeCopy } from '../../../copy/mentor-home-copy'
import { chicagoInputTime } from '../../../lib/chicago-time'
import { userFacingError } from '../../../lib/error-message'
import type { EventType } from '../../../lib/event-copy'
import dialog from '../../../NewEvent.module.css'
import { volunteerStaffCopy } from '../../volunteer/staff/copy'
import { jobArgs } from '../../volunteer/staff/logic'
import { NewEventHelpStep } from '../../volunteer/staff/NewEventHelpStep'
import { mentorMeetingCreateArgs, mentorMeetingEventArgs, mentorReviewText } from '../event-audience-wiring'
import setup from '../EventSetup.module.css'
import { useMentorModeLists } from '../mentor-mode-lists'
import { isLinkedCalendar, newEventWizardCopy } from '../new-event-defaults'
import { withoutInvalid, type ExtrasScreen } from '../new-event-extras'
import { QuestionsStep, RequirementsStep, SlotsStep } from '../NewEventSteps'
import { useCreateSeries } from '../series-support'
import type { RepeatValue } from '../audience/types'
import { checkRows, chooseType, createLabel, eventArgs, firstOccurrence, helpJobs, initialAnswers, invitesMentors, meetingCount, problems, read, saidBeside, serverProblem, steps, type Answers, type Problem, type Role, type Screen } from './answers'
import { BasicsScreen } from './BasicsScreen'
import { CalendarField, type CalendarCandidate, type CalendarLookup } from './CalendarField'
import { CheckScreen } from './CheckScreen'
import { formCopy as copy } from './copy'
import { FeeScreen, TravelScreen } from './MoneyAndTravel'
import { NeedsScreen } from './NeedsScreen'
import type { Shown } from './parts'
import { PlaceFields } from './PlaceFields'
import { useAttendanceBackend } from './use-attendance-backend'
import { WhoScreen } from './WhoScreen'
import styles from './NewEventForm.module.css'

type Props = {
  role: Role
  /** The current season's competition year, for the regular meeting day. */
  year: number | null
  /** The page behind the dialog. */
  children: ReactNode
}

type DateAnswers = Pick<Partial<Answers>, 'startDate' | 'startTime' | 'endDate' | 'endTime'>
type Separate = Pick<Answers, 'name' | 'destination' | 'startDate' | 'startTime' | 'endDate' | 'endTime'>
type RosterStudent = { _id: string; legalName?: string; preferredName?: string; subteam: string; active?: boolean }

export function NewEventForm({ role, year, children }: Props) {
  const mentor = role === 'mentor'
  const navigate = useNavigate()
  const location = useLocation()
  const create = useMutation(api.admin.createEvent)
  const createMeeting = useMutation(api.mentorMeetings.createMeeting)
  const addEventJob = useMutation(api.volunteerStaff.addEventJob)
  const createSeries = useCreateSeries()
  const findCalendar = useAction(api.eventCalendar.candidates)

  const [now] = useState(() => Date.now())
  const [answers, setAnswers] = useState(initialAnswers)
  const [edited, setEdited] = useState(false)
  const [screen, setScreen] = useState<Screen>('basics')
  /** The screen opened from Check and create with Change; the way back leads there again. */
  const [jumped, setJumped] = useState<Screen | null>(null)
  const [visited, setVisited] = useState<ReadonlySet<Screen>>(new Set())
  const [needsAsked, setNeedsAsked] = useState(false)
  const [error, setError] = useState<{ field: string; message: string; server: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  /** Create was tapped since the last change. */
  const [tried, setTried] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const submitting = useRef(false)
  const separate = useRef<Separate | null>(null)

  const attendanceCheck = useAttendanceBackend(mentor)
  const view = read(answers, { role, backend: attendanceCheck.backend, year, now })
  const staffMentors = useQuery(api.studentSubteams.listMentorsForInvite, mentor ? 'skip' : {})
  const mentorLists = useMentorModeLists(mentor, view.audience.kind === 'students')
  const roster = useQuery(api.app.teamRoster, mentor ? 'skip' : {})
  const mentorsAvailable = !mentor || Array.isArray(mentorLists.mentors)
  const mentorOptions = (mentor ? (Array.isArray(mentorLists.mentors) ? mentorLists.mentors as NonNullable<typeof staffMentors> : []) : staffMentors) ?? []
  const mentorStudents = Array.isArray(mentorLists.students) ? (mentorLists.students as { student: RosterStudent }[]).map(row => row.student) : undefined
  const students = ((mentor ? mentorStudents : roster as RosterStudent[] | undefined) ?? []).filter(s => s.active !== false)
    .map(s => ({ id: s._id, name: s.legalName || s.preferredName || 'Student', subteam: s.subteam }))

  const [lookup, setLookup] = useState<CalendarLookup>({ items: [], loading: false, failed: false })
  const startMs = firstOccurrence(view).startsAt, endMs = firstOccurrence(view).endsAt
  useEffect(() => {
    if (mentor) return
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      setLookup({ items: [], loading: false, failed: false })
      setAnswers(a => a.calendar && isLinkedCalendar(a.calendar) ? { ...a, calendar: null } : a)
      return
    }
    let cancelled = false
    setLookup(prior => ({ ...prior, loading: true, failed: false }))
    const timer = window.setTimeout(() => {
      void findCalendar({ startsAt: startMs, endsAt: endMs })
        .then(result => { if (!cancelled) setLookup({ items: result.items as CalendarCandidate[], loading: false, failed: !!result.error }) })
        // Entries kept from an earlier time are not offered when this one can't be checked.
        .catch(() => { if (!cancelled) setLookup({ items: [], loading: false, failed: true }) })
    }, 350)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [findCalendar, startMs, endMs, mentor])

  const mentorContext = { options: mentorOptions, available: mentorsAvailable, unavailableMessage: mentorHomeCopy.wizard.mentorsOnlyUnavailable }
  // A Mentor, and a series, connect no entry, so nothing waits for the look-up.
  const calendarAsked = !mentor && !view.repeats
  const found = problems(view, mentorContext, calendarAsked && !lookup.loading ? lookup.items.length : 0)
  /** Why Create waits although nothing is wrong: a check or a look-up whose answer could change what is saved. */
  const held = view.attendance === 'checking' || view.attendance === 'failed' || (calendarAsked && lookup.loading && answers.calendar === null)
  const listed = found.filter(problem => tried || !problem.atCreate)
  const order = steps(view, needsAsked)
  const index = order.indexOf(screen)
  // Who's going, Where and Team Calendar are side trips for a meeting: no step count of their own.
  const side = index < 0
  const onCheck = screen === 'check'
  // A problem stays on screen until it is fixed; the server's stays until the next change.
  const shown: Shown = error && (error.server || error.field === '' || found.some(p => p.field === error.field)) ? error : null

  useEffect(() => {
    if (!error?.field) return
    const el = document.getElementById(error.field)
    el?.focus()
    el?.scrollIntoView?.({ block: 'center' })
  }, [error, screen])

  const change = (next: (a: Answers) => Answers) => {
    setAnswers(next)
    setEdited(true)
    setTried(false)
    setError(prior => prior?.server ? null : prior)
  }
  const update = (patch: Partial<Answers>) => change(a => ({ ...a, ...patch }))

  const onDates = (patch: DateAnswers) => {
    // A connected entry's name and times come from the entry, so a new date lets go of it.
    separate.current = null
    change(a => {
      const next = { ...a, ...patch, ...(a.calendar && isLinkedCalendar(a.calendar) ? { calendar: null } : {}) }
      // A meeting that ended the day it started keeps doing so when its date moves.
      if (patch.startDate !== undefined && a.endDate !== null && a.endDate === a.startDate && view.meeting) next.endDate = null
      return next
    })
  }

  const chooseCalendar = (choice: string) => {
    if (!isLinkedCalendar(choice)) {
      const back = separate.current
      separate.current = null
      update({ ...back, calendar: choice })
      return
    }
    const entry = lookup.items.find(item => item.id === choice)
    if (!entry) return
    const { name, destination, startDate, startTime, endDate, endTime } = answers
    separate.current ??= { name, destination, startDate, startTime, endDate, endTime }
    const start = chicagoInputTime(entry.startsAt), end = chicagoInputTime(entry.endsAt)
    const sameDay = start.slice(0, 10) === end.slice(0, 10)
    update({ name: entry.title, destination: entry.location, startDate: start.slice(0, 10), startTime: start.slice(11), endDate: view.meeting && sameDay ? null : end.slice(0, 10), endTime: end.slice(11), calendar: choice })
  }

  /** `tapped`: a day was tapped, so the days no longer follow the start date. */
  const onRepeat = (repeat: RepeatValue, tapped = false) => {
    const turnedOn = repeat.repeats && !view.repeats
    // Repeating events can't connect one existing Calendar entry.
    const back = repeat.repeats && view.linked ? separate.current : null
    if (repeat.repeats && view.linked) separate.current = null
    change(a => ({
      ...a, ...back, daysTapped: a.daysTapped || tapped, repeat: { ...repeat, weekdays: tapped ? repeat.weekdays : a.repeat.weekdays },
      // What was picked for one meeting is not picked for a series, which stays off Team Calendar unless chosen again.
      ...(turnedOn || repeat.repeats && a.calendar && isLinkedCalendar(a.calendar) ? { calendar: null } : {}),
    }))
  }

  const onType = (type: EventType) => {
    setJumped(null)
    change(a => chooseType(a, type, view.ctx))
  }

  const go = (next: Screen) => {
    setError(null)
    setScreen(next)
  }
  const jump = (next: Screen) => {
    setJumped(next)
    go(next)
  }
  const fix = (problem: Problem) => {
    setJumped(problem.screen)
    setScreen(problem.screen)
    setError({ field: problem.field, message: problem.message, server: false })
  }

  /** On to the next screen; on the way back to Check and create, any newly ticked screen comes first. */
  const advance = (now: Answers = answers) => {
    const seen = new Set(visited).add(screen)
    setVisited(seen)
    const nextOrder = steps(read(now, view.ctx), needsAsked)
    if (side || jumped) {
      const unseen = nextOrder.find(step => step !== 'check' && step !== 'basics' && step !== screen && !seen.has(step) && (side || nextOrder.indexOf(step) > nextOrder.indexOf(screen) || screen === 'needs'))
      if (unseen) { go(unseen); return }
      setJumped(null)
      go('check')
      return
    }
    go(nextOrder[nextOrder.indexOf(screen) + 1] ?? 'check')
  }

  const back = () => {
    if (side || (jumped && (screen === jumped || index === 0))) { setJumped(null); go('check'); return }
    go(order[index - 1] ?? 'basics')
  }

  const next = () => {
    if (onCheck) { void submit(); return }
    const here = found.find(p => p.screen === screen)
    if (here) { setError({ field: here.field, message: here.message, server: false }); return }
    advance()
  }

  const submit = async () => {
    if (submitting.current || held) return
    const wrong = found.find(problem => !problem.atCreate)
    if (wrong) { fix(wrong); return }
    if (found.length) { setTried(true); return }
    if (view.linked && !lookup.items.some(item => item.id === view.calendar)) {
      setError({ field: 'event-calendar', message: copy.calendar.unavailable, server: true })
      return
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    const { startInput, startsAt, endsAt } = firstOccurrence(view)
    try {
      if (mentor) {
        const meeting = {
          name: view.name, startsAt, endsAt, where: view.where, destination: answers.destination, audience: view.audience,
          inviteSubteamMentors: answers.mentors.includeSubteamMentors,
          mentorIds: answers.mentors.mentorIds.filter(id => mentorOptions.some(option => option.id === id)),
          addToCalendar: !view.repeats && view.calendar === 'create',
        }
        const id = view.repeats ? await createSeries(mentorMeetingEventArgs(meeting), view.repeat, startInput) : await createMeeting(mentorMeetingCreateArgs(meeting))
        toast.success(view.repeats ? mentorHomeCopy.wizard.seriesCreated : mentorHomeCopy.wizard.created)
        navigate(id ? `/events/${id}` : '/')
        return
      }
      const args = eventArgs(view, mentorOptions)
      const id = view.repeats ? await createSeries(args, view.repeat, startInput) : await create(args)
      if (id) await addHelpJobs(id as Id<'events'>)
      toast.success(!view.meeting ? copy.eventsCreated(meetingCount(view)) : view.repeats ? copy.seriesCreated : copy.created)
      navigate(id ? `/events/${id}` : '/events')
    } catch (cause) {
      const message = userFacingError(cause)
      const problem = serverProblem(message, view)
      if (problem) { setJumped(problem.screen); setScreen(problem.screen) }
      setError({ field: problem?.field ?? '', message, server: true })
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const addHelpJobs = async (eventId: Id<'events'>) => {
    const failed: string[] = []
    for (const job of helpJobs(view)) {
      try { await addEventJob({ eventId, ...jobArgs(job) }) } catch { failed.push(job.title.trim()) }
    }
    const words = volunteerStaffCopy.newEvent
    if (failed.length) toast.warning(failed.length === 1 ? words.createdWithoutJobs(failed[0]) : words.createdWithoutSeveral(failed.length))
  }

  const drafts = { shifts: answers.shifts, questions: answers.questions, requirements: answers.requirements, event: { startsAt: startMs, endsAt: endMs } }
  const skip = (from: ExtrasScreen) => {
    const kept = withoutInvalid(drafts, from)
    const nextAnswers = { ...answers, shifts: [...kept.shifts], questions: [...kept.questions], requirements: [...kept.requirements] }
    if (kept.removed) update(nextAnswers)
    advance(nextAnswers)
  }
  const skipCount = (from: ExtrasScreen) => withoutInvalid(drafts, from).removed
  const skipHelp = () => {
    const nextAnswers = { ...answers, jobs: [], parts: { ...answers.parts, help: false } }
    update(nextAnswers)
    advance(nextAnswers)
  }

  const leave = () => mentor ? (location.key !== 'default' ? navigate(-1) : navigate('/')) : navigate('/events', { state: { focusNewEvent: true } })
  const requestCancel = () => {
    if (busy) return
    if (edited) setConfirmDiscard(true)
    else leave()
  }

  const calendarField = <CalendarField view={view} shown={shown} lookup={lookup} busy={busy} onChoose={chooseCalendar} />
  const calendarOnCheck = calendarAsked && (lookup.items.length > 0 || lookup.loading || lookup.failed)
  const invalid = { field: shown?.field ?? null, message: shown?.message ?? '' }
  const rows = () => checkRows(view, {
    mentorText: mentor
      ? mentorsAvailable ? mentorReviewText(view.who, mentorOptions) : view.audience.kind === 'subteams' && answers.mentors.includeSubteamMentors ? copy.invitesBySubteam : ''
      : answers.mentors.mentorIds.length || answers.mentors.includeSubteamMentors ? mentorReviewText(view.who, mentorOptions) : '',
    linkedTitle: lookup.items.find(item => item.id === view.calendar)?.title ?? view.name,
  })

  const content = () => {
    switch (screen) {
      case 'basics': return <BasicsScreen view={view} shown={shown} update={update} onType={onType} onDates={onDates} onRepeat={onRepeat} calendar={calendarField} />
      case 'who': return <WhoScreen view={view} shown={shown} update={update} students={students} mentors={mentorOptions} mentorsAvailable={mentorsAvailable} />
      case 'where': return <PlaceFields view={view} shown={shown} update={update} />
      case 'calendar': return calendarField
      case 'needs': return <NeedsScreen view={view} shown={shown} update={update} onSignup={() => jump('who')} />
      case 'travel': return <TravelScreen view={view} shown={shown} update={update} />
      case 'fee': return <FeeScreen view={view} shown={shown} update={update} />
      case 'slots': return <div className={dialog.body}><SlotsStep event={{ startsAt: startMs, endsAt: endMs }} shifts={answers.shifts} onShifts={shifts => update({ shifts })} max={answers.maxShifts} min={answers.minShifts}
        onMax={maxShifts => update({ maxShifts })} onMin={minShifts => update({ minShifts })} invalid={invalid} onSkip={() => skip('slots')} skipCount={skipCount('slots')} /></div>
      case 'questions': return <div className={dialog.body}><QuestionsStep questions={answers.questions} onQuestions={questions => update({ questions })} invalid={invalid} onSkip={() => skip('questions')} skipCount={skipCount('questions')} /></div>
      case 'requirements': return <div className={dialog.body}><RequirementsStep requirements={answers.requirements} onRequirements={requirements => update({ requirements })} invalid={invalid} onSkip={() => skip('requirements')} skipCount={skipCount('requirements')} /></div>
      case 'help': return <div id="new-event-help" tabIndex={-1} className={dialog.body}><NewEventHelpStep jobs={answers.jobs} onJobs={jobs => update({ jobs })}
        event={Number.isFinite(startMs) && Number.isFinite(endMs) ? { startsAt: startMs, endsAt: endMs } : null} onSkip={skipHelp} className={setup.stack} /></div>
      case 'check': return <CheckScreen view={view} update={update} rows={rows()} onChange={jump}
        onAddMore={mentor ? undefined : () => { setNeedsAsked(true); jump('needs') }}
        calendar={calendarOnCheck ? calendarField : null} mentorsInvited={invitesMentors(view, mentorContext)}
        problems={listed} onFix={fix} onRetry={attendanceCheck.retry} onGoOn={attendanceCheck.goOnWithout} />
    }
  }

  // Enter in a field moves on, as in any form, but never creates the event or leaves a list half typed.
  const holdsEnter = onCheck || screen === 'needs' || screen === 'slots' || screen === 'questions' || screen === 'requirements' || screen === 'help'

  return <>{children}<Dialog open disablePointerDismissal onOpenChange={(open, details) => {
    // Only Escape or Cancel closes the form. A stray focus-out when /events/new is opened directly must not leave it.
    if (!open && (details.reason === 'escape-key' || details.reason === 'close-press')) requestCancel()
  }}><DialogPortal><DialogOverlay className={dialog.overlay} /><DialogPrimitive.Popup className={`${dialog.panel} ${styles.panel}`}>
    <DialogTitle className="sr-only">{copy.title}</DialogTitle>
    <div className={styles.scroll}>
      <div hidden={confirmDiscard}>
        <StepWizard key={screen} title={copy.title} step={side ? 1 : index + 1} total={side ? 1 : order.length} heading={copy.screens[screen]}
          className={side ? `${styles.wizard} ${styles.single}` : styles.wizard}
          onNext={next} nextLabel={onCheck ? busy ? copy.create.creating : createLabel(view) : side ? copy.done : copy.continue}
          nextDisabled={onCheck && (listed.length > 0 || held)}
          onBack={screen === 'basics' && !jumped ? undefined : back} onCancel={requestCancel} cancelFirst busy={busy} error={shown && !saidBeside(view, screen, shown.field, calendarOnCheck) ? shown.message : null}>
          <div className={styles.body} onKeyDown={event => {
            const target = event.target as HTMLElement
            if (event.key === 'Enter' && holdsEnter && target.tagName === 'INPUT') event.preventDefault()
          }}>{content()}</div>
        </StepWizard>
      </div>
      {confirmDiscard && <div className={styles.confirm} role="group" aria-labelledby="new-event-discard">
        <p id="new-event-discard">{newEventWizardCopy.discardQuestion}</p>
        <div>
          <Button type="button" autoFocus onClick={() => setConfirmDiscard(false)}>{newEventWizardCopy.keepEditing}</Button>
          <Button type="button" variant="outline" onClick={leave}>{newEventWizardCopy.discard}</Button>
        </div>
      </div>}
    </div>
  </DialogPrimitive.Popup></DialogPortal></Dialog></>
}
