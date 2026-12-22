import { useEffect, useState } from 'react'
import { chicagoDateString, chicagoMidnight } from '../../../shared/chicago-time'

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/Chicago' })
const dateTimeFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chicago' })
export const formatDate = (at: number) => dateFormat.format(at)
export const formatDateTime = (at: number) => dateTimeFormat.format(at)

const roundDown = (stepMs: number) => Math.floor(Date.now() / stepMs) * stepMs

/**
 * The browser's clock, rounded down to a step. Queries cannot read the clock, so the screen passes it in.
 * Rounding keeps every part of the screen on the same value, so they share one live query.
 * The value can be almost two steps old: it is rounded down, and the timer starts when the screen opens.
 */
export function useCoarseNow(stepMs = 5 * 60 * 1000): number {
  const [now, setNow] = useState(() => roundDown(stepMs))
  useEffect(() => {
    const timer = window.setInterval(() => setNow(roundDown(stepMs)), stepMs)
    return () => window.clearInterval(timer)
  }, [stepMs])
  return now
}

/** Midnight in Chicago at the start of the day containing `ms`: a query argument that stays the same all day. */
export const chicagoDayStart = (ms: number) => chicagoMidnight(chicagoDateString(ms))
