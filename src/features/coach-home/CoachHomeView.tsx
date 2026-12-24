import { coachHomeCopy } from '@/copy/coach-home-copy'
import { ComingUp } from './ComingUp'
import type { CoachHomeHandlers, CoachSummary, Loadable, PinnedData, TeamMoneyData, WhoIsHereData } from './contract'
import { greetingLine } from './logic'
import { NeedsYou } from './NeedsYou'
import { PinnedAndKeyDates, SeasonReminders } from './PinnedAndSeason'
import { Guard } from './shared'
import { SummaryRow, TeamMoney, WhoIsHereNow } from './TeamStatus'
import { VolunteerNeeds } from './VolunteerNeeds'

const copy = coachHomeCopy

export type CoachHomeViewProps = {
  name: string
  /** The browser clock, for the greeting and "In 2 days". */
  now: number
  summary: Loadable<CoachSummary>
  here: Loadable<WhoIsHereData>
  money: Loadable<TeamMoneyData>
  pinned: Loadable<PinnedData>
  handlers: CoachHomeHandlers
}

/**
 * Coach Home, display only. One column on a phone, in DOM order: Needs you, summary row, Coming up, Volunteer needs, Who's here
 * now, Team money, Pinned and key dates, Season reminders. From 1024px, Needs you spans the page, Coming up and Volunteer needs
 * take the left column and the rest the right rail.
 */
export function CoachHomeView({ name, now, summary, here, money, pinned, handlers }: CoachHomeViewProps) {
  const { retrySummary, retryHere, retryMoney, retryPinned } = handlers
  return <div className="flex min-w-0 flex-col gap-3 font-sans text-vs-text lg:gap-4">
    <h1 className="m-0! font-sans! text-[14px]! leading-[1.3]! font-semibold! tracking-normal! text-vs-muted!">{greetingLine(now, name)}</h1>
    <Guard title={copy.needs.title} message={copy.states.needs.failed} urgent onRetry={retrySummary}>
      <NeedsYou summary={summary} money={money} now={now} onRetry={retrySummary} onRetryMoney={retryMoney} />
    </Guard>
    {/* The second row takes up any spare height, so the summary row never stretches to match the left column. */}
    <div className="flex min-w-0 flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-4">
      <div className="min-w-0 lg:col-start-2 lg:row-start-1">
        <Guard title={copy.summary.region} message={copy.states.summary.failed} onRetry={() => { retryHere(); retryMoney(); retrySummary() }}>
          <SummaryRow here={here} money={money} summary={summary} />
        </Guard>
      </div>
      <div className="flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:gap-4">
        <Guard title={copy.comingUp.title} message={copy.states.comingUp.failed} onRetry={retrySummary}><ComingUp summary={summary} now={now} onRetry={retrySummary} /></Guard>
        <Guard title={copy.volunteers.title} message={copy.states.volunteers.failed} onRetry={retrySummary}><VolunteerNeeds summary={summary} now={now} onRetry={retrySummary} /></Guard>
      </div>
      <div className="flex min-w-0 flex-col gap-3 lg:col-start-2 lg:row-start-2 lg:gap-4">
        <Guard title={copy.here.title} message={copy.states.here.failed} onRetry={retryHere}><WhoIsHereNow here={here} onRetry={retryHere} /></Guard>
        <Guard title={copy.money.title} message={copy.states.money.failed} onRetry={retryMoney}><TeamMoney money={money} onRetry={retryMoney} /></Guard>
        <Guard title={copy.pinned.title} message={copy.states.pinned.failed} onRetry={retryPinned}><PinnedAndKeyDates pinned={pinned} summary={summary} now={now} onRetry={retryPinned} /></Guard>
        <Guard title={copy.reminders.title} message={copy.states.seasonReminders.failed} onRetry={retrySummary}><SeasonReminders summary={summary} now={now} onRetry={retrySummary} /></Guard>
      </div>
    </div>
  </div>
}
