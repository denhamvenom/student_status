import { normalizeEmail } from './contact-format'

/** Rules for inviting several Mentors and Travel Leads at once. The page and the server both use these, so the page's review matches what the server accepts. */
export const MAX_ADULT_INVITE_ROWS = 50
export const MAX_ADULT_INVITE_NAME = 100
/** The template's fictional example address. A row with it can never be sent. */
export const EXAMPLE_INVITE_DOMAIN = '@example.invalid'
export type AdultInviteRole = 'mentor' | 'travelLead'
export type AdultInviteRowInput = { name: string; email: string; role: string; financialEdit: boolean; healthExport: boolean }
export type AdultInviteRowCheck = { problem: string | null; name: string; email: string; role: AdultInviteRole | null }

export const adultInviteProblems = {
  noEmail: 'Add an email address.',
  badEmail: 'This email address doesn’t look right. Use the form name@example.com.',
  example: 'Remove the example row before sending.',
  longName: `Use a name of ${MAX_ADULT_INVITE_NAME} characters or fewer.`,
  oddName: 'Remove the hidden or unusual characters from this name.',
  linkInName: 'Remove the web address or email address from this name.',
  badEncoding: 'This name has characters that didn’t read correctly. Save the file as CSV UTF-8, then upload it again.',
  coach: 'Coaches can’t be invited from a file. Remove this row, then invite the Coach one at a time with the form on this page.',
  noRole: 'Choose Mentor or Travel Lead as the role.',
  grants: 'Money editing access and Health export access are only for Travel Leads. Change the role to Travel Lead, or turn those options off.',
} as const

export const cleanAdultInviteName = (value: string) => value.replace(/\s+/g, ' ').trim()

/** Reads a role the way a person types it in a spreadsheet. `coach` is recognized only so it can be refused with a clear message. */
export function readAdultInviteRole(value: string): AdultInviteRole | 'coach' | null {
  const text = value.toLowerCase().replace(/[-_\s]+/g, ' ').trim()
  if (text === 'mentor') return 'mentor'
  if (text === 'travel lead' || text === 'travellead') return 'travelLead'
  if (text === 'coach') return 'coach'
  return null
}

// Zero-width joiners and non-joiners are part of Persian and Indic names, so they are allowed.
const JOINERS = String.fromCharCode(0x200c, 0x200d)
const isC1Control = (character: string) => character.charCodeAt(0) >= 0x80 && character.charCodeAt(0) <= 0x9f

/** The name goes into an email greeting, so it must be plain text: no control, bidirectional or other invisible characters (except joiners) and no links. */
function nameProblem(name: string): string | null {
  if (name.length > MAX_ADULT_INVITE_NAME) return adultInviteProblems.longName
  if (name.includes('\uFFFD')) return adultInviteProblems.badEncoding
  // C1 controls are what a UTF-8 file looks like after it is read as Windows-1252, so the fix is the file's encoding.
  if ([...name].some(isC1Control)) return adultInviteProblems.badEncoding
  if (/\p{C}/u.test([...name].filter(character => !JOINERS.includes(character)).join('')) || /[<>]/.test(name)) return adultInviteProblems.oddName
  if (/:\/\/|www\.|@/i.test(name)) return adultInviteProblems.linkInName
  return null
}

export function checkAdultInviteRow(row: AdultInviteRowInput): AdultInviteRowCheck {
  const name = cleanAdultInviteName(row.name)
  let email = row.email.trim().toLowerCase()
  const role = readAdultInviteRole(row.role)
  const result = (problem: string | null): AdultInviteRowCheck => ({ problem, name, email, role: role === 'mentor' || role === 'travelLead' ? role : null })
  if (!email) return result(adultInviteProblems.noEmail)
  try { email = normalizeEmail(email) } catch { return result(adultInviteProblems.badEmail) }
  if (email.endsWith(EXAMPLE_INVITE_DOMAIN)) return result(adultInviteProblems.example)
  const badName = nameProblem(name)
  if (badName) return result(badName)
  if (role === 'coach') return result(adultInviteProblems.coach)
  if (!role) return result(adultInviteProblems.noRole)
  if (role === 'mentor' && (row.financialEdit || row.healthExport)) return result(adultInviteProblems.grants)
  return result(null)
}
