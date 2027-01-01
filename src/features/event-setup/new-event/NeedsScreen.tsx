// "What does this event need?": each tick adds its own screen (or, for Media and Outreach, just a mark).
import type { Answers, Part, View } from './answers'
import { formCopy as copy } from './copy'
import { ChangeRow, FieldError, TickRow, type Shown } from './parts'
import styles from './NewEventForm.module.css'

export function NeedsScreen({ view, shown, update, onSignup }: { view: View; shown: Shown; update: (patch: Partial<Answers>) => void; onSignup: () => void }) {
  const words = copy.needs
  const { parts, type, repeats } = view
  const tick = (part: Part, text: { label: string; helper: string }) =>
    <TickRow checked={parts[part]} label={text.label} helper={text.helper} onChange={checked => update({ parts: { ...view.a.parts, [part]: checked } })} />
  // A repeating event can't have these; one already ticked stays in view so it can be unticked.
  const notRepeating = (part: Part, text: { label: string; helper: string }) => (!repeats || parts[part]) && tick(part, text)
  const ticked = type === 'Competition' ? 'a competition' : type === 'Outreach' ? 'outreach' : type === 'Fundraiser' ? 'a fundraiser' : null

  return <div id="new-event-needs" tabIndex={-1} className={styles.wrap}>
    <p className={styles.hint}>{ticked ? words.ticked(ticked) : words.tick}</p>
    {view.meeting && (view.travelTeam || view.audience.kind !== 'mentors') && <ChangeRow label={copy.signup.legend} value={view.mode === 'assigned' ? copy.signup.automatic.label : copy.signup.choose.label} onChange={onSignup} />}
    {!view.virtual && tick('permission', words.permission)}
    {view.type === 'Competition' ? <p className={styles.hint}>{words.firstAutomatic}</p> : tick('first', words.first)}
    {!view.noTravel && tick('travel', words.travel)}
    {view.where === 'shop' && <p className={styles.hint}>{words.travelElsewhere}</p>}
    {tick('fee', words.fee)}
    {notRepeating('slots', words.slots)}
    {notRepeating('questions', words.questions)}
    {notRepeating('requirements', words.requirements)}
    {view.helpAvailable && tick('help', words.help)}
    {tick('media', words.media)}
    {tick('outreach', words.outreach)}
    <FieldError shown={shown} field="new-event-needs" />
  </div>
}
