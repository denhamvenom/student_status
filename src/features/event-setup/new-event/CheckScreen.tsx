// Check and create: what will be saved, the Attendance choice, and the way to add a fee, forms, signup or travel.
import { Fragment, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { RadioChoice } from '../audience/RadioChoice'
import { isPast, meetingCount, shortWarning, type Answers, type Problem, type Row, type Screen, type View } from './answers'
import { formCopy as copy } from './copy'
import { ChangeRow } from './parts'
import styles from './NewEventForm.module.css'

function Attendance({ view, update }: { view: View; update: (patch: Partial<Answers>) => void }) {
  const words = copy.attendance
  const { attendance, required } = view
  if (attendance === 'none') return null
  if (attendance === 'checking') return <p role="status" className={styles.hint}>{words.checking}</p>
  if (attendance !== 'ask') return <ChangeRow label={words.legend} value={words[attendance]} />
  const warning = shortWarning(view)
  return <fieldset className={styles.attendance}>
    <legend>{words.legend}</legend>
    <RadioChoice name="event-attendance" value="required" checked={required} label={words.required} helper={words.requiredHelp} onSelect={() => update({ required: true })} />
    <RadioChoice name="event-attendance" value="notRequired" checked={!required} label={words.notRequired} helper={words.notRequiredHelp} onSelect={() => update({ required: false })} />
    <p className={styles.hint}>{words.startsOn}</p>
    {view.repeats && <p className={styles.strong}>{words.allMeetings(meetingCount(view))}</p>}
    <div aria-live="polite">{warning && <p className={styles.warn}>{warning}</p>}</div>
  </fieldset>
}

type Props = {
  view: View
  update: (patch: Partial<Answers>) => void
  rows: { about: Row[]; more: Row[] }
  onChange: (screen: Screen) => void
  /** Missing for a Mentor's meeting, which has nothing to add. */
  onAddMore?: () => void
  /** Matching Google Calendar entries to connect, shown in place of the Team Calendar line. */
  calendar: ReactNode
  problems: readonly Problem[]
  onFix: (problem: Problem) => void
}

export function CheckScreen({ view, update, rows, onChange, onAddMore, calendar, problems, onFix }: Props) {
  const row = (item: Row) => <ChangeRow key={item.key} label={item.label} value={item.value} lines={item.lines} onChange={item.screen ? () => onChange(item.screen as Screen) : undefined} />
  return <>
    {rows.about.map(row)}
    <Attendance view={view} update={update} />
    {rows.more.map(item => item.key === 'calendar' && calendar ? <Fragment key={item.key}>{calendar}</Fragment> : row(item))}
    {onAddMore && <button type="button" className={styles.add} onClick={onAddMore}><Plus size={18} aria-hidden="true" />{copy.addMore}</button>}
    {isPast(view) && <p className={styles.warn}>{copy.past}</p>}
    {problems.length > 0 && <div role="alert" className={styles.wrap}>
      <p className={styles.strong}>{copy.problems}</p>
      <ul className={styles.problems}>{problems.map(problem => <li key={`${problem.screen}-${problem.field}`}>
        <span>{problem.message}</span>
        <button type="button" className={styles.change} onClick={() => onFix(problem)}>{copy.fix(copy.screens[problem.screen])}</button>
      </li>)}</ul>
    </div>}
    {view.mode === 'assigned' && view.audience.kind !== 'mentors' && <p className={styles.hint}>{copy.notified}</p>}
  </>
}
