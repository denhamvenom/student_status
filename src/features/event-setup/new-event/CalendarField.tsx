// Team Calendar: connect a matching Google entry (offered first), make a separate one, or leave it off. A Mentor only
// chooses whether a one-time meeting gets its own entry.
import { Checkbox } from '../../../components/ui/checkbox'
import { mentorHomeCopy } from '../../../copy/mentor-home-copy'
import { chicagoDisplayTime } from '../../../lib/chicago-time'
import dialog from '../../../NewEvent.module.css'
import { calendarChoiceCopy, newEventWizardCopy } from '../new-event-defaults'
import { RadioChoice } from '../audience/RadioChoice'
import type { View } from './answers'
import { formCopy as copy } from './copy'
import { FieldError, type Shown } from './parts'
import styles from './NewEventForm.module.css'

export type CalendarCandidate = { id: string; title: string; location: string; startsAt: number; endsAt: number; recurring: boolean; allDay: boolean }
export type CalendarLookup = { items: CalendarCandidate[]; loading: boolean; failed: boolean }

export function CalendarField({ view, shown, lookup, busy, onChoose }: { view: View; shown: Shown; lookup: CalendarLookup; busy: boolean; onChoose: (choice: string) => void }) {
  const { calendar, calendarOff, linked, repeats, mentor } = view
  const invalid = shown?.field === 'event-calendar' || undefined
  if (mentor) return <fieldset id="event-calendar" tabIndex={-1} className={dialog.calendarChoices} aria-invalid={invalid}>
    <legend>{copy.screens.calendar}</legend>
    {repeats ? <p className={dialog.note}>{mentorHomeCopy.wizard.repeatingOffCalendar}</p> : <>
      <label><Checkbox checked={calendar === 'create'} disabled={busy} onCheckedChange={checked => onChoose(checked ? 'create' : 'none')} />{mentorHomeCopy.wizard.addToCalendar}</label>
      <p className={dialog.note}>{mentorHomeCopy.wizard.addToCalendarNote}</p>
      {calendarOff && <p className={dialog.note}>{calendarChoiceCopy.requiredDayHint(calendarOff)}</p>}
    </>}
    <FieldError shown={shown} field="event-calendar" />
  </fieldset>

  const items = repeats ? [] : lookup.items
  // With a match to connect, nothing starts chosen: a second entry has to be asked for.
  const unchosen = items.length > 0 && view.a.calendar === null
  const picked = (choice: string) => !unchosen && calendar === choice
  return <fieldset id="event-calendar" tabIndex={-1} className={dialog.calendarChoices} aria-invalid={invalid}>
    <legend>{copy.screens.calendar}</legend>
    {!repeats && (lookup.loading || !items.length && !lookup.failed) && <p className={dialog.note}>{lookup.loading ? calendarChoiceCopy.checking : calendarChoiceCopy.noMatches}</p>}
    {!repeats && lookup.failed && <p role="status" className={dialog.note}>{newEventWizardCopy.calendarError}</p>}
    {linked && !items.some(item => item.id === calendar) && <p role="alert" className={styles.error}>{copy.calendar.gone}</p>}
    {items.length > 0 && !linked && <p className={styles.strong}>{copy.calendar.already}</p>}
    {items.map(item => <RadioChoice key={item.id} name="calendar-choice" value={item.id} checked={picked(item.id)} onSelect={() => onChoose(item.id)}
      label={item.title}
      helper={<>{chicagoDisplayTime(item.startsAt)} – {chicagoDisplayTime(item.endsAt)}{item.location ? ` · ${item.location}` : ''}{item.allDay ? ' · All-day' : ''}{item.recurring ? ' · Repeating occurrence' : ''}
        {calendar === item.id && <small className={dialog.note}>{calendarChoiceCopy.linkNote}</small>}</>} />)}
    <RadioChoice name="calendar-choice" value="create" checked={picked('create')} label={calendarChoiceCopy.create} onSelect={() => onChoose('create')} />
    <RadioChoice name="calendar-choice" value="none" checked={picked('none')} label={calendarChoiceCopy.none} onSelect={() => onChoose('none')} />
    {calendarOff && !unchosen && <p className={dialog.note}>{calendarChoiceCopy.requiredDayHint(calendarOff, 'choice')}</p>}
    <FieldError shown={shown} field="event-calendar" />
  </fieldset>
}
