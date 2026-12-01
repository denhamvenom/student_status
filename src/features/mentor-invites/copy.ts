// Plain words for a Mentor's own event invitations.
export const mentorInviteCopy = {
  title: 'Your schedule',
  description: 'Meetings and events you’re invited to or signed up for. Let people know if you can come.',
  loading: 'Loading your invitations…',
  failed: "Your invitations can't load right now. Refresh and try again.",
  none: 'Nothing on your schedule yet. Sign up for a meeting on Home, or wait for an invitation. You’ll get a notification when you’re invited.',
  virtual: 'Virtual (Discord)',
  noPlace: 'Place not set yet',
  invited: 'Waiting for your answer',
  accepted: "You're going",
  cancelled: 'This event was canceled.',
  accept: "I'll be there",
  decline: "I can't go",
  changeToDecline: "I can't go after all",
  saving: 'Saving…',
  acceptedSaved: (name: string) => `Thanks! You said you'll be at ${name}.`,
  declinedSaved: (name: string) => `Got it. You said you can't go to ${name}.`,
  retry: 'Your answer was not saved. Please try again.',
  undoDecline: "I'll be there after all",
  declinedStatus: "You said you can't go",
  opening: 'Opening…',
  openFailed: 'This event could not open. Reload and try again.',
} as const

const mentors = (count: number) => count === 1 ? '1 Mentor' : `${count} Mentors`

/** Coach / Travel Lead event page: who it's for, and each Mentor going, invited or not coming, with their answers. */
export const eventMentorsCopy = {
  title: 'Who it’s for',
  audience: 'Who it’s for',
  required: 'Required',
  /** The Who it’s for row that says how students join (replaces a row that repeated the section name). */
  signup: 'Signup',
  signupRequired: 'Required — signed up automatically',
  signupOptional: 'Optional — students choose',
  where: 'Where',
  invite: 'Invite more Mentors',
  inviteButton: 'Send invitations',
  inviting: 'Sending…',
  invited: (count: number) => count === 0 ? 'Those Mentors were already invited.' : count === 1 ? '1 Mentor invited.' : `${count} Mentors invited.`,
  failed: 'Invitations were not sent. Please try again.',
  mentorsTitle: 'Mentors',
  /** The Mentors section's always-visible line: "3 going · 1 waiting · 2 can drive · 1 hotel room". */
  header: {
    going: (count: number) => `${count} going`,
    waiting: (count: number) => `${count} waiting`,
    canDrive: (count: number) => `${count} can drive`,
    hotelRooms: (count: number) => count === 1 ? '1 hotel room' : `${count} hotel rooms`,
    loading: 'Loading…',
    unavailable: 'Couldn’t load',
  },
  loading: 'Loading Mentors…',
  unavailable: 'Mentor sign-ups couldn’t be loaded. Reload the page to try again.',
  none: 'No Mentors invited or signed up yet.',
  groups: { going: 'Going', waiting: 'Waiting for an answer', declined: 'Can’t go' },
  status: { invited: 'No answer yet', accepted: 'Going', declined: 'Can’t go' },
  joined: {
    invited: 'Invited',
    subteam: 'Invited with subteam',
    self: 'Signed up themselves',
    seriesAll: 'Series: every meeting',
    seriesOne: 'Series: just this one',
    seriesNext: (count: number) => count === 1 ? 'Series: next meeting' : `Series: next ${count}`,
  },
  answers: { canDrive: 'Can drive', needsHotel: 'Needs hotel room', driveUnanswered: 'Driving: no answer yet', hotelUnanswered: 'Hotel: no answer yet' },
  counts: (going: number, waiting: number, declined: number) => [`${going} going`, waiting ? `${waiting} no answer yet` : '', declined ? `${declined} can’t go` : ''].filter(Boolean).join(' · '),
  drivers: (count: number) => `${mentors(count)} can drive`,
  hotelRooms: (count: number) => count === 1 ? '1 hotel room needed' : `${count} hotel rooms needed`,
  unanswered: (drive: number, hotel: number) => [drive ? `${mentors(drive)} haven’t said if they can drive` : '', hotel ? `${mentors(hotel)} haven’t said if they need a room` : ''].filter(Boolean).join(' · '),
} as const

/** Who created an event, on Coach and Travel Lead screens. */
export const eventCreatorCopy = {
  createdBy: (name: string, role: string) => `Created by ${name} (${role})`,
  mentorMeeting: 'Mentor meeting',
} as const

const students = (count: number) => count === 1 ? '1 student' : `${count} students`

/** Coach / Travel Lead event page: the students of a "Specific students" event, and Edit students (docs/LANGUAGE.md). */
export const eventStudentsCopy = {
  title: 'Students',
  heading: (count: number) => `Students (${count})`,
  loading: 'Loading students…',
  unavailable: 'The students couldn’t be loaded. Reload the page to try again.',
  none: 'No students chosen yet.',
  signup: { confirmed: 'Signed up', pending: 'Pending approval', waitlist: 'Waitlisted', withdrawn: 'Withdrawn', none: 'Not signed up' },
  edit: 'Edit students',
  editTitle: 'Edit students',
  editRequired: 'Check the students this event is for. Students you add are signed up automatically.',
  editOptional: 'Check the students this event is for. Students you add can sign up for it themselves.',
  continue: 'Continue',
  reviewTitle: 'Check the changes',
  reviewDescription: 'Nothing changes until you press Save changes.',
  adding: (count: number) => `Adding ${students(count)}`,
  removing: (count: number) => `Removing ${students(count)}`,
  /** Review step when a check refuses the change: nothing is saved, so these students stay as they are. */
  staying: (count: number) => `Staying on the list: ${students(count)}`,
  notAdded: (count: number) => `Not added: ${students(count)}`,
  blockedNote: 'Nothing is saved yet. Fix the problem above, or go back and change who is checked.',
  /** The repeating-meeting choice, with how many meetings change. */
  futureWithCount: (label: string, count: number | null) => count === null ? label : `${label} (${count} ${count === 1 ? 'meeting' : 'meetings'})`,
  addedRequired: 'This is a required event, so students you add are signed up automatically and get a notice. If the event has a fee, it is added to each student’s account.',
  addedOptional: 'This is an optional event, so students you add get a notice and can sign up for it. They are not signed up yet.',
  removedNote: 'Students you remove come off this event’s list. Their signup, room and shifts for this event end too.',
  noChanges: 'No changes yet. Check or uncheck students to change the list.',
  back: 'Go back',
  close: 'Close',
  save: 'Save changes',
  seriesDescription: 'This meeting is part of a series. Which meetings should get this change to the students?',
  saving: 'Saving…',
  saved: 'Students updated.',
  savedFeesCanceling: (count: number) => `Students updated. ${count === 1 ? 'The removed student’s fee is' : 'Removed students’ fees are'} being canceled, and any money already paid goes back to ${count === 1 ? 'their account' : 'their accounts'} shortly.`,
  beingRemoved: 'Being removed',
  /** Owner decision 2026-12-01: a Coach removing a student with a fee or payment on a required event. */
  removeFee: (name: string, paid: boolean, form: boolean, date: string | null) => `${name} has ${paid ? 'a payment' : 'a fee'} for this event${date ? ` on ${date}` : ''}. Removing them cancels the fee. Any money already paid goes back to their account shortly and pays their other open fees.${form ? ' Their permission form stays on record.' : ''}`,
  removeForm: (name: string, date: string | null) => `${name} has a permission form for this event${date ? ` on ${date}` : ''}. Removing them keeps the form on record.`,
  checking: 'Checking the changes…',
  checkFailed: 'The changes couldn’t be checked. Go back, then try again.',
  removalStopped: 'Removal stopped',
  removalStoppedNote: 'The fee wasn’t canceled. A Coach can try it again on the Withdrawal requests page.',
  needPutBack: (names: string[]) => `${names.join(', ')} withdrew from this event earlier, so they are listed again but not signed up. Use Put back on event under Signups and capacity to sign them up.`,
  dismiss: 'Dismiss',
  failed: 'The students were not changed. Please try again.',
} as const
