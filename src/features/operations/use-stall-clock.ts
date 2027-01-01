import { useEffect, useState } from 'react'
import { STALLED_AFTER, type ChoiceJob } from './required-choice'

/** This device's clock. A change that stops without saying so sends nothing new, so it is read again once when `job` would count as stopped. */
export function useStallClock(job: Pick<ChoiceJob, 'state' | 'updatedAt'> | null): number {
  const [now, setNow] = useState(() => Date.now())
  const staleAt = job?.state === 'running' ? job.updatedAt + STALLED_AFTER : null
  useEffect(() => {
    if (staleAt === null) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, staleAt - Date.now()) + 1000)
    return () => window.clearTimeout(timer)
  }, [staleAt])
  return now
}
