import { describe, expect, it } from 'vitest'
import { ASSISTANT_CATEGORIES, emptyAssistantScopes, type AssistantScopes } from '../../../shared/assistant-keys'
import { accessIssue, canLeaveReveal, categoriesNeedingApproval, levelChoices, levelLabel, nameIssue, previewLinesToShow, scopeSummaryLines, stepIssue, withLevel } from './logic'

const scopes = (changes: Partial<AssistantScopes>): AssistantScopes => ({ ...emptyAssistantScopes(), ...changes })

describe('assistant key access choices', () => {
  it('offers no "See and change" choice where nothing can be changed, and every area can be None', () => {
    // Health is never writable; Permission forms and Rooms have no changes yet (owner decision, December 2, 2026); Volunteering is look-ups only (December 17, 2026).
    // Attendance can be See and change since December 25, 2026: it lets a key start a one-time VenomTime event, never clock anyone.
    const seeOnly = ['health', 'permissions', 'rooms', 'volunteering']
    for (const category of seeOnly) {
      expect(levelChoices(category as (typeof ASSISTANT_CATEGORIES)[number])).toEqual(['none', 'read'])
      expect(levelLabel(category as (typeof ASSISTANT_CATEGORIES)[number], 'read')).toBe('See only')
    }
    for (const category of ASSISTANT_CATEGORIES.filter(category => !seeOnly.includes(category))) {
      expect(levelChoices(category)).toEqual(['none', 'read', 'write'])
    }
    expect(levelLabel('roster', 'read')).toBe('See')
    expect(levelLabel('roster', 'write')).toBe('See and change')
  })

  it('never lets health be set above See', () => {
    expect(withLevel(emptyAssistantScopes(), 'health', 'write').health).toBe('read')
    expect(withLevel(emptyAssistantScopes(), 'events', 'write').events).toBe('write')
  })

  it('describes what a key can do in plain words', () => {
    expect(scopeSummaryLines(emptyAssistantScopes())).toEqual(['Can’t see or change anything yet.'])
    expect(scopeSummaryLines(scopes({ roster: 'write', events: 'write', attendance: 'read', health: 'read' }))).toEqual([
      'Can see and change: Roster, Events', 'Can see: Attendance, Health information',
    ])
  })
})

describe('assistant key confirmation', () => {
  it.each([
    ['all', ['roster', 'first', 'fees']],
    // Roster changes can add a student to required events with fees, so they always ask first; FIRST verification doesn't.
    ['sensitive', ['roster', 'fees']],
    // Approve in the assistant: nothing waits in Venom Status, because the Coach says yes in the assistant's own chat.
    ['assistant', []],
  ] as const)('%s: changes that wait for approval', (mode, expected) => {
    // Reading never waits for approval, even in a sensitive area.
    expect(categoriesNeedingApproval(mode, scopes({ roster: 'write', first: 'write', fees: 'write', funds: 'read' }))).toEqual(expected)
  })
})

describe('assistant key wizard steps', () => {
  it.each([
    ['name', '   ', 'Enter a name for the key.'],
    ['name', 'Laptop assistant', ''],
    ['name', 'x'.repeat(61), 'Use 60 characters or fewer.'],
    ['confirm', '', ''],
  ] as const)('%s step with name %j -> %s', (step, name, expected) => {
    expect(stepIssue(step, { name, scopes: emptyAssistantScopes() })).toBe(expected)
  })

  it('needs at least one area before leaving the access step', () => {
    expect(accessIssue(emptyAssistantScopes())).toBe('Choose at least one area it can see or change.')
    expect(accessIssue(scopes({ health: 'read' }))).toBe('')
    expect(nameIssue('Laptop assistant')).toBe('')
  })
})

describe('showing the new key once', () => {
  it('blocks leaving the screen until the key is copied or marked as saved', () => {
    expect(canLeaveReveal({ copied: false, savedChecked: false })).toBe(false)
    expect(canLeaveReveal({ copied: true, savedChecked: false })).toBe(true)
    expect(canLeaveReveal({ copied: false, savedChecked: true })).toBe(true)
  })
})

describe('approval card lines', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `Student ${i + 1}`)
  it.each<[number, boolean, number, number, boolean]>([
    // total lines, expanded, shown, "and N more", Show all offered
    [0, false, 0, 0, false],
    [10, false, 10, 0, false],
    [12, false, 12, 0, false],
    [13, false, 10, 3, true],
    [40, false, 10, 30, true],
    [40, true, 40, 0, true],
  ])('%i lines (expanded %s) show %i with "and %i more"', (total, expanded, shown, hidden, toggle) => {
    const result = previewLinesToShow(lines(total), expanded)
    expect(result.shown).toHaveLength(shown)
    expect(result.shown[0]).toBe(total ? 'Student 1' : undefined)
    expect(result.hiddenCount).toBe(hidden)
    expect(result.canToggle).toBe(toggle)
  })
})
