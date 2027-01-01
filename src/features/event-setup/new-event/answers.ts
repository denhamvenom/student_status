// The New event form's answers and everything worked out from them: starting answers, screens, problems, the lines on
// Check and create and the arguments sent. Pure: no React or Convex client, so the rules are tested directly
// (answers.test.ts). An answer left null follows the type's starting answer until it is changed by hand.
import type { FunctionArgs } from 'convex/server'
import type { api } from '../../../../convex/_generated/api'
import { requiredMeetingDay } from '../../../../convex/lib/requiredMeetingDay'
import { onsiteLocation, transportationLabel } from '../../../../convex/lib/transportation'
import { shortMeetingWarning, isShortMeeting } from '../../../../shared/short-meetings'
import { SUBTEAM_COUNTS_FROM_MS } from '../../../../convex/lib/timeclock'
import { subteamCopy } from '../../subteam-attendance/copy'
import { chicagoInputTime, parseChicagoInput } from '../../../lib/chicago-time'
import { eventTypeLabel, type EventType } from '../../../lib/event-copy'
import { virtualPlace } from '../../../lib/event-place'
import { eventDraftIssue } from '../../../lib/new-event-validation'
import { subteamDisplay } from '../../../lib/subteams'
import { jobIssue, jobSummary, type JobDraft } from '../../volunteer/staff/logic'
import { volunteerStaffCopy } from '../../volunteer/staff/copy'
import { audienceCopy } from '../audience/audience-copy'
import { audienceIssue, defaultAudience, defaultMentorInvite, invitedMentorIds, mentorInviteIssue, needsPermissionForm, whereFields } from '../audience/audience-rules'
import { defaultRepeat, listWords, parseDay, repeatIssue, repeatPreview, repeatSummary, seriesDates, weekdayOf } from '../audience/repeat'
import type { AudienceValue, MentorInviteValue, MentorOption, RepeatValue, Where } from '../audience/types'
import { audienceCreateArgs, capacityApplies, whoSignupMode, type WhoChoice } from '../event-audience-wiring'
import { calendarChoiceArg, defaultCalendarChoice, eventTypeDefaults, isLinkedCalendar, serverProblemStep, type CalendarChoice } from '../new-event-defaults'
import { extrasIssues, questionArgs, requirementArgs, reviewDetails, shiftArgs, shiftReviewText, type DraftQuestion, type DraftRequirement, type DraftShift } from '../new-event-extras'
import { seriesBlocker } from '../series-support'
import { shiftLimits, shiftLimitsIssue } from '../shift-plan'
import { formCopy as copy } from './copy'

export type CreateEventArgs = FunctionArgs<typeof api.admin.createEvent>
export type Role = 'coach' | 'travelLead' | 'mentor'
/** Whether the live backend saves the Attendance choice yet (screens are published before the backend). */
/**
 * 'failed': the check itself went wrong, so what the backend saves is unknown and a Coach's Create waits.
 * 'skipped': the Coach went on without the choice after that, so nothing about it is sent.
 */
export type Backend = 'checking' | 'new' | 'old' | 'failed' | 'skipped'
export type Screen = 'basics' | 'who' | 'where' | 'calendar' | 'needs' | 'slots' | 'travel' | 'fee' | 'questions' | 'requirements' | 'help' | 'check'
export type Part = 'permission' | 'first' | 'travel' | 'fee' | 'slots' | 'questions' | 'requirements' | 'help' | 'media' | 'outreach'

export type Context = {
  role: Role
  backend: Backend
  /** The current season's competition year, for the regular meeting day; null when unknown. */
  year: number | null
  /** When the form was opened. */
  now: number
}

export type Answers = {
  type: EventType
  name: string | null
  startDate: string | null
  startTime: string | null
  /** null: a meeting ends the day it starts. */
  endDate: string | null
  endTime: string | null
  where: Where | null
  destination: string
  travel: string
  overnight: boolean
  rooming: boolean
  roomDeadline: string
  repeat: RepeatValue
  /** A repeat day has been tapped. Until then an event repeats on its start date's weekday. */
  daysTapped: boolean
  /** A meeting series that ends at season end (May 31) instead of on a date or after a count. */
  seasonEnd: boolean
  who: { travelTeam: boolean; audience: AudienceValue } | null
  capacity: string
  mentors: MentorInviteValue
  fee: string
  /** Only the boxes ticked or unticked by hand. */
  parts: Partial<Record<Part, boolean>>
  maxShifts: string
  minShifts: string
  shifts: DraftShift[]
  questions: DraftQuestion[]
  requirements: DraftRequirement[]
  jobs: JobDraft[]
  /** The Attendance choice made by hand, or null to follow the meeting's day. */
  required: boolean | null
  calendar: CalendarChoice | null
}

export const initialAnswers = (): Answers => ({
  type: 'Team', name: null, startDate: null, startTime: null, endDate: null, endTime: null, where: null, destination: '', travel: '', overnight: false, rooming: false, roomDeadline: '',
  repeat: defaultRepeat(''), daysTapped: false, seasonEnd: true, who: null, capacity: '', mentors: defaultMentorInvite(), fee: '', parts: {}, maxShifts: '1', minShifts: '1', shifts: [], questions: [], requirements: [], jobs: [], required: null, calendar: null,
})

const MEETING_START = '18:00'
const MEETING_END = '20:00'
const DAY = 86_400_000

/** The competition season wraps up at the end of May, so a meeting series ends on the next May 31 on or after `date`. */
export function seasonEndDate(date: string): string {
  const year = Number(date.slice(0, 4)), month = Number(date.slice(5, 7))
  return `${month >= 6 ? year + 1 : year}-05-31`
}

const addDays = (date: string, days: number) => {
  const at = parseDay(date)
  return at === null ? date : new Date(at + days * DAY).toISOString().slice(0, 10)
}

/** Today in Central Time, or tomorrow once today's start time has passed. */
export function firstMeetingDate(now: number, startTime: string = MEETING_START): string {
  const input = chicagoInputTime(now), today = input.slice(0, 10)
  return input.slice(11) < startTime ? today : addDays(today, 1)
}

const join = (date: string, time: string) => date && time ? `${date}T${time}` : ''

/** Every answer filled in, and what follows from them. */
export function read(a: Answers, ctx: Context) {
  const type: EventType = ctx.role === 'mentor' ? 'Team' : a.type
  const meeting = type === 'Team', mentor = ctx.role === 'mentor', coach = ctx.role === 'coach'
  const typeDefaults = eventTypeDefaults(type, coach)
  const name = a.name ?? (meeting ? copy.meetingName : '')
  const startTime = a.startTime ?? (meeting ? MEETING_START : '')
  const startDate = a.startDate ?? (meeting ? firstMeetingDate(ctx.now, startTime || MEETING_START) : '')
  const endDate = a.endDate ?? (meeting ? startDate : '')
  const endTime = a.endTime ?? (meeting ? MEETING_END : '')
  const start = join(startDate, startTime), end = join(endDate, endTime)
  const where: Where = a.where ?? (typeDefaults.onsite ? 'shop' : 'elsewhere')
  const { locationType, onsite } = whereFields(where)
  const virtual = locationType === 'virtual', noTravel = onsite || virtual
  const repeats = a.repeat.repeats
  const usesSeasonEnd = repeats && meeting && a.seasonEnd
  const daysPreset = repeats && !a.daysTapped && !a.repeat.weekdays.length
  const startDay = weekdayOf(startDate)
  const chosen: RepeatValue = daysPreset && startDay !== null ? { ...a.repeat, weekdays: [startDay] } : a.repeat
  const seriesFirst = repeats ? seriesDates(startDate, { ...chosen, ends: 'afterCount', count: 1 })[0] : undefined
  const repeat: RepeatValue = usesSeasonEnd ? { ...chosen, ends: 'onDate', endDate: seasonEndDate(seriesFirst ?? startDate) } : chosen
  const dates = repeats ? seriesDates(startDate, repeat) : startDate ? [startDate] : []
  const travelTeam = a.who ? a.who.travelTeam && coach : typeDefaults.travelTeam
  const audience = a.who?.audience ?? defaultAudience()
  const who: WhoChoice = { travelTeam, audience, mentors: a.mentors }
  const wholeTeam = !travelTeam && audience.kind === 'everyone'
  const mode = whoSignupMode(who)

  const parts: Record<Part, boolean> = {
    permission: !virtual && (a.parts.permission ?? typeDefaults.permission),
    first: type === 'Competition' || (a.parts.first ?? typeDefaults.first),
    travel: !noTravel && (a.parts.travel ?? true),
    // A fee already typed stays when the type changes.
    fee: a.parts.fee ?? (type === 'Competition' || a.fee.trim() !== ''),
    // A repeating event can't take time slots, so the fundraiser's starting tick does not apply to one. Slots already
    // added stay ticked, so Check and create says why they can't be kept instead of dropping them.
    slots: a.parts.slots ?? (a.shifts.length > 0 || type === 'Fundraiser' && !repeats),
    questions: a.parts.questions ?? false,
    requirements: a.parts.requirements ?? false,
    help: a.parts.help ?? false,
    media: a.parts.media ?? false,
    outreach: a.parts.outreach ?? type === 'Outreach',
  }
  if (mentor) for (const key of Object.keys(parts) as Part[]) parts[key] = false
  const helpAvailable = !mentor && !repeats && (travelTeam || audience.kind !== 'mentors')
  // The backend refuses Required for Outreach, by the box or by the name (convex/lib/requiredChoice.ts).
  const outreach = parts.outreach || type === 'Outreach' || /outreach/i.test(name)

  // With the Attendance question on the form (or a meeting that can never count), Team Calendar no longer decides what
  // counts, so a one-time meeting starts on it whatever the weekday.
  const calendarAlwaysOn = meeting && !mentor && ctx.backend === 'new' && (coach || !wholeTeam)
  const calendarDefault: 'create' | 'none' = repeats ? 'none' : calendarAlwaysOn ? 'create' : defaultCalendarChoice(type, false, parseChicagoInput(start), ctx.year)
  const calendar: CalendarChoice = a.calendar ?? calendarDefault
  /** The regular meeting day that keeps this meeting off Team Calendar (today's rule), for the hint under the choice. */
  const calendarOff = meeting && !repeats && !calendarAlwaysOn && calendar === 'none' ? requiredMeetingDay(parseChicagoInput(start), ctx.year) : null

  const onDay = dates.map(date => requiredMeetingDay(parseChicagoInput(join(date, startTime)), ctx.year) !== null)
  const regularDay = onDay.length > 0 && onDay.every(Boolean)
  const someRegular = onDay.some(Boolean)
  // With no Coach's choice, a meeting for everyone on Team Calendar counts on the regular day, whatever its type
  // (upcomingRequired in convex/lib/requiredChoice.ts). A Mentor's repeating meeting is never added to Team Calendar.
  const backendOutreach = parts.outreach || (type !== 'Fundraiser' && /outreach/i.test(name))
  const onCalendar = calendar !== 'none' && !(mentor && repeats)
  const counts: 'all' | 'some' | null = wholeTeam && !backendOutreach && onCalendar && someRegular ? (regularDay ? 'all' : 'some') : null

  // Only a Coach has a choice to make. A Mentor, or a Travel Lead while the backend isn't known to save a choice, is
  // only told what the calendar rule will count.
  const attendance: 'ask' | 'counts' | 'coachOnly' | 'outreach' | 'someOnly' | 'otherType' | 'checking' | 'failed' | 'skipped' | 'none' =
    mentor || !coach && ctx.backend !== 'new' ? (counts ? 'counts' : 'none')
      : ctx.backend === 'old' ? 'none'
        : ctx.backend !== 'new' ? ctx.backend
          : !meeting ? (coach ? 'otherType' : counts ? 'counts' : 'none')
            : !wholeTeam ? 'someOnly'
              : outreach ? 'outreach'
                : coach ? 'ask' : counts ? 'counts' : 'coachOnly'
  const required = attendance === 'ask' && (a.required ?? regularDay)

  return {
    a, ctx, type, meeting, mentor, coach, name, startDate, startTime, endDate, endTime, start, end, where, onsite, virtual, noTravel, locationType,
    repeats, repeat, daysPreset, dates, travelTeam, audience, who, wholeTeam, mode, parts, helpAvailable, attendance, counts, regularDay, someRegular, required, calendar, calendarDefault, calendarOff,
    linked: isLinkedCalendar(calendar),
  }
}

export type View = ReturnType<typeof read>

/** A new type: untouched answers follow it. Dates already entered are kept whole. */
export function chooseType(a: Answers, type: EventType, ctx: Context): Answers {
  if (type === a.type) return a
  const view = read(a, ctx)
  const entered = a.startDate !== null || a.startTime !== null || a.endDate !== null || a.endTime !== null
  // A part not filled in yet stays unanswered, so it takes the new type's starting answer.
  const dates = !entered ? {} : {
    startDate: view.startDate || null, startTime: view.startTime || null, endTime: view.endTime || null,
    endDate: !view.endDate || (type === 'Team' && view.endDate === view.startDate) ? null : view.endDate,
  }
  return { ...a, ...dates, type, name: a.name?.trim() ? a.name : null }
}

/** The screens counted as steps, in order. A meeting is Basics then Check and create until it needs more. */
export function steps(view: View, needsAsked: boolean): Screen[] {
  if (view.mentor) return ['basics', 'check']
  const extra: Screen[] = [
    ...(view.parts.slots ? ['slots' as const] : []),
    ...(view.parts.travel ? ['travel' as const] : []),
    ...(view.parts.fee ? ['fee' as const] : []),
    ...(view.parts.questions ? ['questions' as const] : []),
    ...(view.parts.requirements ? ['requirements' as const] : []),
    ...(view.parts.help && view.helpAvailable ? ['help' as const] : []),
  ]
  return view.meeting ? ['basics', ...(needsAsked ? ['needs' as const] : []), ...extra, 'check'] : ['basics', 'who', 'needs', ...extra, 'check']
}

/** `atCreate`: nothing is wrong yet, so Check and create lists it only once Create is tapped. */
export type Problem = { screen: Screen; field: string; message: string; atCreate?: true }
export type MentorContext = { options: readonly MentorOption[]; available: boolean; unavailableMessage: string }

const extrasDraft = (view: View) => ({
  shiftsOn: view.parts.slots,
  shifts: view.parts.slots ? view.a.shifts : [],
  questions: view.parts.questions ? view.a.questions : [],
  requirements: view.parts.requirements ? view.a.requirements : [],
  event: { startsAt: parseChicagoInput(view.start), endsAt: parseChicagoInput(view.end) },
})

/**
 * Everything that stops this event being created, each with the screen and field that fixes it. `calendarMatches` is how
 * many Team Calendar entries Google lists at this time.
 */
export function problems(view: View, mentors: MentorContext, calendarMatches = 0): Problem[] {
  const { a, meeting } = view
  const out: Problem[] = []
  const place: Screen = meeting ? 'where' : 'basics', calendarScreen: Screen = meeting ? 'calendar' : 'basics'
  const draft = {
    name: view.name, start: view.start, end: view.end, destination: a.destination, calendarChoice: view.calendar, mode: view.mode,
    capacity: view.mentor ? '' : a.capacity, fee: view.parts.fee ? a.fee : '0', travel: view.parts.travel ? a.travel : 'None',
    overnight: view.parts.travel && a.overnight, rooming: a.rooming, roomDeadline: a.roomDeadline, onsite: view.noTravel,
  }
  // eventDraftIssue reports one problem per step, so each step is asked separately.
  const basics = eventDraftIssue({ ...draft, onsite: true }, 0)
  if (basics) out.push({ screen: 'basics', field: basics.field, message: basics.message })
  if (!view.noTravel && !view.linked && !a.destination.trim()) out.push({ screen: place, field: 'event-destination', message: 'Enter the destination.' })
  const repeated = repeatIssue(view.startDate, view.repeat)
  if (repeated) {
    const season = meeting && a.seasonEnd && (repeated.field === 'end-date' || repeated.field === 'count')
    out.push({ screen: 'basics', field: repeated.field === 'start' ? 'event-start' : `event-repeat-${season ? 'ends' : repeated.field}`, message: repeated.message })
  }
  const picked = view.travelTeam ? null : audienceIssue(view.audience, view.coach)
  if (mentors.available === false && view.audience.kind === 'mentors') out.push({ screen: 'who', field: 'event-mentors-mentors', message: mentors.unavailableMessage })
  else {
    if (picked) out.push({ screen: 'who', field: `event-audience-${picked.field}`, message: picked.message })
    const invite = mentorInviteIssue(a.mentors, mentors.options, view.travelTeam ? defaultAudience() : view.audience)
    if (invite) out.push({ screen: 'who', field: `event-mentors-${invite.field}`, message: invite.message })
  }
  const capacity = eventDraftIssue(draft, 1)
  if (capacity) out.push({ screen: 'who', field: capacity.field, message: capacity.message })
  if (view.parts.slots) {
    const limits = shiftLimitsIssue(a.minShifts, a.maxShifts)
    if (limits) out.push({ screen: 'slots', field: `event-${limits.field}-shifts`, message: limits.message })
  }
  const fee = eventDraftIssue(draft, 2)
  if (fee) out.push({ screen: 'fee', field: fee.field, message: fee.message })
  if (view.parts.travel) {
    const travel = eventDraftIssue(draft, 4)
    if (travel) out.push({ screen: 'travel', field: travel.field, message: travel.message })
  }
  for (const issue of extrasIssues(extrasDraft(view))) out.push({ screen: issue.screen, field: issue.field, message: issue.message })
  if (view.parts.help && view.helpAvailable) {
    for (const [i, job] of a.jobs.entries()) {
      const found = jobIssue(job, Date.now())
      if (found) { out.push({ screen: 'help', field: 'new-event-help', message: a.jobs.length > 1 ? `Job ${i + 1}: ${found}` : found }); break }
    }
  }
  // Nothing is chosen for them when Google already lists the time: connecting or adding a second entry is theirs to say.
  if (calendarMatches > 0 && !view.mentor && !view.repeats && a.calendar === null) out.push({ screen: calendarScreen, field: 'event-calendar', message: copy.calendar.unavailable, atCreate: true })
  if (view.repeats) {
    const extras = extrasDraft(view)
    const hasExtras = view.parts.slots || extras.questions.length > 0 || extras.requirements.length > 0
    const blocked = seriesBlocker({ travelTeam: view.travelTeam, hasExtras, linksCalendar: view.linked })
    if (blocked) out.push(view.travelTeam ? { screen: 'who', field: 'event-who', message: blocked } : hasExtras ? { screen: 'needs', field: 'new-event-needs', message: blocked } : { screen: calendarScreen, field: 'event-calendar', message: blocked })
  }
  return out
}

/** The problems each screen shows beside their own field. */
const BESIDE: Partial<Record<Screen, RegExp>> = {
  basics: /^event-(name|start|end|repeat-.+)$/,
  who: /^event-(capacity|audience-.+|mentors-.+)$/,
  needs: /^new-event-needs$/,
  travel: /^event-(travel|room-deadline)$/,
  fee: /^event-fee$/,
  slots: /^(new-event-slots|event-(max|min)-shifts)$/,
  questions: /^new-event-question(s|-.+)$/,
  requirements: /^new-event-requirement-.+$/,
}

/** Whether the screen already says this field's problem beside it, so the line above the buttons would repeat it. */
export function saidBeside(view: View, screen: Screen, field: string, calendarOnCheck: boolean): boolean {
  if (field === 'event-calendar') return screen === 'check' ? calendarOnCheck : screen === (view.meeting ? 'calendar' : 'basics')
  if (field === 'event-destination') return view.where === 'elsewhere' && screen === (view.meeting ? 'where' : 'basics')
  return !!BESIDE[screen]?.test(field)
}

/** Where to send someone when the server refuses the event, or null to stay on Check and create. */
export function serverProblem(message: string, view: View): { screen: Screen; field: string } | null {
  // The Attendance choice is on Check and create itself.
  if (message.includes('Choose Not required')) return null
  const found = serverProblemStep(message)
  if (!found) return null
  if (found.field === 'event-calendar') return { screen: view.meeting ? 'calendar' : 'basics', field: found.field }
  if (found.field === 'event-onsite') return { screen: view.meeting ? 'where' : 'basics', field: found.field }
  if (found.screen === 'basics' || found.screen === 'who') return found
  return view.parts[found.screen] ? found : null
}

/** The Attendance answer to send, or undefined to leave it out: only a Coach's is saved. */
function countsRequired(view: View): boolean | undefined {
  if (!view.coach || view.ctx.backend !== 'new') return undefined
  if (!view.meeting) return false
  if (!view.wholeTeam) return undefined
  return view.required
}

/**
 * The first meeting as sent: a repeating meeting's first chosen day on or after the start date, keeping its length.
 * `startInput` is the Central Time "YYYY-MM-DDTHH:MM" the series rule is built from.
 */
export function firstOccurrence(view: View): { startInput: string; startsAt: number; endsAt: number } {
  const first = view.repeats && view.meeting ? view.dates[0] ?? view.startDate : view.startDate
  const shift = first && view.startDate ? Math.round(((parseDay(first) ?? 0) - (parseDay(view.startDate) ?? 0)) / DAY) : 0
  const startInput = join(first, view.startTime)
  return { startInput, startsAt: parseChicagoInput(startInput), endsAt: parseChicagoInput(join(addDays(view.endDate, shift), view.endTime)) }
}

/** createEvent arguments; eventSeries.create's are built from these (series-support). */
export function eventArgs(view: View, mentors: readonly MentorOption[]): CreateEventArgs {
  const { a, parts, onsite, virtual, who } = view
  const { startsAt, endsAt } = firstOccurrence(view)
  const overnight = parts.travel && a.overnight, rooming = overnight && a.rooming
  const limits = shiftLimits(a.minShifts, a.maxShifts)
  const questions = parts.questions ? a.questions : []
  const attendance = countsRequired(view)
  return {
    name: view.name.trim(), type: view.type, startsAt, endsAt,
    destination: onsite ? onsiteLocation : virtual ? virtualPlace : a.destination.trim(),
    travel: onsite ? onsiteLocation : virtual ? 'None' : parts.travel ? a.travel.trim() : 'Provide your Own',
    overnight, roomingEnabled: rooming, ...(rooming && a.roomDeadline ? { roomDeadline: parseChicagoInput(a.roomDeadline) } : {}),
    ...(onsite && !virtual ? { onsite: true } : {}),
    feeCents: parts.fee ? Math.round(Number(a.fee) * 100) : 0,
    ...audienceCreateArgs(who, mentors, view.locationType),
    ...(!view.mentor && capacityApplies(who) && a.capacity ? { capacity: Number(a.capacity) } : {}),
    allowWithdrawal: view.mode !== 'assigned',
    permissionRequired: needsPermissionForm(view.locationType, parts.permission),
    firstRequired: view.type === 'Competition' || parts.first,
    requirements: requirementArgs(parts.requirements ? a.requirements : []),
    ...(questions.length ? { questions: questionArgs(questions) } : {}),
    mediaSupportRequested: parts.media,
    ...(parts.outreach ? { isOutreach: true } : {}),
    ...(parts.slots ? {
      shiftsEnabled: true, ...(a.shifts.length ? { shifts: shiftArgs(a.shifts) } : {}),
      ...(limits.max !== null ? { maxShiftsPerStudent: limits.max } : {}), ...(limits.min !== null ? { minShiftsPerStudent: limits.min } : {}),
    } : {}),
    calendarChoice: calendarChoiceArg(view.calendar),
    ...(attendance === undefined ? {} : { countsRequired: attendance }),
  }
}

/** The volunteer jobs to add once the event exists. */
export const helpJobs = (view: View) => view.parts.help && view.helpAvailable ? view.a.jobs : []

const format = (date: string, options: Intl.DateTimeFormatOptions) => {
  const at = parseDay(date)
  return at === null ? date : new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(at)
}
export const dayText = (date: string) => format(date, { weekday: 'short', month: 'short', day: 'numeric' })
const clock = (time: string) => {
  const [hour, minute] = time.split(':').map(Number)
  return { text: `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`, half: hour < 12 ? 'AM' : 'PM' }
}
export function timeRange(from: string, to: string): string {
  if (!from || !to) return ''
  const a = clock(from), b = clock(to)
  return a.half === b.half ? `${a.text} – ${b.text} ${b.half}` : `${a.text} ${a.half} – ${b.text} ${b.half}`
}
export const timeText = (time: string) => time ? `${clock(time).text} ${clock(time).half}` : ''

/** "21 meetings · Jan 11 – May 31" for a repeating event's dates (years shown when they span two). */
export function dateRange(dates: readonly string[]): string {
  const first = dates[0], last = dates.at(-1)
  if (!first || !last) return ''
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', ...(first.slice(0, 4) !== last.slice(0, 4) ? { year: 'numeric' } : {}) }
  return first === last ? format(first, options) : `${format(first, options)} – ${format(last, options)}`
}

/** The number of meetings a repeating event makes. */
export const meetingCount = (view: View) => view.repeats ? repeatPreview(view.startDate, view.repeat).total : 1

export function whenText(view: View): string {
  if (view.repeats) {
    // "Mondays, Jan 11 – May 31 · 6:00 – 8:00 PM"; every few weeks says so in words.
    const weekly = view.repeat.intervalWeeks === 1
    const days = [...view.repeat.weekdays].sort((x, y) => x - y)
    const often = weekly ? listWords(days.map(day => `${audienceCopy.weekdays.long[day]}s`)) : repeatSummary(view.repeat)
    const span = [often, dateRange(view.dates)].filter(Boolean).join(weekly ? ', ' : ' · ')
    return [span, timeRange(view.startTime, view.endTime)].filter(Boolean).join(' · ')
  }
  if (!view.startDate) return copy.rows.notEntered
  if (view.endDate && view.endDate !== view.startDate) return `${dayText(view.startDate)} · ${timeText(view.startTime)} – ${dayText(view.endDate)} · ${timeText(view.endTime)}`
  return [dayText(view.startDate), timeRange(view.startTime, view.endTime)].filter(Boolean).join(' · ')
}

/** A one-time event that has already started: allowed, as before, but pointed out before it is created. */
export const isPast = (view: View) => !view.repeats && !!view.start && view.start <= chicagoInputTime(view.ctx.now)

export const shortWarning = (view: View) => view.required && isShortMeeting(parseChicagoInput(view.start), parseChicagoInput(view.end)) ? shortMeetingWarning(meetingCount(view), meetingCount(view)) : ''

/** Why a meeting for some people has no Required choice. One for certain subteams counts in subteam attendance instead. */
export function someOnlyText(view: View): string {
  if (view.travelTeam || view.audience.kind !== 'subteams') return copy.attendance.someOnly
  const length = parseChicagoInput(view.end) - parseChicagoInput(view.start)
  return [copy.attendance.subteams, ...(length > 0 && length < SUBTEAM_COUNTS_FROM_MS ? [subteamCopy.change.plannedShort] : [])].join(' ')
}

export const typeLabel = (type: EventType) => type === 'Team' ? copy.teamType : eventTypeLabel(type)

/** Why Attendance starts on its answer, or null once the Coach has chosen the other one. */
export function startHint(view: View): string | null {
  if (view.attendance !== 'ask' || (view.a.required !== null && view.a.required !== view.regularDay)) return null
  const words = copy.attendance
  return view.regularDay ? words.startsRequired : view.someRegular ? words.startsSome : words.startsNot
}

/** A series' meetings are added this far ahead (WINDOW_DAYS in convex/lib/seriesGenerate.ts); a daily job adds the rest. */
export const ADDED_AHEAD_DAYS = 56

export function laterText(view: View): string | null {
  if (!view.repeats) return null
  const edge = addDays(chicagoInputTime(view.ctx.now).slice(0, 10), ADDED_AHEAD_DAYS)
  const first = view.dates[0], last = view.dates.at(-1)
  if (!first || !last || last < edge) return null
  return first < edge ? copy.later.weeks : view.meeting ? copy.later.meeting : copy.later.event
}

/** Whether any Mentor is invited, by name or with a chosen subteam. */
export function invitesMentors(view: View, mentors: MentorContext): boolean {
  const invite = view.a.mentors, audience = view.travelTeam ? defaultAudience() : view.audience
  // A Mentor who can't see the Mentor list can still invite by subteam.
  if (!mentors.available) return audience.kind === 'subteams' && invite.includeSubteamMentors
  return invitedMentorIds(invite, mentors.options, audience).length > 0
}

/** Who is told as soon as it is created (convex/lib/notificationTriggers.ts): a line for students, one for Mentors. */
export function notifyLines(view: View, mentorsInvited: boolean): string[] {
  const students = view.travelTeam || view.audience.kind !== 'mentors'
  // Students are told nothing about a one-time event that has already ended. Invited Mentors still are.
  const ended = !view.repeats && !!view.end && view.end <= chicagoInputTime(view.ctx.now)
  return [
    ...(students && !ended ? [view.mode === 'assigned' ? copy.notified.automatic : copy.notified.choose] : []),
    ...(mentorsInvited ? [copy.notified.mentors] : []),
  ]
}

const whoText = (view: View) => {
  const kinds = audienceCopy.audience.kinds, audience = view.audience
  if (view.travelTeam) return 'Travel Team'
  if (audience.kind === 'subteams') return audience.subteams.length ? `${kinds.subteams.label}: ${audience.subteams.map(subteamDisplay).join(', ')}` : kinds.subteams.label
  if (audience.kind === 'students') return audienceCopy.audience.studentsChosen(audience.studentIds.length)
  return kinds[audience.kind].label
}

const money = (value: string) => {
  if (!value.trim()) return copy.rows.notEntered
  const cents = Math.round(Number(value) * 100)
  return !cents ? copy.rows.free : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
}

export type Row = { key: string; label: string; value: string; lines?: string[]; screen?: Screen }

export type RowContext = {
  /** "1 mentor invited", or '' when none. */
  mentorText: string
  /** The Team Calendar line when it needs more than added / not added: the connected entry's title. */
  linkedTitle?: string
}

/** The lines of Check and create: `about` sits above Attendance, `more` below it. */
export function checkRows(view: View, extra: RowContext): { about: Row[]; more: Row[] } {
  const { a, parts, meeting, mentor } = view
  const words = copy.rows
  // A Mentor's meeting is always open, and a Travel Lead can require signup only of specific students.
  const canChangeSignup = view.coach || (!mentor && view.audience.kind === 'students')
  const about: Row[] = [
    { key: 'event', label: typeLabel(view.type), value: `${view.name.trim() || words.notEntered} · ${whenText(view)}`, screen: 'basics' },
    { key: 'who', label: meeting ? copy.whoMeeting : audienceCopy.audience.legend, value: whoText(view), screen: 'who' },
    ...(view.travelTeam || view.audience.kind !== 'mentors' ? [{ key: 'signup', label: copy.signup.legend, value: view.mode === 'assigned' ? copy.signup.automatic.label : copy.signup.choose.label, ...(canChangeSignup ? { screen: 'who' as const } : {}) }] : []),
    ...(!mentor && capacityApplies(view.who) && a.capacity.trim() ? [{ key: 'capacity', label: words.capacity, value: a.capacity.trim(), screen: 'who' as const }] : []),
    ...(extra.mentorText ? [{ key: 'mentors', label: words.mentors, value: extra.mentorText, screen: 'who' as const }] : []),
  ]
  const calendarValue = view.linked ? copy.calendar.linked(extra.linkedTitle ?? '')
    : mentor && view.repeats ? copy.calendar.mentorRepeating
      : view.calendar === 'create' ? copy.calendar.added
        : !view.repeats ? copy.calendar.notAdded : meeting ? copy.calendar.repeating : copy.calendar.repeatingEvent
  const firstText = parts.first ? ` · ${words.firstRequired}` : ''
  const showForms = parts.permission || parts.first || (!view.virtual && eventTypeDefaults(view.type, view.coach).permission)
  const details = reviewDetails(extrasDraft(view))
  const travelValue = !parts.travel ? words.ownTransport : [
    a.travel ? transportationLabel(a.travel) : words.notChosen,
    ...(a.overnight ? [words.overnight] : []),
    ...(a.overnight && a.rooming ? [a.roomDeadline ? words.roomsBy(dayText(a.roomDeadline.slice(0, 10))) : words.rooms] : []),
  ].join(' · ')
  const more: Row[] = [
    { key: 'where', label: audienceCopy.location.legend, value: view.where === 'elsewhere' ? a.destination.trim() || words.notEntered : view.where === 'shop' ? audienceCopy.location.shop.label : virtualPlace, screen: meeting ? 'where' : 'basics' },
    { key: 'calendar', label: copy.screens.calendar, value: calendarValue, screen: meeting ? 'calendar' : 'basics' },
    ...(!meeting && view.repeats ? [{ key: 'repeat', label: copy.repeat, value: `${repeatSummary(view.repeat)} · ${audienceCopy.repeat.total(repeatPreview(view.startDate, view.repeat).total, repeatPreview(view.startDate, view.repeat).capped)}`, screen: 'basics' as const }] : []),
    ...(!mentor && showForms ? [{ key: 'forms', label: parts.permission || !view.virtual ? words.permission : audienceCopy.location.virtual.label, value: `${parts.permission ? words.on : words.off}${firstText}`, screen: 'needs' as const }] : []),
    ...(!mentor && !view.noTravel ? [{ key: 'travel', label: words.travel, value: travelValue, screen: parts.travel ? 'travel' as const : 'needs' as const }] : []),
    ...(parts.fee ? [{ key: 'fee', label: 'Event fee (USD)', value: money(a.fee), screen: 'fee' as const }] : []),
    ...(parts.slots ? [{ key: 'slots', label: copy.screens.slots, value: shiftReviewText(a.minShifts, a.maxShifts, a.shifts.length), lines: details.slots, screen: 'slots' as const }] : []),
    ...(details.questions.length ? [{ key: 'questions', label: copy.screens.questions, value: '', lines: details.questions, screen: 'questions' as const }] : []),
    ...(details.requirements.length ? [{ key: 'requirements', label: copy.screens.requirements, value: '', lines: details.requirements, screen: 'requirements' as const }] : []),
    ...(!mentor && parts.help && view.helpAvailable ? [{ key: 'help', label: copy.screens.help, value: a.jobs.length ? '' : volunteerStaffCopy.newEvent.reviewNone, lines: a.jobs.map(jobSummary), screen: 'help' as const }] : []),
    ...(!mentor && parts.help && !view.helpAvailable && a.jobs.length ? [{ key: 'help', label: copy.screens.help, value: view.repeats ? volunteerStaffCopy.newEvent.notAddedRepeats : volunteerStaffCopy.newEvent.notAddedMentors, lines: a.jobs.map(jobSummary) }] : []),
    ...(parts.media ? [{ key: 'media', label: words.media, value: words.asked, screen: 'needs' as const }] : []),
    ...(parts.outreach ? [{ key: 'outreach', label: words.outreach, value: words.yes, screen: 'needs' as const }] : []),
  ]
  return { about, more }
}

/** What the final button says it will do. */
export function createLabel(view: View): string {
  const count = meetingCount(view)
  const label = view.meeting ? (view.repeats ? copy.create.meetings(count) : copy.create.meeting) : view.repeats ? copy.create.events(count) : copy.create.event
  return view.mode === 'assigned' && (view.travelTeam || view.audience.kind !== 'mentors') ? copy.create.andSignUp(label) : label
}
