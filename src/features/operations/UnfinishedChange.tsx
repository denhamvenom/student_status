import { useState } from 'react'
import { useMutation } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { userFacingError } from '@/lib/error-message'
import { Button } from '../../components/ui/button'
import { jobNotice, requiredChoiceCopy as copy, type UnfinishedJob } from './required-choice'
import { useStallClock } from './use-stall-clock'
import styles from './Operations.module.css'

/** One change to several meetings that is running or stopped, on the Coach's Attendance page. It goes away once it is finished. */
export function UnfinishedChange({ job, onRetried }: { job: UnfinishedJob; onRetried: () => void }) {
  const retry = useMutation(api.requiredMeetings.retry)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const notice = jobNotice(job, { now: useStallClock(job), coach: true, seen: true, name: job.name })
  if (!notice) return null

  async function tryAgain() {
    if (retrying) return
    setRetrying(true); setError('')
    try {
      await retry({ jobId: job.jobId })
      // The button goes away once it runs again.
      onRetried()
    } catch (cause) { setError(userFacingError(cause, copy.retryFailed)) }
    finally { setRetrying(false) }
  }

  return <div className={styles.unfinished}>
    <div role="status">
      <p>{notice.text}</p>
      <div className="progress-track" role="progressbar" aria-label={copy.progressName} aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done}><div style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} /></div>
    </div>
    {error && <p role="alert" className="open-text">{error}</p>}
    {notice.kind === 'stopped' && <Button type="button" aria-disabled={retrying || undefined} className="mt-2 aria-disabled:opacity-50" onClick={() => void tryAgain()}>{retrying ? copy.trying : copy.tryAgain}</Button>}
  </div>
}
