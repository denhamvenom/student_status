// Words and rules for the event page's Attendance line and its Change dialog. Pure, so they are tested without a screen.
// "Required" here is required attendance (convex/requiredMeetings.ts), not required signup.
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import { SHORT_LATER_WARNING, shortMeetingWarning } from '../../../shared/short-meetings'
import { operationsText } from '../../lib/operations-copy'
import { audienceCopy } from '../event-setup/audience/audience-copy'

export type RequiredDetails = NonNullable<FunctionReturnType<typeof api.requiredMeetings.forEvent>>
export type RequiredScope = FunctionArgs<typeof api.requiredMeetings.setForEvent>['scope']
export type ScopeCounts = RequiredDetails['thisMeeting']
export type ChoiceJob = NonNullable<RequiredDetails['job']>
/** A change listed on the Attendance page. */
export type UnfinishedJob = FunctionReturnType<typeof api.requiredMeetings.unfinishedChanges>[number]
export type ChangeStep = 'choice' | 'which' | 'check'

/** As the server's (convex/requiredMeetings.ts): a running change that hasn't moved for this long was interrupted. */
export const STALLED_AFTER = 2 * 60_000
/** A finished change is still reported this long after, so it can be seen after a reload. */
export const SHOW_FINISHED_FOR = 10 * 60_000

const word = (required: boolean) => required ? 'Required' : 'Not required'
const meetings = (count: number) => `${count} meeting${count === 1 ? '' : 's'}`
const USUAL_DAY = 'Tuesday, or Monday from kickoff'

export const requiredChoiceCopy = {
  label: 'Attendance',
  word,
  change: 'Change',
  changeName: 'Change attendance',
  title: 'Change attendance',
  steps: { choice: 'Required or not?', which: 'Which meetings?', check: 'Check the change' } satisfies Record<ChangeStep, string>,
  choices: {
    required: { label: 'Required', helper: 'Counts toward required attendance and the 80% goal.' },
    notRequired: { label: 'Not required', helper: "Doesn't count toward required attendance." },
  },
  scopeLegend: 'Which meetings should change?',
  scopes: {
    this: audienceCopy.series.thisOnly.label,
    thisAndLater: audienceCopy.series.future.label,
    series: 'Every meeting in the series',
  } satisfies Record<RequiredScope, string>,
  cannotChoose: "Can't be Required. See why below.",
  unchanged: "Clock times and signups don't change, and nobody gets a notice.",
  continue: 'Continue',
  save: 'Save',
  saving: 'Saving…',
  close: 'Close',
  saveFailed: 'The change was not saved. Select Save to try again.',
  savedOne: (required: boolean) => `Saved. This meeting is ${word(required)}.`,
  savedSeries: (required: boolean) => `Saved. Meetings added to the series later will be ${word(required)}.`,
  progressName: 'Meetings done',
  tryAgain: 'Try again',
  trying: 'Trying again…',
  retryFailed: "That didn't work. Select Try again.",
} as const

/** The one sentence under Required or Not required: what it means and, when no one has chosen, why. */
export function meaningSentence({ required, choice, decidedBy }: Pick<RequiredDetails, 'required' | 'choice' | 'decidedBy'>): string {
  const meaning = required ? 'It counts toward required attendance and the 80% goal' : "It doesn't count toward required attendance"
  if (choice !== null) return `${meaning}.`
  if (decidedBy === 'notOnTeamCalendar') return `${meaning}, because a meeting that isn't on Team Calendar starts as Not required.`
  if (decidedBy !== 'weekday') return `${meaning}.`
  return required
    ? `It counts toward required attendance because it is on the usual meeting day (${USUAL_DAY}).`
    : `${meaning}, because only the usual meeting day (${USUAL_DAY}) is Required on its own.`
}

/** The lines under the value. A canceled or never-opened meeting only says why it never counts. */
export function lineSentences(details: RequiredDetails): string[] {
  const reason = details.required ? null : details.thisMeeting.requiredBlocker
  if (reason && details.decidedBy === 'doesNotCount') return [reason]
  return reason ? [meaningSentence(details), reason] : [meaningSentence(details)]
}

export function countsFor(details: RequiredDetails, scope: RequiredScope): ScopeCounts | null {
  return scope === 'this' ? details.thisMeeting : scope === 'thisAndLater' ? details.thisAndLater : details.series
}

export const scopesFor = (details: RequiredDetails) => (['this', 'thisAndLater', 'series'] as const)
  .flatMap(scope => { const counts = countsFor(details, scope); return counts ? [{ scope, counts }] : [] })

export const unfinished = (job: ChoiceJob | null) => job !== null && job.state !== 'complete'

/** Whether there is anything the Change button could do. A canceled or Outreach meeting on its own has nothing. */
export function offersChange(details: RequiredDetails): boolean {
  return details.canChange && (unfinished(details.job) || scopesFor(details).some(({ counts }) => counts.requiredBlocker === null || counts.toNotRequired > 0))
}

/** The dialog's steps: "Which meetings?" only for a repeating meeting. */
export function stepsFor(details: RequiredDetails): ChangeStep[] {
  const repeating = details.thisAndLater !== null || details.series !== null || details.seriesBlocker !== null
  return repeating ? ['choice', 'which', 'check'] : ['choice', 'check']
}

/** Why Required can't be chosen at all, or null when at least one scope takes it. */
export function requiredUnavailable(details: RequiredDetails): string | null {
  return scopesFor(details).every(({ counts }) => counts.requiredBlocker !== null) ? details.thisMeeting.requiredBlocker : null
}

export const blocked = (counts: ScopeCounts, required: boolean) => required && counts.requiredBlocker !== null

/** The scope to show: the chosen one while it can be, else the first that can. */
export function pickScope(details: RequiredDetails, required: boolean, chosen: RequiredScope | null): RequiredScope {
  const open = scopesFor(details).filter(({ counts }) => !blocked(counts, required))
  return open.find(({ scope }) => scope === chosen)?.scope ?? open[0]?.scope ?? 'this'
}

export function changesIn(counts: ScopeCounts, required: boolean): { count: number; held: number } {
  return required ? { count: counts.toRequired, held: counts.toRequiredHeld } : { count: counts.toNotRequired, held: counts.toNotRequiredHeld }
}

/** Whether meetings the series still adds would get something else than they will now. */
const laterDiffers = (details: RequiredDetails, required: boolean, scope: RequiredScope) => scope !== 'this' && details.later !== null && details.later.choice !== required

/** "November 10, 2026" for a YYYY-MM-DD date. */
const longDate = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })

/** The meetings an earlier "This and all future meetings" edit split off, which no choice here reaches. Without `scope`: all of them. */
export function splitText({ splitBefore, splitAfter }: RequiredDetails, scope: RequiredScope = 'series'): string[] {
  const line = (date: string, which: string) => `This series was split on ${longDate(date)}. Meetings ${which} are a separate series and don't change here. To change them, open an upcoming one. For ones already held, go to Attendance, then Required meetings.`
  return [
    ...(splitBefore && scope === 'series' ? [line(splitBefore, 'before that day')] : []),
    ...(splitAfter && scope !== 'this' ? [line(splitAfter, 'from that day on')] : []),
  ]
}

/** Under each choice of meetings: how many would change, and how many of those were already held. */
export function changeCountText(details: RequiredDetails, required: boolean, scope: RequiredScope): string {
  const { count, held } = changesIn(countsFor(details, scope) ?? details.thisMeeting, required)
  if (!count) return laterDiffers(details, required, scope) ? 'Only meetings added later would change.' : 'No meeting would change.'
  const total = `${meetings(count)} would change.`
  if (count === 1) return `${total} ${held ? 'It has already started.' : "It hasn't been held yet."}`
  if (!held) return `${total} None were held yet.`
  if (held === count) return `${total} All were already held.`
  return `${total} ${held} ${held === 1 ? 'was' : 'were'} already held.`
}

/** Save is offered when a meeting would count differently, now or once it is added, or when it would stop an unfinished change from finishing. */
export function canSave(details: RequiredDetails, required: boolean, scope: RequiredScope): boolean {
  const counts = countsFor(details, scope)
  return details.canChange && !!counts && !blocked(counts, required) && (changesIn(counts, required).count > 0 || laterDiffers(details, required, scope) || unfinished(details.job))
}

function nothingText(details: RequiredDetails, required: boolean, scope: RequiredScope, counts: ScopeCounts): string {
  if (scope === 'this') {
    if (details.state === 'canceled' || details.state === 'notHeld') return "Nothing would change. This meeting was canceled or never opened, so it doesn't count."
    return `Nothing would change. This meeting already counts as ${word(required)}.`
  }
  if (!counts.meetings) return 'Nothing would change. None of these meetings count.'
  if (required && counts.cannotBeRequired) return 'Nothing would change. Every meeting that can be Required already is.'
  return `Nothing would change. ${counts.meetings === 1 ? 'The meeting already counts' : `All ${counts.meetings} meetings already count`} as ${word(required)}.`
}

/** The check step: what saving does, or that there is nothing to save. */
export function checkText(details: RequiredDetails, required: boolean, scope: RequiredScope): string[] {
  const counts = countsFor(details, scope)
  if (!counts) return []
  if (!canSave(details, required, scope)) return [nothingText(details, required, scope, counts), ...splitText(details, scope)]
  const { count, held } = changesIn(counts, required)
  const left = required && scope !== 'this' && counts.cannotBeRequired
    ? [`${meetings(counts.cannotBeRequired)} can't be Required (Outreach, or only for some people), so ${counts.cannotBeRequired === 1 ? 'it stays' : 'they stay'} Not required.`]
    : []
  const effect = !count && laterDiffers(details, required, scope)
    ? `Only meetings added to the series later are affected: they will be ${word(required)}. No meeting there now changes.${unfinished(details.job) ? ' The unfinished change stops for the meetings you chose.' : ''}`
    : effectText(required, scope, count, held)
  return [effect, ...(required ? shortWarning(details, scope, counts) : operationsText.requiredMeetings.oneWay(counts.oneWay, count)), requiredChoiceCopy.unchanged, ...left, ...splitText(details, scope)]
}

/** Said before meetings planned for an hour or less become Required. */
function shortWarning(details: RequiredDetails, scope: RequiredScope, counts: ScopeCounts): string[] {
  const warning = shortMeetingWarning(counts.toRequiredShort ?? 0, counts.toRequired)
  return warning ? [warning] : laterDiffers(details, true, scope) && details.later?.short ? [SHORT_LATER_WARNING] : []
}

function effectText(required: boolean, scope: RequiredScope, count: number, held: number): string {
  if (!count) return 'No meeting counts differently, and the unfinished change stops for the meetings you chose.'
  if (scope === 'this') {
    if (held) return required
      ? "Students who weren't there, or were there less than 1 hour, will be marked down as missing this meeting. Students there at least 1 hour get credit."
      : 'Students who missed this meeting are no longer marked down, and students who came lose their required attendance credit for it.'
    return required ? 'This meeting will count toward required attendance for every student.' : "This meeting won't count toward required attendance for any student."
  }
  const all = `${meetings(count)} will change to ${word(required)} for every student, and meetings added to the series later will be ${word(required)} too. This changes students' attendance percentages.`
  if (!held) return all
  const those = held === count ? (held === 1 ? 'It was already held' : 'All were already held') : `${held} ${held === 1 ? 'was' : 'were'} already held`
  return `${all} ${those}: ${required ? 'students absent or there less than 1 hour are marked down, and students there at least 1 hour get credit.' : 'students who missed are no longer marked down, and students who came lose that credit.'}`
}

export type JobNotice =
  | { kind: 'running'; text: string }
  | { kind: 'stopped'; text: string; retry: boolean }
  | { kind: 'finished'; text: string }

/**
 * What to say about the latest change to a series. `now`: this device's clock, to notice one that stopped without
 * saying so. The server's canRetry was true only when it answered, so it isn't used here.
 * `name`: the series, where the screen doesn't already say it.
 * `coach`: who can try again. `seen`: this screen saw it unfinished, so its end is reported however long it took.
 */
export function jobNotice(job: ChoiceJob | null, { now, coach, seen, name }: { now: number; coach: boolean; seen: boolean; name?: string | null }): JobNotice | null {
  if (!job) return null
  const progress = `${job.done} of ${meetings(job.total)} done`
  if (job.state === 'complete') {
    if (!seen && now - job.updatedAt > SHOW_FINISHED_FOR) return null
    const changed = job.changed ? `${meetings(job.changed)} changed to ${word(job.required)}.` : 'No meeting needed to change.'
    const left = job.skipped ? ` ${meetings(job.skipped)} ${job.skipped === 1 ? 'was left as it was' : 'were left as they were'}.` : ''
    return { kind: 'finished', text: `Saved. ${changed}${left}` }
  }
  if (job.state === 'running' && now - job.updatedAt <= STALLED_AFTER) return { kind: 'running', text: `Changing ${name ? `“${name}”` : 'meetings'} to ${word(job.required)}: ${progress}.` }
  const stopped = `The change${name ? ` of “${name}”` : ''} to ${word(job.required)} stopped: ${progress}.`
  if (!coach) return { kind: 'stopped', text: `${stopped} A Coach can try again.`, retry: false }
  return { kind: 'stopped', text: `${stopped} ${job.error ?? 'Select Try again to finish.'}`, retry: true }
}
