import { chicagoDateString, chicagoMidnight } from '../../../../shared/chicago-time'
import type { MySignup, OpenJobs } from './types'

/**
 * When the volunteer cards' answers can next change on their own, so the screen moves the queries' `asOf` only then (docs/EFFICIENCY.md
 * check (b)). The time comes from the server for Help needed (`openJobs.nextChangeAt`). Your volunteer spots is a plain list, so its
 * time is read from its own rows: each row says when it ends and when its cancel cutoff passes.
 */

const MINUTE_MS = 60_000

/** The first moment after `at` that starts a new Chicago calendar day. */
export function nextChicagoMidnight(at: number): number {
  const today = chicagoDateString(at)
  return chicagoMidnight(chicagoDateString(Date.parse(`${today}T12:00:00Z`) + 24 * 3_600_000))
}

/** The next moment after `at` that changes Your volunteer spots: a spot ends, or its cancel cutoff passes (Cancel goes away), or a new Chicago day starts. */
export function mineBoundary(at: number, rows: readonly Pick<MySignup, 'endsAt' | 'cancelBy'>[]): number {
  let next = nextChicagoMidnight(at)
  for (const row of rows) {
    // The cutoff has passed once the time is after `cancelBy`; a spot has ended once the time reaches `endsAt`. Rounded up to the minute, as the queries take the time to the minute.
    for (const moment of [row.endsAt, row.cancelBy + 1]) {
      const rounded = Math.ceil(moment / MINUTE_MS) * MINUTE_MS
      if (rounded > at && rounded < next) next = rounded
    }
  }
  return next
}

/**
 * The one time both cards wait for, or undefined when it is not known yet (an answer has not loaded, failed, or comes from a backend that
 * does not send `nextChangeAt`): the screen then falls back to a slow re-check. A card that failed does not hold the other one back.
 */
export function cardsBoundary(at: number, open: OpenJobs | Error | undefined, mine: readonly MySignup[] | Error | undefined): number | undefined {
  if (!open || open instanceof Error || open.nextChangeAt === undefined) return undefined
  return mine && !(mine instanceof Error) ? Math.min(open.nextChangeAt, mineBoundary(at, mine)) : open.nextChangeAt
}
