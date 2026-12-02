import { describe, expect, it } from 'vitest'
import { ASSISTANT_CATEGORIES, emptyAssistantScopes, type AssistantScopes } from '../../../shared/assistant-keys'
import { accessIssue, canLeaveReveal, categoriesNeedingApproval, levelChoices, levelLabel, nameIssue, scopeSummaryLines, stepIssue, withLevel } from './logic'

const scopes = (changes: Partial<AssistantScopes>): AssistantScopes => ({ ...emptyAssistantScopes(), ...changes })

describe('assistant key access choices', () => {
  it('offers no "See and change" choice for health information, and every area can be None', () => {
    expect(levelChoices('health')).toEqual(['none', 'read'])
    expect(levelLabel('health', 'read')).toBe('See only')
    for (const category of ASSISTANT_CATEGORIES.filter(category => category !== 'health')) {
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
    ['all', ['roster', 'fees']],
    ['sensitive', ['fees']],
    ['none', []],
  ] as const)('%s: changes that wait for approval', (mode, expected) => {
    // Reading never waits for approval, even in a sensitive area.
    expect(categoriesNeedingApproval(mode, scopes({ roster: 'write', fees: 'write', funds: 'read' }))).toEqual(expected)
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
