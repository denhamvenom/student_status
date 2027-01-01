// Who's going: the audience, how students sign up, the participant limit and mentor invitations.
import { useState } from 'react'
import { Checkbox } from '../../../components/ui/checkbox'
import { Input } from '../../../components/ui/input'
import { mentorHomeCopy } from '../../../copy/mentor-home-copy'
import { eventCopy } from '../../../lib/event-copy'
import { AudiencePicker } from '../audience/AudiencePicker'
import { audienceCopy } from '../audience/audience-copy'
import { defaultAudience, mentorCountText } from '../audience/audience-rules'
import { MentorInvitePicker } from '../audience/MentorInvitePicker'
import type { MentorOption, PickerIssue, StudentOption } from '../audience/types'
import { capacityApplies, whoCopy } from '../event-audience-wiring'
import { newEventWizardCopy } from '../new-event-defaults'
import { someOnlyText, type Answers, type View } from './answers'
import { formCopy as copy } from './copy'
import { ChangeRow, FieldError, invalidProps, type Shown } from './parts'
import styles from './NewEventForm.module.css'

const signupWords = {
  requiredLegend: copy.signup.legend, requiredYes: copy.signup.automatic, requiredNo: copy.signup.choose,
  coachOnly: copy.signup.coachOnly, optionalOnly: copy.signup.optional,
}

type Props = {
  view: View
  shown: Shown
  update: (patch: Partial<Answers>) => void
  students: readonly StudentOption[]
  mentors: readonly MentorOption[]
  /** False while the Mentor list is closed to this Mentor: they can then invite by subteam only. */
  mentorsAvailable: boolean
}

export function WhoScreen({ view, shown, update, students, mentors, mentorsAvailable }: Props) {
  const { a, audience, travelTeam, coach, mentor } = view
  const [invitesOpen, setInvitesOpen] = useState(false)
  const issue = (prefix: string): PickerIssue | null => shown?.field.startsWith(`${prefix}-`) ? { field: shown.field.slice(prefix.length + 1), message: shown.message } : null
  const invited = travelTeam ? defaultAudience() : audience
  const invitesShown = invitesOpen || audience.kind === 'mentors' || !!issue('event-mentors') || a.mentors.mentorIds.length > 0 || a.mentors.includeSubteamMentors

  return <div id="event-who" tabIndex={-1} className={styles.wrap}>
    <AudiencePicker id="event-audience" value={audience} onChange={next => update({ who: { travelTeam: false, audience: next } })} students={students} canAutoAssign={coach}
      issue={travelTeam ? null : issue('event-audience')} words={view.meeting ? { ...signupWords, legend: copy.whoMeeting } : signupWords}
      travelTeam={coach ? { selected: travelTeam, label: whoCopy.travelTeam, helper: newEventWizardCopy.travelTeamHelper, onSelect: () => update({ who: { travelTeam: true, audience } }) } : undefined}
      optionalOnly={mentor ? view.counts ? copy.mentorCounts(copy.attendance.counts[view.counts]) : mentorHomeCopy.wizard.optionalNote : undefined} />
    {travelTeam && <><p className={styles.strong}>{copy.signup.legend}</p><p className={styles.note}>{copy.signup.travelTeam}</p></>}
    {!mentor && capacityApplies(view.who) && <label className={styles.field}>{eventCopy.fields.capacity}
      <Input id="event-capacity" type="number" min="1" inputMode="numeric" {...invalidProps(shown, 'event-capacity')} value={a.capacity} placeholder={eventCopy.placeholders.capacity} onChange={e => update({ capacity: e.target.value })} />
      <FieldError shown={shown} field="event-capacity" />
    </label>}
    {!mentorsAvailable ? <fieldset id="event-mentors-mentors" tabIndex={-1} className={styles.attendance}>
      <legend>{mentorHomeCopy.wizard.invitesLegend}</legend>
      {audience.kind === 'subteams'
        ? <label className={styles.check}><Checkbox checked={a.mentors.includeSubteamMentors} onCheckedChange={checked => update({ mentors: { ...a.mentors, includeSubteamMentors: checked } })} />{mentorHomeCopy.wizard.inviteBySubteam}</label>
        : <p className={styles.hint}>{mentorHomeCopy.wizard.inviteNeedsSubteams}</p>}
      <p className={styles.hint}>{mentorHomeCopy.wizard.inviteNote}</p>
      <FieldError shown={shown} field="event-mentors-mentors" />
    </fieldset> : invitesShown
      ? <MentorInvitePicker id="event-mentors" value={a.mentors} onChange={next => update({ mentors: next })} mentors={mentors} audience={invited} issue={issue('event-mentors')} />
      : <ChangeRow label={audienceCopy.mentors.legendOptional} value={mentorCountText(a.mentors, mentors, invited)} onChange={() => setInvitesOpen(true)} />}
    {view.attendance === 'someOnly' && <p className={styles.note}><strong>{copy.attendance.legend}:</strong> {someOnlyText(view)}</p>}
  </div>
}
