import { chicagoDateString, TEAM_TIME_ZONE } from '../../../shared/chicago-time'
import { cappedLabel, coachHomeCopy } from '@/copy/coach-home-copy'
import { eventTypeLabel } from '@/lib/event-copy'
import { noSignups } from '@/lib/tablet-meeting'
import { ASSISTANT_KEYS_PATH } from '../../../shared/assistant-keys'
import { formatMoney, formatShortDate, initialsOf } from '../student-home/format'
import { paramForWindow, SHOW_PARAM } from '../volunteer/staff/openSpots'
import type { ComingUpEvent, CoachSummary, FormsDueEvent, Loadable, PinnedData, TeamMoneyData, VolunteerItem, WhoIsHereData } from './contract'

const copy = coachHomeCopy

/** The VenomTime app is its own site (port 5174 in development). */
const VENOM_TIME_URL = import.meta.env.DEV ? 'http://localhost:5174' : 'https://timeclock.team8044.org'

/** Where every row and button goes: routes that exist in LiveApp, and VenomTime for its own calendar. */
export const links = {
  joinRequests: '/enroll',
  /** Join requests has a Bulk Invite tab that holds the account connection requests; ?tab=bulk opens it. */
  connectionRequests: '/enroll?tab=bulk',
  /** Corrections are the last section of Users & Roles; the hash brings them into view. */
  profileCorrections: '/adults#profile-corrections',
  /** The roster on Team shows each student's FIRST registration state. */
  firstRegistrations: '/team',
  /** The sign-ups section of the soonest event with someone waiting; a repeating meeting's card on Events doesn't say who is. */
  signupsToApprove: (eventId: string | null) => (eventId ? `/events/${eventId}#event-participants` : '/events'),
  withdrawals: '/withdrawals',
  assistantRequests: ASSISTANT_KEYS_PATH,
  /** Event readiness lists each student's permission forms; ?event= opens it on that event. */
  readiness: '/readiness',
  eventReadiness: (eventId: string) => `/readiness?event=${eventId}`,
  events: '/events',
  newEvent: '/events/new',
  event: (eventId: string) => `/events/${eventId}`,
  eventTeamCalendar: (eventId: string) => `/events/${eventId}#team-calendar`,
  eventVolunteers: (eventId: string) => `/events/${eventId}#event-volunteers`,
  /** The Volunteers page on All upcoming, so its rows match the open spots counted here. */
  openSpots: `/volunteer-lists?${SHOW_PARAM}=${paramForWindow('upcoming')}`,
  newVolunteerList: '/volunteer-lists/new',
  volunteerList: (jobId: string) => `/volunteer-lists/${jobId}`,
  attendance: '/attendance',
  venomTime: VENOM_TIME_URL,
  money: '/finances',
  announcements: '/announcements',
  season: '/season',
} as const

// ---------- Dates (every date is shown in the team's time zone) ----------

const DAY_MS = 86_400_000
const dayOf = (epoch: number) => Date.parse(`${chicagoDateString(epoch)}T00:00:00Z`) / DAY_MS
const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: TEAM_TIME_ZONE, ...options })
const timeFormat = part({ hour: 'numeric', minute: '2-digit' })
const weekdayFormat = part({ weekday: 'short' })
const dayFormat = part({ day: 'numeric' })
const monthFormat = part({ month: 'short' })
const hourFormat = part({ hour: 'numeric', hour12: false })

/** Whole Chicago calendar days from `now` to `epoch` (0 = today). */
export const daysUntil = (epoch: number, now: number) => dayOf(epoch) - dayOf(now)

/** "10:00 AM". */
export const formatTime = (epoch: number) => timeFormat.format(epoch)

/** "Sat", "19" and "Dec" for the date block of an event row. */
export const dateBlock = (epoch: number) => ({ weekday: weekdayFormat.format(epoch), day: dayFormat.format(epoch), month: monthFormat.format(epoch) })

/** "May 1" from a "YYYY-MM-DD" date with no time. */
export function formatPlanDate(isoDate: string) {
  const [year, month, day] = isoDate.split('-').map(Number)
  if (!year || !month || !day) return ''
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(Date.UTC(year, month - 1, day, 12))
}

export function dayPart(now: number): 'morning' | 'afternoon' | 'evening' {
  const hour = Number(hourFormat.format(now)) % 24
  return hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'
}

/** "Coach Rivera" from "Alex Rivera" or "Coach Rivera"; just "Coach" when there is no name. */
export function greetingName(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (/^coach$/i.test(words[0] ?? '')) words.shift()
  return words.length === 0 ? 'Coach' : `Coach ${words[words.length - 1]}`
}

export const greetingLine = (now: number, name: string) => copy.greeting(formatShortDate(now), dayPart(now), greetingName(name))

// ---------- Urgency ----------

export type Urgency = 'red' | 'gold' | 'neutral'

/** Red within 7 days, gold 8 to 14 days, neutral beyond. */
export const urgencyOf = (days: number): Urgency => (days <= 7 ? 'red' : days <= 14 ? 'gold' : 'neutral')

export type ChipTone = 'urgent' | 'warning' | 'success' | 'calm'

/** The red budget: the permission-forms plan for Needs you and the one red chip on Coming up. */
export type FormsPlan = {
  /** The single red card: events within 7 days with forms missing, combined when there are two or more. null when none. */
  urgent: { events: FormsDueEvent[]; missing: number; soonest: FormsDueEvent; days: number } | null
  /** Events 8 to 14 days away with forms missing, soonest first: one gold row each. */
  gold: { event: FormsDueEvent; days: number }[]
  /** The only event whose chip in Coming up is red. */
  redEventId: string | null
}

export function formsPlan(events: readonly FormsDueEvent[], now: number): FormsPlan {
  const blocked = events.filter(event => event.forms.missing > 0).map(event => ({ event, days: daysUntil(event.startsAt, now) })).sort((a, b) => a.event.startsAt - b.event.startsAt)
  const red = blocked.filter(item => urgencyOf(item.days) === 'red')
  const gold = blocked.filter(item => urgencyOf(item.days) === 'gold')
  const urgent = red.length === 0 ? null : { events: red.map(item => item.event), missing: red.reduce((sum, item) => sum + item.event.forms.missing, 0), soonest: red[0].event, days: red[0].days }
  return { urgent, gold, redEventId: urgent ? urgent.soonest.eventId : null }
}

// ---------- Needs you ----------

export type NeedsIcon = 'join' | 'withdrawal' | 'connection' | 'signup' | 'correction' | 'assistant' | 'notice' | 'calendar' | 'clock' | 'alert' | 'forms'
/** `external` rows leave Venom Status (VenomTime), so they are a plain link. */
export type NeedsRow = { key: string; icon: NeedsIcon; text: string; to: string; badge: { tone: ChipTone; text: string } | null; external?: boolean }
export type UrgentCard = { badge: string; title: string; fact: string | null; action: string; label: string; to: string }

export function urgentCard(plan: FormsPlan): UrgentCard | null {
  const { urgent } = plan
  if (!urgent) return null
  const single = urgent.events.length === 1
  const where = single ? copy.needs.eventWhen(urgent.soonest.name, formatShortDate(urgent.soonest.startsAt)) : copy.needs.eventsSoon(urgent.events.length)
  const title = copy.needs.formsMissing(urgent.missing, where)
  // The fact line needs one event's totals.
  const fact = single ? copy.needs.turnedIn(urgent.soonest.forms.turnedIn, urgent.soonest.forms.total) : null
  const badge = copy.needs.dayBadge(urgent.days)
  const action = single ? copy.needs.seeMissing : copy.needs.seeMissingFor(urgent.soonest.name)
  return { badge, title, fact, action, label: copy.needs.urgentLabel(title, badge, fact, action), to: links.eventReadiness(urgent.soonest.eventId) }
}

/** `money` says why nothing can be called caught up yet: team money is still loading or did not load. */
export type NeedsView = { urgent: UrgentCard | null; rows: NeedsRow[]; allClear: boolean; money: 'loading' | 'error' | null }

/** Needs you: the red card, then gold forms rows (first), then one count row per kind that is not zero. */
export function needsView(summary: CoachSummary, money: Loadable<TeamMoneyData>, now: number): NeedsView {
  const needs = summary.needsYou
  // While online signing is off parents can't sign, so forms are left out. A Coach may still have a signed form to review or a paper one to record; Home shows neither.
  const forms = summary.signingPaused ? { events: [], more: false } : needs.formsDue
  const plan = formsPlan(forms.events, now)
  const rows: NeedsRow[] = plan.gold.map(({ event, days }) => ({
    key: `forms-${event.eventId}`, icon: 'forms' as const, to: links.eventReadiness(event.eventId),
    text: copy.needs.formsMissing(event.forms.missing, copy.needs.eventWhen(event.name, formatShortDate(event.startsAt))),
    badge: { tone: 'warning' as const, text: copy.needs.dayBadge(days) },
  }))
  const unchecked = copy.needs.unchecked
  /** A row per kind that has something waiting. Zero with `capped` means not everything was read, which gets a row too. */
  const count = (key: string, icon: NeedsIcon, value: { count: number; capped: boolean }, text: (count: number, capped: boolean) => string, unread: string, to: string) => {
    if (value.count > 0 || value.capped) rows.push({ key, icon, text: value.count > 0 ? text(value.count, value.capped) : unread, to, badge: null })
  }
  if (forms.more) rows.push({ key: 'more-forms', icon: 'forms', text: copy.needs.moreForms, to: links.readiness, badge: null })
  const signups = needs.signupsToApprove
  count('signups', 'signup', signups, (n, capped) => copy.needs.signups(n, capped, signups.eventName), unchecked.signups, links.signupsToApprove(signups.eventId))
  count('join', 'join', needs.joinRequests, copy.needs.join, unchecked.join, links.joinRequests)
  count('withdrawals', 'withdrawal', needs.withdrawalRequests, copy.needs.withdrawals, unchecked.withdrawals, links.withdrawals)
  count('connections', 'connection', needs.connectionRequests, copy.needs.connections, unchecked.connections, links.connectionRequests)
  count('first', 'signup', needs.firstRegistrations, copy.needs.firstRegistrations, unchecked.firstRegistrations, links.firstRegistrations)
  count('corrections', 'correction', needs.profileCorrections, copy.needs.corrections, unchecked.corrections, links.profileCorrections)
  count('assistant', 'assistant', needs.assistantRequests, copy.needs.assistant, unchecked.assistant, links.assistantRequests)
  count('leave', 'notice', needs.wholeTeamLeaveNotices, copy.needs.leaveNotices, unchecked.leaveNotices, links.withdrawals)
  const sync = needs.calendarSyncProblems
  count('calendar', 'calendar', { count: sync.count, capped: sync.more }, copy.needs.calendar, unchecked.calendar, links.events)
  if (needs.timeclockCalendarStale) rows.push({ key: 'venomtime-calendar', icon: 'clock', text: copy.needs.venomTimeCalendar, to: links.venomTime, badge: null, external: true })
  // Team money's "failed" state is what says some student accounts need a Coach's review.
  const unknown = money === undefined ? 'loading' : money instanceof Error ? 'error' : null
  if (money !== undefined && !(money instanceof Error) && money.state === 'failed') rows.push({ key: 'money', icon: 'alert', text: copy.needs.moneyAccounts, to: links.money, badge: null })
  const urgent = urgentCard(plan)
  return { urgent, rows, allClear: urgent === null && rows.length === 0 && unknown === null, money: unknown }
}

/** Splits "2 join requests to review" into the count ("2", "100+") and the rest, so the count can be bold. null when no count leads. */
export function splitLead(text: string): { lead: string; rest: string } | null {
  const match = /^(\d+\+?)( .*)$/.exec(text)
  return match ? { lead: match[1], rest: match[2] } : null
}

// ---------- Coming up ----------

export type EventChip = { key: string; tone: ChipTone; text: string; icon: 'forms' | 'check' | 'seats' | 'rooms' | null }
export type EventDetails = {
  meter: { pct: number; label: string } | null
  chips: EventChip[]
  volunteers: { text: string; to: string } | null
}
export type EventRow = {
  key: string; to: string; title: string; date: ReturnType<typeof dateBlock>; meta: string; chips: EventChip[]; details: EventDetails | null; detailsLabel: string
}

/** The forms chip's color follows the window; within 7 days only the soonest blocked event's chip is red and the rest are gold. */
export function formsChipTone(days: number, eventId: string, plan: FormsPlan): ChipTone {
  const urgency = urgencyOf(days)
  if (urgency === 'red') return plan.redEventId === eventId ? 'urgent' : 'warning'
  return urgency === 'gold' ? 'warning' : 'calm'
}

export const percent = (filled: number, capacity: number) => (capacity > 0 ? Math.max(0, Math.min(100, Math.round((filled / capacity) * 100))) : 0)

export function eventRow(event: ComingUpEvent, now: number, plan: FormsPlan, paused: boolean): EventRow {
  const days = daysUntil(event.startsAt, now)
  const meta = [eventTypeLabel(event.type), formatTime(event.startsAt), event.location, event.repeats ? copy.comingUp.repeats : null].filter((item): item is string => !!item).join(' · ')
  // A meeting started on VenomTime asks for no sign-up, so "0 signed up" would only look like a problem.
  const chips: EventChip[] = noSignups(event) && event.signedUp === 0 ? [] : [{ key: 'signed', tone: 'calm', text: copy.comingUp.signedUp(event.signedUp), icon: null }]
  const missing = event.forms?.missing ?? 0
  // Paused forms can't be turned in yet, so their chip raises no alarm however close the event is.
  if (event.forms && missing > 0) chips.push({ key: 'forms', tone: paused ? 'calm' : formsChipTone(days, event.eventId, plan), text: copy.comingUp.formsChip(missing, paused), icon: 'forms' })
  let details: EventDetails | null = null
  if (urgencyOf(days) === 'red') {
    const meter = event.forms && event.forms.total > 0 && !paused ? { pct: percent(event.forms.turnedIn, event.forms.total), label: copy.comingUp.formsMeter(event.forms.turnedIn, event.forms.total) } : null
    const extra: EventChip[] = []
    const { transport } = event
    if (transport?.state === 'ready') extra.push({ key: 'drivers', tone: 'success', text: copy.comingUp.driversSet, icon: 'check' })
    if (transport?.state === 'open') extra.push({ key: 'seats', tone: 'calm', text: transport.seatsNeeded > 0 ? copy.comingUp.seatsNeeded(transport.seatsNeeded) : copy.comingUp.transportNotReady, icon: 'seats' })
    if (event.rooms === 'notFinal') extra.push({ key: 'rooms', tone: 'calm', text: copy.comingUp.roomsNotFinal, icon: 'rooms' })
    const volunteers = event.volunteerSpots ? { text: copy.comingUp.volunteerSpots(event.volunteerSpots.filled, event.volunteerSpots.capacity), to: links.eventVolunteers(event.eventId) } : null
    if (meter || extra.length || volunteers) details = { meter, chips: extra, volunteers }
  }
  return { key: event.eventId, to: links.event(event.eventId), title: event.name, date: dateBlock(event.startsAt), meta, chips, details, detailsLabel: copy.comingUp.detailsLabel(event.name) }
}

// ---------- Volunteer needs ----------

export type VolunteerRow = { key: string; to: string; title: string; nextSpot: string; pct: number; full: boolean; label: string; badge: string | null }

export function volunteerRow(item: VolunteerItem, now: number): VolunteerRow {
  const days = daysUntil(item.nextSpotStartsAt, now)
  const underHalf = item.capacity > 0 && item.filled * 2 < item.capacity
  return {
    key: item.jobId,
    to: item.kind === 'eventJob' && item.eventId !== null ? links.eventVolunteers(item.eventId) : links.volunteerList(item.jobId),
    title: item.kind === 'eventJob' && item.eventName ? copy.volunteers.eventJob(item.name, item.eventName) : item.name,
    nextSpot: copy.volunteers.nextSpot(formatShortDate(item.nextSpotStartsAt)),
    pct: percent(item.filled, item.capacity), full: item.capacity > 0 && item.filled >= item.capacity, label: copy.volunteers.filled(item.filled, item.capacity),
    badge: underHalf && days <= 3 ? copy.volunteers.startsIn(days) : null,
  }
}

// ---------- Who's here now ----------

/** "Avery P." from "Avery Parker"; a name that is already short stays as it is. */
export function shortName(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length < 2) return words[0] ?? ''
  const last = Array.from(words[words.length - 1].replace(/[^\p{L}\p{N}]/gu, ''))[0]
  return last ? `${words[0]} ${last.toUpperCase()}.` : words[0]
}

export const HERE_AVATARS = 5

export type HereView = { count: number; avatars: { initials: string; name: string }[]; more: string | null; label: string; firstClockIn: string | null }

export function hereView(data: WhoIsHereData): HereView {
  const shown = data.students.slice(0, HERE_AVATARS).map(student => shortName(student.displayName))
  const more = Math.max(0, data.count - shown.length)
  return {
    count: data.count, more: more > 0 ? copy.here.more(more, data.truncated) : null,
    avatars: shown.map(name => ({ name, initials: initialsOf(name) })),
    label: copy.here.label(data.count, data.truncated, shown, more),
    firstClockIn: data.firstClockInAt === null ? null : copy.here.firstClockIn(formatTime(data.firstClockInAt)),
  }
}

// ---------- Team money and the summary row ----------

export type MoneyView =
  | { kind: 'loading' } | { kind: 'error' } | { kind: 'updating' } | { kind: 'failed' }
  | { kind: 'ready'; raised: string | null; travelTeam: string; updated: string | null; due: string }

export function moneyView(data: Loadable<TeamMoneyData>): MoneyView {
  if (data === undefined) return { kind: 'loading' }
  if (data instanceof Error) return { kind: 'error' }
  if (data.state === 'failed') return { kind: 'failed' }
  const { finance } = data
  // The server's type allows no totals outside "updating" too; without them there is nothing to show yet.
  if (data.state === 'updating' || !finance) return { kind: 'updating' }
  return {
    kind: 'ready', raised: finance.raisedCents === null ? null : formatMoney(finance.raisedCents), travelTeam: copy.money.students(data.travelTeamStudents),
    updated: finance.updatedAt === null ? null : copy.money.updated(formatTime(finance.updatedAt)), due: formatMoney(finance.dueCents),
  }
}

/** `spoken` replaces a "—" or "…" value for screen readers. */
export type SummaryCell = { key: 'here' | 'money' | 'spots'; value: string; spoken: string | null; label: string; to: string }

export function summaryCells(here: Loadable<WhoIsHereData>, money: Loadable<TeamMoneyData>, summary: Loadable<CoachSummary>): SummaryCell[] {
  const s = copy.summary
  const shown = <T,>(data: Loadable<T>, read: (loaded: T) => { n: number; capped: boolean }) => {
    if (data === undefined) return { value: s.loadingValue, n: 0, capped: false }
    if (data instanceof Error) return { value: s.unavailable, n: 0, capped: false }
    const { n, capped } = read(data)
    return { value: cappedLabel(n, capped), n, capped }
  }
  const students = shown(here, data => ({ n: data.count, capped: data.truncated }))
  const spots = shown(summary, data => ({ n: data.volunteerNeeds.openSpots, capped: data.volunteerNeeds.more }))
  const m = moneyView(money)
  const moneyValue = m.kind === 'loading' ? s.loadingValue : m.kind === 'updating' ? s.updating : m.kind === 'ready' ? m.due : s.unavailable
  const cell = (key: SummaryCell['key'], value: string, label: string, to: string): SummaryCell => ({
    key, value, label, to, spoken: value === s.loadingValue ? s.loadingLabel : value === s.unavailable ? s.unavailableLabel : null,
  })
  return [
    cell('here', students.value, s.clockedIn(students.n, students.capped), links.attendance),
    cell('money', moneyValue, s.balanceDue, links.money),
    cell('spots', spots.value, s.spotsOpen(spots.n, spots.capped), links.openSpots),
  ]
}

// ---------- Pinned and key dates ----------

export type PinnedRow = { id: string; urgent: boolean; title: string; first: string | null; by: string }
const firstLine = (body: string) => body.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? ''
export const MAX_PINNED_ROWS = 3

/** At most three pinned messages whose Show until has not passed; urgent ones first, then newest. */
export function pinnedRows(pinned: PinnedData, now: number): PinnedRow[] {
  return pinned
    .filter(message => message.showUntil === null || message.showUntil > now)
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.pinnedAt - a.pinnedAt)
    .slice(0, MAX_PINNED_ROWS)
    .map(message => {
      const line = firstLine(message.body)
      const title = message.title?.trim()
      return { id: message.id, urgent: message.urgent, title: title || line, first: title && line ? line : null, by: copy.pinned.by(message.authorName) }
    })
}

export type KeyDateRow = { key: string; label: string; title: string; when: string; to: string }

const KICKOFF_NAME = /kick[\s-]?off/i

/** Kickoff and the next competition, only when their date is known, still ahead and not already one of the Coming up events. */
export function keyDateRows(keyDates: CoachSummary['keyDates'], comingUp: readonly ComingUpEvent[], now: number): KeyDateRow[] {
  const rows: KeyDateRow[] = []
  const listed = new Set(comingUp.map(event => event.eventId as string))
  if (keyDates.kickoffAt !== null) {
    const kickoffAt = keyDates.kickoffAt
    const days = daysUntil(kickoffAt, now)
    const inComingUp = comingUp.some(event => daysUntil(event.startsAt, kickoffAt) === 0 && KICKOFF_NAME.test(event.name))
    // Events, not Season: the Season page only shows the next season's kickoff.
    if (days >= 0 && !inComingUp) rows.push({ key: 'kickoff', label: copy.pinned.buildSeason, title: copy.pinned.kickoff, when: copy.pinned.keyDateWhen(formatShortDate(kickoffAt), days), to: links.events })
  }
  const next = keyDates.nextCompetition
  if (next && !listed.has(next.eventId)) rows.push({ key: 'competition', label: copy.pinned.nextCompetition, title: next.name, when: copy.pinned.keyDateWhen(formatShortDate(next.startsAt), daysUntil(next.startsAt, now)), to: links.event(next.eventId) })
  return rows
}

// ---------- Season reminders ----------

export type ReminderRow = { key: string; icon: 'refresh' | 'calendar'; title: string; detail: string | null; to: string }

export function reminderRows(reminders: CoachSummary['seasonReminders'], kickoffAt: number | null, now: number): ReminderRow[] {
  const rows: ReminderRow[] = []
  const r = copy.reminders
  switch (reminders.attendanceRecalc) {
    case 'running': rows.push({ key: 'recalc', icon: 'refresh', title: r.running, detail: r.runningDetail, to: links.attendance }); break
    case 'failed': rows.push({ key: 'recalc', icon: 'refresh', title: r.failed, detail: r.failedDetail(copy.pages.attendance), to: links.attendance }); break
    case 'uninitialized': {
      const ahead = kickoffAt !== null && daysUntil(kickoffAt, now) >= 0 ? kickoffAt : null
      rows.push(ahead === null
        ? { key: 'recalc', icon: 'refresh', title: r.recalculate, detail: r.on(copy.pages.attendance), to: links.attendance }
        : { key: 'recalc', icon: 'refresh', title: r.recalculateBeforeKickoff, detail: r.before(formatShortDate(ahead), copy.pages.attendance), to: links.attendance })
      break
    }
    case 'complete': break
  }
  const plan = reminders.nextSeasonPlan
  if (plan === null || plan.state === 'cancelled') rows.push({ key: 'plan', icon: 'calendar', title: r.plan, detail: null, to: links.season })
  else if (plan.state !== 'complete') rows.push({ key: 'plan', icon: 'calendar', title: r.review, detail: plan.targetStartDate ? r.starts(formatPlanDate(plan.targetStartDate)) : null, to: links.season })
  return rows
}
