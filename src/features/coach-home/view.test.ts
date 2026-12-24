import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { CoachHomeView } from './CoachHomeView'
import { coachHomeFixtures, money, teamMoney } from './fixtures'
import { NeedsYou } from './NeedsYou'

const html = (element: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, element))
const nothing = () => {}
const failure = new Error('Could not find public function')
const { calm, busy } = coachHomeFixtures

describe('All caught up', () => {
  const needs = (summary: Parameters<typeof NeedsYou>[0]['summary'], team: Parameters<typeof NeedsYou>[0]['money']) =>
    html(createElement(NeedsYou, { summary, money: team, now: calm.now, onRetry: nothing, onRetryMoney: nothing }))
  it.each([
    ['the summary is loading', undefined, teamMoney()],
    ['the summary failed', failure, teamMoney()],
    ['team money is loading', calm.summary, undefined],
    ['team money did not load', calm.summary, failure],
    ['student money accounts need review', calm.summary, money.failed],
  ])('is not claimed while %s', (_name, summary, team) => {
    expect(needs(summary, team)).not.toContain('All caught up')
  })
  it('is shown when both answered and nothing waits', () => {
    expect(needs(calm.summary, teamMoney())).toContain('All caught up. Nothing is waiting on you.')
  })
})

describe('the website before the backend', () => {
  // The new Coach Home lookups do not exist on the server yet; team money and pinned messages do.
  const page = html(createElement(CoachHomeView, {
    name: busy.name, now: busy.now, summary: failure, here: failure, money: busy.money, pinned: busy.pinned,
    handlers: { retrySummary: nothing, retryHere: nothing, retryMoney: nothing, retryPinned: nothing },
  }))
  it('keeps the heading, team money, pinned messages and the create links', () => {
    for (const text of ['Good afternoon, Coach Rivera', '$8,915', 'Open House parking change', 'href="/events/new"', 'href="/volunteer-lists/new"', 'New announcement']) expect(page).toContain(text)
  })
  it('says which blocks did not load, with a named Try again for each', () => {
    for (const line of ['Your waiting list didn’t load.', 'Events didn’t load.', 'Volunteer needs didn’t load.', 'The clock-in list didn’t load.', 'Season reminders didn’t load.', 'Key dates didn’t load.', 'Team numbers didn’t load.']) expect(page).toContain(line)
    for (const heading of ['Needs you', 'Coming up', 'Volunteer needs', 'Who’s here now', 'Season reminders']) expect(page).toContain(`aria-label="Try again: ${heading}"`)
    expect(page).not.toContain('All caught up')
  })
  it('interrupts a screen reader once, for Needs you only', () => {
    expect(page.split('role="alert"')).toHaveLength(2)
  })
})
