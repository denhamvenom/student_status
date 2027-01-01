import { useMemo, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router";
import { useQuery } from "convex/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { chicagoDateString } from "../../../../shared/chicago-time";
import { api } from "../../../../convex/_generated/api";
import type { Member } from "../accessRefusal";
import { byDay, counts, daysShown, eventsByDay, filtered, FILTERS, nextEvent, rangeLabel, rangeOf, stateFrom, stepped, VIEWS, type CalendarState } from "../calendar/logic";
import { DayList, MonthGrid, WeekGrid, type Shown } from "../calendar/Views";
import { EmptyState } from "../components";
import { calendar as copy, empty, postStatus, shell } from "../copy";
import { useOffline } from "../review/hooks";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { PHONE, useMedia } from "../useMedia";
import { useNow } from "../useNow";

/** "Next: <event> · in N days", for the first event the person may see. */
function NextStrip({ now }: { now: number }) {
  // Held still while the screen is open; which event is next is worked out against the running clock.
  const [loadedAt] = useState(() => Date.now());
  const events = useQuery(api.media.events.forMedia, { now: loadedAt });
  const next = events ? nextEvent(events, now) : null;
  if (!next) return null;
  return (
    <p className="cal-next">
      <span className="cal-next-name">{copy.nextEvent(next.name)}</span>
      <span aria-hidden="true">·</span>
      {next.days === 0 ? <strong>{copy.today}</strong> : <><span>{copy.inDays}</span><strong className="cal-next-num">{next.days}</strong><span>{copy.days(next.days)}</span></>}
    </p>
  );
}

function CalendarScreen() {
  const member = useOutletContext<Member>();
  const phone = useMedia(PHONE);
  const offline = useOffline();
  const now = useNow();
  const today = chicagoDateString(now);
  const [params, setParams] = useSearchParams();
  const { view, day, status } = stateFrom(params, today, phone);
  const days = useMemo(() => daysShown(view, day), [view, day]);
  const data = useQuery(api.media.calendar.range, rangeOf(days));

  // The address holds the view, so Back comes back to it. Changing it does not add to the history.
  const go = (change: Partial<CalendarState>) => {
    const next = { view, day, status, ...change };
    setParams({ view: next.view, day: next.day, ...(next.status === "all" ? {} : { status: next.status }) }, { replace: true });
  };

  /** A count of the summary shows only its posts; pressed again, it shows them all. */
  const count = (value: "pending" | "changes" | "failed", words: string) => <button type="button" aria-pressed={status === value} onClick={() => go({ status: status === value ? "all" : value })}>{words}</button>;

  let body;
  if (data === undefined) body = <RowsSkeleton />;
  else {
    const posts = filtered(data.posts, status);
    const shown: Shown = { days, posts: byDay(posts), events: eventsByDay(data.events, days), role: member.role, today, now };
    const total = counts(data.posts);
    // Days outside the chosen month are on the grid too, but a list only has its own.
    const noPostsShown = !days.some(value => shown.posts.has(value));
    const nothing = noPostsShown && shown.events.size === 0;
    const showAll = <button type="button" className={nothing ? "btn" : "btn sm"} onClick={() => go({ status: "all" })}>{copy.showAllStatuses}</button>;
    // With nothing to show, the whole empty block. With events below, one line, so they are not pushed off the screen.
    const noPosts = nothing
      ? <EmptyState title={empty.calendar} action={status === "all" ? { label: shell.newPost, to: "/compose" } : undefined}>{status === "all" ? null : showAll}</EmptyState>
      : <p className="cal-none"><span>{empty.calendar}</span>{status === "all" ? <Link className="btn sm" to="/compose">{shell.newPost}</Link> : showAll}</p>;
    body = (
      <>
        {total.posts > 0 ? (
          <div className="cal-summary" role="group" aria-label={copy.summaryLabel}>
            <span>{copy.posts(total.posts)}</span>
            {total.inReview > 0 ? count("pending", copy.inReview(total.inReview)) : null}
            {total.needChanges > 0 ? count("changes", copy.needChanges(total.needChanges)) : null}
            {total.failed > 0 ? count("failed", copy.failed(total.failed)) : null}
          </div>
        ) : null}
        {data.truncated ? <p className="cal-note" role="status">{copy.truncated[view]}</p> : null}
        {view === "month" ? <MonthGrid {...shown} selected={day} onSelect={value => go({ day: value })} /> : (
          <>
            {/* Events without posts still show, under the word that there are none. */}
            {noPostsShown ? noPosts : null}
            {nothing ? null : view === "week" && !phone ? <WeekGrid {...shown} /> : <DayList {...shown} />}
          </>
        )}
      </>
    );
  }

  return (
    <div className="cal">
      <NextStrip now={now} />
      <div className="cal-bar">
        <div className="seg" role="group" aria-label={copy.viewLabel}>
          {VIEWS.map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => go({ view: option })}>{copy.views[option]}</button>)}
        </div>
        <label className="cal-status">
          <span className="sr">{copy.statusLabel}</span>
          <select className="inp" value={status} onChange={event => go({ status: FILTERS.find(option => option === event.target.value) ?? "all" })}>
            <option value="all">{copy.allStatuses}</option>
            {FILTERS.map(option => <option key={option} value={option}>{postStatus[option]}</option>)}
          </select>
        </label>
        <div className="cal-range">
          <button type="button" className="btn iconbtn" aria-label={copy.previous[view]} title={copy.previous[view]} onClick={() => go({ day: stepped(view, day, -1, today) })}><ChevronLeft aria-hidden="true" strokeWidth={1.75} /></button>
          <strong aria-live="polite">{rangeLabel(view, day)}</strong>
          <button type="button" className="btn iconbtn" aria-label={copy.next[view]} title={copy.next[view]} onClick={() => go({ day: stepped(view, day, 1, today) })}><ChevronRight aria-hidden="true" strokeWidth={1.75} /></button>
          <button type="button" className="btn" onClick={() => go({ day: today })}>{copy.today}</button>
        </div>
      </div>
      {offline ? <p className="cal-note" role="status">{copy.offline}</p> : null}
      {/* The server shows drafts and returned posts to their author only, so an empty view does not mean there are none. */}
      {status === "draft" || status === "changes" ? <p className="cal-note" role="status">{copy.ownOnly[status]}</p> : null}
      {body}
    </div>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><CalendarScreen /></ScreenBoundary>;
}
