import { useId, useState } from 'react'
import { cn } from 'cn'
import { DashboardTile, TileTitle } from '@/components/dashboard/DashboardTile'
import { dashboardButtonVariants, inset } from '@/components/dashboard/styles'
import { formatCounts, formatSlotLabel } from '../format'
import { volunteerCopy } from './copy'
import { openLabel, type HelpRow } from './logic'

const copy = volunteerCopy.help
/** Rows shown before "Show all": two, so the card stays short between What's left and Money on a phone. */
const FIRST_ROWS = 2

/** Upcoming open spots, soonest first, each with its own Sign up to help. The card is not rendered when nothing is open. */
export function HelpNeededCard({ rows, onSignUp }: { rows: HelpRow[]; onSignUp: (row: HelpRow) => void }) {
  const id = useId()
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, FIRST_ROWS)
  return <DashboardTile tone="quiet" aria-labelledby={id} className="gap-3">
    <TileTitle id={id}>{copy.title}</TileTitle>
    <p className="m-0 text-[15px] text-vs-text-2">{copy.intro}</p>
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {shown.map(row => {
        const where = [row.eventName, row.place].filter(Boolean).join(' · ')
        return <li key={row.jobId} className={cn(inset, 'flex flex-col gap-1 rounded-lg px-3 py-3')}>
          <span className="text-[16px] font-bold text-vs-heading">{row.title}</span>
          {where && <span className="text-[15px] text-vs-text-2">{where}</span>}
          <span className="text-[15px] text-vs-text">{row.spotCount > 1 ? `${copy.next}: ${formatSlotLabel(row.next)} (${formatCounts(row.next)})` : `${formatSlotLabel(row.next)} · ${formatCounts(row.next)}`}</span>
          {openLabel(row) && <span className="text-[15px] text-vs-text-2">{openLabel(row)}</span>}
          <button type="button" aria-label={copy.signUpFor(row.title)} onClick={() => onSignUp(row)} className={cn(dashboardButtonVariants({ tone: 'primary', size: 'lg' }), 'mt-2 self-start')}>{copy.signUp}</button>
        </li>
      })}
    </ul>
    {rows.length > FIRST_ROWS && <button type="button" aria-expanded={all} onClick={() => setAll(value => !value)} className={cn(dashboardButtonVariants({ tone: 'soft', size: 'md' }), 'self-start')}>{all ? copy.showFewer : copy.showAll(rows.length)}</button>}
  </DashboardTile>
}
