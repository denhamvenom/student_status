import { describe, expect, it } from 'vitest'
import { accessNotice, adultMediaView, archiveStudentNote, canSaveChoice, describeChange, saveOutcomeOf, savingEndsAccessWarning, studentMediaView, type AdultFacts, type MediaLevel, type MediaLookupState, type MediaStatus, type StudentFacts } from './media-access'

// What the Coach sees on Adults, Parent staff access and the student record, for every state the server can report.
const none: MediaStatus = { role: 'none', effectiveRole: 'none', revision: 0 }
const holds = (role: MediaLevel, revision = 1): MediaStatus => ({ role, effectiveRole: role, revision })
const ended = (role: MediaLevel): MediaStatus => ({ role, effectiveRole: 'none', revision: 2 })

describe('adultMediaView', () => {
  it.each<{ name: string; adult: AdultFacts; status: MediaStatus; label: string; options: MediaLevel[]; choice: MediaLevel }>([
    { name: 'a Coach has full access and nothing to change', adult: { kind: 'coach', active: true }, status: none, label: 'Full access (Coach)', options: [], choice: 'admin' },
    { name: 'a Coach with an old stored grant still shows full access', adult: { kind: 'coach', active: true }, status: ended('editor'), label: 'Full access (Coach)', options: [], choice: 'admin' },
    { name: 'a Mentor with no access can be given any level', adult: { kind: 'mentor', active: true }, status: none, label: 'None', options: ['none', 'editor', 'reviewer', 'admin'], choice: 'none' },
    { name: 'a Mentor Reviewer shows Reviewer and can be changed to any level', adult: { kind: 'mentor', active: true }, status: holds('reviewer'), label: 'Reviewer', options: ['none', 'editor', 'reviewer', 'admin'], choice: 'reviewer' },
    { name: 'a Mentor Admin shows Admin', adult: { kind: 'mentor', active: true }, status: holds('admin'), label: 'Admin', options: ['none', 'editor', 'reviewer', 'admin'], choice: 'admin' },
    { name: 'a Parent with staff access gets Editor or Reviewer, never Admin', adult: { kind: 'parent', active: true, staffAccess: true }, status: holds('editor'), label: 'Editor', options: ['none', 'editor', 'reviewer'], choice: 'editor' },
    { name: 'a Parent with staff access and no grant', adult: { kind: 'parent', active: true, staffAccess: true }, status: none, label: 'None', options: ['none', 'editor', 'reviewer'], choice: 'none' },
    { name: 'a Parent without staff access and no grant has no choices', adult: { kind: 'parent', active: true, staffAccess: false }, status: none, label: 'None', options: [], choice: 'none' },
    { name: 'a Parent who lost staff access can only have the old access removed', adult: { kind: 'parent', active: true, staffAccess: false }, status: ended('reviewer'), label: 'Ended (was Reviewer)', options: ['none'], choice: 'none' },
    { name: 'an inactive Mentor with no access has no choices', adult: { kind: 'mentor', active: false }, status: none, label: 'None', options: [], choice: 'none' },
    { name: 'an inactive Mentor with an old grant (the server says effective none) shows it ended and can only have it removed', adult: { kind: 'mentor', active: false }, status: ended('editor'), label: 'Ended (was Editor)', options: ['none'], choice: 'none' },
    { name: 'an inactive Parent with staff access and an ended grant can only have it removed', adult: { kind: 'parent', active: false, staffAccess: true }, status: ended('editor'), label: 'Ended (was Editor)', options: ['none'], choice: 'none' },
  ])('$name', ({ adult, status, label, options, choice }) => {
    const view = adultMediaView(adult, status)
    expect({ label: view.label, options: view.options, choice: view.choice }).toEqual({ label, options, choice })
  })

  it('an ended Mentor grant says it ended, preselects the old level and offers to give it again', () => {
    const view = adultMediaView({ kind: 'mentor', active: true }, ended('admin'))
    expect(view).toMatchObject({ state: 'ended', label: 'Ended (was Admin)', choice: 'admin', givesAgain: true })
    expect(view.message).toMatch(/Their Admin access ended/)
    expect(view.message).toMatch(/give it again/)
  })

  it.each<{ name: string; adult: AdultFacts; status: MediaStatus; says: RegExp }>([
    { name: 'a Parent without staff access: give staff access first', adult: { kind: 'parent', active: true, staffAccess: false }, status: none, says: /does not have staff access\. Choose Edit access to add Mentor access first/ },
    { name: 'an inactive account: reactivate first', adult: { kind: 'mentor', active: false }, status: none, says: /Turn on Active account in Edit access first/ },
    { name: 'an inactive Parent: reactivate the account', adult: { kind: 'parent', active: false, staffAccess: true }, status: none, says: /Reactivate the account first/ },
    { name: 'removal stays possible and is said so', adult: { kind: 'mentor', active: false }, status: ended('reviewer'), says: /You can still remove their access\./ },
    { name: 'a Coach cannot be changed', adult: { kind: 'coach', active: true }, status: none, says: /always have full access/ },
  ])('explains why choices are limited: $name', ({ adult, status, says }) => {
    expect(adultMediaView(adult, status).message).toMatch(says)
  })

  it('says when the access ends by itself, differently for a Mentor and a Parent', () => {
    expect(adultMediaView({ kind: 'mentor', active: true }, none).endsNote).toMatch(/ends if you change their account or access with Edit access/)
    expect(adultMediaView({ kind: 'parent', active: true, staffAccess: true }, none).endsNote).toMatch(/new season starts.*change their staff access/)
  })

  it('the three ends-by-itself notes (Mentor, Parent, Student) share one form: "Their access ends …. Come back here to give it again."', () => {
    const notes = [
      adultMediaView({ kind: 'mentor', active: true }, none).endsNote,
      adultMediaView({ kind: 'parent', active: true, staffAccess: true }, none).endsNote,
      studentMediaView({ rosterActive: true, signIn: 'linked', signInAccess: 'active' }, none).endsNote,
    ]
    for (const note of notes) expect(note).toMatch(/^Their access ends (if|when) .+\. Come back here to give it again\.$/)
  })

  it('names the season as a reason an access ended only for a Parent', () => {
    expect(adultMediaView({ kind: 'mentor', active: true }, ended('editor')).message).not.toMatch(/season/)
    expect(adultMediaView({ kind: 'parent', active: true, staffAccess: true }, ended('editor')).message).toMatch(/season/)
  })
})

describe('studentMediaView', () => {
  const ready: StudentFacts = { rosterActive: true, signIn: 'linked', signInAccess: 'active' }
  it.each<{ name: string; student: StudentFacts; status: MediaStatus; label: string; options: MediaLevel[]; says?: RegExp }>([
    { name: 'a student with a sign-in gets None, Editor or Reviewer and never Admin', student: ready, status: none, label: 'None', options: ['none', 'editor', 'reviewer'] },
    { name: 'a student Editor', student: ready, status: holds('editor'), label: 'Editor', options: ['none', 'editor', 'reviewer'] },
    { name: 'a student with no sign-in yet is told to give an invitation code on Join requests', student: { rosterActive: true, signIn: 'unlinked', signInAccess: 'unknown' }, status: none, label: 'None', options: [], says: /invitation code on Join requests/ },
    { name: 'an off-roster student with no access has no choices', student: { ...ready, rosterActive: false }, status: none, label: 'None', options: [], says: /archived\. Choose Reactivate student on this record first/ },
    { name: 'an off-roster student with an old grant shows it ended and can only have it removed', student: { ...ready, rosterActive: false }, status: ended('reviewer'), label: 'Ended (was Reviewer)', options: ['none'], says: /You can still remove their access\./ },
    { name: 'a turned-off sign-in with no access has no choices', student: { ...ready, signInAccess: 'inactive' }, status: none, label: 'None', options: [], says: /sign-in is turned off/ },
    { name: 'a turned-off sign-in with an old grant shows it ended and can only have it removed', student: { ...ready, signInAccess: 'inactive' }, status: ended('editor'), label: 'Ended (was Editor)', options: ['none'] },
    { name: 'a sign-in that could not be checked', student: { ...ready, signIn: 'unavailable' }, status: none, label: 'None', options: [], says: /could not be checked/ },
    { name: 'an ended grant (new season) says it ended and can be given again', student: ready, status: ended('editor'), label: 'Ended (was Editor)', options: ['none', 'editor', 'reviewer'], says: /Their Editor access ended/ },
  ])('$name', ({ student, status, label, options, says }) => {
    const view = studentMediaView(student, status)
    expect(view.label).toBe(label)
    expect(view.options).toEqual(options)
    if (says) expect(view.message).toMatch(says)
  })

  it('checks the roster before the sign-in, as the server does', () => {
    expect(studentMediaView({ rosterActive: false, signIn: 'unlinked', signInAccess: 'unknown' }, none).message).toMatch(/archived/)
  })
})

describe('canSaveChoice', () => {
  it.each<{ name: string; facts: AdultFacts; status: MediaStatus; choice: MediaLevel; can: boolean }>([
    { name: 'the level already held changes nothing', facts: { kind: 'mentor', active: true }, status: holds('editor'), choice: 'editor', can: false },
    { name: 'a new level can be saved', facts: { kind: 'mentor', active: true }, status: holds('editor'), choice: 'reviewer', can: true },
    { name: 'None when there is nothing to remove changes nothing', facts: { kind: 'mentor', active: true }, status: none, choice: 'none', can: false },
    { name: 'the same level as an ended grant gives it again', facts: { kind: 'mentor', active: true }, status: ended('editor'), choice: 'editor', can: true },
    { name: 'a level that is not offered is refused', facts: { kind: 'parent', active: true, staffAccess: true }, status: none, choice: 'admin', can: false },
    { name: 'a Parent without staff access cannot be given anything', facts: { kind: 'parent', active: true, staffAccess: false }, status: none, choice: 'editor', can: false },
  ])('$name', ({ facts, status, choice, can }) => {
    expect(canSaveChoice(adultMediaView(facts, status), status, choice)).toBe(can)
  })
})

describe('savingEndsAccessWarning', () => {
  const warnsAs = (level: string) => `Saving ends Sam Rivera’s Venom Media access as ${level}, even if you don’t change anything about Venom Media. After saving, choose a level again on this page.`
  const coachEnds = 'Saving ends Sam Rivera’s full Venom Media access as a Coach. After saving, choose a level for them on this page.'
  const cautious = 'Saving may end Sam Rivera’s Venom Media access. It could not be checked. After saving, check it on this page.'
  type Case = { name: string; stored: 'coach' | 'mentor' | 'parent'; next: 'coach' | 'mentor' | 'parent'; status: MediaLookupState; expect: { tone: 'checking' | 'warning'; text: string; ends: boolean } | null }
  it.each<Case>([
    { name: 'a Mentor with access, saved as a Mentor', stored: 'mentor', next: 'mentor', status: holds('editor'), expect: { tone: 'warning', ends: true, text: warnsAs('an Editor') } },
    { name: 'a Parent with access names their level', stored: 'parent', next: 'parent', status: holds('reviewer'), expect: { tone: 'warning', ends: true, text: warnsAs('a Reviewer') } },
    { name: 'a Mentor Admin names Admin', stored: 'mentor', next: 'mentor', status: holds('admin'), expect: { tone: 'warning', ends: true, text: warnsAs('an Admin') } },
    { name: 'a Mentor with no access', stored: 'mentor', next: 'mentor', status: none, expect: null },
    { name: 'a Mentor whose grant already ended', stored: 'mentor', next: 'mentor', status: ended('editor'), expect: null },
    { name: 'a Mentor with access, saved as a Coach (a Coach has full access anyway)', stored: 'mentor', next: 'coach', status: holds('editor'), expect: null },
    { name: 'a Coach saved as a Coach', stored: 'coach', next: 'coach', status: none, expect: null },
    { name: 'a Coach saved as a Mentor loses full access, whatever the lookup says', stored: 'coach', next: 'mentor', status: 'error', expect: { tone: 'warning', ends: true, text: coachEnds } },
    { name: 'a Coach saved as a Mentor while the lookup loads', stored: 'coach', next: 'mentor', status: 'loading', expect: { tone: 'warning', ends: true, text: coachEnds } },
    { name: 'a lookup still loading says it is checking', stored: 'mentor', next: 'mentor', status: 'loading', expect: { tone: 'checking', ends: false, text: 'Checking Venom Media access…' } },
    { name: 'a lookup that failed warns cautiously instead of saying nothing (and promises no notice)', stored: 'mentor', next: 'mentor', status: 'error', expect: { tone: 'warning', ends: false, text: cautious } },
    { name: 'a Parent whose lookup failed', stored: 'parent', next: 'parent', status: 'error', expect: { tone: 'warning', ends: false, text: cautious } },
  ])('$name', ({ stored, next, status, expect: expected }) => {
    expect(savingEndsAccessWarning({ name: 'Sam Rivera', storedRole: stored, newRole: next, status })).toEqual(expected)
  })
})

describe('describeChange', () => {
  it.each<[MediaLevel, string]>([
    ['none', 'You are ending Sam’s Venom Media access.'],
    ['editor', 'You are giving Sam Venom Media access as an Editor.'],
    ['reviewer', 'You are giving Sam Venom Media access as a Reviewer.'],
    ['admin', 'You are giving Sam Venom Media access as an Admin.'],
  ])('%s', (level, sentence) => { expect(describeChange('Sam', level)).toBe(sentence) })
})

describe('saveOutcomeOf', () => {
  it.each<{ name: string; stored: 'coach' | 'mentor' | 'parent'; next: 'coach' | 'mentor' | 'parent'; status: MediaLookupState; outcome: 'ended' | 'unknown' | 'unchanged' }>([
    { name: 'a Mentor with access: it ends', stored: 'mentor', next: 'mentor', status: holds('editor'), outcome: 'ended' },
    { name: 'a Coach saved as a Mentor: it ends', stored: 'coach', next: 'mentor', status: 'loading', outcome: 'ended' },
    { name: 'saved while still checking: nobody knows yet', stored: 'mentor', next: 'mentor', status: 'loading', outcome: 'unknown' },
    { name: 'saved after the check failed: nobody knows', stored: 'parent', next: 'parent', status: 'error', outcome: 'unknown' },
    { name: 'a Mentor with no access: nothing to end', stored: 'mentor', next: 'mentor', status: none, outcome: 'unchanged' },
  ])('$name', ({ stored, next, status, outcome }) => {
    expect(saveOutcomeOf(savingEndsAccessWarning({ name: 'Sam Rivera', storedRole: stored, newRole: next, status }))).toBe(outcome)
  })
})

describe('accessNotice (after an Edit access save)', () => {
  const sam = 'Saved. Venom Media access ended for Sam Rivera.'
  const mayHave = 'Saved. Venom Media access may have ended for Sam Rivera.'
  const check = 'Check their Venom Media access on this page.'
  type Case = { name: string; outcome: 'ended' | 'unknown'; facts: AdultFacts; status: MediaLookupState; headline: string; next: string | RegExp | null; button: boolean }
  it.each<Case>([
    // The saved facts decide, not a list the person may have left: a Coach saved as a Mentor is no longer on the Coaches list.
    { name: 'a Coach saved as a Mentor, active: gets the way back', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: none, headline: sam, next: 'Choose a level to give it again.', button: true },
    { name: 'a Coach saved as a Mentor, inactive: turn on Active account first, no button', outcome: 'ended', facts: { kind: 'mentor', active: false }, status: none, headline: sam, next: /^This account is inactive\. Turn on Active account in Edit access first/, button: false },
    { name: 'a Mentor saved, active: gets the way back', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: ended('reviewer'), headline: sam, next: 'Choose a level to give it again.', button: true },
    { name: 'an inactive Mentor with an ended grant: says what to turn on, never repeats the remove hint, no button', outcome: 'ended', facts: { kind: 'mentor', active: false }, status: ended('editor'), headline: sam, next: 'This account is inactive. Turn on Active account in Edit access first, then choose a level here.', button: false },
    { name: 'a Parent whose staff access was removed: add staff access first, no button, no remove hint', outcome: 'ended', facts: { kind: 'parent', active: true, staffAccess: false }, status: ended('reviewer'), headline: sam, next: 'This Parent does not have staff access. Choose Edit access to add Mentor access first, then choose a level here.', button: false },
    { name: 'a Parent who kept staff access: gets the way back', outcome: 'ended', facts: { kind: 'parent', active: true, staffAccess: true }, status: ended('editor'), headline: sam, next: 'Choose a level to give it again.', button: true },
    { name: 'the answer has not loaded yet: the next step is held back, so it is announced once', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: 'loading', headline: sam, next: null, button: false },
    { name: 'the answer could not load: says to check', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: 'error', headline: sam, next: check, button: false },
    { name: 'outcome unknown, answer still loading: does not claim it ended and holds back the next step', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: 'loading', headline: mayHave, next: null, button: false },
    { name: 'outcome unknown, answer could not load: says it may have ended and to check', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: 'error', headline: mayHave, next: check, button: false },
    { name: 'outcome unknown, a grant is stored but works now: says it may have ended and to check, no button', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: holds('editor'), headline: mayHave, next: check, button: false },
    { name: 'outcome unknown, then the grant is seen ended: it says so and offers the way back', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: ended('editor'), headline: sam, next: 'Choose a level to give it again.', button: true },
  ])('$name', ({ outcome, facts, status, headline, next, button }) => {
    const notice = accessNotice({ name: 'Sam Rivera', outcome, facts, status })!
    expect(notice.headline).toBe(headline)
    if (next instanceof RegExp) expect(notice.next).toMatch(next); else expect(notice.next).toBe(next)
    expect(notice.give !== null).toBe(button)
    expect(notice.next ?? '').not.toMatch(/You can still remove their access/)
  })

  it('the button offers the levels for the saved role, not the one the list showed before', () => {
    const notice = accessNotice({ name: 'Sam Rivera', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: none })
    expect(notice?.give?.options).toEqual(['none', 'editor', 'reviewer', 'admin'])
  })
})

describe('give-again dialog, opened from the notice after a save', () => {
  it.each<{ name: string; facts: AdultFacts; status: MediaStatus; says: string }>([
    { name: 'a Mentor saved: the cause is saving their account', facts: { kind: 'mentor', active: true }, status: ended('editor'), says: 'Their Editor access ended because you saved their account. Choose a level to give it again.' },
    { name: 'a Parent saved: the cause is saving their staff access', facts: { kind: 'parent', active: true, staffAccess: true }, status: ended('reviewer'), says: 'Their Reviewer access ended because you saved their staff access. Choose a level to give it again.' },
  ])('$name', ({ facts, status, says }) => {
    expect(accessNotice({ name: 'Sam Rivera', outcome: 'ended', facts, status })?.give?.message).toBe(says)
  })

  it('a former Coach has no grant that ended, so the dialog keeps its plain introduction', () => {
    expect(accessNotice({ name: 'Sam Rivera', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: none })?.give?.message).toBeNull()
  })
})

describe('the general line when a grant has ended (not opened from the notice)', () => {
  it.each<{ name: string; facts: AdultFacts; says: RegExp; not?: RegExp }>([
    { name: 'a Mentor: ends when a Coach saves the account with Edit access, and nothing about a season', facts: { kind: 'mentor', active: true }, says: /^Their Editor access ended\. Access ends when a Coach saves their account with Edit access\. Choose a level to give it again\.$/, not: /season/ },
    { name: 'a Parent: ends when a Coach saves their staff access, or a new season starts (a Parent has no Edit access save)', facts: { kind: 'parent', active: true, staffAccess: true }, says: /^Their Editor access ended\. Access ends when a Coach saves their staff access, or when a new season starts\. Choose a level to give it again\.$/ },
  ])('$name', ({ facts, says, not }) => {
    const message = adultMediaView(facts, ended('editor')).message
    expect(message).toMatch(says)
    if (not) expect(message).not.toMatch(not)
  })
})

describe('archiveStudentNote (the Archive student confirm)', () => {
  it.each<{ name: string; status: MediaLookupState; note: string | null }>([
    { name: 'a student with access: their access ends too', status: holds('editor'), note: 'Their Venom Media access ends too.' },
    { name: 'a student Reviewer: their access ends too', status: holds('reviewer'), note: 'Their Venom Media access ends too.' },
    { name: 'a student with no access: the confirm is unchanged', status: none, note: null },
    { name: 'a grant that already ended: nothing more to end', status: ended('editor'), note: null },
    { name: 'still loading: nothing is said yet', status: 'loading', note: null },
    { name: 'could not be checked: says so, and that it ends if they have it', status: 'error', note: 'Venom Media access could not be checked. If they have it, it ends too.' },
  ])('$name', ({ status, note }) => {
    expect(archiveStudentNote(status)).toBe(note)
  })
})

describe('accessNotice when nothing ended after all', () => {
  it.each<{ name: string; outcome: 'ended' | 'unknown'; facts: AdultFacts; status: MediaLookupState; notice: 'none' | 'shown' }>([
    { name: 'unknown outcome, and they never had a grant: no notice, only the plain saved message', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: none, notice: 'none' },
    { name: 'unknown outcome, a Parent who never had a grant: no notice', outcome: 'unknown', facts: { kind: 'parent', active: true, staffAccess: true }, status: none, notice: 'none' },
    { name: 'unknown outcome, a grant is stored and ended: a notice', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: ended('editor'), notice: 'shown' },
    { name: 'unknown outcome, the lookup failed: a cautious notice', outcome: 'unknown', facts: { kind: 'mentor', active: true }, status: 'error', notice: 'shown' },
    { name: 'known to end (a Coach saved as a Mentor): a notice even with no stored grant', outcome: 'ended', facts: { kind: 'mentor', active: true }, status: none, notice: 'shown' },
  ])('$name', ({ outcome, facts, status, notice }) => {
    expect(accessNotice({ name: 'Sam Rivera', outcome, facts, status }) === null).toBe(notice === 'none')
  })
})

describe('give-again dialog cause blames this save only when the form knew it would end the access', () => {
  it.each<{ name: string; outcome: 'ended' | 'unknown'; facts: AdultFacts; says: RegExp }>([
    { name: 'a Mentor, known to end: because you saved their account', outcome: 'ended', facts: { kind: 'mentor', active: true }, says: /^Their Editor access ended because you saved their account\./ },
    { name: 'a Mentor, unknown outcome: the general rule, no blame', outcome: 'unknown', facts: { kind: 'mentor', active: true }, says: /^Their Editor access ended\. Access ends when a Coach saves their account with Edit access\./ },
    { name: 'a Parent, known to end: because you saved their staff access', outcome: 'ended', facts: { kind: 'parent', active: true, staffAccess: true }, says: /^Their Editor access ended because you saved their staff access\./ },
    { name: 'a Parent, unknown outcome: the general rule, no blame', outcome: 'unknown', facts: { kind: 'parent', active: true, staffAccess: true }, says: /^Their Editor access ended\. Access ends when a Coach saves their staff access, or when a new season starts\./ },
  ])('$name', ({ outcome, facts, says }) => {
    expect(accessNotice({ name: 'Sam Rivera', outcome, facts, status: ended('editor') })?.give?.message).toMatch(says)
  })
})
