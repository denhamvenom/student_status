import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'

/**
 * `nextChangeAt` is optional on the wire (a browser can be talking to a backend from before it was added), but the generated type
 * takes it from the handler, where it is always set; this puts the optional back.
 */
type WithOptionalNextChange<T> = Omit<T, 'nextChangeAt'> & { nextChangeAt?: number }

/** mentorHome.mentorHome: the signed-in Mentor's meetings, subteams and repeating series. */
export type MentorHomeData = WithOptionalNextChange<FunctionReturnType<typeof api.mentorHome.mentorHome>>

/** One minimized meeting row (mentorMeetings.mentorMeetingSummary). */
export type MentorMeeting = MentorHomeData['scheduled'][number]

/** A repeating series the Mentor created. */
export type MentorSeries = MentorHomeData['createdSeries'][number]

/** mentorMeetings.view: one meeting's minimized page. */
export type MentorMeetingDetail = FunctionReturnType<typeof api.mentorMeetings.view>

/** One "Events you can join" entry: a whole repeating series, or a one-time event (mentorHome.joinable). */
export type JoinEntry = MentorHomeData['joinable'][number]

/** mentorClockedIn.mySubteamClockedIn: students of the Mentor's subteams clocked in at Timeclock now. */
export type ClockedInData = WithOptionalNextChange<FunctionReturnType<typeof api.mentorClockedIn.mySubteamClockedIn>>
