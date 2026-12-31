import { useMemo } from 'react'
import { useQueries } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import type { Backend } from './answers'

// Screens are published before the backend. The query below shipped with the Attendance choice (countsRequired), takes no
// arguments and answers [] for anyone but a Coach, so it tells whether that backend is live. A missing function comes
// back from useQueries as an Error value, not a thrown one. The query set must be memoized (see mentor-mode-lists.ts).
export function useAttendanceBackend(skip: boolean): Backend {
  const queries = useMemo(() => {
    const set: Parameters<typeof useQueries>[0] = {}
    if (!skip) set.probe = { query: api.requiredMeetings.unfinishedChanges, args: {} }
    return set
  }, [skip])
  const probe = useQueries(queries).probe as unknown
  if (skip || probe instanceof Error) return 'old'
  return probe === undefined ? 'checking' : 'new'
}
