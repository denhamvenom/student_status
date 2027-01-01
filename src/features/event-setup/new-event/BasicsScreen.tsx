// Basics: the type, name, day and times, and whether it repeats. Other types also answer where it is and Team Calendar
// here; a meeting has those as lines on Check and create.
import { useState, type ReactNode } from 'react'
import { Checkbox } from '../../../components/ui/checkbox'
import { Input } from '../../../components/ui/input'
import { eventCopy, eventTypeOrder, type EventType } from '../../../lib/event-copy'
import { mentorHomeCopy } from '../../../copy/mentor-home-copy'
import { RepeatPicker } from '../audience/RepeatPicker'
import { audienceCopy } from '../audience/audience-copy'
import { repeatPreview, repeatSummary } from '../audience/repeat'
import type { PickerIssue, RepeatValue } from '../audience/types'
import { dateTimeBounds } from '../new-event-defaults'
import { dateRange, dayText, firstMeetingDate, seasonEndDate, typeLabel, type Answers, type View } from './answers'
import { formCopy as copy } from './copy'
import { PlaceFields } from './PlaceFields'
import { ChangeRow, FieldError, invalidProps, type Shown } from './parts'
import styles from './NewEventForm.module.css'

const types: readonly EventType[] = ['Team', ...eventTypeOrder.filter(type => type !== 'Team')]

type Props = {
  view: View
  shown: Shown
  update: (patch: Partial<Answers>) => void
  onType: (type: EventType) => void
  onDates: (patch: Pick<Partial<Answers>, 'startDate' | 'startTime' | 'endDate' | 'endTime'>) => void
  onRepeat: (repeat: RepeatValue, tapped?: boolean) => void
  /** The Team Calendar choices, for the types that answer them here. */
  calendar: ReactNode
}

export function BasicsScreen({ view, shown, update, onType, onDates, onRepeat, calendar }: Props) {
  const { meeting, mentor, linked, a } = view
  const [repeatOpen, setRepeatOpen] = useState(false)
  const repeatIssue: PickerIssue | null = shown?.field.startsWith('event-repeat-') ? { field: shown.field.slice('event-repeat-'.length), message: shown.message } : null
  const laterDay = meeting && a.endDate !== null
  const when = (field: 'start' | 'end', value: string) => {
    const [date = '', time = ''] = value.split('T')
    onDates(field === 'start' ? { startDate: date, startTime: time } : { endDate: date, endTime: time })
  }
  const { total, capped } = repeatPreview(view.startDate, view.repeat)
  const summary = !total ? audienceCopy.repeat.previewEmpty
    : capped ? audienceCopy.repeat.total(total, true) : copy.repeatLine(total, meeting ? 'meeting' : 'event', dateRange(view.dates))
  const picker = <RepeatPicker id="event-repeat" meeting={meeting} value={view.repeat} onChange={onRepeat} preset={view.daysPreset} summary={summary} startDate={view.startDate} issue={repeatIssue}
    seasonEnd={meeting ? { date: dayText(seasonEndDate(view.startDate || firstMeetingDate(view.ctx.now))), checked: a.seasonEnd, onChange: seasonEnd => update({ seasonEnd }) } : undefined} />

  return <>
    {mentor ? <p className={styles.hint}>{mentorHomeCopy.wizard.typeNote}</p> : <fieldset className={styles.pillGroup}>
      <legend>{copy.type}</legend>
      <div className={styles.pills}>{types.map(type => <button key={type} type="button" className={styles.pill} aria-pressed={view.type === type} onClick={() => onType(type)}>{typeLabel(type)}</button>)}</div>
      {meeting && <p className={styles.hint}>{copy.teamHelp}</p>}
      {view.type === 'Fundraiser' && <p className={styles.hint}>{eventCopy.notes.fundraiser}</p>}
    </fieldset>}
    <label className={styles.field}>{eventCopy.fields.name}
      <Input id="event-name" {...invalidProps(shown, 'event-name')} value={view.name} readOnly={linked} placeholder={eventCopy.placeholders.name} required onChange={e => update({ name: e.target.value })} />
      <FieldError shown={shown} field="event-name" />
    </label>

    {meeting ? <>
      <label className={styles.field}>{view.repeats ? copy.startDate : copy.date}
        <Input id="event-start" type="date" {...invalidProps(shown, 'event-start')} value={view.startDate} readOnly={linked} required min={dateTimeBounds.min.slice(0, 10)} max={dateTimeBounds.max.slice(0, 10)}
          onChange={e => onDates({ startDate: e.target.value })} />
        <FieldError shown={shown} field="event-start" />
      </label>
      <div className={styles.grid}>
        <label className={styles.field}>{copy.starts}<Input type="time" value={view.startTime} readOnly={linked} required onChange={e => onDates({ startTime: e.target.value })} /></label>
        <label className={styles.field}>{copy.ends}<Input id="event-end" type="time" {...invalidProps(shown, 'event-end')} value={view.endTime} readOnly={linked} required onChange={e => onDates({ endTime: e.target.value })} /></label>
      </div>
      <FieldError shown={shown} field="event-end" />
      <label className={styles.check}><Checkbox checked={laterDay} disabled={linked} onCheckedChange={checked => onDates({ endDate: checked ? view.startDate : null })} />{copy.laterDay}</label>
      {laterDay && <label className={styles.field}>{copy.endDate}<Input type="date" value={view.endDate} readOnly={linked} min={view.startDate || undefined} max={dateTimeBounds.max.slice(0, 10)} onChange={e => onDates({ endDate: e.target.value })} /></label>}
      <p className={styles.hint}>{copy.centralTime}</p>
      {picker}
    </> : <>
      <label className={styles.field}>{eventCopy.fields.starts} ({copy.centralTime})
        <Input id="event-start" type="datetime-local" {...invalidProps(shown, 'event-start')} value={view.start} readOnly={linked} required min={dateTimeBounds.min} max={dateTimeBounds.max} onChange={e => when('start', e.target.value)} />
        <FieldError shown={shown} field="event-start" />
      </label>
      <label className={styles.field}>{eventCopy.fields.ends} ({copy.centralTime})
        <Input id="event-end" type="datetime-local" {...invalidProps(shown, 'event-end')} value={view.end} readOnly={linked} required min={dateTimeBounds.min} max={dateTimeBounds.max} onChange={e => when('end', e.target.value)} />
        <FieldError shown={shown} field="event-end" />
      </label>
      <PlaceFields view={view} shown={shown} update={update} />
      {calendar}
      {repeatOpen || view.repeats || repeatIssue ? picker : <ChangeRow label={copy.repeat} value={view.repeats ? repeatSummary(view.repeat) : copy.once} onChange={() => setRepeatOpen(true)} />}
      {view.where === 'elsewhere' && view.parts.travel && <p className={styles.note}>{copy.travelOn}</p>}
    </>}
  </>
}
