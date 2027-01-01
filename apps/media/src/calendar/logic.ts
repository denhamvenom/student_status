import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import { TEAM_TIME_ZONE, chicagoDateString, chicagoMidnight } from "../../../../shared/chicago-time";
import type { StaffRole } from "../access";

// The rules of the calendar that need no screen. Every day is a Central (America/Chicago) calendar day, written "YYYY-MM-DD".

export type CalendarData = FunctionReturnType<typeof api.media.calendar.range>;
export type Entry = CalendarData["posts"][number];
export type CalendarEvent = CalendarData["events"][number];
export type Day = string;

export type View = "week" | "month" | "list";
export const VIEWS: readonly View[] = ["week", "month", "list"];

/** The statuses a post on the calendar can have. A canceled post is not on it. */
export const FILTERS = ["draft", "changes", "pending", "approved", "scheduled", "publishing", "published", "partial", "failed"] as const;
export type Filter = (typeof FILTERS)[number] | "all";

// ---------- Days ----------

/** Date arithmetic is done on the day's own digits, read as UTC, so a daylight saving change never moves a day. */
const utc = (day: Day) => new Date(`${day}T00:00:00Z`);
const written = (date: Date): Day => date.toISOString().slice(0, 10);

export function addDays(day: Day, count: number): Day {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return written(date);
}

/** The Monday of the day's week. */
export const weekStart = (day: Day): Day => addDays(day, -((utc(day).getUTCDay() + 6) % 7));
export const monthStart = (day: Day): Day => `${day.slice(0, 7)}-01`;

/** The first day of the month `count` months away. */
export function addMonths(day: Day, count: number): Day {
  const date = utc(monthStart(day));
  date.setUTCMonth(date.getUTCMonth() + count);
  return written(date);
}

export const daysBetween = (from: Day, to: Day): number => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);

export function isDay(text: string | null): text is Day {
  if (text === null || !/^[12]\d{3}-\d{2}-\d{2}$/.test(text)) return false;
  const date = utc(text);
  return !Number.isNaN(date.getTime()) && written(date) === text;
}

const from = (first: Day, count: number): Day[] => Array.from({ length: count }, (_, place) => addDays(first, place));

/** The days one view shows: a week from Monday, a month in whole weeks, or a month's own days as a list. */
export function daysShown(view: View, anchor: Day): Day[] {
  switch (view) {
    case "week": return from(weekStart(anchor), 7);
    case "month": {
      const first = weekStart(monthStart(anchor));
      const last = addDays(weekStart(addDays(addMonths(anchor, 1), -1)), 6);
      return from(first, daysBetween(first, last) + 1);
    }
    case "list": return from(monthStart(anchor), daysBetween(monthStart(anchor), addMonths(anchor, 1)));
    default: { const unreachable: never = view; throw new Error(`Unknown view: ${String(unreachable)}`); }
  }
}

/** One step back or forward: a week, or a month. In today's own month the chosen day is today, else the first. */
export function stepped(view: View, anchor: Day, by: 1 | -1, today: Day): Day {
  if (view === "week") return addDays(anchor, 7 * by);
  const month = addMonths(anchor, by);
  return month === monthStart(today) ? today : month;
}

/** What the server is asked for: from the first day's Central midnight up to the midnight after the last. At most 42 days and one hour. */
export function rangeOf(days: readonly Day[]): { from: number; to: number } {
  const last = days[days.length - 1];
  return { from: chicagoMidnight(days[0]), to: chicagoMidnight(addDays(last, 1)) };
}

const piece = (day: Day, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(utc(day));

/** "Oct 26 – Nov 1, 2026" for a week, "December 2026" for a month. */
export function rangeLabel(view: View, anchor: Day): string {
  if (view !== "week") return `${piece(anchor, { month: "long" })} ${piece(anchor, { year: "numeric" })}`;
  const first = weekStart(anchor), last = addDays(first, 6);
  const day = (value: Day) => `${piece(value, { month: "short" })} ${piece(value, { day: "numeric" })}`;
  const year = (value: Day) => value.slice(0, 4);
  return year(first) === year(last) ? `${day(first)} – ${day(last)}, ${year(last)}` : `${day(first)}, ${year(first)} – ${day(last)}, ${year(last)}`;
}

export const weekdayShort = (day: Day) => piece(day, { weekday: "short" });
export const dayNumber = (day: Day) => Number(day.slice(8));

// ---------- What is shown ----------

export type CalendarState = { view: View; day: Day; status: Filter };

/** The view, day and filter kept in the address, so Back returns to the same place. Phones start on the list. */
export function stateFrom(params: URLSearchParams, today: Day, phone: boolean): CalendarState {
  const view = VIEWS.find(option => option === params.get("view")) ?? (phone ? "list" : "week");
  const day = params.get("day");
  return { view, day: isDay(day) ? day : today, status: FILTERS.find(option => option === params.get("status")) ?? "all" };
}

export const filtered = (entries: readonly Entry[], status: Filter): Entry[] => entries.filter(entry => status === "all" || entry.status === status);

/** Where an entry leads: one's own to New post, another's to Review post for a Reviewer. An Editor's view of another's post leads nowhere. */
export function opensTo(entry: Entry, role: StaffRole): string | null {
  if (entry.view === "limited") return null;
  if (entry.mine) return `/compose?post=${entry.id}`;
  return role === "editor" ? null : `/review/${entry.id}`;
}

export function byDay(entries: readonly Entry[]): Map<Day, Entry[]> {
  const days = new Map<Day, Entry[]>();
  for (const entry of [...entries].sort((a, b) => a.time - b.time)) {
    const day = chicagoDateString(entry.time);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return days;
}

/** The last Central day an event touches. An end at midnight belongs to the day before. */
const lastDayOf = (event: Pick<CalendarEvent, "startsAt" | "endsAt">): Day => chicagoDateString(Math.max(event.startsAt, event.endsAt - 1));

/** Each shown day with its events: one that lasts several days is on each of them. */
export function eventsByDay(events: readonly CalendarEvent[], days: readonly Day[]): Map<Day, CalendarEvent[]> {
  const out = new Map<Day, CalendarEvent[]>();
  for (const day of days) {
    const here = events.filter(event => chicagoDateString(event.startsAt) <= day && day <= lastDayOf(event));
    if (here.length > 0) out.set(day, here);
  }
  return out;
}

export function counts(entries: readonly Entry[]) {
  const of = (status: Entry["status"]) => entries.filter(entry => entry.status === status).length;
  return { posts: entries.length, inReview: of("pending"), needChanges: of("changes"), failed: of("failed") };
}

/** The first event that is on now or still to come, and how many Central days away it starts. Zero is today. */
export function nextEvent(events: ReadonlyArray<Pick<CalendarEvent, "name" | "startsAt" | "endsAt" | "allDay">>, now: number): { name: string; days: number } | null {
  const today = chicagoDateString(now);
  const next = [...events].sort((a, b) => a.startsAt - b.startsAt).find(event => (event.allDay ? lastDayOf(event) >= today : event.endsAt > now));
  return next ? { name: next.name, days: Math.max(0, daysBetween(today, chicagoDateString(next.startsAt))) } : null;
}

// ---------- The time grid ----------

const clock = new Intl.DateTimeFormat("en-US", { timeZone: TEAM_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Minutes since Central midnight as the clock on the wall reads it. */
export function minuteOfDay(at: number): number {
  const parts = clock.formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value);
  return value("hour") * 60 + value("minute");
}

/** A post's box is this many minutes tall in the grid: 54px at 64px an hour. */
export const POST_MINUTES = 51;

/** The hours the grid runs through: 7 am to 9 pm, and further when a post is outside them. */
export function gridHours(entries: readonly Entry[]): { first: number; end: number } {
  const minutes = entries.map(entry => minuteOfDay(entry.time));
  return { first: Math.min(7, ...minutes.map(minute => Math.floor(minute / 60))), end: Math.max(21, ...minutes.map(minute => Math.ceil((minute + POST_MINUTES) / 60))) };
}

export type Placed = { entry: Entry; minute: number; lane: number; lanes: number };

/** One day's posts by time. Posts whose boxes would cover each other stand side by side. */
export function placeByTime(entries: readonly Entry[]): Placed[] {
  const rows = entries.map(entry => ({ entry, minute: minuteOfDay(entry.time) })).sort((a, b) => a.minute - b.minute);
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const item of group) item.lanes = ends.length;
    placed.push(...group);
    group = [];
    ends = [];
  };
  for (const row of rows) {
    if (ends.length > 0 && ends.every(end => end <= row.minute)) close();
    const free = ends.findIndex(end => end <= row.minute);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = row.minute + POST_MINUTES;
    group.push({ ...row, lane, lanes: 1 });
  }
  close();
  return placed;
}
