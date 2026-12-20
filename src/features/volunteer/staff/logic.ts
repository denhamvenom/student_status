import { ConvexError } from 'convex/values'
import { chicagoDateString, zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import { addDays, chosenDaySlots, MAX_CAPACITY, MAX_NOTE, MAX_PLACE, MAX_SLOTS_PER_JOB, MAX_TITLE, weekdayOf, weeklySlots, DAY_MS, type GeneratedSlot } from '../../../../convex/lib/volunteerSlots'
import { formatDay, formatSlotLabel } from '../format'
import { volunteerStaffCopy } from './copy'

/** Pure rules for the staff volunteer screens: wizard answers, the spots a list will make, and event job drafts. */
const wizard = volunteerStaffCopy.wizard
const jobCopy = volunteerStaffCopy.jobForm

export type ListStep = 'what' | 'when' | 'review'
export const LIST_STEPS: readonly ListStep[] = ['what', 'when', 'review']

export type ListDraft = {
  title: string
  place: string
  note: string
  /** Null until the Coach picks one: then it follows the repeat (the next Monday for Each week, tomorrow for On chosen days). */
  startDate: string | null
  /** Null until the Coach types one: then it follows How many weeks (and never runs past the season). Typing a date makes `weeks` follow the date. */
  endDate: string | null
  /** How many weeks, as typed. Used while `endDate` is null. */
  weeks: string
  repeat: 'weekly' | 'chosenDays'
  weekdays: number[]
  startTime: string
  endTime: string
  families: string
}

/** What the wizard knows about "now" and the season. `seasonEndDate` ("YYYY-MM-DD") is the last day a list may run to; the server refuses a later end date. */
export type ListContext = { now: number; seasonEndDate?: string }

/** Ten weeks by default. */
export const DEFAULT_LIST_WEEKS = 10
/** A list has at most 60 spots, so at most 60 weeks. */
export const MAX_LIST_WEEKS = 60

export function emptyListDraft(): ListDraft {
  return { title: '', place: '', note: '', startDate: null, endDate: null, weeks: String(DEFAULT_LIST_WEEKS), repeat: 'weekly', weekdays: [], startTime: '', endTime: '', families: '1' }
}

/** The next Monday after `todayKey` (a Monday itself gives the one a week later: that week has already started). */
export const nextMondayKey = (todayKey: string) => addDays(todayKey, (8 - weekdayOf(todayKey)) % 7 || 7)

/** Each week starts on the next Monday; On chosen days starts tomorrow. Both are dates whose first spot hasn't started. */
export const effectiveStartDate = (draft: ListDraft, ctx: ListContext) => {
  if (draft.startDate !== null) return draft.startDate
  const today = chicagoDateString(ctx.now)
  return draft.repeat === 'weekly' ? nextMondayKey(today) : addDays(today, 1)
}

/** A whole number of weeks from 1 to 60, or null. */
export function parseWeeks(text: string): number | null {
  const trimmedText = text.trim()
  if (!/^\d+$/.test(trimmedText)) return null
  const value = Number(trimmedText)
  return value >= 1 && value <= MAX_LIST_WEEKS ? value : null
}

/** The last day of the nth week counting from `start` (the day before the same weekday n weeks later). */
export const endForWeeks = (start: string, weeks: number) => addDays(start, weeks * 7 - 1)

const isDay = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)

/** How many weeks the dates cover, counting a part week as a week; 0 when the dates aren't both real or the end comes first. */
export function weeksBetween(start: string, end: string): number {
  if (!isDay(start) || !isDay(end) || end < start) return 0
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS)
  return Math.ceil((days + 1) / 7)
}

/** The end date before the season cap: the typed date, or the end of the typed number of weeks (ten when that isn't a number yet). */
const wantedEndDate = (draft: ListDraft, ctx: ListContext) => draft.endDate ?? endForWeeks(effectiveStartDate(draft, ctx) || chicagoDateString(ctx.now), parseWeeks(draft.weeks) ?? DEFAULT_LIST_WEEKS)

/** True when How many weeks asked for more than the season has left, so the end date was pulled back to the season end. */
export const endIsCapped = (draft: ListDraft, ctx: ListContext) => draft.endDate === null && ctx.seasonEndDate !== undefined && wantedEndDate(draft, ctx) > ctx.seasonEndDate

export function effectiveEndDate(draft: ListDraft, ctx: ListContext): string {
  const wanted = wantedEndDate(draft, ctx)
  return draft.endDate === null && ctx.seasonEndDate !== undefined && wanted > ctx.seasonEndDate ? ctx.seasonEndDate : wanted
}

/** What the How many weeks field shows: what was typed, or the weeks a typed end date covers. */
export const weeksShown = (draft: ListDraft, ctx: ListContext) => draft.endDate === null ? draft.weeks : String(weeksBetween(effectiveStartDate(draft, ctx), draft.endDate) || '')

/** A whole number from 1 to 20, or null. */
export function parseCount(text: string): number | null {
  const trimmedText = text.trim()
  if (!/^\d+$/.test(trimmedText)) return null
  const value = Number(trimmedText)
  return value >= 1 && value <= MAX_CAPACITY ? value : null
}

/** Which field a refusal about the dates belongs to, so it is shown next to that field. */
function fieldOfDateMessage(message: string, repeat: ListDraft['repeat']): ListField {
  if (/end time|start time|clocks move/i.test(message)) return 'times'
  if (/day of the week/i.test(message)) return 'days'
  if (/spots fall/i.test(message)) return repeat === 'chosenDays' ? 'days' : 'endDate'
  if (/real start date/i.test(message)) return 'startDate'
  if (/end date/i.test(message)) return 'endDate'
  if (/start date|first (week|spot|day)/i.test(message)) return 'startDate'
  return 'endDate'
}

export type ListPreview = { ok: true; slots: GeneratedSlot[]; labels: string[] } | { ok: false; message: string; field: ListField }

/** The spots a list would make, from the same functions the server uses (including "the first spot can't have started" and the season end), or the reason there are none. */
export function previewListSlots(draft: ListDraft, ctx: ListContext): ListPreview {
  const todayKey = chicagoDateString(ctx.now)
  const startDate = effectiveStartDate(draft, ctx)
  if (!startDate) return { ok: false, message: wizard.errors.startDate, field: 'startDate' }
  try {
    const endDate = effectiveEndDate(draft, ctx)
    const common = { startDate, endDate, todayKey, now: ctx.now, ...(ctx.seasonEndDate !== undefined ? { seasonEndDate: ctx.seasonEndDate } : {}) }
    const slots = draft.repeat === 'weekly'
      ? weeklySlots(common)
      : chosenDaySlots({ ...common, weekdays: draft.weekdays, startTime: draft.startTime || undefined, endTime: draft.endTime || undefined })
    return { ok: true, slots, labels: slots.map(formatSlotLabel) }
  } catch (cause) {
    if (cause instanceof ConvexError && typeof cause.data === 'string') return { ok: false, message: cause.data, field: fieldOfDateMessage(cause.data, draft.repeat) }
    throw cause
  }
}

const trimmed = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Families per slot must be a whole number from 1 to 20; '' when it is. */
export const familiesIssue = (draft: Pick<ListDraft, 'families'>) => parseCount(draft.families) === null ? wizard.errors.families : ''

export type ListField = 'title' | 'place' | 'note' | 'startDate' | 'endDate' | 'weeks' | 'days' | 'times' | 'families'
export type ListProblem = { field: ListField; message: string }

/**
 * Every problem on a step, each tied to the field it belongs to and listed once, in the order the fields appear.
 * When also holds How many weeks and Families per slot. A refusal from the preview is only added when no simpler date problem explains it.
 */
export function listStepProblems(step: ListStep, draft: ListDraft, ctx: ListContext): ListProblem[] {
  const found: ListProblem[] = []
  const add = (field: ListField, message: string) => { if (message) found.push({ field, message }) }
  if (step === 'what') {
    const title = trimmed(draft.title)
    if (!title) add('title', wizard.errors.title)
    else if (title.length > MAX_TITLE) add('title', wizard.errors.titleLong(title.length))
    const place = trimmed(draft.place)
    if (place.length > MAX_PLACE) add('place', wizard.errors.placeLong(place.length))
    const note = draft.note.replace(/\r\n?/g, '\n').trim()
    if (note.length > MAX_NOTE) add('note', wizard.errors.noteLong(note.length))
    return found
  }
  if (step === 'when') {
    if (draft.startDate === '') add('startDate', wizard.errors.startDate)
    if (draft.endDate === '') add('endDate', wizard.errors.endDate)
    if (draft.endDate === null && parseWeeks(draft.weeks) === null) add('weeks', wizard.errors.weeks)
    if (draft.repeat === 'chosenDays') {
      if (!draft.weekdays.length) add('days', wizard.errors.days)
      if (!!draft.startTime !== !!draft.endTime) add('times', wizard.errors.times)
      else if (draft.startTime && draft.endTime && draft.endTime <= draft.startTime) add('times', wizard.errors.timeOrder)
    }
    if (!found.length) {
      const preview = previewListSlots(draft, ctx)
      if (!preview.ok) add(preview.field, preview.message)
    }
    add('families', familiesIssue(draft))
  }
  return found
}

/** The first problem on a step as a sentence, or ''. */
export const listStepIssue = (step: ListStep, draft: ListDraft, ctx: ListContext) => listStepProblems(step, draft, ctx)[0]?.message ?? ''

/** Arguments for api.volunteerStaff.createList. */
export function listCreateArgs(draft: ListDraft, ctx: ListContext) {
  const place = trimmed(draft.place), note = draft.note.trim()
  return {
    title: trimmed(draft.title),
    ...(place ? { place } : {}),
    ...(note ? { note } : {}),
    startDate: effectiveStartDate(draft, ctx),
    endDate: effectiveEndDate(draft, ctx),
    repeat: draft.repeat,
    ...(draft.repeat === 'chosenDays' ? { weekdays: [...draft.weekdays].sort((a, b) => a - b), ...(draft.startTime && draft.endTime ? { startTime: draft.startTime, endTime: draft.endTime } : {}) } : {}),
    familiesPerSlot: parseCount(draft.families) ?? 1,
  }
}

/** How many spots a list's dates and days should make (before any were removed), or null when the dates are missing. */
export function expectedSpotCount(list: { repeat: 'weekly' | 'chosenDays' | null; weekdays: readonly number[]; startDate: string | null; endDate: string | null }): number | null {
  if (!list.startDate || !list.endDate || !isDay(list.startDate) || !isDay(list.endDate) || list.endDate < list.startDate) return null
  if (list.repeat === 'weekly') return Math.floor(Math.round((Date.parse(`${list.endDate}T00:00:00Z`) - Date.parse(`${list.startDate}T00:00:00Z`)) / DAY_MS) / 7) + 1
  if (list.repeat === 'chosenDays') {
    let count = 0
    for (let day = list.startDate; day <= list.endDate; day = addDays(day, 1)) if (list.weekdays.includes(weekdayOf(day))) count++
    return count
  }
  return null
}

/** "Mon, Wed, Fri" for chosen weekdays (0 = Sunday), in week order. */
export const weekdayList = (days: readonly number[]) => [...days].sort((a, b) => a - b).map(day => wizard.weekdays[day]).join(', ')

/** "9:00 AM" from an "HH:MM" input value. */
export function clockLabel(time: string): string {
  const [hours, minutes] = time.split(':').map(Number)
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`
}

// ---------- Event jobs ----------

export type JobSlotDraft = { id: string; date: string; start: string; end: string }
export type JobDraft = { id: string; title: string; note: string; people: string; slots: JobSlotDraft[] }

let counter = 0
export const newJobDraftId = () => `job-${Date.now().toString(36)}-${(counter++).toString(36)}`

export const blankJob = (): JobDraft => ({ id: newJobDraftId(), title: '', note: '', people: '1', slots: [] })

/** The window a Chicago date and two "HH:MM" times make. Null while any part is missing. */
export function slotWindow(slot: JobSlotDraft): { startsAt: number; endsAt: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slot.date) || !/^\d{2}:\d{2}$/.test(slot.start) || !/^\d{2}:\d{2}$/.test(slot.end)) return null
  return { startsAt: zonedWallTimeToUtc(slot.date, slot.start), endsAt: zonedWallTimeToUtc(slot.date, slot.end) }
}

const ONE_HOUR = 3_600_000
const clockOf = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))

/** The draft a saved window makes (a window never crosses midnight in the form: an end on a later day shows as 23:59). */
export function slotDraftOf(startsAt: number, endsAt: number, id = `slot-${Date.now().toString(36)}-${(counter++).toString(36)}`): JobSlotDraft {
  const date = chicagoDateString(startsAt)
  return { id, date, start: clockOf(startsAt), end: chicagoDateString(endsAt) === date ? clockOf(endsAt) : '23:59' }
}

/**
 * The next time slot to suggest. The first is one hour starting when the event starts. Each next one starts where the previous ended,
 * is as long as it, and stops at the event's end; when nothing is left of the event it comes back with empty times to fill in.
 */
export function suggestNextSlot(event: { startsAt: number; endsAt: number } | null, slots: readonly JobSlotDraft[]): JobSlotDraft {
  const id = `slot-${Date.now().toString(36)}-${(counter++).toString(36)}`
  const previous = [...slots].reverse().map(slotWindow).find((window): window is { startsAt: number; endsAt: number } => window !== null && window.endsAt > window.startsAt)
  if (!event) return { id, date: previous ? chicagoDateString(previous.startsAt) : '', start: '', end: '' }
  const startsAt = previous ? previous.endsAt : event.startsAt
  const length = previous ? previous.endsAt - previous.startsAt : ONE_HOUR
  const endsAt = Math.min(startsAt + length, event.endsAt)
  if (endsAt <= startsAt) return { id, date: chicagoDateString(Math.min(startsAt, event.endsAt)), start: '', end: '' }
  return slotDraftOf(startsAt, endsAt, id)
}

/** The first problem in a job draft, or ''. `now` is checked against each time slot's end. */
export function jobIssue(job: JobDraft, now: number): string {
  const copy = jobCopy.errors
  const title = trimmed(job.title)
  if (!title) return copy.title
  if (title.length > MAX_TITLE) return copy.titleLong(title.length)
  const note = job.note.replace(/\r\n?/g, '\n').trim()
  if (note.length > MAX_NOTE) return copy.noteLong(note.length)
  if (parseCount(job.people) === null) return copy.people
  if (job.slots.length > MAX_SLOTS_PER_JOB) return copy.tooManySlots
  for (const [index, slot] of job.slots.entries()) {
    const window = slotWindow(slot)
    if (!window) return copy.slotTimes(index + 1)
    if (window.endsAt <= window.startsAt) return copy.slotOrder(index + 1)
    if (window.endsAt - window.startsAt > DAY_MS) return copy.slotLong(index + 1)
    if (window.endsAt <= now) return copy.slotPast(index + 1)
  }
  return ''
}

/** Arguments for api.volunteerStaff.addEventJob (without eventId). */
export function jobArgs(job: JobDraft) {
  const note = job.note.trim()
  const timeSlots = job.slots.map(slot => slotWindow(slot)).filter((window): window is { startsAt: number; endsAt: number } => window !== null)
    .sort((a, b) => a.startsAt - b.startsAt)
  return { title: trimmed(job.title), ...(note ? { note } : {}), peopleNeeded: parseCount(job.people) ?? 1, ...(timeSlots.length ? { timeSlots } : {}) }
}

/** The one-line summary of a drafted job: "Cook dinner · 2 people · 3 time slots". */
export function jobSummary(job: JobDraft): string {
  const people = parseCount(job.people) ?? 0
  const slots = job.slots.length
  const parts = [trimmed(job.title) || 'Untitled job', `${people} ${people === 1 ? 'person' : 'people'}`]
  parts.push(slots ? `${slots} time ${slots === 1 ? 'slot' : 'slots'}` : 'follows the event’s times')
  return parts.join(' · ')
}

/** "Tue, Jan 12" for a "YYYY-MM-DD" date. */
export const dateLabel = (date: string) => date ? formatDay(zonedWallTimeToUtc(date, '12:00')) : ''

/** "Sat, Dec 19, 2026" for a "YYYY-MM-DD" date. */
export const dateLabelYear = (date: string) => date ? `${dateLabel(date)}, ${date.slice(0, 4)}` : ''

/** "Dec 21 to Feb 14", or with years ("Sat, Dec 19, 2026 to Fri, Jan 29, 2027") when asked or when the range crosses a year. */
export function dateRangeLabel(start: string, end: string, alwaysYear = false): string {
  const years = alwaysYear || start.slice(0, 4) !== end.slice(0, 4)
  return `${years ? dateLabelYear(start) : dateLabel(start)} to ${years ? dateLabelYear(end) : dateLabel(end)}`
}
