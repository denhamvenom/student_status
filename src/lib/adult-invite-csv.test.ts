import { describe, expect, it } from 'vitest'
import { adultInviteTemplateCsv, decodeCsvFile, parseAdultInviteCsv, readYesNo, reviewAdultInviteDrafts } from './adult-invite-csv'

const header = 'Name,Email,Role,Money editing,Health export'
const read = (body: string, head = header) => parseAdultInviteCsv(`${head}\n${body}`)

describe('adult invitation CSV', () => {
  it('reads an Excel export: byte order mark, CRLF, quotes, commas in names and blank lines', () => {
    const rows = parseAdultInviteCsv('\uFEFF' + [header, '"Rivera, Ana ""AJ""",ana@example.org,Mentor,No,No', '', ',,,,', 'Lee Lead,lee@example.org,Travel Lead,Yes,Y', ''].join('\r\n'))
    expect(rows).toMatchObject([
      { name: 'Rivera, Ana "AJ"', email: 'ana@example.org', role: 'mentor', financialEdit: false, healthExport: false, line: 2 },
      { name: 'Lee Lead', email: 'lee@example.org', role: 'travelLead', financialEdit: true, healthExport: true, line: 5 },
    ])
  })

  it('is forgiving about heading case, column order, spacing and extra columns', () => {
    const rows = parseAdultInviteCsv('notes, ROLE ,email address,health  export,MONEY EDITING ACCESS,name\nhi,  travel-lead ,A@Example.org,true,n,Ana')
    expect(rows).toMatchObject([{ name: 'Ana', email: 'A@Example.org', role: 'travelLead', financialEdit: false, healthExport: true }])
  })

  it.each([
    ['Yes', true], [' y ', true], ['TRUE', true], ['1', true],
    ['No', false], ['n', false], ['false', false], ['', false], ['0', false],
    ['maybe', null], ['si', null],
  ])('reads %j as %s', (text, expected) => expect(readYesNo(text)).toBe(expected))

  it('leaves the choices the file got wrong for the review instead of changing them', () => {
    const [coach, unknown, unclear, grants] = read([
      'A,a@example.org,Coach,No,No', 'B,b@example.org,Parent,No,No', 'C,c@example.org,Mentor,maybe,No', 'D,d@example.org,Mentor,Yes,Yes',
    ].join('\n'))
    expect([coach.role, unknown.role, unclear.unclearYesNo.financialEdit, grants.financialEdit, grants.role]).toEqual(['coach', '', true, true, 'mentor'])
    expect(reviewAdultInviteDrafts([coach, unknown, unclear, grants]).map(row => row.problem)).toEqual([
      expect.stringContaining('Coaches can’t be invited'), expect.stringContaining('Choose Mentor or Travel Lead'),
      expect.stringContaining('Money editing access must be Yes or No'), expect.stringContaining('only for Travel Leads'),
    ])
  })

  it('flags an email repeated in the file and a bad or missing email, without flagging the first copy', () => {
    const drafts = read('A,same@example.org,Mentor,No,No\nB,SAME@example.org ,Mentor,No,No\nC,nope,Mentor,No,No\nD,,Mentor,No,No')
    expect(reviewAdultInviteDrafts(drafts).map(row => row.problem)).toEqual([null, expect.stringContaining('also in row 2'), expect.stringContaining('doesn’t look right'), expect.stringContaining('Add an email')])
  })

  it('refuses a file without the needed columns, without people, with a broken quote or with too many people', () => {
    expect(() => parseAdultInviteCsv('Name,Phone\nA,1')).toThrow(/first row/i)
    expect(() => parseAdultInviteCsv(`${header}\n,,,,\n`)).toThrow(/at least one person/i)
    expect(() => read('"Ana,a@example.org,Mentor,No,No')).toThrow(/unclosed quote/i)
    expect(read('A,a@example.org,Mentor,No,No\n'.repeat(50))).toHaveLength(50)
    expect(() => read('A,a@example.org,Mentor,No,No\n'.repeat(51))).toThrow(/at most 50/i)
  })

  it('makes a template with the heading row and one fictional example that is flagged until it is removed', () => {
    const csv = adultInviteTemplateCsv()
    expect(csv.startsWith(String.fromCharCode(0xfeff) + '"Name","Email","Role","Money editing","Health export"\r\n')).toBe(true)
    const [example, ...rest] = parseAdultInviteCsv(csv)
    expect(rest).toHaveLength(0)
    expect(example.email).toMatch(/@example\.invalid$/)
    expect(reviewAdultInviteDrafts([example])[0].problem).toBe('Remove the example row before sending.')
  })

  it('flags hidden characters, web addresses and broken characters in names', () => {
    const name = (value: string) => reviewAdultInviteDrafts(read(`"${value}",a@example.org,Mentor,No,No`))[0].problem
    expect(name('Ana')).toBeNull()
    expect(name("José O’Neil-García Jr.")).toBeNull()
    expect(name(`Ana${String.fromCharCode(0x200b)}`)).toMatch(/hidden or unusual/)
    expect(name(`Ana${String.fromCharCode(0x202e)}`)).toMatch(/hidden or unusual/)
    expect(name('www.example.org')).toMatch(/web address/)
    expect(name('https://example.org')).toMatch(/web address/)
    expect(name('ana@example.org')).toMatch(/web address/)
    expect(name(`Jos${String.fromCharCode(0xfffd)}`)).toMatch(/CSV UTF-8/)
    // A UTF-8 file read as Windows-1252 leaves C1 controls: the advice is about the file, not the characters.
    expect(name(`Jos${String.fromCharCode(0x92)}`)).toMatch(/CSV UTF-8/)
    // Zero-width joiners and non-joiners belong to real names.
    expect(name(`می${String.fromCharCode(0x200c)}خواهم`)).toBeNull()
    expect(name(`क${String.fromCharCode(0x094d, 0x200d)}ष`)).toBeNull()
  })

  describe('reading the file', () => {
    const bytes = (values: number[]) => new Uint8Array(values).buffer
    it('reads UTF-8, with or without a byte order mark', () => {
      expect(decodeCsvFile(new TextEncoder().encode('José,ñ').buffer)).toBe('José,ñ')
      expect(decodeCsvFile(bytes([0xef, 0xbb, 0xbf, 0x4a]))).toBe('J')
    })
    it('falls back to Windows-1252 when the bytes are not UTF-8, as in older Excel exports', () => {
      expect(decodeCsvFile(bytes([0x4a, 0x6f, 0x73, 0xe9]))).toBe('José')
    })
  })
})
