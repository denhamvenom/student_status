// Words and rules for the Coach's Venom Media access screens (Adults, Parent staff access and the student record).
// The server decides what is allowed (convex/mediaAccess.ts). This file only turns what the server says about one person
// into what the screen shows: the label, the levels the Coach can pick, and a plain reason when none can be picked.
// Keep it in step with IMPLEMENTATION.md 3.2 rules 3 to 8.

export type MediaLevel = 'none' | 'editor' | 'reviewer' | 'admin'
/** What convex/mediaAccess.ts statusForPeople returns for one person. */
export type MediaStatus = { role: MediaLevel; effectiveRole: MediaLevel; revision: number }

export const mediaCopy = {
  product: 'Venom Media',
  heading: 'Venom Media',
  columnHeading: 'Venom Media access',
  coachLabel: 'Full access (Coach)',
  loading: 'Loading…',
  loadingAll: 'Loading Venom Media access…',
  checking: 'Checking Venom Media access…',
  loadFailed: 'Venom Media access could not load. Reload the page, then try again.',
  loadFailedShort: 'Could not load. Reload the page.',
  levels: { none: 'None', editor: 'Editor', reviewer: 'Reviewer', admin: 'Admin' } satisfies Record<MediaLevel, string>,
  levelHelp: {
    none: 'No access to Venom Media.',
    editor: 'Makes posts and sends them for review.',
    reviewer: 'Approves, schedules and posts.',
    admin: 'Does everything a Reviewer does, and manages accounts, templates and the tag directory.',
  } satisfies Record<MediaLevel, string>,
  studentIntro: 'Venom Media is where the team makes and posts social media content. Editor makes posts and sends them for review. Reviewer approves, schedules and posts. A student can’t be an Admin.',
  accessPrefix: 'Access:',
  chooseIntro: 'Choose what this person can do in Venom Media.',
  change: 'Change',
  choose: 'Venom Media access',
  reason: 'Reason for change',
  cancel: 'Cancel',
  save: 'Save access',
  giveAgain: 'Give again',
  saving: 'Saving…',
  savedFor: (name: string) => `Venom Media access saved for ${name}.`,
  failed: 'Venom Media access could not be saved. Reload the page, then try again.',
  studentNotAdmin: 'Students can be an Editor or Reviewer, not an Admin. Choose another level.',
  coachMessage: 'Coaches always have full access to Venom Media. It cannot be changed here.',
  // The three "ends by itself" notes share one form: "Their access ends …. Come back here to give it again."
  mentorEnds: 'Their access ends if you change their account or access with Edit access. Come back here to give it again.',
  parentEnds: 'Their access ends when a new season starts, and if you change their staff access. Come back here to give it again.',
  studentEnds: 'Their access ends when a new season starts, and if they leave the current roster. Come back here to give it again.',
  // The notice after an Edit access save leads with the ending, then says the save worked, so it reads as one piece of news.
  endedNotice: (name: string) => `Saved. Venom Media access ended for ${name}.`,
  // Shown instead of endedNotice when Save was pressed before the access could be checked, so nobody knows yet.
  mayHaveEndedNotice: (name: string) => `Saved. Venom Media access may have ended for ${name}.`,
  // The give-again dialog, opened from that notice: the cause is this save, so it is said plainly.
  endedBySavingAccount: (level: string) => `Their ${level} access ended because you saved their account. Choose a level to give it again.`,
  endedBySavingStaffAccess: (level: string) => `Their ${level} access ended because you saved their staff access. Choose a level to give it again.`,
  // Archiving a student ends their access (their roster record is no longer active); said once in the Archive student confirm.
  archiveEnds: 'Their Venom Media access ends too.',
  archiveMayEnd: 'Venom Media access could not be checked. If they have it, it ends too.',
  endedNext: 'Choose a level to give it again.',
  endedCheck: 'Check their Venom Media access on this page.',
  giveAccessAgain: 'Give Venom Media access again',
} as const

const article = (level: Exclude<MediaLevel, 'none'>) => level === 'reviewer' ? 'a' : 'an'
const levelLabel = (level: MediaLevel) => mediaCopy.levels[level]

/** What the Coach is about to do, in one sentence, for the confirm step. */
export function describeChange(name: string, level: MediaLevel): string {
  return level === 'none' ? `You are ending ${name}’s Venom Media access.` : `You are giving ${name} Venom Media access as ${article(level)} ${levelLabel(level)}.`
}

export type AppRole = 'coach' | 'mentor' | 'parent'
/** A person's Venom Media status as a screen holds it: still loading, could not load, or the answer. */
export type MediaLookupState = MediaStatus | 'loading' | 'error'
/** `ends` is true when saving will certainly end the access (so a notice with a way back follows the save). */
export type EditWarning = { tone: 'checking' | 'warning'; text: string; ends: boolean } | null

/**
 * Shown on an edit form whose save ends Venom Media access (accounts.updateAdult and updateParentStaffAccess move the access settings, and every
 * grant is tied to them). It follows the role chosen in the form, not the stored one: a Coach saved as Mentor loses full access, and a person saved
 * as Coach needs no warning. While the status loads it says so, and if it cannot load it warns cautiously instead of saying nothing.
 */
export function savingEndsAccessWarning(input: { name: string; storedRole: AppRole; newRole: AppRole; status: MediaLookupState }): EditWarning {
  const { name, storedRole, newRole, status } = input
  if (storedRole === 'coach') return newRole === 'coach' ? null : { tone: 'warning', ends: true, text: `Saving ends ${name}’s full Venom Media access as a Coach. After saving, choose a level for them on this page.` }
  if (newRole === 'coach') return null
  if (status === 'loading') return { tone: 'checking', ends: false, text: mediaCopy.checking }
  if (status === 'error') return { tone: 'warning', ends: false, text: `Saving may end ${name}’s Venom Media access. It could not be checked. After saving, check it on this page.` }
  if (status.effectiveRole === 'none') return null
  return { tone: 'warning', ends: true, text: `Saving ends ${name}’s Venom Media access as ${article(status.effectiveRole)} ${levelLabel(status.effectiveRole)}, even if you don’t change anything about Venom Media. After saving, choose a level again on this page.` }
}

/**
 * What a save did to Venom Media access, as the form knew it when Save was pressed.
 * ended: the warning said it would end. unknown: it could not say (still checking, or could not load). unchanged: no warning was shown.
 */
export type SaveOutcome = 'ended' | 'unknown' | 'unchanged'

/** Reads the outcome off the warning that was showing when Save was pressed. A warning that is not certain (`ends` false) means unknown. */
export function saveOutcomeOf(warning: EditWarning): SaveOutcome {
  if (!warning) return 'unchanged'
  return warning.ends ? 'ended' : 'unknown'
}

/** What the notice after a save says: a headline, a next step once Venom Media access has loaded, and the view that backs the give-again button (null means no button). */
export type AccessNotice = { headline: string; next: string | null; give: MediaView | null }

const removeHint = ' You can still remove their access.'

/**
 * Decides the notice shown after an Edit access save that ended, or may have ended, someone's Venom Media access.
 * `facts` are the person's role and active state as they were saved, not as a filtered list shows them now: a Coach saved as a Mentor
 * has left the Coaches list, but still gets the way back. Nothing about what to do next is said until `status` has loaded, so a screen
 * reader hears it once. The notice never says "You can still remove their access": the person's row says that.
 */
export function accessNotice(input: { name: string; outcome: Exclude<SaveOutcome, 'unchanged'>; facts: AdultFacts; status: MediaLookupState }): AccessNotice | null {
  const { name, outcome, facts, status } = input
  const may = { headline: mediaCopy.mayHaveEndedNotice(name), next: mediaCopy.endedCheck, give: null }
  const ended = { headline: mediaCopy.endedNotice(name) }
  if (status === 'loading') return outcome === 'ended' ? { ...ended, next: null, give: null } : { headline: may.headline, next: null, give: null }
  if (status === 'error') return outcome === 'ended' ? { ...ended, next: mediaCopy.endedCheck, give: null } : may
  const view = adultMediaView(facts, status)
  // Not sure at save time, and no grant was ever stored: nothing ended, so there is no notice (the caller shows the plain saved message).
  if (outcome === 'unknown' && status.role === 'none') return null
  // Not sure at save time, and the grant is not seen ended now: do not claim it ended.
  if (outcome === 'unknown' && view.state !== 'ended') return may
  if (view.options.some(level => level !== 'none')) {
    // Only when the form knew this save would end it: then the dialog says so. After an unknown outcome it keeps the general rule, which does not blame this save.
    const cause = facts.kind === 'parent' ? mediaCopy.endedBySavingStaffAccess : mediaCopy.endedBySavingAccount
    return { ...ended, next: mediaCopy.endedNext, give: view.state === 'ended' && outcome === 'ended' ? { ...view, message: cause(levelLabel(status.role)) } : view }
  }
  return { ...ended, next: view.message ? view.message.replace(removeHint, '') : mediaCopy.endedCheck, give: null }
}

export type MediaView = {
  /** coach: full access, nothing to change. ended: a grant is stored but no longer works. */
  state: 'coach' | 'none' | 'active' | 'ended'
  /** The access as shown in a table cell. */
  label: string
  /** The levels the Coach may choose, in order. Empty means nothing can be chosen now. */
  options: MediaLevel[]
  /** The level to preselect. */
  choice: MediaLevel
  /** Why the choices are limited, with the next step. Null when every normal level is open. */
  message: string | null
  /** When the access stops by itself. Null when it does not apply. */
  endsNote: string | null
  /** The button says Give again instead of Save when true. */
  givesAgain: boolean
}

function stateOf(status: MediaStatus): 'none' | 'active' | 'ended' {
  if (status.role === 'none') return 'none'
  return status.effectiveRole === 'none' ? 'ended' : 'active'
}
const shownLabel = (status: MediaStatus, state: 'none' | 'active' | 'ended') => state === 'none' ? levelLabel('none') : state === 'ended' ? `Ended (was ${levelLabel(status.role)})` : levelLabel(status.effectiveRole)
function preselected(status: MediaStatus, options: MediaLevel[]): MediaLevel {
  if (options.includes(status.role)) return status.role
  if (options.includes(status.effectiveRole)) return status.effectiveRole
  return options[0] ?? 'none'
}

export type AdultFacts = { kind: 'coach' | 'mentor' | 'parent'; active: boolean; /** Parents only: the Parent has staff access now. */ staffAccess?: boolean }

/** One adult's Venom Media access: what to show and what the Coach may pick (convex/mediaAccess.ts setMediaRoleForAdult follows the same rules). */
export function adultMediaView(adult: AdultFacts, status: MediaStatus): MediaView {
  if (adult.kind === 'coach') return { state: 'coach', label: mediaCopy.coachLabel, options: [], choice: 'admin', message: mediaCopy.coachMessage, endsNote: null, givesAgain: false }
  const state = stateOf(status)
  const label = shownLabel(status, state)
  const endsNote = adult.kind === 'parent' ? mediaCopy.parentEnds : mediaCopy.mentorEnds
  // Taking access away is always allowed while there is something to take away (rule 8), so these only limit giving it.
  const onlyRemove = (message: string): MediaView => {
    const options: MediaLevel[] = status.role === 'none' ? [] : ['none']
    return { state, label, options, choice: preselected(status, options), message: options.length ? `${message} You can still remove their access.` : message, endsNote: null, givesAgain: false }
  }
  if (!adult.active) return onlyRemove(adult.kind === 'parent' ? 'This account is inactive. Reactivate the account first, then choose a level here.' : 'This account is inactive. Turn on Active account in Edit access first, then choose a level here.')
  if (adult.kind === 'parent' && !adult.staffAccess) return onlyRemove('This Parent does not have staff access. Choose Edit access to add Mentor access first, then choose a level here.')
  // A Mentor can be any level. A Parent with staff access is never Admin (rules 3 and 5).
  const options: MediaLevel[] = adult.kind === 'mentor' ? ['none', 'editor', 'reviewer', 'admin'] : ['none', 'editor', 'reviewer']
  // The rule (convex/lib/mediaAccess.ts): a grant is tied to the account's access settings, which every Edit access or staff access save moves; a Parent's grant also ends with the season.
  const rule = adult.kind === 'parent' ? 'Access ends when a Coach saves their staff access, or when a new season starts.' : 'Access ends when a Coach saves their account with Edit access.'
  const message = state === 'ended' ? `Their ${levelLabel(status.role)} access ended. ${rule} Choose a level to give it again.` : null
  return { state, label, options, choice: preselected(status, options), message, endsNote, givesAgain: state === 'ended' }
}

export type StudentFacts = {
  /** On the current roster and active (student record `active`). */
  rosterActive: boolean
  /** Whether the student has a sign-in linked (coachRoster.detail account.linkage). */
  signIn: 'linked' | 'unlinked' | 'unavailable'
  /** Whether that sign-in works now (coachRoster.detail account.access). */
  signInAccess: 'active' | 'inactive' | 'unknown'
}

/** One student's Venom Media access (setMediaRoleForStudent): None, Editor or Reviewer, never Admin. Checks run in the server's order. */
export function studentMediaView(student: StudentFacts, status: MediaStatus): MediaView {
  const state = stateOf(status)
  const label = shownLabel(status, state)
  const onlyRemove = (message: string): MediaView => {
    const options: MediaLevel[] = status.role === 'none' ? [] : ['none']
    return { state, label, options, choice: preselected(status, options), message: options.length ? `${message} You can still remove their access.` : message, endsNote: null, givesAgain: false }
  }
  if (!student.rosterActive) return onlyRemove('This student is archived. Choose Reactivate student on this record first, then choose a level here.')
  if (student.signIn === 'unlinked') return onlyRemove('This student does not have a sign-in yet. Give them an invitation code on Join requests, then come back here.')
  if (student.signIn === 'unavailable') return onlyRemove('This student’s sign-in could not be checked. Reload the page, then try again.')
  if (student.signInAccess === 'inactive') return onlyRemove('This student’s sign-in is turned off. If they should sign in, contact the person who set up Venom Status, then choose a level here.')
  const options: MediaLevel[] = ['none', 'editor', 'reviewer']
  const message = state === 'ended' ? `Their ${levelLabel(status.role)} access ended because a new season started or their roster record changed after it was given. Choose a level to give it again.` : null
  return { state, label, options, choice: preselected(status, options), message, endsNote: mediaCopy.studentEnds, givesAgain: state === 'ended' }
}

/**
 * The sentence the Archive student confirm adds when archiving will end the student's Venom Media access (convex/lib/mediaAccess.ts:
 * a Student grant needs an active roster record, and archiving sets archivedAt). Null when there is nothing to say: no access now, or still loading.
 * If the lookup failed it says so, and that the access ends if they have it.
 */
export function archiveStudentNote(status: MediaLookupState): string | null {
  if (status === 'loading') return null
  if (status === 'error') return mediaCopy.archiveMayEnd
  return status.effectiveRole === 'none' ? null : mediaCopy.archiveEnds
}

/** Whether Save does anything: a new level, or giving an ended grant again. Choosing the level already held changes nothing. */
export function canSaveChoice(view: MediaView, status: MediaStatus, choice: MediaLevel): boolean {
  if (!view.options.includes(choice)) return false
  return choice !== status.role || view.state === 'ended'
}
