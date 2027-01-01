// Renaming a finished meeting started on VenomTime: anyone at the tablet typed its name and families read it, so a Coach can
// take it back. Pure, so who is offered it, what is said and what is sent are tested without a screen.
import { ConvexError } from 'convex/values'
import { userFacingError } from '@/lib/error-message'

export const renameCopy = {
  button: 'Rename',
  buttonName: (name: string, schedule: string) => `Rename ${name}, ${schedule}`,
  title: 'Rename meeting',
  name: 'Name',
  cancel: 'Cancel',
  save: 'Save name',
  saving: 'Saving…',
  saved: 'Name changed.',
  failed: 'The name was not saved. Please try again.',
  stale: 'Someone else changed this meeting. Choose Cancel, then Rename, and try again.',
}

export type PastMeeting = {
  _id: string
  name: string
  seasonId: string
  importedFrom?: 'tablet'
  calendarRevision?: number
  audienceKind?: string
  audienceSubteams?: string[]
}

type Viewer = { user?: { role?: string } | null; season?: { _id: string } | null }

/** A Coach, for a meeting started on VenomTime this season: eventCalendar.update refuses one from an earlier season. */
export const canRename = (event: PastMeeting, viewer: Viewer | undefined) =>
  viewer?.user?.role === 'coach' && event.importedFrom === 'tablet' && event.seasonId === viewer.season?._id

/** Who reads the name. Families can't open a past event, so for them it is Attendance. */
export function readersLine({ audienceKind, audienceSubteams }: PastMeeting): string {
  const readers = audienceKind === 'everyone' ? 'Students and parents see this name in Attendance.'
    : audienceKind === 'subteams' && audienceSubteams?.length ? `Students in ${new Intl.ListFormat('en-US').format(audienceSubteams)}, anyone else who clocked in, and their parents see this name in Attendance.`
      : 'Students and parents who can see this meeting see this name in Attendance.'
  return `${readers} A new name shows there too. Clock times and what counts stay the same.`
}

/** An empty name, or the one it has, is nothing to save. */
export const canSaveName = (current: string, typed: string) => !!typed.trim() && typed.trim() !== current.trim()

export type Rename<Id = string> = { eventId: Id; name: string; expectedRevision: number }

/** Only the name, with the revision the dialog opened on, so a change someone saved meanwhile is refused and not overwritten. */
export const renameArgs = <Id extends string>(eventId: Id, typed: string, openedRevision: number): Rename<Id> =>
  ({ eventId, name: typed.trim(), expectedRevision: openedRevision })

/** The server's refusal of an old revision (EVENT_CHANGED_MESSAGE) says to reload; in this dialog, opening it again does that. */
const changedMeanwhile = (cause: unknown) => cause instanceof ConvexError && typeof cause.data === 'string' && /changed since you opened/i.test(cause.data)

/** Saves and returns '', or returns what to show in the dialog. */
export async function saveName<Args>(update: (args: Args) => Promise<unknown>, args: Args): Promise<string> {
  try {
    await update(args)
    return ''
  } catch (cause) {
    return changedMeanwhile(cause) ? renameCopy.stale : userFacingError(cause, renameCopy.failed)
  }
}
