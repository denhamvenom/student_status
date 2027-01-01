import { Link } from 'react-router'
import { BedDouble, Car, Check, ChevronRight, CircleAlert, FileText } from 'lucide-react'
import { cn } from 'cn'
import { StatusBadge, type StatusBadgeTone } from '@/components/dashboard/StatusBadge'
import { eyebrow } from '@/components/dashboard/styles'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import type { CoachSummary, Loadable } from './contract'
import { eventRow, formsPlan, links, type EventChip, type EventRow } from './logic'
import { Block, CreateLink, Empty, Failed, Loading, RowChevron } from './shared'
import { rowLink, rowList, rowTitle, small } from './styles'

const copy = coachHomeCopy

const tones: Record<EventChip['tone'], StatusBadgeTone> = { urgent: 'urgent', warning: 'warning', success: 'success', calm: 'calm' }
/** A fact that needs nothing now is a plain chip. */
const neutral = 'border-vs-border-subtle bg-vs-inset-raised text-vs-text'

function Chip({ chip }: { chip: EventChip }) {
  const Icon = chip.icon === 'forms' ? (chip.tone === 'urgent' ? CircleAlert : FileText) : chip.icon === 'check' ? Check : chip.icon === 'seats' ? Car : chip.icon === 'rooms' ? BedDouble : null
  return <StatusBadge tone={tones[chip.tone]} className={chip.tone === 'calm' ? neutral : undefined}>{Icon && <Icon size={14} aria-hidden="true" />}{chip.text}</StatusBadge>
}

function Meter({ pct, label }: { pct: number; label: string }) {
  return <div className="flex min-w-0 flex-col gap-1.5">
    <span aria-hidden="true" className="block h-2 w-full overflow-hidden rounded-full bg-vs-ring-track ring-1 ring-vs-border-subtle ring-inset">
      <span className={cn('block h-full rounded-full', pct >= 100 ? 'bg-vs-success-fill' : 'bg-vs-primary')} style={{ width: `${pct}%` }} />
    </span>
    <span className="text-[12px] font-semibold text-vs-heading tabular-nums">{label}</span>
  </div>
}

function Event({ row }: { row: EventRow }) {
  const { details } = row
  return <li>
    <Link to={row.to} className={rowLink}>
      <span className="flex w-12 shrink-0 flex-col items-center self-start rounded-[10px] border border-vs-border bg-vs-card py-1">
        <span className={eyebrow}>{row.date.weekday}</span>{' '}
        <span className="text-[20px] leading-[1.1] font-bold text-vs-heading tabular-nums">{row.date.day}</span>{' '}
        <span className={eyebrow}>{row.date.month}</span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={rowTitle}>{row.title}</span>
        <span className={cn(small, '[overflow-wrap:anywhere]')}>{row.meta}</span>
        {row.chips.length > 0 && <span className="mt-1 flex flex-wrap gap-1.5">{row.chips.map(chip => <Chip key={chip.key} chip={chip} />)}</span>}
      </span>
      <RowChevron />
    </Link>
    {details && <div role="group" aria-label={row.detailsLabel} className="mx-3 mb-3 flex flex-col gap-2 rounded-[10px] border border-vs-border-subtle bg-vs-card p-3 lg:ml-[72px]">
      {(details.meter || details.chips.length > 0) && <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
        {details.meter && <div className="min-w-0 flex-1"><Meter {...details.meter} /></div>}
        {details.chips.length > 0 && <span className="flex shrink-0 flex-wrap gap-1.5">{details.chips.map(chip => <Chip key={chip.key} chip={chip} />)}</span>}
      </div>}
      {details.volunteers && <Link to={details.volunteers.to} className={cn(rowLink, '-mx-3 -mb-3 justify-between rounded-b-[10px] border-t border-vs-border-subtle py-0 text-[13px] font-semibold! text-vs-accent-text! tabular-nums', !details.meter && details.chips.length === 0 && '-mt-3 rounded-t-[10px] border-t-0')}>
        {details.volunteers.text}<ChevronRight size={16} aria-hidden="true" className="shrink-0" />
      </Link>}
    </div>}
  </li>
}

function Events({ summary, now }: { summary: CoachSummary; now: number }) {
  const plan = formsPlan(summary.needsYou.formsDue.events, now)
  return <>
    {summary.comingUp.length === 0 ? <Empty>{copy.comingUp.empty}</Empty>
      : <ul className={rowList}>{summary.comingUp.map(event => <Event key={event.eventId} row={eventRow(event, now, plan, summary.signingPaused)} />)}</ul>}
    {summary.truncated && <p className={cn(small, 'm-0')}>{copy.comingUp.truncated}</p>}
  </>
}

export function ComingUp({ summary, now, onRetry }: { summary: Loadable<CoachSummary>; now: number; onRetry: () => void }) {
  return <Block title={copy.comingUp.title} link={{ to: links.events, text: copy.comingUp.seeAll }} className="lg:p-5">
    {summary === undefined ? <Loading text={copy.states.comingUp.loading} />
      : summary instanceof Error ? <Failed heading={copy.comingUp.title} message={copy.states.comingUp.failed} onRetry={onRetry} />
        : <Events summary={summary} now={now} />}
    <CreateLink to={links.newEvent}>{copy.comingUp.newEvent}</CreateLink>
  </Block>
}
