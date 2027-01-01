import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { CircleDashed, Film, Image as ImageIcon } from "lucide-react";
import { chicagoMidnight } from "../../../../shared/chicago-time";
import type { StaffRole } from "../access";
import { calendar as copy, review as reviewCopy } from "../copy";
import { centralWords } from "../myPosts";
import { StatusMark } from "../postStatus";
import { platformWords } from "../review/logic";
import { dayNumber, gridHours, monthStart, opensTo, placeByTime, weekdayShort, type CalendarEvent, type Day, type Entry } from "./logic";

// The three views. A day is a Central calendar day, and every time shown is Central.

const TYPE_ICONS = { post: ImageIcon, reel: Film, story: CircleDashed } as const;
const HOUR_PX = 64;
/** How many posts a day's box in the month shows by name before it counts the rest. */
const MONTH_SHOWN = 2;

export type Shown = { days: readonly Day[]; posts: ReadonlyMap<Day, Entry[]>; events: ReadonlyMap<Day, CalendarEvent[]>; role: StaffRole; today: Day; now: number };

const timeWords = (at: number, now: number) => centralWords(at, now).time;
const dateWords = (day: Day, now: number) => centralWords(chicagoMidnight(day) + 43_200_000, now).date;
const headingFor = (day: Day, today: Day, now: number) => (day === today ? copy.todayHeading(dateWords(day, now)) : dateWords(day, now));

/** A link where the entry leads somewhere, plain content where it does not. */
function Opens({ entry, role, className, style, children }: { entry: Entry; role: StaffRole; className: string; style?: CSSProperties; children: ReactNode }) {
  const to = opensTo(entry, role);
  return to ? <Link className={className} style={style} to={to}>{children}</Link> : <div className={className} style={style}>{children}</div>;
}

function Picture({ entry }: { entry: Entry }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const picture = entry.view === "full" ? entry.picture : null;
  const Icon = TYPE_ICONS[entry.type];
  return (
    <span className="mine-pic">
      {picture && picture.url !== brokenUrl
        ? <img src={picture.url} alt="" width={picture.width} height={picture.height} loading="lazy" decoding="async" onError={() => setBrokenUrl(picture.url)} />
        : <Icon aria-hidden="true" strokeWidth={1.5} />}
    </span>
  );
}

/** Another person's post, seen by an Editor, carries only what the server sends of it. */
function metaOf(entry: Entry, now: number): string {
  const who = entry.view === "full" ? (entry.mine ? copy.you : entry.authorName) : "";
  return [timeWords(entry.time, now), reviewCopy.types[entry.type], platformWords(entry.platforms), who].filter(Boolean).join(" · ");
}

function Rows({ entries, role, now }: { entries: readonly Entry[]; role: StaffRole; now: number }) {
  return (
    <ul className="cal-rows">
      {entries.map((entry, place) => (
        <li key={entry.view === "full" ? entry.id : `${entry.time} ${place}`} className="cal-row">
          <Opens entry={entry} role={role} className="cal-item">
            <Picture entry={entry} />
            <span className="mine-main">
              <strong>{entry.title}</strong>
              <span className="mine-meta">{metaOf(entry, now)}</span>
            </span>
            <StatusMark status={entry.status} />
          </Opens>
        </li>
      ))}
    </ul>
  );
}

/** `timed`: the time is in the words, where there is room for it. In a grid it is only the box's title. */
function EventBars({ events, now, timed = false }: { events: readonly CalendarEvent[]; now: number; timed?: boolean }) {
  return (
    <ul className="cal-events" aria-label={copy.eventsRow}>
      {events.map(event => {
        const words = event.allDay ? event.name : `${event.name} · ${timeWords(event.startsAt, now)}`;
        return <li key={event._id} className="cal-event" title={words}>{timed ? words : event.name}</li>;
      })}
    </ul>
  );
}

/** Days with something on them, one under the other: the list view, and a week on a phone. */
export function DayList({ days, posts, events, role, today, now }: Shown) {
  return (
    <div className="cal-days">
      {days.filter(day => posts.has(day) || events.has(day)).map(day => (
        <section key={day} className="cal-day">
          <h3>{headingFor(day, today, now)}</h3>
          {events.has(day) ? <EventBars events={events.get(day) ?? []} now={now} timed /> : null}
          {posts.has(day) ? <Rows entries={posts.get(day) ?? []} role={role} now={now} /> : null}
        </section>
      ))}
    </div>
  );
}

/** The week on a wide screen: events across the top, posts placed by their time. It scrolls sideways when the columns do not fit. */
export function WeekGrid({ days, posts, events, role, today, now }: Shown) {
  const { first, end } = gridHours(days.flatMap(day => posts.get(day) ?? []));
  const height = (end - first) * HOUR_PX;
  return (
    <div className="cal-time" role="region" aria-label={copy.timeAxis} tabIndex={0}>
      <div className="cal-time-in">
        <div className="cal-time-row cal-time-head">
          <span />
          {days.map(day => <h3 key={day} className={day === today ? "is-today" : undefined} aria-label={headingFor(day, today, now)}>{weekdayShort(day)} <b>{dayNumber(day)}</b></h3>)}
        </div>
        <div className="cal-time-row cal-time-all">
          <span>{copy.eventsRow}</span>
          {days.map(day => <div key={day}>{events.has(day) ? <EventBars events={events.get(day) ?? []} now={now} /> : null}</div>)}
        </div>
        <div className="cal-time-row">
          <div className="cal-axis" aria-hidden="true" style={{ height }}>
            {Array.from({ length: end - first }, (_, place) => {
              const hour = (first + place) % 24;
              return <span key={place} style={{ top: place * HOUR_PX }}>{`${hour % 12 || 12} ${hour < 12 ? "am" : "pm"}`}</span>;
            })}
          </div>
          {days.map(day => (
            <ul key={day} className="cal-column" aria-label={headingFor(day, today, now)} style={{ height }}>
              {placeByTime(posts.get(day) ?? []).map(({ entry, minute, lane, lanes }, place) => (
                <li key={entry.view === "full" ? entry.id : place} style={{ top: (minute / 60 - first) * HOUR_PX, left: `${(lane / lanes) * 100}%`, width: `${100 / lanes}%` }}>
                  <Opens entry={entry} role={role} className={`cal-slot st-${entry.status}`}>
                    <strong>{entry.title}</strong>
                    <span>{timeWords(entry.time, now)}</span>
                    <StatusMark status={entry.status} />
                  </Opens>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A month in whole weeks. Choosing a day lists it under the grid. On a phone a day shows dots and a count. */
export function MonthGrid({ days, posts, events, role, today, now, selected, onSelect }: Shown & { selected: Day; onSelect: (day: Day) => void }) {
  const month = monthStart(selected);
  const chosenPosts = posts.get(selected) ?? [], chosenEvents = events.get(selected) ?? [];
  // The key names only the marks that are on the grid.
  const marked = [...new Set(days.flatMap(day => (posts.get(day) ?? []).map(entry => entry.status)))];
  const hasEvents = days.some(day => events.has(day));
  return (
    <>
      <div className="cal-month">
        <div className="cal-month-head" aria-hidden="true">{days.slice(0, 7).map(day => <span key={day}>{weekdayShort(day)}</span>)}</div>
        <ul className="cal-month-grid">
          {days.map(day => {
            const here = posts.get(day) ?? [], on = events.get(day) ?? [];
            const rest = here.length - MONTH_SHOWN;
            return (
              <li key={day} className={["cal-cell", monthStart(day) === month ? "" : "out", day === selected ? "sel" : "", day === today ? "today" : ""].filter(Boolean).join(" ")}>
                <button type="button" className="cal-cell-day" aria-pressed={day === selected} aria-current={day === today ? "date" : undefined} aria-label={copy.dayName(dateWords(day, now), here.length, on.length)} onClick={() => onSelect(day)}>
                  <span className="cal-cell-num">{dayNumber(day)}</span>
                  <span className="cal-dots" aria-hidden="true">
                    {on.length > 0 ? <i className="cal-dot-event" /> : null}
                    {here.slice(0, 3).map((entry, place) => <i key={place} className={`st-${entry.status}`}><span className="status-shape" /></i>)}
                    {here.length > 3 ? <small>{copy.moreShort(here.length - 3)}</small> : null}
                  </span>
                </button>
                {on.length > 0 ? <EventBars events={on} now={now} /> : null}
                <ul className="cal-chips">
                  {here.slice(0, MONTH_SHOWN).map((entry, place) => (
                    <li key={entry.view === "full" ? entry.id : place}>
                      <Opens entry={entry} role={role} className={`cal-chip st-${entry.status}`}>
                        <span className="status-shape" aria-hidden="true" />
                        <span className="cal-chip-words">{timeWords(entry.time, now)} {entry.title}</span>
                        <span className="sr"><StatusMark status={entry.status} /></span>
                      </Opens>
                    </li>
                  ))}
                </ul>
                {rest > 0 ? <button type="button" className="cal-more" onClick={() => onSelect(day)}>{copy.more(rest)}</button> : null}
              </li>
            );
          })}
        </ul>
      </div>
      {hasEvents || marked.length > 0 ? (
        <ul className="cal-key" aria-label={copy.keyLabel}>
          {hasEvents ? <li><i className="cal-dot-event" aria-hidden="true" />{copy.keyEvent}</li> : null}
          {marked.map(status => <li key={status}><StatusMark status={status} /></li>)}
        </ul>
      ) : null}
      <section className="cal-selected" aria-label={copy.selectedDay} aria-live="polite">
        <h3>{headingFor(selected, today, now)}</h3>
        {chosenEvents.length > 0 ? <EventBars events={chosenEvents} now={now} timed /> : null}
        {chosenPosts.length > 0 ? <Rows entries={chosenPosts} role={role} now={now} /> : <p className="muted">{copy.noPosts}</p>}
      </section>
    </>
  );
}
