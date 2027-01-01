// The Travel and Event fee screens.
import { Checkbox } from '../../../components/ui/checkbox'
import { Input } from '../../../components/ui/input'
import { NativeSelect, NativeSelectOption } from '../../../components/ui/native-select'
import { eventCopy } from '../../../lib/event-copy'
import { transportationLabel } from '../../../lib/event-place'
import { transportationOptions } from '../../../../convex/lib/transportation'
import { dateTimeBounds } from '../new-event-defaults'
import type { Answers, View } from './answers'
import { FieldError, invalidProps, type Shown } from './parts'
import styles from './NewEventForm.module.css'

type Props = { view: View; shown: Shown; update: (patch: Partial<Answers>) => void }

export function TravelScreen({ view, shown, update }: Props) {
  const { a } = view
  return <>
    <label className={styles.field}>{eventCopy.fields.travelArrangement}
      <NativeSelect id="event-travel" {...invalidProps(shown, 'event-travel')} value={a.travel} required onChange={e => update({ travel: e.target.value })}>
        <NativeSelectOption value="">Choose transportation</NativeSelectOption>
        {transportationOptions.map(option => <NativeSelectOption key={option} value={option}>{transportationLabel(option)}</NativeSelectOption>)}
      </NativeSelect>
      <FieldError shown={shown} field="event-travel" />
    </label>
    <label className={styles.check}><Checkbox checked={a.overnight} onCheckedChange={overnight => update({ overnight })} />{eventCopy.fields.overnight}</label>
    {a.overnight && <label className={styles.check}><Checkbox checked={a.rooming} onCheckedChange={rooming => update({ rooming })} />{eventCopy.fields.rooming}</label>}
    {a.overnight && a.rooming && <label className={styles.field}>{eventCopy.fields.roomDeadline}
      <Input id="event-room-deadline" type="datetime-local" {...invalidProps(shown, 'event-room-deadline')} min={dateTimeBounds.min} max={dateTimeBounds.max} value={a.roomDeadline} onChange={e => update({ roomDeadline: e.target.value })} />
      <FieldError shown={shown} field="event-room-deadline" />
    </label>}
    <p className={styles.hint}>{a.travel === 'Provide your Own' ? eventCopy.notes.ownRide : eventCopy.notes.drivers}</p>
  </>
}

export function FeeScreen({ view, shown, update }: Props) {
  return <>
    <label className={styles.field}>{eventCopy.fields.fee}
      <Input id="event-fee" type="number" min="0" step="0.01" inputMode="decimal" {...invalidProps(shown, 'event-fee')} value={view.a.fee} onChange={e => update({ fee: e.target.value })} />
      <FieldError shown={shown} field="event-fee" />
    </label>
    <p className={styles.hint}>{eventCopy.notes.fee}</p>
  </>
}
