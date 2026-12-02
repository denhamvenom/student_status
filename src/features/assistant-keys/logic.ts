import {
  ASSISTANT_CATEGORIES, ASSISTANT_CATEGORY_INFO, ASSISTANT_KEY_NAME_MAX, ASSISTANT_LEVELS, ASSISTANT_SENSITIVE_CATEGORIES, emptyAssistantScopes,
  levelWithinMax, writeNeedsApproval,
  type AssistantCategory, type AssistantConfirmationMode, type AssistantLevel, type AssistantScopes,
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

/** The areas whose changes would wait for approval under a confirmation setting. */
export function categoriesNeedingApproval(mode: AssistantConfirmationMode, scopes: AssistantScopes): AssistantCategory[] {
  return ASSISTANT_CATEGORIES.filter(category => scopes[category] === 'write' && writeNeedsApproval(mode, category))
}

export const sensitiveAreaLabels = (): string[] => ASSISTANT_SENSITIVE_CATEGORIES.map(label)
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

/** The new key is shown once; leaving the screen is blocked until the Coach has copied it or said it is saved. */
export function canLeaveReveal(state: { copied: boolean; savedChecked: boolean }): boolean {
  return state.copied || state.savedChecked
}
