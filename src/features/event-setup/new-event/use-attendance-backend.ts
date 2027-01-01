import { useEffect, useMemo, useState } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import type { Backend } from './answers'

// Screens are published before the backend. The query below shipped with the Attendance choice (countsRequired), takes no
// arguments and answers [] for anyone but a Coach, so it tells whether that backend is live. A missing function comes
// back from useQueries as an Error value, not a thrown one. The query set must be memoized (see mentor-mode-lists.ts).
//
// Only a missing function means an older backend. Any other error holds Create, so a Coach's answer is never dropped
// without a word. "Go on without it" is there because a production deployment may report a missing function as a plain
// "Server Error".
const MISSING = /could not find (public )?function/i

export function useAttendanceBackend(skip: boolean): { backend: Backend; retry: () => void; goOnWithout: () => void } {
  const [paused, setPaused] = useState(false)
  const [goneOn, setGoneOn] = useState(false)
  const [answered, setAnswered] = useState(false)
  const queries = useMemo(() => {
    const set: Parameters<typeof useQueries>[0] = {}
    if (!skip && !paused) set.probe = { query: api.requiredMeetings.unfinishedChanges, args: {} }
    return set
  }, [skip, paused])
  const probe = useQueries(queries).probe as unknown
  // Try again leaves the query out for one render, so that Convex asks the server again.
  useEffect(() => { if (paused) setPaused(false) }, [paused])
  const answers = probe !== undefined && !(probe instanceof Error)
  // Once it has answered, a later failure says nothing about what the backend saves.
  if (answers && !answered) setAnswered(true)
  const backend: Backend = skip ? 'old'
    : answers || answered ? 'new'
      : probe instanceof Error ? (MISSING.test(probe.message) ? 'old' : goneOn ? 'skipped' : 'failed')
        : 'checking'
  return { backend, retry: () => { setGoneOn(false); setPaused(true) }, goOnWithout: () => setGoneOn(true) }
}
