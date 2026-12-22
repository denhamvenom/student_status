import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueries } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import { TileError } from '@/components/dashboard/TileErrorBoundary'
import { volunteerCopy } from './copy'
import { VolunteerSection } from './VolunteerSection'
import { cardsBoundary } from './boundary'
import { useBoundaryAt, useBoundaryWatch } from '@/lib/useServerBoundary'
import type { MySignup, OpenJobs, VolunteerActions, VolunteerData } from './types'

/** Try again drops the subscriptions for one render and resubscribes, as Parent Home's other cards do. */
function useResubscribe() {
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused) return
    const timer = window.setTimeout(() => setPaused(false), 0)
    return () => window.clearTimeout(timer)
  }, [paused])
  return [paused, () => setPaused(true)] as const
}

/** While the answer for a new time loads, keep showing the last one instead of a loading state. A failure or a paused card is shown as it is. */
function useLastAnswer<T>(loaded: T | Error | undefined, paused: boolean): T | Error | undefined {
  const [kept, setKept] = useState<T | undefined>()
  if (loaded !== undefined && !(loaded instanceof Error) && loaded !== kept) setKept(loaded)
  return loaded === undefined && !paused ? kept : loaded
}

function Cards() {
  // The queries' time stays the same until the server says an answer can change (a spot starts or ends, a cancel cutoff passes, or a new
  // day starts), so an open Home does not re-run them every minute.
  const [asOf, setAsOf] = useBoundaryAt()
  const [paused, retry] = useResubscribe()
  const queries = useMemo(() => Object.fromEntries(paused ? [] : [['open', { query: api.volunteer.openJobs, args: { asOf } }], ['mine', { query: api.volunteer.mySignups, args: { asOf } }]]), [paused, asOf])
  const results = useQueries(queries) as { open?: OpenJobs | Error; mine?: MySignup[] | Error }
  const open = useLastAnswer<OpenJobs>(results.open, paused)
  const mine = useLastAnswer<MySignup[]>(results.mine, paused)
  useBoundaryWatch(asOf, cardsBoundary(asOf, open, mine), setAsOf)
  const signUp = useMutation(api.volunteer.signUp)
  const cancel = useMutation(api.volunteer.cancelMySignup)
  const actions = useMemo<VolunteerActions>(() => ({
    signUp: async slotIds => { await signUp({ slotIds }) },
    cancel: async signupId => { await cancel({ signupId }) },
  }), [signUp, cancel])
  const data: VolunteerData = { open, mine }
  return <VolunteerSection data={data} actions={actions} retry={retry} />
}

/**
 * Parent Home's volunteer cards. Renders nothing while loading and when the signed-in account may not sign up to help
 * (canSignUp false: not a linked Parent of a current student). A check that failed is never hidden: it shows a card that
 * says so, with Try again, so a Parent who can help is not left with a Home that silently lacks the section.
 */
export function ParentVolunteer() {
  const [paused, retry] = useResubscribe()
  const queries = useMemo(() => Object.fromEntries(paused ? [] : [['access', { query: api.volunteer.access, args: {} }]]), [paused])
  const access = useQueries(queries).access as { canSignUp: boolean } | Error | undefined
  if (access instanceof Error) return <TileError title={volunteerCopy.help.title} message={volunteerCopy.help.loadFailed} retryLabel={volunteerCopy.help.retry} onRetry={retry} />
  if (!access?.canSignUp) return null
  return <Cards />
}
