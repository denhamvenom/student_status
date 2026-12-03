import { describe, expect, it } from 'vitest'
import { ASSISTANT_CONNECTION_DEFAULT_LIFETIME, ASSISTANT_CONNECTION_LIFETIMES } from '../../../shared/assistant-keys'
import { approveConnectArgs, connectRequestExpired, connectRequestFromSearch, emptyAssistantScopes, renewChoices, signInReturnPath } from './logic'
import { assistantKeysCopy as copy } from './copy'

const request = 'a'.repeat(64)

describe('connecting an app', () => {
  it('preselects 60 days and offers every lifetime, also for renew', () => {
    expect(ASSISTANT_CONNECTION_DEFAULT_LIFETIME).toBe('60d')
    expect(renewChoices()).toEqual(ASSISTANT_CONNECTION_LIFETIMES)
    for (const choice of ASSISTANT_CONNECTION_LIFETIMES) expect(copy.wizard.lifetimeOptions[choice]).toBeTruthy()
  })

  it('Allow sends exactly the Coach’s choices with a trimmed name', () => {
    const scopes = { ...emptyAssistantScopes(), events: 'write' as const }
    expect(approveConnectArgs(request, { name: '  Claude  ', scopes, confirmationMode: 'all', lifetime: '60d' }))
      .toEqual({ request, name: 'Claude', scopes, confirmationMode: 'all', lifetime: '60d' })
  })

  it('returns to the same /connect request after sign-in, and to home otherwise', () => {
    expect(signInReturnPath('/connect', `?request=${request}&code=xyz`)).toBe(`/connect?request=${request}`)
    expect(signInReturnPath('/connect', '?request=nope')).toBe('/')
    expect(signInReturnPath('/events', `?request=${request}`)).toBe('/')
    expect(connectRequestFromSearch('')).toBeNull()
  })

  it('treats the request as over at its expiry time', () => {
    expect(connectRequestExpired(1000, 999)).toBe(false)
    expect(connectRequestExpired(1000, 1000)).toBe(true)
  })

  it('tells the Coach what to do next in every blocked state', () => {
    expect(copy.connect.stateNextStep.expired).toBe('Go back to Claude and try connecting again.')
    expect(copy.connect.stateNextStep.notFound).toBe('Go back to Claude and try connecting again.')
    expect(Object.keys(copy.connect.stateNextStep).sort()).toEqual(['expired', 'notCoach', 'notFound', 'turnedOff'])
  })
})
