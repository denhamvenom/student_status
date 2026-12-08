import { describe, expect, it } from 'vitest'
import { assistantThrough, nameThrough } from './assistant-history'

describe('assistant history wording', () => {
  const cases: [string, Parameters<typeof assistantThrough>[0], string][] = [
    ['a change a person made directly', { assistantKeyName: null, assistantApproval: null }, ''],
    ['an old row with no connection fields at all', {}, ''],
    ['no stamp at all', null, ''],
    ['a connection with no approval recorded', { assistantKeyName: 'Duet' }, 'through Duet'],
    ['approved in the Venom Status app by the Coach', { assistantKeyName: 'Duet', assistantApproval: 'coach' }, 'through Duet'],
    ['made right away because it was not sensitive', { assistantKeyName: 'Duet', assistantApproval: 'auto' }, 'through Duet'],
    ['approved inside the assistant', { assistantKeyName: 'Duet', assistantApproval: 'assistant' }, 'through Duet, approved in Duet'],
    ['an approval value this app does not know', { assistantKeyName: 'Duet', assistantApproval: 'someday' }, 'through Duet'],
    ['a name with stray spaces', { assistantKeyName: '  Duet  ', assistantApproval: 'assistant' }, 'through Duet, approved in Duet'],
    ['an approval with no name', { assistantKeyName: '  ', assistantApproval: 'assistant' }, ''],
  ]
  it.each(cases)('%s', (_label, stamp, expected) => {
    expect(assistantThrough(stamp)).toBe(expected)
  })

  it('puts the person first, and leaves a direct change as the name alone', () => {
    expect(nameThrough('Daniel Eiland', { assistantKeyName: 'Duet', assistantApproval: 'assistant' })).toBe('Daniel Eiland through Duet, approved in Duet')
    expect(nameThrough('Daniel Eiland', { assistantKeyName: 'Laptop', assistantApproval: 'coach' })).toBe('Daniel Eiland through Laptop')
    expect(nameThrough('Daniel Eiland', { assistantKeyName: null, assistantApproval: null })).toBe('Daniel Eiland')
  })
})
