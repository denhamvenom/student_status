// Where is it?, and the destination for somewhere else.
import { Input } from '../../../components/ui/input'
import { eventCopy } from '../../../lib/event-copy'
import { WherePicker } from '../audience/WherePicker'
import type { Answers, View } from './answers'
import { FieldError, invalidProps, type Shown } from './parts'
import styles from './NewEventForm.module.css'

export function PlaceFields({ view, shown, update }: { view: View; shown: Shown; update: (patch: Partial<Answers>) => void }) {
  return <>
    <WherePicker id="event-onsite" value={view.where} onChange={where => update({ where })} />
    {view.where === 'elsewhere' && <label className={styles.field}>{eventCopy.fields.destination}
      <Input id="event-destination" {...invalidProps(shown, 'event-destination')} value={view.a.destination} readOnly={view.linked} placeholder={eventCopy.placeholders.destination} required={!view.linked} onChange={e => update({ destination: e.target.value })} />
      <FieldError shown={shown} field="event-destination" />
    </label>}
  </>
}
