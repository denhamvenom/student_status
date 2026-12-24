import { Link } from 'react-router'
import { cn } from 'cn'
import { StatusBadge } from '@/components/dashboard/StatusBadge'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import type { CoachSummary, Loadable } from './contract'
import { links, volunteerRow, type VolunteerRow } from './logic'
import { Block, CreateLink, Empty, Failed, Loading, RowChevron } from './shared'
import { rowLink, rowList, rowTitle, tiny } from './styles'

const copy = coachHomeCopy

/** Phone: name, meter, then "3 of 4 filled · Next: …". Laptop: name and next spot on the left, meter on the right. */
function Row({ row }: { row: VolunteerRow }) {
  return <li>
    <Link to={row.to} className={cn(rowLink, 'grid grid-cols-[minmax(0,1fr)_18px] gap-x-3 gap-y-1.5 lg:grid-cols-[minmax(176px,2fr)_minmax(0,3fr)_18px] lg:gap-x-4')}>
      <span className="col-start-1 flex min-w-0 flex-col items-start gap-0.5">
        <span className={rowTitle}>{row.title}</span>
        <span className={cn(tiny, 'hidden lg:block')}>{row.nextSpot}</span>
        {row.badge && <StatusBadge tone="warning">{row.badge}</StatusBadge>}
      </span>
      <span className="col-start-1 flex min-w-0 flex-col gap-1.5 lg:col-start-2 lg:row-start-1">
        <span aria-hidden="true" className="block h-2 w-full overflow-hidden rounded-full bg-vs-ring-track ring-1 ring-vs-border-subtle ring-inset">
          <span className={cn('block h-full rounded-full', row.full ? 'bg-vs-success-fill' : 'bg-vs-primary')} style={{ width: `${row.pct}%` }} />
        </span>
        <span className={tiny}><b className="font-semibold text-vs-heading tabular-nums">{row.label}</b><span className="lg:hidden"> · {row.nextSpot}</span></span>
      </span>
      <RowChevron className="col-start-2 row-span-2 row-start-1 lg:col-start-3 lg:row-span-1" />
    </Link>
  </li>
}

function Needs({ summary, now }: { summary: CoachSummary; now: number }) {
  const { items, more } = summary.volunteerNeeds
  // "No open spots" only when every spot was read.
  if (items.length === 0) return <Empty>{more ? copy.volunteers.unchecked : copy.volunteers.empty}</Empty>
  return <ul className={rowList}>{items.map(item => <Row key={item.jobId} row={volunteerRow(item, now)} />)}</ul>
}

export function VolunteerNeeds({ summary, now, onRetry }: { summary: Loadable<CoachSummary>; now: number; onRetry: () => void }) {
  return <Block title={copy.volunteers.title} link={{ to: links.openSpots, text: copy.volunteers.seeAll }} className="lg:p-5">
    {summary === undefined ? <Loading text={copy.states.volunteers.loading} />
      : summary instanceof Error ? <Failed heading={copy.volunteers.title} message={copy.states.volunteers.failed} onRetry={onRetry} />
        : <Needs summary={summary} now={now} />}
    <CreateLink to={links.newVolunteerList}>{copy.volunteers.newList}</CreateLink>
  </Block>
}
