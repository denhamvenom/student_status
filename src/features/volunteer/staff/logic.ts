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
  /** Null until the Coach picks one: then it follows the start date (ten weekly spots), but never runs past the season. */
  endDate: string | null
  repeat: 'weekly' | 'chosenDays'
  weekdays: number[]
  startTime: string
  endTime: string
  families: string
}

/** What the wizard knows about "now" and the season. `seasonEndsAt` is omitted when the page can't tell; the server refuses a list that runs past the season. */
export type ListContext = { now: number; seasonEndsAt?: number }

/** Ten weekly spots by default: the first week plus nine more. */
export const DEFAULT_LIST_WEEKS = 10

export function emptyListDraft(): ListDraft {
  return { title: '', place: '', note: '', startDate: null, endDate: null, repeat: 'weekly', weekdays: [], startTime: '', endTime: '', families: '1' }
}

/** The next Monday after `todayKey` (a Monday itself gives the one a week later: that week has already started). */
export const nextMondayKey = (todayKey: string) => addDays(todayKey, (8 - weekdayOf(todayKey)) % 7 || 7)

/** Each week starts on the next Monday; On chosen days starts tomorrow. Both are dates whose first spot hasn't started. */
export const effectiveStartDate = (draft: ListDraft, ctx: ListContext) => {
  if (draft.startDate !== null) return draft.startDate
  const today = chicagoDateString(ctx.now)
  return draft.repeat === 'weekly' ? nextMondayKey(today) : addDays(today, 1)
}

export function effectiveEndDate(draft: ListDraft, ctx: ListContext): string {
  if (draft.endDate !== null) return draft.endDate
  const wanted = addDays(effectiveStartDate(draft, ctx) || chicagoDateString(ctx.now), (DEFAULT_LIST_WEEKS - 1) * 7)
  const seasonEnd = ctx.seasonEndsAt === undefined ? null : chicagoDateString(ctx.seasonEndsAt)
  return seasonEnd && wanted > seasonEnd ? seasonEnd : wanted
}

/** A whole number from 1 to 20, or null. */
export function parseCount(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return value >= 1 && value <= MAX_CAPACITY ? value : null
}

/** The spots a list would make, from the same functions the server uses (including "the first spot can't have started" and the season end), or the reason there are none. */
export function previewListSlots(draft: ListDraft, ctx: ListContext): { ok: true; slots: GeneratedSlot[]; labels: string[] } | { ok: false; message: string } {
  const todayKey = chicagoDateString(ctx.now)
  const startDate = effectiveStartDate(draft, ctx)
  if (!startDate) return { ok: false, message: wizard.errors.startDate }
  try {
    const endDate = effectiveEndDate(draft, ctx)
    const common = { startDate, endDate, todayKey, now: ctx.now, ...(ctx.seasonEndsAt !== undefined ? { seasonEndsAt: ctx.seasonEndsAt } : {}) }
    const slots = draft.repeat === 'weekly'
      ? weeklySlots(common)
      : chosenDaySlots({ ...common, weekdays: draft.weekdays, startTime: draft.startTime || undefined, endTime: draft.endTime || undefined })
    return { ok: true, slots, labels: slots.map(formatSlotLabel) }
  } catch (cause) {
    if (cause instanceof ConvexError && typeof cause.data === 'string') return { ok: false, message: cause.data }
    throw cause
  }
}

const trimmed = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Families per slot must be a whole number from 1 to 20; '' when it is. */
export const familiesIssue = (draft: Pick<ListDraft, 'families'>) => parseCount(draft.families) === null ? wizard.errors.families : ''

/** The first problem on a step, as a sentence that says what to change; '' when the step is fine. When also holds Families per slot. */
export function listStepIssue(step: ListStep, draft: ListDraft, ctx: ListContext): string {
  if (step === 'what') {
    const title = trimmed(draft.title)
    if (!title) return wizard.errors.title
    if (title.length > MAX_TITLE) return wizard.errors.titleLong(title.length)
    const place = trimmed(draft.place)
    if (place.length > MAX_PLACE) return wizard.errors.placeLong(place.length)
    const note = draft.note.replace(/\r\n?/g, '\n').trim()
    if (note.length > MAX_NOTE) return wizard.errors.noteLong(note.length)
    return ''
  }
  if (step === 'when') {
    if (draft.startDate === '') return wizard.errors.startDate
    if (draft.endDate === '') return wizard.errors.endDate
    if (draft.repeat === 'chosenDays') {
      if (!draft.weekdays.length) return wizard.errors.days
      if (!!draft.startTime !== !!draft.endTime) return wizard.errors.times
      if (draft.startTime && draft.endTime && draft.endTime <= draft.startTime) return wizard.errors.timeOrder
    }
    const preview = previewListSlots(draft, ctx)
    return preview.ok ? familiesIssue(draft) : preview.message
  }
  return ''
}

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

/** The next time slot to suggest: after the last one, two hours long; or the event's own window for the first. */
export function suggestNextSlot(event: { startsAt: number; endsAt: number } | null, slots: readonly JobSlotDraft[]): JobSlotDraft {
  const id = `slot-${Date.now().toString(36)}-${(counter++).toString(36)}`
  const last = slots[slots.length - 1]
  if (last && /^\d{2}:\d{2}$/.test(last.end)) {
    const [hours, minutes] = last.end.split(':').map(Number)
    const total = Math.min(hours * 60 + minutes + 120, 23 * 60 + 59)
    const end = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
    return { id, date: last.date, start: last.end, end: end > last.end ? end : last.end }
  }
  if (event) {
    const date = chicagoDateString(event.startsAt)
    const clock = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
    const sameDay = chicagoDateString(event.endsAt) === date
    return { id, date, start: clock(event.startsAt), end: sameDay ? clock(event.endsAt) : '23:00' }
  }
  return { id, date: '', start: '', end: '' }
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
