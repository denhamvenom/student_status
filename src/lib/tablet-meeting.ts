// A meeting started on VenomTime is also saved as a plain Team event. Until a Coach adds them it has no place, no ride and no
// sign-up, so screens leave those lines out. Every field read here is optional: a backend from before tablet meetings sends
// none of them, and then every event looks as it always did. Pure, so the rules are tested directly (tablet-meeting.test.ts).
import { asksForSignups } from '../../convex/lib/eventAudienceRules'

type Fields = {
  importedFrom?: 'tablet'
  /** Sent where the sign-up deadline itself is not (Student and Parent rows, Home rows). */
  asksForSignups?: boolean
  signupClosesAt?: number
  signupMode?: string
  mandatory?: boolean
  destination?: string
  onsite?: boolean
  locationType?: string
  travel?: string
}

// Callers pass rows typed by several queries, some from before these fields existed.
const read = (event: object) => event as Fields

export const startedOnTablet = (event: object) => read(event).importedFrom === 'tablet'

/** Started on VenomTime and nobody is asked to sign up: no Coach has opened sign-up, required it or added students since. */
export function noSignups(event: object): boolean {
  const fields = read(event)
  if (fields.importedFrom !== 'tablet' || fields.mandatory || fields.signupMode === 'assigned') return false
  return !(fields.asksForSignups ?? asksForSignups(fields))
}

/** Started on VenomTime and still without a place. */
export function noPlaceYet(event: object): boolean {
  const fields = read(event)
  return fields.importedFrom === 'tablet' && !fields.destination?.trim() && !fields.onsite && fields.locationType !== 'virtual'
}

/** And without a ride either, so a travel line would only say "None". */
export function noTravelYet(event: object): boolean {
  const travel = read(event).travel
  return noPlaceYet(event) && (!travel || travel.toLowerCase() === 'none')
}

/** "Thu Dec 31, 5–6 PM · DSHS STEM Center (on site)", without a trailing dot when there is no place. */
export const scheduleAndPlace = (schedule: string, place: string) => [schedule, place].filter(Boolean).join(' · ')
