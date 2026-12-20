import { ConvexError } from "convex/values";
import { chicagoDateString, chicagoMidnight, zonedWallTimeToUtc } from "../../shared/chicago-time";
import { formatChicagoDay, formatChicagoTime } from "./reminderSchedule";

/**
 * Pure rules for Parent volunteering: slot generation in America/Chicago (DST-safe), the 48-hour cancel cutoff, input bounds
 * and the counts-only projection. No database access here; convex/volunteer*.ts apply these inside mutations.
 */
export const MAX_SLOTS_PER_LIST = 60;
export const MAX_SLOTS_PER_JOB = 30;
export const MAX_JOBS_PER_EVENT = 20;
export const MAX_CAPACITY = 20;
/** Reads of one slot's signups use this: its capacity plus one. */
export const SIGNUPS_PER_SLOT_READ = MAX_CAPACITY + 1;
export const MAX_TITLE = 80;
export const MAX_NOTE = 500;
export const MAX_PLACE = 120;
/** A list may span at most this many days: room for the 60 weekly slots at most (60 weeks). */
export const MAX_LIST_DAYS = MAX_SLOTS_PER_LIST * 7;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** A Parent can cancel their own spot until this long before the slot starts. */
export const CANCEL_CUTOFF_MS = 48 * HOUR_MS;
/** The most slots one sign-up request may take. */
export const MAX_SLOTS_PER_SIGNUP = 20;

export type SlotKind = "week" | "day" | "time" | "event";
export type GeneratedSlot = { kind: Exclude<SlotKind, "event">; startsAt: number; endsAt: number; allDay: boolean };

const fail = (message: string): never => { throw new ConvexError(message); };

/** Trims and bounds the free-text fields staff type. Returns null for an empty optional field. */
export function cleanText(value: string | undefined | null, field: "title" | "note" | "place", required = false): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  const limit = field === "title" ? MAX_TITLE : field === "note" ? MAX_NOTE : MAX_PLACE;
  if (!text) {
    if (required) fail(`Add a ${field}. Parents need it to know what to do.`);
    return null;
  }
  if (text.length > limit) fail(`The ${field} is ${text.length} characters. Shorten it to ${limit} or fewer and try again.`);
  return text;
}

/** A note keeps its line breaks, unlike a title or place. */
export function cleanNote(value: string | undefined | null): string | null {
  const text = (value ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!text) return null;
  if (text.length > MAX_NOTE) fail(`The note is ${text.length} characters. Shorten it to ${MAX_NOTE} or fewer and try again.`);
  return text;
}

export function checkCapacity(value: number, label = "Families per slot"): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_CAPACITY) fail(`${label} must be a whole number from 1 to ${MAX_CAPACITY}. Change it and try again.`);
  return value;
}

/** True for a real "YYYY-MM-DD" calendar date. */
export function isDateKey(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date && Number(date.slice(0, 4)) >= 2000;
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday for a calendar date (the same in every time zone). */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function checkRange(startDate: string, endDate: string, todayKey: string, seasonEndsAt?: number, seasonEndDate?: string) {
  if (!isDateKey(startDate) || !isDateKey(endDate)) fail("Choose a real start date and end date, then try again.");
  if (endDate < startDate) fail("The end date is before the start date. Choose an end date on or after the start date.");
  if (startDate < todayKey) fail("The start date has already passed. Choose today or a later date.");
  checkWithinSeason(endDate, seasonEndsAt, seasonEndDate);
  if (daysBetween(startDate, endDate) > MAX_LIST_DAYS) fail(`A list can cover at most ${MAX_LIST_DAYS} days. Choose a nearer end date, or make a second list.`);
}

const longDate = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });

/**
 * The season's last day as "YYYY-MM-DD": the stored end (a season end is saved as that calendar date at 23:59:59 UTC, the same
 * reading the repeating-meeting end date uses), or, when the season has none, the next May 31 on or after `todayKey` (the
 * competition season ends in May; the same default as the + Team meeting fast path).
 */
export function effectiveSeasonEndDate(seasonEndsAt: number | undefined, todayKey: string): string {
  if (seasonEndsAt !== undefined) return new Date(seasonEndsAt).toISOString().slice(0, 10);
  const year = Number(todayKey.slice(0, 4)), month = Number(todayKey.slice(5, 7));
  return `${month >= 6 ? year + 1 : year}-05-31`;
}

/**
 * A list can't run past the end of the current season. Pass the season's stored end (`seasonEndsAt`) or an already worked-out
 * `seasonEndDate` (see effectiveSeasonEndDate); with neither there is no limit.
 */
export function checkWithinSeason(endDate: string, seasonEndsAt: number | undefined, seasonEndDate?: string): void {
  const seasonEnd = seasonEndDate ?? (seasonEndsAt === undefined ? undefined : effectiveSeasonEndDate(seasonEndsAt, endDate));
  if (seasonEnd === undefined) return;
  if (endDate > seasonEnd) fail(`The end date is after this season ends on ${longDate(seasonEnd)}. Choose an end date on or before then.`);
}

function checkSlotCount(count: number) {
  if (count === 0) fail("No spots fall between those dates. Change the dates or the days you chose and try again.");
  if (count > MAX_SLOTS_PER_LIST) fail(`That makes ${count} spots, and a list can have at most ${MAX_SLOTS_PER_LIST}. Choose fewer days or a nearer end date.`);
}

/** "Each week": one slot per 7 days from the start date, each covering that whole week (Chicago midnight to midnight, 167 to 169 hours across DST). */
export function weeklySlots(args: { startDate: string; endDate: string; todayKey: string; now?: number; seasonEndsAt?: number; seasonEndDate?: string }): GeneratedSlot[] {
  checkRange(args.startDate, args.endDate, args.todayKey, args.seasonEndsAt, args.seasonEndDate);
  const slots: GeneratedSlot[] = [];
  for (let weekStart = args.startDate; weekStart <= args.endDate; weekStart = addDays(weekStart, 7)) {
    slots.push({ kind: "week", startsAt: chicagoMidnight(weekStart), endsAt: chicagoMidnight(addDays(weekStart, 7)), allDay: true });
    if (slots.length > MAX_SLOTS_PER_LIST) break;
  }
  checkSlotCount(slots.length);
  // A spot that has already started can't be taken, so a list whose first spot is over is refused instead of posted half-dead.
  if (args.now !== undefined && slots[0].startsAt <= args.now) fail("The first week would already have started. Choose a start date from tomorrow on.");
  return slots;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "16:00" as "4:00 PM". */
const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

/** "On chosen days": one slot per chosen weekday (0 = Sunday) between the dates, inclusive; all day unless a time window is given. */
export function chosenDaySlots(args: { startDate: string; endDate: string; weekdays: number[]; startTime?: string | null; endTime?: string | null; todayKey: string; now?: number; seasonEndsAt?: number; seasonEndDate?: string }): GeneratedSlot[] {
  checkRange(args.startDate, args.endDate, args.todayKey, args.seasonEndsAt, args.seasonEndDate);
  const weekdays = new Set(args.weekdays);
  if (!weekdays.size || args.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) fail("Choose at least one day of the week.");
  const hasTime = !!args.startTime || !!args.endTime;
  if (hasTime) {
    if (!args.startTime || !args.endTime || !TIME.test(args.startTime) || !TIME.test(args.endTime)) fail("Give both a start time and an end time, or leave both empty for all day.");
    if (args.endTime! <= args.startTime!) fail("The end time must be after the start time. Change it and try again.");
  }
  const slots: GeneratedSlot[] = [];
  for (let day = args.startDate; day <= args.endDate; day = addDays(day, 1)) {
    if (!weekdays.has(weekdayOf(day))) continue;
    if (hasTime) {
      const startsAt = zonedWallTimeToUtc(day, args.startTime!), endsAt = zonedWallTimeToUtc(day, args.endTime!);
      // On the spring-forward day the hour from 2 to 3 AM doesn't exist; a window inside it collapses to nothing.
      if (endsAt <= startsAt) fail(`On ${formatChicagoDay(chicagoMidnight(day))} the clocks move forward, so ${clock(args.startTime!)} to ${clock(args.endTime!)} doesn’t exist that day. Choose different times, or leave that day out.`);
      slots.push({ kind: "day", startsAt, endsAt, allDay: false });
    } else slots.push({ kind: "day", startsAt: chicagoMidnight(day), endsAt: chicagoMidnight(addDays(day, 1)), allDay: true });
    if (slots.length > MAX_SLOTS_PER_LIST) break;
  }
  checkSlotCount(slots.length);
  if (args.now !== undefined && slots[0].startsAt <= args.now) fail(hasTime ? "The first spot would already have started. Choose a start date from tomorrow on, or a later start time." : "The first day would already have started. Choose a start date from tomorrow on.");
  return slots;
}

/** Today's Chicago calendar date as "YYYY-MM-DD". */
export const todayKeyAt = (now: number) => chicagoDateString(now);

/** A time slot on an event job: a real window, at most 24 hours, not already over. */
export function checkTimeWindow(startsAt: number, endsAt: number, now: number): void {
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) fail("The end time must be after the start time. Change it and try again.");
  if (endsAt - startsAt > DAY_MS) fail("A time slot can be at most 24 hours long. Shorten it, or add a second time slot.");
  if (endsAt <= now) fail("That time has already passed. Choose a time in the future.");
}

/** The last moment a Parent may cancel: 48 hours before the slot starts. */
export const cancelDeadline = (startsAt: number) => startsAt - CANCEL_CUTOFF_MS;
export const canCancel = (startsAt: number, now: number) => now <= cancelDeadline(startsAt);

export type SlotCounts = { filled: number; capacity: number; spotsLeft: number; full: boolean };

/** Counts only: what a Parent may see about other volunteers. Never names or ids of other people. */
export function slotCounts(capacity: number, filled: number): SlotCounts {
  const spotsLeft = Math.max(0, capacity - filled);
  return { filled, capacity, spotsLeft, full: spotsLeft === 0 };
}

/** "1 of 2 filled" or "Full" (the same words as src/features/volunteer/format.ts). */
export const countsLabel = (counts: SlotCounts) => counts.full ? "Full" : `${counts.filled} of ${counts.capacity} filled`;

/** A short label for messages: "Week of Mon, Jan 12" for a week, otherwise the day and, when there is a time window, the time. */
export function slotLabel(slot: { kind: SlotKind; startsAt: number; endsAt: number; allDay: boolean }): string {
  if (slot.kind === "week") return `Week of ${formatChicagoDay(slot.startsAt)}`;
  if (slot.allDay) return formatChicagoDay(slot.startsAt);
  const start = formatChicagoTime(slot.startsAt), end = formatChicagoTime(slot.endsAt);
  // "4:00 to 6:00 PM" when both ends share AM or PM, as in src/features/volunteer/format.ts.
  return `${formatChicagoDay(slot.startsAt)} · ${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start} to ${end}`;
}
