import {
  ASSISTANT_CATEGORIES, ASSISTANT_CATEGORY_INFO, ASSISTANT_CONNECT_PATH, ASSISTANT_CONNECTION_LIFETIMES, ASSISTANT_KEY_NAME_MAX, ASSISTANT_LEVELS, ASSISTANT_OPERATION_NAMES, ASSISTANT_OPERATIONS, ASSISTANT_PREVIEW_VISIBLE_LINES, ASSISTANT_SENSITIVE_CATEGORIES, ASSISTANT_SENSITIVE_EXTRAS, emptyAssistantScopes,
  levelWithinMax, operationNeedsApproval,
  type AssistantCategory, type AssistantConfirmationMode, type AssistantConnectionLifetime, type AssistantLevel, type AssistantScopes,
} from '../../../shared/assistant-keys'
import { assistantKeysCopy as copy } from './copy'

const label = (category: AssistantCategory) => ASSISTANT_CATEGORY_INFO[category].label
const list = (items: readonly string[]) => items.join(', ')

/** The levels a Coach may pick for one area. Health information has no "See and change" choice. */
export function levelChoices(category: AssistantCategory): AssistantLevel[] {
  return ASSISTANT_LEVELS.filter(level => levelWithinMax(category, level))
}

export function levelLabel(category: AssistantCategory, level: AssistantLevel): string {
  if (level === 'none') return copy.wizard.access.none
  if (level === 'read') return levelChoices(category).includes('write') ? copy.wizard.access.see : copy.wizard.access.seeOnly
  return copy.wizard.access.seeAndChange
}

/** Sets one area's level, never above what that area allows. */
export function withLevel(scopes: AssistantScopes, category: AssistantCategory, level: AssistantLevel): AssistantScopes {
  return { ...scopes, [category]: levelWithinMax(category, level) ? level : 'read' }
}

export { emptyAssistantScopes }

export function scopeSummary(scopes: AssistantScopes) {
  const change = ASSISTANT_CATEGORIES.filter(category => scopes[category] === 'write').map(label)
  const see = ASSISTANT_CATEGORIES.filter(category => scopes[category] === 'read').map(label)
  return { change, see }
}

/** Plain-language lines for what a key can do, for the key list and the review step. */
export function scopeSummaryLines(scopes: AssistantScopes): string[] {
  const { change, see } = scopeSummary(scopes)
  const lines = [...(change.length ? [copy.keys.canChange(list(change))] : []), ...(see.length ? [copy.keys.canSee(list(see))] : [])]
  return lines.length ? lines : [copy.keys.canNothing]
}

/** The areas with at least one change that would wait for approval under a confirmation setting. */
export function categoriesNeedingApproval(mode: AssistantConfirmationMode, scopes: AssistantScopes): AssistantCategory[] {
  return ASSISTANT_CATEGORIES.filter(category => scopes[category] === 'write' && ASSISTANT_OPERATION_NAMES.some(name => {
    const op = ASSISTANT_OPERATIONS[name]
    return op.category === category && op.access === 'write' && operationNeedsApproval(mode, name)
  }))
}

export const sensitiveAreaLabels = (): string[] => [...ASSISTANT_SENSITIVE_CATEGORIES.map(label), ...ASSISTANT_SENSITIVE_EXTRAS]
export const categoryLabels = (categories: readonly AssistantCategory[]) => list(categories.map(label))

export function nameIssue(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return copy.wizard.name.required
  if (trimmed.length > ASSISTANT_KEY_NAME_MAX) return copy.wizard.name.tooLong
  return ''
}

export function accessIssue(scopes: AssistantScopes): string {
  return ASSISTANT_CATEGORIES.some(category => scopes[category] !== 'none') ? '' : copy.wizard.access.required
}

export type KeyStep = 'name' | 'access' | 'confirm' | 'expiry' | 'review' | 'reveal'
export const CREATE_STEPS: readonly KeyStep[] = ['name', 'access', 'confirm', 'expiry', 'review', 'reveal']
/** Expiry is changed with Renew, not Edit. */
export const EDIT_STEPS: readonly KeyStep[] = ['name', 'access', 'confirm', 'review']

/** Why a step cannot continue yet, or '' when it can. */
export function stepIssue(step: KeyStep, draft: { name: string; scopes: AssistantScopes }): string {
  if (step === 'name') return nameIssue(draft.name)
  if (step === 'access') return accessIssue(draft.scopes)
  return ''
}

/**
 * Which of a request's lines the approval card shows: the first ASSISTANT_PREVIEW_VISIBLE_LINES, then "and N more" with
 * Show all. A list only one or two lines longer is shown whole, so "and 1 more" never hides a single line.
 */
export function previewLinesToShow(lines: readonly string[], expanded: boolean, limit = ASSISTANT_PREVIEW_VISIBLE_LINES) {
  const long = lines.length > limit + 2
  return { shown: long && !expanded ? lines.slice(0, limit) : [...lines], hiddenCount: long && !expanded ? lines.length - limit : 0, canToggle: long }
}

/** The new key is shown once; leaving the screen is blocked until the Coach has copied it or said it is saved. */
export function canLeaveReveal(state: { copied: boolean; savedChecked: boolean }): boolean {
  return state.copied || state.savedChecked
}

/** The 64-character request id /authorize puts in the Connect Claude address. */
const CONNECT_REQUEST_PATTERN = /^[0-9a-f]{64}$/

/** The request id in a /connect address (`?request=…`), or null when it is missing or not shaped like one. */
export function connectRequestFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get('request')
  return value !== null && CONNECT_REQUEST_PATTERN.test(value) ? value : null
}

/**
 * Where sign-in should return to: /connect with the same request while a Coach is connecting an app, otherwise the home page.
 * Drops everything else (such as the sign-in code) from the address.
 */
export function signInReturnPath(pathname: string, search: string): string {
  if (pathname !== ASSISTANT_CONNECT_PATH) return '/'
  const request = connectRequestFromSearch(search)
  return request ? `${ASSISTANT_CONNECT_PATH}?request=${request}` : '/'
}

/** What Allow sends: exactly the Coach's choices, with the name trimmed. */
export function approveConnectArgs(request: string, draft: { name: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode; lifetime: AssistantConnectionLifetime }) {
  return { request, name: draft.name.trim(), scopes: draft.scopes, confirmationMode: draft.confirmationMode, lifetime: draft.lifetime }
}

/** Whether a connection request's ten minutes are over. */
export const connectRequestExpired = (expiresAt: number, now: number) => now >= expiresAt

export type ConnectStep = 'start' | 'access' | 'confirm' | 'lifetime' | 'review'
export const CONNECT_STEPS: readonly ConnectStep[] = ['start', 'access', 'confirm', 'lifetime', 'review']

/** Renew choices: every connection lifetime, for keys and connected apps alike. */
export const renewChoices = (): readonly AssistantConnectionLifetime[] => ASSISTANT_CONNECTION_LIFETIMES
