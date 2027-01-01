import { chicagoDateString, chicagoMidnight } from "../../shared/chicago-time";
import { nextMonth } from "./attendanceReportView";
export const HOUR_MS = 60 * 60 * 1000;
export const HALF_HOUR_MS = HOUR_MS / 2;
/** Subteam attendance (owner's rule, December 31, 2026): a student was there after this long in a row, from the start to the actual end. */
export const SUBTEAM_THERE_MS = 30 * 60 * 1000;
/** A subteam meeting that ran for less than this counts for nobody and against nobody: 30 minutes would be out of reach for people who clock in after the start. */
export const SUBTEAM_COUNTS_FROM_MS = 45 * 60 * 1000;
/** Said where a subteam meeting that short is about to be started. */
export const SHORT_SUBTEAM_MEETING = "Subteam meetings under 45 minutes don't count toward subteam attendance.";
export const MAX_EXTENSION_MS = 4 * HOUR_MS;
/** An unscheduled event, and an all-day event from the moment it opens, lasts at most this long. Timed Team Calendar events keep their own length; an extension may go on top. */
export const MAX_EVENT_MS = 18 * HOUR_MS;
export const MAX_GROUP_SIZE = 100;
/** One person can create at most this many unscheduled events per Chicago day, ended ones included. */
export const MAX_UNSCHEDULED_PER_DAY = 10;
/** The monthly attendance page (attendanceReport.ts) shows at most this many sessions in one Chicago month. */
export const MAX_SESSIONS_PER_MONTH = 150;
/** Unscheduled events stop once the Chicago month holds this many sessions of any kind; the last 50 the monthly attendance page can show are kept for Team Calendar meetings. */
export const MAX_SESSIONS_FOR_UNSCHEDULED = MAX_SESSIONS_PER_MONTH - 50;
/** At most this many clock-ins (and transfers in) per student per meeting. Clocking out is never limited. */
export const MAX_CLOCK_INS_PER_STUDENT = 100;
/** At most this many corrections per student per meeting. */
export const MAX_CORRECTIONS_PER_STUDENT = 500;

export type EffectiveInterval = { inAt: number; outAt: number };

export function classifiedTime(intervals: EffectiveInterval[], scheduledStart: number, scheduledEnd: number, effectiveEnd: number) {
  let totalMs = 0;
  let earlyMs = 0;
  let scheduledMs = 0;
  let extendedMs = 0;
  let longestScheduledMs = 0;
  for (const interval of intervals) {
    if (!Number.isFinite(interval.inAt) || !Number.isFinite(interval.outAt) || interval.outAt <= interval.inAt) throw new Error("Invalid interval.");
    const overlap = (start: number, end: number) => Math.max(0, Math.min(interval.outAt, end) - Math.max(interval.inAt, start));
    const scheduledPart = overlap(scheduledStart, scheduledEnd);
    totalMs += interval.outAt - interval.inAt;
    earlyMs += overlap(Number.NEGATIVE_INFINITY, scheduledStart);
    scheduledMs += scheduledPart;
    extendedMs += overlap(scheduledEnd, effectiveEnd);
    longestScheduledMs = Math.max(longestScheduledMs, scheduledPart);
  }
  return { totalMs, earlyMs, scheduledMs, extendedMs, longestScheduledMs, qualifies: longestScheduledMs >= HOUR_MS };
}

type SessionTimes = { scheduledStart: number; effectiveEnd: number; closedAt?: number };
/** When a meeting actually ended, or is due to: added time counts, and End event ends it early without changing `effectiveEnd`. */
const actualEnd = (session: SessionTimes) => Math.min(session.closedAt ?? session.effectiveEnd, session.effectiveEnd);
/** Whether a meeting ran, or as planned now will run, too short to count toward subteam attendance. Nobody can clock in before it is opened, so a late opening shortens it. */
export const tooShortForSubteams = (session: SessionTimes & { openedAt: number }) => actualEnd(session) - Math.max(session.scheduledStart, session.openedAt) < SUBTEAM_COUNTS_FROM_MS;
/** Whether these visits count as being at a subteam meeting. The whole team's rule is `qualifies`, above. */
export const wasAtSubteamMeeting = (intervals: EffectiveInterval[], session: SessionTimes) =>
  intervals.some(({ inAt, outAt }) => Math.min(outAt, actualEnd(session)) - Math.max(inAt, session.scheduledStart) >= SUBTEAM_THERE_MS);

export function assertNoOverlap(intervals: EffectiveInterval[]) {
  const ordered = [...intervals].sort((a, b) => a.inAt - b.inAt);
  for (let i = 1; i < ordered.length; i++) if (ordered[i].inAt < ordered[i - 1].outAt) throw new Error("Corrected intervals overlap another visit.");
}

export function assertIdempotencyKey(key: string) {
  if (!/^[A-Za-z0-9_-]{12,128}$/.test(key)) throw new Error("Invalid command key.");
}

export function assertProfileId(profileId: string) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(profileId)) throw new Error("Invalid browser profile ID.");
}

const chicagoParts = (at: number) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const value = (name: string) => Number(parts.find(p => p.type === name)?.value);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute"), second: value("second") };
};

export function chicagoDayBounds(at: number) {
  if (!Number.isFinite(at)) throw new Error("Invalid time.");
  const local = chicagoParts(at);
  const midnight = (day: number) => chicagoMidnight(new Date(Date.UTC(local.year, local.month - 1, day)).toISOString().slice(0, 10));
  return { start: midnight(local.day), end: midnight(local.day + 1) };
}

export const chicagoDateKey = chicagoDateString;

/** Chicago midnight starting a calendar month and the next one (noon UTC on the 1st is always the 1st in Chicago). */
export function chicagoMonthBounds(year: number, month: number) {
  const following = nextMonth(year, month);
  const startOf = (y: number, m: number) => chicagoDayBounds(Date.UTC(y, m - 1, 1, 12)).start;
  return { start: startOf(year, month), end: startOf(following.year, following.month) };
}

/** The Chicago calendar month that contains `at`. */
export function chicagoMonthBoundsAt(at: number) {
  const { year, month } = chicagoParts(at);
  return chicagoMonthBounds(year, month);
}

/**
 * The today view reads a bounded window before today instead of the whole season. A timed event that started before
 * today still shows only if it started within this window; 14 days covers an overnight event or a multi-day trip.
 */
export const MAX_CARRY_IN_MS = 14 * 24 * HOUR_MS;
/** An all-day event that started before today still shows only if it started within this many days (about one quarter). */
export const MAX_ALL_DAY_SPAN_DAYS = 92;

/** Shift a "YYYY-MM-DD" key by whole calendar days using plain UTC calendar math (no time zone). */
export function addDaysToDateKey(dateKey: string, days: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) throw new Error("Invalid date key.");
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days)).toISOString().slice(0, 10);
}
