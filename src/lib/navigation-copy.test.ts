import { describe, expect, it } from 'vitest'
import { activePathFor, menu, staysOnCurrentGroup } from './navigation-copy'
import { primaryPaths } from '../AppShell'
import { phoneLabel } from './ui-copy'

describe('staff navigation', () => {
  it('keeps the New event draft mounted when its Events group tab is selected', () => {
    const events = ['/events', '/readiness', '/permissions', '/drivers', '/withdrawals']
    expect(staysOnCurrentGroup('/events/new', events)).toBe(true)
    expect(staysOnCurrentGroup('/events/synthetic-event', events)).toBe(true)
    expect(staysOnCurrentGroup('/readiness', events)).toBe(true)
    expect(staysOnCurrentGroup('/finances', events)).toBe(false)
  })

  it('recognizes student record routes as part of Team', () => {
    expect(staysOnCurrentGroup('/team/synthetic-student', ['/', '/enroll', '/attendance', '/reports'])).toBe(true)
  })

  it('lists Join requests for Travel Leads and labels a Parent profile for the student', () => {
    expect(menu.travelLead).toContainEqual(['Join requests', '/enroll'])
    expect(menu.parent).toContainEqual(['Profile', '/profile'])
    expect(menu.coach).toContainEqual(['Record review', '/retention'])
  })

  it('opens the Mentor profile first and keeps its report separate from operational staff', () => {
    expect(menu.mentor).toEqual([['Profile', '/'], ['Invitations', '/invited'], ['Team report', '/report'], ['Settings', '/settings']])
    expect(menu.coach.slice(0, 2)).toEqual([['Home', '/'], ['Team', '/team']])
    expect(menu.travelLead[0]).toEqual(['Team', '/'])
    expect(menu.coach.some(([, path]) => path === '/report')).toBe(false)
    expect(menu.travelLead.some(([, path]) => path === '/report')).toBe(false)
  })

  it.each([
    ['coach', '/team', ['/'], false],
    ['coach', '/team/synthetic-student', ['/'], false],
    ['coach', '/team', ['/team', '/enroll', '/attendance', '/reports'], true],
    ['coach', '/team/synthetic-student', ['/team', '/enroll', '/attendance', '/reports'], false],
    ['coach', '/', ['/'], true],
    ['travelLead', '/team', ['/', '/enroll', '/attendance', '/reports'], true],
    ['travelLead', '/team/synthetic-student', ['/', '/enroll', '/attendance', '/reports'], true],
  ])('%s at %s with group %j stays on group: %s', (role, pathname, group, expected) => {
    expect(staysOnCurrentGroup(pathname, group, role)).toBe(expected)
  })

  it('puts Home first for Coaches and keeps the Travel Lead menu on Team at the root', () => {
    expect(menu.coach.filter(([, path]) => path === '/').map(([label]) => label)).toEqual(['Home'])
    expect(menu.travelLead.filter(([, path]) => path === '/').map(([label]) => label)).toEqual(['Team'])
    expect(menu.travelLead.some(([, path]) => path === '/team')).toBe(false)
  })

  it.each([
    ['coach', ['/', '/team', '/events', '/finances'], ['Home', 'Team', 'Events', 'Money']],
    ['travelLead', ['/readiness', '/events', '/', '/drivers'], ['Readiness', 'Events', 'Team', 'Drivers']],
  ])('%s phone bar order and labels', (role, paths, labels) => {
    expect(primaryPaths[role]).toEqual(paths)
    expect(paths.map((_, index) => phoneLabel(role, index, ''))).toEqual(labels)
  })

  it.each([
    ['coach', '/', '/'],
    ['coach', '/team', '/team'],
    ['coach', '/team/abc', '/team'],
    ['coach', '/events/abc', '/events'],
    ['travelLead', '/team', '/team'],
    ['travelLead', '/team/abc', '/team/abc'],
    ['mentor', '/team', '/team'],
    ['mentor', '/team/abc', '/team/abc'],
    ['parent', '/team', '/team'],
    ['parent', '/team/abc', '/team/abc'],
    ['student', '/team', '/team'],
    ['student', '/team/abc', '/team/abc'],
  ])('marks the current menu path for a %s at %s: %s', (role, pathname, expected) => {
    expect(activePathFor(pathname, role)).toBe(expected)
  })
})
