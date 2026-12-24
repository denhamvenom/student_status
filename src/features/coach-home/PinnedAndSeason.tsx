import { useId } from 'react'
import { Link } from 'react-router'
import { Calendar, ChevronRight, Lock, Megaphone, RefreshCw } from 'lucide-react'
import { cn } from 'cn'
import { StatusBadge } from '@/components/dashboard/StatusBadge'
import { eyebrow } from '@/components/dashboard/styles'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import type { CoachSummary, Loadable, PinnedData } from './contract'
import { keyDateRows, links, pinnedRows, reminderRows } from './logic'
import { Block, CreateLink, Empty, Failed, Loading, RowChevron } from './shared'
import { rowLink, rowList, small, tiny } from './styles'

const copy = coachHomeCopy
const title = 'text-[13px] font-semibold text-vs-heading [overflow-wrap:anywhere]'

function Messages({ pinned, now }: { pinned: PinnedData; now: number }) {
  const rows = pinnedRows(pinned, now)
  return <>
    {rows.length === 0 && <Empty>{copy.pinned.empty}</Empty>}
    <ul className={rowList}>
      {rows.map(row => <li key={row.id}>
        <Link to={links.announcements} className={rowLink}>
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            {row.urgent && <StatusBadge tone="warning"><Megaphone size={14} aria-hidden="true" />{copy.pinned.urgent}</StatusBadge>}
            <span className={title}>{row.title}</span>{' '}
            {row.first && <span className="line-clamp-2 text-[13px] font-normal text-vs-text [overflow-wrap:anywhere]">{row.first}</span>}{' '}
            <span className={tiny}>{row.by}</span>
          </span>
          <RowChevron />
        </Link>
      </li>)}
      <li><Link to={links.announcements} className={cn(rowLink, 'justify-between py-0 text-[13px] font-semibold! text-vs-accent-text!')}>{copy.pinned.seeAll}<ChevronRight size={18} aria-hidden="true" className="shrink-0" /></Link></li>
    </ul>
  </>
}

/** Kickoff and the next competition. The subsection is left out when neither has a date to show; a failed lookup says so. */
function KeyDates({ summary, now }: { summary: CoachSummary | Error; now: number }) {
  const id = useId()
  const rows = summary instanceof Error ? [] : keyDateRows(summary.keyDates, summary.comingUp, now)
  if (!(summary instanceof Error) && rows.length === 0) return null
  const heading = <h3 id={id} className={cn(eyebrow, 'mt-1! mb-0! font-sans! text-[11px]! leading-[1.4]! font-semibold! tracking-[0.07em]!')}>{copy.pinned.keyDates}</h3>
  if (summary instanceof Error) return <>{heading}<p role="status" className={cn(small, 'm-0')}>{copy.pinned.keyDatesFailed}</p></>
  return <>
    {heading}
    <ul aria-labelledby={id} className={rowList}>
      {rows.map(row => <li key={row.key}>
        <Link to={row.to} className={rowLink}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className={tiny}>{row.label}</span>{' '}<span className={title}>{row.title}</span></span>{' '}
          <span className={cn(tiny, 'max-w-[45%] text-right tabular-nums')}>{row.when}</span>
          <RowChevron />
        </Link>
      </li>)}
    </ul>
  </>
}

export function PinnedAndKeyDates({ pinned, summary, now, onRetry }: { pinned: Loadable<PinnedData>; summary: Loadable<CoachSummary>; now: number; onRetry: () => void }) {
  return <Block title={copy.pinned.title}>
    {pinned === undefined ? <Loading text={copy.states.pinned.loading} />
      : pinned instanceof Error ? <Failed heading={copy.pinned.title} message={copy.states.pinned.failed} onRetry={onRetry} />
        : <Messages pinned={pinned} now={now} />}
    {summary !== undefined && <KeyDates summary={summary} now={now} />}
    <CreateLink to={links.announcements}>{copy.pinned.newAnnouncement}</CreateLink>
  </Block>
}

function Reminders({ summary, now }: { summary: CoachSummary; now: number }) {
  const rows = reminderRows(summary.seasonReminders, summary.keyDates.kickoffAt, now)
  if (rows.length === 0) return <Empty>{copy.reminders.empty}</Empty>
  return <ul className={rowList}>
    {rows.map(row => {
      const Icon = row.icon === 'refresh' ? RefreshCw : Calendar
      return <li key={row.key}>
        <Link to={row.to} className={rowLink}>
          <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center self-start rounded-full bg-vs-inset-raised text-vs-accent-text"><Icon size={14} /></span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className={title}>{row.title}</span>{' '}{row.detail && <span className={tiny}>{row.detail}</span>}</span>
          <RowChevron />
        </Link>
      </li>
    })}
  </ul>
}

export function SeasonReminders({ summary, now, onRetry }: { summary: Loadable<CoachSummary>; now: number; onRetry: () => void }) {
  return <Block title={copy.reminders.title} link={{ to: links.season, text: copy.reminders.seeAll }}>
    <span className="inline-flex min-h-[22px] w-fit items-center gap-1 rounded-full border border-vs-border-subtle bg-vs-inset-raised px-2 text-[12px] font-semibold text-vs-text"><Lock size={14} aria-hidden="true" />{copy.reminders.lock}</span>
    {summary === undefined ? <Loading text={copy.states.seasonReminders.loading} />
      : summary instanceof Error ? <Failed heading={copy.reminders.title} message={copy.states.seasonReminders.failed} onRetry={onRetry} />
        : <Reminders summary={summary} now={now} />}
  </Block>
}
