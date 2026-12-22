import { chicagoDate, chicagoMidnight } from "./calendarDates";

const MINUTE = 60_000;

/**
 * The first client time T for which a server time rounded down to the minute (plausibleAsOf) is past `endsAt`. A query that
 * returns this as `nextChangeAt` tells the browser the moment its answer can next change (src/lib/useServerBoundary.ts).
 */
export function firstMinuteAfter(endsAt: number): number {
  return Math.floor(endsAt / MINUTE) * MINUTE + MINUTE;
}

/** The first moment after `time` that starts a new Chicago calendar day. */
export function nextChicagoMidnightAfter(time: number): number {
  const today = chicagoDate(time);
  return chicagoMidnight(chicagoDate(Date.parse(`${today}T12:00:00Z`) + 24 * 3_600_000));
}
