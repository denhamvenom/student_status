// Rules for the subteam attendance screens. Pure, so they are tested without a screen.
import { AUDIENCE_GROUPS } from '../../../convex/lib/eventAudienceRules'
import { isShortMeeting, shortMeetingWarning } from '../../../shared/short-meetings'
import { subteamCopy as copy } from './copy'

export type ReportState = 'ready' | 'updating' | 'failed'
export type Counts = { attended: number; held: number; percentage: number | null }
export type Member = Counts & { studentId: string; name: string; current: boolean }
export type SortBy = 'name' | 'percentage'

/** "Build", "Build and CAD", "Build, CAD, and Leadership". `or` is for "students who were in Build or CAD". */
export const groupList = (groups: readonly string[], type: 'conjunction' | 'disjunction' = 'conjunction') =>
  new Intl.ListFormat('en-US', { type }).format(groups)

/** What one group's line says. */
export const lineText = (group: string, counts: Counts) =>
  counts.percentage === null ? copy.lines.none(group) : `${group}: ${copy.lines.count(counts.attended, counts.held, counts.percentage)}`

/** Why no numbers are shown, or null when they can be. Numbers that leave meetings out are never shown. */
export function stateMessage(state: ReportState, words: { updating: string; failed: string }): string | null {
  return state === 'ready' ? null : words[state]
}

/** By name, or by percentage with the highest first; students with no meetings yet come last. */
export function sortMembers<T extends Member>(members: readonly T[], by: SortBy): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name)
  return [...members].sort(by === 'name' ? byName : (a, b) => (b.percentage ?? -1) - (a.percentage ?? -1) || byName(a, b))
}

export type MeetingFor = { forWhom: 'everyone' | 'subteams' | 'students' | 'mentorsOnly'; subteams: string[] }

export function whoFor(meeting: MeetingFor): string {
  if (meeting.forWhom === 'subteams') return groupList(meeting.subteams)
  return meeting.forWhom === 'students' ? copy.meetings.students : meeting.forWhom === 'mentorsOnly' ? copy.meetings.mentorsOnly : copy.meetings.wholeTeam
}

/** Why a meeting has no Change button, or null when it has one. */
export function lockedReason(meeting: { state: 'open' | 'closed' | 'cancelled'; canChooseSubteams: boolean }): string | null {
  if (meeting.canChooseSubteams) return null
  return meeting.state === 'cancelled' ? copy.meetings.canceledReason : copy.meetings.noRecordReason
}

type MeetingState = { state: 'open' | 'closed' | 'cancelled'; needsReview: boolean; short: boolean }

/** Why a meeting that was for subteams counts for nobody, or null. One still open can get more time, so it says nothing yet. */
export function shortText(meeting: MeetingFor & MeetingState & { canChooseSubteams: boolean }): string | null {
  return meeting.short && meeting.forWhom === 'subteams' && meeting.state === 'closed' && !meeting.needsReview && meeting.canChooseSubteams ? copy.meetings.short : null
}

/** What the clock corrections view says about one student's time at a subteam meeting. */
export const reviewText = (rule: { there: boolean; short: boolean }) => rule.short ? copy.meetings.short : rule.there ? copy.review.there : copy.review.notThere

/** What a person has picked so far. `wholeTeam` null: nothing yet, so nobody skips the question by accident. */
export type Choice = { wholeTeam: boolean | null; groups: string[] }

export const startingChoice = (meeting: MeetingFor): Choice =>
  meeting.forWhom === 'subteams' ? { wholeTeam: false, groups: meeting.subteams } : { wholeTeam: meeting.forWhom === 'everyone' ? true : null, groups: [] }

/** Adds or removes a group, keeping the app's order. */
export const toggleGroup = (groups: readonly string[], group: string): string[] =>
  AUDIENCE_GROUPS.filter(name => name === group ? !groups.includes(name) : groups.includes(name))

/** The groups a choice asks for (empty: the whole team), or null while it is not finished. */
export function chosen(choice: Choice): string[] | null {
  if (choice.wholeTeam === null) return null
  if (choice.wholeTeam) return []
  return choice.groups.length ? choice.groups : null
}

/** Whether saving would change anything. A meeting for specific students or Mentors has no subteams, so "Whole team" changes nothing. */
export function isChange(meeting: MeetingFor, next: string[] | null): boolean {
  if (next === null) return false
  const before = meeting.forWhom === 'subteams' ? meeting.subteams : []
  return before.join() !== next.join()
}

/** Why an answer can't be continued with, when it is finished but changes nothing. */
export const unchangedText = (meeting: MeetingFor, next: string[]) =>
  !next.length && (meeting.forWhom === 'students' || meeting.forWhom === 'mentorsOnly') ? copy.change.countsForNone : copy.change.pickDifferent

/**
 * The check step's lines. A meeting being reviewed counts for nothing until then, even once it ends. `eventFollows`: the meeting
 * has an event whose audience moves with its subteams, so the change also moves who sees it. `hasEvent` without it: the event
 * stays as it is.
 */
export function changeEffects(meeting: MeetingFor & MeetingState & { required: boolean; requiredIfWholeTeam: boolean; scheduledStart: number; scheduledEnd: number; hasEvent?: true; eventFollows?: true }, next: string[]): string[] {
  const words = copy.change
  const counts = !meeting.short ? words.willCount(groupList(next, 'disjunction')) : meeting.state === 'open' ? words.plannedShort : words.ranShort
  return [
    ...(next.length ? [counts, meeting.required ? words.stopsRequired : words.notRequired] : [words.willStop, ...(meeting.requiredIfWholeTeam ? [words.becomesRequired, ...(isShortMeeting(meeting.scheduledStart, meeting.scheduledEnd) ? [shortMeetingWarning(1, 1)] : [])] : [words.staysNotRequired])]),
    ...(meeting.needsReview ? [words.underReview] : meeting.state === 'open' && !(meeting.short && next.length) ? [words.inProgress] : []),
    ...(meeting.eventFollows ? [words.willShowTo(next.length ? groupList(next) : '')] : meeting.hasEvent ? [words.staysVisible] : []),
    words.clockTimes,
  ]
}
