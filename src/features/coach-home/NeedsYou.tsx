import { useId } from 'react'
import { Link } from 'react-router'
import { CalendarX, Check, ChevronRight, CircleAlert, ClipboardCheck, Clock, FileText, Link2, Megaphone, PencilLine, Sparkles, UserMinus, UserPlus } from 'lucide-react'
import { cn } from 'cn'
import { DashboardTile } from '@/components/dashboard/DashboardTile'
import { StatusBadge } from '@/components/dashboard/StatusBadge'
import { focusRing } from '@/components/dashboard/styles'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import type { CoachSummary, Loadable, TeamMoneyData } from './contract'
import { needsView, splitLead, type NeedsIcon, type NeedsRow, type UrgentCard } from './logic'
import { RowChevron, Failed, Loading } from './shared'
import { blockTitle, rowLink, rowList } from './styles'

const copy = coachHomeCopy

const icons: Record<NeedsIcon, typeof UserPlus> = {
  join: UserPlus, withdrawal: UserMinus, connection: Link2, signup: ClipboardCheck, correction: PencilLine, assistant: Sparkles, notice: Megaphone, calendar: CalendarX, clock: Clock, alert: CircleAlert, forms: FileText,
}

/** The one red card: the whole card is one link, and its action only looks like a button. */
function Urgent({ card }: { card: UrgentCard }) {
  const lead = splitLead(card.title)
  return <Link to={card.to} aria-label={card.label} className={cn('flex min-h-11 flex-col gap-2 rounded-inset border border-vs-urgent-border bg-vs-urgent-soft p-4 text-vs-text! no-underline! hover:no-underline!', focusRing, 'min-[1180px]:self-start')}>
    <StatusBadge tone="urgent"><Clock size={14} aria-hidden="true" />{card.badge}</StatusBadge>
    <span className="flex items-start gap-3">
      {lead && <span className="text-[34px] leading-none font-bold text-vs-urgent tabular-nums">{lead.lead}</span>}
      <span className="min-w-0 text-[17px] leading-[1.3] font-semibold text-balance text-vs-heading [overflow-wrap:anywhere]">{lead ? lead.rest.trim() : card.title}</span>
    </span>
    {card.fact && <span className="text-[13px] font-normal text-vs-text tabular-nums">{card.fact}</span>}
    <span className="mt-auto inline-flex min-h-11 items-center justify-center gap-1 self-stretch rounded-[10px] border border-vs-urgent bg-vs-card px-4 py-2 text-center text-[13px] font-bold text-vs-urgent [overflow-wrap:anywhere] lg:self-start">
      {card.action}<ChevronRight size={18} aria-hidden="true" className="shrink-0" />
    </span>
  </Link>
}

function Row({ row }: { row: NeedsRow }) {
  const Icon = icons[row.icon]
  const lead = splitLead(row.text)
  const inside = <>
    <Icon size={20} aria-hidden="true" className="shrink-0 text-vs-accent-text" />
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 text-[15px] leading-[1.3] font-normal text-vs-text [overflow-wrap:anywhere]">{lead ? <><b className="font-semibold text-vs-heading tabular-nums">{lead.lead}</b>{lead.rest}</> : row.text}</span>
      {row.badge && <StatusBadge tone="warning">{row.badge.text}</StatusBadge>}
    </span>
    <RowChevron />
  </>
  const className = cn(rowLink, 'h-full min-h-[52px] py-2')
  return <li>{row.external ? <a href={row.to} className={className}>{inside}</a> : <Link to={row.to} className={className}>{inside}</Link>}</li>
}

/** Needs you: the red card beside the count rows on a wide screen; without a card the rows flow in two columns. */
export function NeedsYou({ summary, money, now, onRetry, onRetryMoney }: {
  summary: Loadable<CoachSummary>; money: Loadable<TeamMoneyData>; now: number; onRetry: () => void; onRetryMoney: () => void
}) {
  const id = useId()
  const view = summary === undefined || summary instanceof Error ? null : needsView(summary, money, now)
  let body
  if (summary === undefined) body = <Loading text={copy.states.needs.loading} />
  else if (!view) body = <Failed heading={copy.needs.title} message={copy.states.needs.failed} urgent onRetry={onRetry} />
  else if (view.urgent || view.rows.length > 0) {
    body = <div className={cn('flex flex-col gap-3', view.urgent && view.rows.length > 0 && 'min-[1180px]:grid min-[1180px]:grid-cols-2 min-[1180px]:gap-4')}>
      {view.urgent && <Urgent card={view.urgent} />}
      {view.rows.length > 0 && <ul className={cn(rowList, !view.urgent && 'lg:grid lg:grid-cols-2 lg:[&>li]:border-b')}>{view.rows.map(row => <Row key={row.key} row={row} />)}</ul>}
    </div>
  } else if (view.allClear) {
    body = <p className="m-0 flex min-h-11 items-center gap-3 text-[15px] text-vs-text">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full border border-vs-success-border bg-vs-success-soft text-vs-success"><Check size={16} /></span>
      {copy.needs.allClear}
    </p>
  } else {
    // Nothing is waiting in the summary, but team money can't be checked yet, so nothing is called caught up.
    body = view.money === 'error' ? <Failed heading={copy.needs.title} message={copy.states.money.failed} urgent onRetry={onRetryMoney} /> : <Loading text={copy.states.needs.loading} />
  }
  return <DashboardTile surface="hero" aria-labelledby={id} className="gap-3">
    <h2 id={id} tabIndex={-1} className={blockTitle}>{copy.needs.title}</h2>
    {body}
  </DashboardTile>
}
