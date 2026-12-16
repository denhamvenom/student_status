import { useCallback, useMemo, useState } from 'react'
import { chicagoMidnight, zonedWallTimeToUtc } from '../../../../shared/chicago-time'
import type { Id } from '../../../../convex/_generated/dataModel'
import { CANCEL_CUTOFF_MS } from '../../../../convex/lib/volunteerSlots'
import type { MySignup, OpenJobs, SignupId, SlotId, VolunteerActions, VolunteerData, VolunteerJob, VolunteerSlot } from './types'

/*
 * Fictional volunteer data for the Parent Home preview (/__parent-home-preview). Nothing here is a real family, job or place.
 * Times are built from Chicago wall-clock times, so the labels read the same in any browser time zone.
 */
const jobId = (name: string) => `preview-job-${name}` as Id<'volunteerJobs'>
const slotId = (name: string) => `preview-slot-${name}` as SlotId
const at = (date: string, time: string) => zonedWallTimeToUtc(date, time)

type SlotSpec = { id: string; kind: VolunteerSlot['kind']; startsAt: number; endsAt: number; allDay?: boolean; filled: number; capacity: number; mine?: boolean }
const makeSlot = (spec: SlotSpec, now: number): VolunteerSlot => ({
  slotId: slotId(spec.id), kind: spec.kind, startsAt: spec.startsAt, endsAt: spec.endsAt, allDay: spec.allDay ?? false,
  filled: spec.filled, capacity: spec.capacity, spotsLeft: spec.capacity - spec.filled, full: spec.filled >= spec.capacity,
  mine: spec.mine ?? false, canCancel: !!spec.mine && now <= spec.startsAt - CANCEL_CUTOFF_MS, cancelBy: spec.mine ? spec.startsAt - CANCEL_CUTOFF_MS : null,
})
const week = (id: string, monday: string, filled: number, mine = false): SlotSpec => ({ id, kind: 'week', startsAt: chicagoMidnight(monday), endsAt: chicagoMidnight(monday) + 7 * 86_400_000, allDay: true, filled, capacity: 2, mine })

/** Fictional open jobs and the Parent's own spots, as the server would return them at `now`. */
export function volunteerFixture(now: number, own = true): { open: OpenJobs; mine: MySignup[] } {
  const snacks: VolunteerJob = {
    jobId: jobId('snacks'), title: 'Snacks and drinks for the build site', place: 'DSHS STEM Center', note: 'Bring something for about 12 students: fruit, granola bars, chips or drinks. Drop it off by 3:30 PM on Monday and check in with a Mentor. Please bring peanut-free items only, because one student has an allergy.',
    slots: [week('snacks-nov2', '2026-11-02', 1), week('snacks-nov9', '2026-11-09', 2), week('snacks-nov16', '2026-11-16', 0), week('snacks-nov23', '2026-11-23', 1, own), week('snacks-nov30', '2026-11-30', 0)].map(spec => makeSlot(spec, now)),
  }
  const drinks: VolunteerJob = {
    jobId: jobId('drinks'), title: 'Drinks for Friday build night', place: 'DSHS STEM Center', note: null,
    slots: [makeSlot({ id: 'drinks-fri', kind: 'time', startsAt: at('2026-10-30', '16:00'), endsAt: at('2026-10-30', '18:00'), filled: 1, capacity: 2, mine: own }, now)],
  }
  const dinner: VolunteerJob = {
    jobId: jobId('dinner'), title: 'Cook dinner for the pit crew', place: 'DSHS STEM Center', note: 'Enough for 15 people. A Mentor will have the oven warm.',
    slots: [['dinner-nov12', '2026-11-12', 1], ['dinner-nov13', '2026-11-13', 0], ['dinner-nov14', '2026-11-14', 2]].map(([id, date, filled]) => makeSlot({ id: id as string, kind: 'day', startsAt: at(date as string, '17:00'), endsAt: at(date as string, '19:00'), filled: filled as number, capacity: 2 }, now)),
  }
  const eventStart = at('2026-11-07', '09:00'), eventEnd = at('2026-11-07', '15:00')
  const build: VolunteerJob = { jobId: jobId('build'), title: 'Build crew', place: null, note: 'Wear closed-toe shoes. Mentors will show you what to do.', slots: [makeSlot({ id: 'build-event', kind: 'event', startsAt: eventStart, endsAt: eventEnd, filled: 2, capacity: 4 }, now)] }
  const lunch: VolunteerJob = {
    jobId: jobId('lunch'), title: 'Lunch', place: null, note: 'Pizza is ordered. Bring drinks and paper plates.',
    slots: [
      makeSlot({ id: 'lunch-early', kind: 'time', startsAt: at('2026-11-07', '11:00'), endsAt: at('2026-11-07', '13:00'), filled: 1, capacity: 1 }, now),
      makeSlot({ id: 'lunch-late', kind: 'time', startsAt: at('2026-11-07', '12:00'), endsAt: at('2026-11-07', '14:00'), filled: 0, capacity: 2 }, now),
    ],
  }
  const open: OpenJobs = {
    lists: [drinks, snacks, dinner],
    events: [{ event: { eventId: 'preview-field-build' as Id<'events'>, name: 'Field Build Day', startsAt: eventStart, endsAt: eventEnd, place: 'DSHS STEM Center' }, jobs: [build, lunch] }],
  }
  const mineSlot = (job: VolunteerJob, slot: VolunteerSlot): MySignup => ({
    signupId: `preview-signup-${slot.slotId}` as SignupId, slotId: slot.slotId, jobId: job.jobId, jobKind: 'list', title: job.title, note: job.note, place: job.place, event: null,
    slotKind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay, canCancel: slot.canCancel, cancelBy: slot.cancelBy ?? slot.startsAt - CANCEL_CUTOFF_MS, eventCanceled: false, addedByStaff: false,
  })
  return { open, mine: own ? [mineSlot(drinks, drinks.slots[0]), mineSlot(snacks, snacks.slots[3])] : [] }
}

/**
 * The preview's stand-in for the server: sign-ups and cancellations change local state, so the wizard and the cancel
 * step can be walked through. Nothing is sent anywhere.
 */
export function usePreviewVolunteer(now: number, mode: 'data' | 'noSpots' | 'none' | 'error', failSignUp = false): { data: VolunteerData; actions: VolunteerActions } {
  const initial = useMemo(() => volunteerFixture(now, mode !== 'noSpots'), [now, mode])
  const [state, setState] = useState(initial)
  const [seen, setSeen] = useState(initial)
  if (seen !== initial) { setSeen(initial); setState(initial) }
  const signUp = useCallback(async (slotIds: SlotId[]) => {
    await Promise.resolve()
    // ?signup=fail shows the confirm step's error: a dropped connection keeps the Parent on step 2.
    if (failSignUp) throw new Error('Failed to fetch')
    setState(previous => {
      const added: MySignup[] = []
      const touch = (job: VolunteerJob): VolunteerJob => ({ ...job, slots: job.slots.map(slot => {
        if (!slotIds.includes(slot.slotId)) return slot
        const next = makeSlot({ id: String(slot.slotId).replace('preview-slot-', ''), kind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay, filled: slot.filled + 1, capacity: slot.capacity, mine: true }, now)
        added.push({ signupId: `preview-signup-${slot.slotId}` as SignupId, slotId: slot.slotId, jobId: job.jobId, jobKind: 'list', title: job.title, note: job.note, place: job.place, event: null, slotKind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay, canCancel: next.canCancel, cancelBy: slot.startsAt - CANCEL_CUTOFF_MS, eventCanceled: false, addedByStaff: false })
        return next
      }) })
      const open: OpenJobs = { lists: previous.open.lists.map(touch), events: previous.open.events.map(group => ({ ...group, jobs: group.jobs.map(touch) })) }
      return { open, mine: [...previous.mine, ...added].sort((a, b) => a.startsAt - b.startsAt) }
    })
  }, [now, failSignUp])
  const cancel = useCallback(async (signupId: SignupId) => {
    await Promise.resolve()
    setState(previous => {
      const gone = previous.mine.find(spot => spot.signupId === signupId)
      if (!gone) return previous
      const free = (job: VolunteerJob): VolunteerJob => ({ ...job, slots: job.slots.map(slot => slot.slotId === gone.slotId ? makeSlot({ id: String(slot.slotId).replace('preview-slot-', ''), kind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay, filled: Math.max(0, slot.filled - 1), capacity: slot.capacity }, now) : slot) })
      return { open: { lists: previous.open.lists.map(free), events: previous.open.events.map(group => ({ ...group, jobs: group.jobs.map(free) })) }, mine: previous.mine.filter(spot => spot.signupId !== signupId) }
    })
  }, [now])
  const data: VolunteerData = mode === 'error' ? { open: new Error('Preview failure'), mine: new Error('Preview failure') } : mode === 'none' ? { open: { lists: [], events: [] }, mine: [] } : state
  return { data, actions: { signUp, cancel } }
}
