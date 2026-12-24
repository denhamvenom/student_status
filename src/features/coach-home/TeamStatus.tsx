import { useId } from 'react'
import { Link } from 'react-router'
import { Clock } from 'lucide-react'
import { cn } from 'cn'
import { Avatar } from '@/components/dashboard/Avatar'
import { DashboardTile } from '@/components/dashboard/DashboardTile'
import { focusRing, inset } from '@/components/dashboard/styles'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import type { CoachSummary, Loadable, TeamMoneyData, WhoIsHereData } from './contract'
import { hereView, links, moneyView, summaryCells } from './logic'
import { Block, Empty, Failed, Loading } from './shared'
import { small, tiny } from './styles'

const copy = coachHomeCopy

/** "Is the team OK?": three linked numbers, each from its own source. */
export function SummaryRow({ here, money, summary }: { here: Loadable<WhoIsHereData>; money: Loadable<TeamMoneyData>; summary: Loadable<CoachSummary> }) {
  const id = useId()
  const sources = [here, money, summary]
  // The cells show "…" or "—"; this says the same thing once, in words.
  const state = sources.some(source => source instanceof Error) ? copy.states.summary.failed : sources.includes(undefined) ? copy.states.summary.loading : ''
  return <DashboardTile aria-labelledby={id} className="p-0!">
    <h2 id={id} tabIndex={-1} className="sr-only">{copy.summary.region}</h2>
    <p role="status" className="sr-only">{state}</p>
    <div className="grid grid-cols-3 divide-x divide-vs-border-subtle">
      {summaryCells(here, money, summary).map(cell => <Link key={cell.key} to={cell.to} className={cn('flex min-h-[76px] min-w-0 flex-col gap-0.5 p-3 text-vs-text! no-underline! hover:bg-vs-inset hover:no-underline!', focusRing, 'focus-visible:-outline-offset-3!')}>
        <span className="text-[20px] leading-[1.1] font-bold text-vs-heading tabular-nums [overflow-wrap:anywhere]">
          {cell.spoken ? <><span aria-hidden="true">{cell.value}</span><span className="sr-only">{cell.spoken}</span></> : cell.value}
        </span>{' '}
        <span className="text-[12px] leading-[1.25] font-semibold text-vs-accent-text">{cell.label}</span>
      </Link>)}
    </div>
  </DashboardTile>
}

function Here({ data }: { data: WhoIsHereData }) {
  if (data.count === 0) return <Empty>{copy.here.empty}</Empty>
  const view = hereView(data)
  return <div className="flex flex-col items-start gap-2">
    <p className="m-0 inline-flex items-center gap-1.5 text-[12px] font-semibold text-vs-success"><span aria-hidden="true" className="size-2 rounded-full bg-vs-success-fill" />{copy.here.where}</p>
    <div role="img" aria-label={view.label} className="flex flex-wrap items-center pl-1.5">
      {view.avatars.map((avatar, i) => <Avatar key={`${avatar.name}-${i}`} initials={avatar.initials} tone="coach" size="lg" className="-ml-1.5 border-2 border-vs-card" />)}
      {view.more && <span aria-hidden="true" className="ml-2 inline-flex min-h-[22px] items-center rounded-full border border-vs-border-subtle bg-vs-inset-raised px-2 text-[12px] font-semibold text-vs-text tabular-nums">{view.more}</span>}
    </div>
    {view.firstClockIn && <p className={cn(small, 'm-0')}>{view.firstClockIn}</p>}
  </div>
}

export function WhoIsHereNow({ here, onRetry }: { here: Loadable<WhoIsHereData>; onRetry: () => void }) {
  return <Block title={copy.here.title} link={{ to: links.attendance, text: copy.open(copy.pages.attendance) }}>
    {here === undefined ? <Loading text={copy.states.here.loading} />
      : here instanceof Error ? <Failed heading={copy.here.title} message={copy.states.here.failed} onRetry={onRetry} />
        : <Here data={here} />}
  </Block>
}

function Money({ money, onRetry }: { money: Loadable<TeamMoneyData>; onRetry: () => void }) {
  const view = moneyView(money)
  switch (view.kind) {
    case 'loading': return <Loading text={copy.states.money.loading} />
    case 'error': return <Failed heading={copy.money.title} message={copy.states.money.failed} onRetry={onRetry} />
    // The totals need a Coach's review on Money; asking again would not help.
    case 'failed': return <p className="m-0 text-[13px] text-vs-text">{copy.money.failed}</p>
    case 'updating': return <p className={cn(inset, 'm-0 flex items-start gap-2 p-3 text-[13px] text-vs-text')}><Clock size={16} aria-hidden="true" className="mt-px shrink-0 text-vs-accent-text" />{copy.money.updating}</p>
    case 'ready': return <>
      <dl className="m-0 flex flex-col divide-y divide-vs-border-subtle">
        {([[copy.money.raised, view.raised ?? copy.money.raisedNotReady], [copy.money.travelTeam, view.travelTeam]] as const).map(([label, value]) => <div key={label} className="flex min-h-10 items-center justify-between gap-2">
          <dt className={small}>{label}</dt>
          <dd className="m-0 text-[15px] font-bold text-vs-heading tabular-nums">{value}</dd>
        </div>)}
      </dl>
      {view.updated && <p className={cn(tiny, 'm-0')}>{view.updated}</p>}
    </>
  }
}

export function TeamMoney({ money, onRetry }: { money: Loadable<TeamMoneyData>; onRetry: () => void }) {
  return <Block title={copy.money.title} link={{ to: links.money, text: copy.open(copy.pages.money) }}>
    <Money money={money} onRetry={onRetry} />
  </Block>
}
