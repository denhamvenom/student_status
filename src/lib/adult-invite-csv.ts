import { MAX_ADULT_INVITE_ROWS, checkAdultInviteRow, readAdultInviteRole, type AdultInviteRole } from '../../shared/adult-invite-rows'
import { accountCopy } from './account-copy'
import { MAX_INVITE_CSV_BYTES, readCsvCells } from './bulk-invite-csv'

const text = accountCopy.adults.bulk

export { MAX_ADULT_INVITE_ROWS }
export const ADULT_INVITE_HEADER = ['Name', 'Email', 'Role', 'Money editing', 'Health export']
// Clearly fictional, so nobody sends a real invitation by leaving the example row in.
const EXAMPLE_ROW = ['Example Person', 'example.person@example.invalid', 'Mentor', 'No', 'No']

/** One row of the file as the review step edits it. `null` flags mean the file said something other than Yes or No. */
export type AdultInviteDraft = {
  id: number
  line: number
  name: string
  email: string
  role: AdultInviteRole | 'coach' | ''
  financialEdit: boolean
  healthExport: boolean
  /** The file's Money editing or Health export cell was not a yes/no answer; cleared when the person sets it in the review. */
  unclearYesNo: { financialEdit: boolean; healthExport: boolean }
}

const columnNames: Record<string, 'name' | 'email' | 'role' | 'financialEdit' | 'healthExport'> = {
  name: 'name', 'full name': 'name',
  email: 'email', 'email address': 'email',
  role: 'role',
  'money editing': 'financialEdit', 'money editing access': 'financialEdit',
  'health export': 'healthExport', 'health export access': 'healthExport',
}
const columnKey = (value: string) => columnNames[value.replace(/[\s_-]+/g, ' ').trim().toLowerCase()]

/** Reads a file's bytes as UTF-8, and as Windows-1252 (older Excel's "CSV") when they aren't valid UTF-8. */
export function decodeCsvFile(bytes: ArrayBuffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) }
}

/** Yes/No the way people type it. A blank cell means No; anything else unreadable returns null. */
export function readYesNo(value: string): boolean | null {
  const text = value.trim().toLowerCase()
  if (['', 'no', 'n', 'false', '0'].includes(text)) return false
  if (['yes', 'y', 'true', '1'].includes(text)) return true
  return null
}

export function parseAdultInviteCsv(input: string): AdultInviteDraft[] {
  if (new TextEncoder().encode(input).length > MAX_INVITE_CSV_BYTES) throw new Error(text.fileTooLarge)
  const rows = readCsvCells(input.replace(/^\uFEFF/, ''))
  const columns = new Map<string, number>()
  rows[0]?.forEach((cell, index) => { const key = columnKey(cell); if (key && !columns.has(key)) columns.set(key, index) })
  if (!columns.has('email') || !columns.has('role')) throw new Error(text.fileHeadings)
  const cell = (row: string[], key: string) => { const index = columns.get(key); return index === undefined ? '' : (row[index] ?? '') }
  const data = rows.slice(1).map((row, index) => ({ row, line: index + 2 })).filter(({ row }) => row.some(value => value.trim()))
  if (!data.length) throw new Error(text.fileEmpty)
  if (data.length > MAX_ADULT_INVITE_ROWS) throw new Error(text.fileTooMany(MAX_ADULT_INVITE_ROWS))
  return data.map(({ row, line }, index) => {
    const money = readYesNo(cell(row, 'financialEdit')), health = readYesNo(cell(row, 'healthExport'))
    return {
      id: index, line, name: cell(row, 'name').trim(), email: cell(row, 'email').trim(),
      role: readAdultInviteRole(cell(row, 'role')) ?? '', financialEdit: money === true, healthExport: health === true,
      unclearYesNo: { financialEdit: money === null, healthExport: health === null },
    }
  })
}

export type AdultInviteReview = { problem: string | null; email: string }

/** What is wrong with each row, if anything, including an email repeated in the file. The server checks again when the invitations are sent. */
export function reviewAdultInviteDrafts(drafts: AdultInviteDraft[]): AdultInviteReview[] {
  const firstSeen = new Map<string, number>()
  return drafts.map(draft => {
    const checked = checkAdultInviteRow({ name: draft.name, email: draft.email, role: draft.role, financialEdit: draft.financialEdit, healthExport: draft.healthExport })
    const unclear = draft.unclearYesNo.financialEdit ? 'Money editing access' : draft.unclearYesNo.healthExport ? 'Health export access' : null
    let problem = checked.problem
    if (!problem && unclear) problem = `${unclear} must be Yes or No. Choose it here, or fix the file and upload it again.`
    if (!problem) {
      const earlier = firstSeen.get(checked.email)
      if (earlier !== undefined) problem = `This email address is also in row ${earlier}. Remove one of the two rows.`
      else firstSeen.set(checked.email, draft.line)
    }
    return { problem, email: checked.email }
  })
}

const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
/** A blank template: the heading row and one fictional example row. Opens correctly in Excel (byte order mark, CRLF). */
export function adultInviteTemplateCsv(): string {
  return '\uFEFF' + [ADULT_INVITE_HEADER, EXAMPLE_ROW].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
}
