import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueries } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import { VolunteerSection } from './VolunteerSection'
import type { MySignup, OpenJobs, VolunteerActions, VolunteerData } from './types'

/** The queries take the time rounded down to the minute, so the subscription stays the same for a whole minute. */
const MINUTE_MS = 60_000

function Cards({ now }: { now: number }) {
  const asOf = Math.floor(now / MINUTE_MS) * MINUTE_MS
  // Try again drops the subscriptions for one render and resubscribes, as Parent Home's other cards do.
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused) return
    const timer = window.setTimeout(() => setPaused(false), 0)
    return () => window.clearTimeout(timer)
  }, [paused])
  const queries = useMemo(() => Object.fromEntries(paused ? [] : [['open', { query: api.volunteer.openJobs, args: { asOf } }], ['mine', { query: api.volunteer.mySignups, args: { asOf } }]]), [paused, asOf])
  const results = useQueries(queries) as { open?: OpenJobs | Error; mine?: MySignup[] | Error }
  const signUp = useMutation(api.volunteer.signUp)
  const cancel = useMutation(api.volunteer.cancelMySignup)
  const actions = useMemo<VolunteerActions>(() => ({
    signUp: async slotIds => { await signUp({ slotIds }) },
    cancel: async signupId => { await cancel({ signupId }) },
  }), [signUp, cancel])
  const data: VolunteerData = { open: results.open, mine: results.mine }
  return <VolunteerSection data={data} actions={actions} retry={() => setPaused(true)} />
}

/**
 * Parent Home's volunteer cards. Renders nothing unless the signed-in account may sign up to help (a linked Parent of a
 * current student), so no other screen shows a card that would only fail.
 */
export function ParentVolunteer({ now }: { now: number }) {
  const access = useQueries(useMemo(() => ({ access: { query: api.volunteer.access, args: {} } }), [])).access as { canSignUp: boolean } | Error | undefined
  if (!access || access instanceof Error || !access.canSignUp) return null
  return <Cards now={now} />
}
