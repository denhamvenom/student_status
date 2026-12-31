// Small pieces the New event screens share: a line with Change, a boxed tick, and a field's problem.
import type { ReactNode } from 'react'
import { Checkbox } from '../../../components/ui/checkbox'
import { formCopy as copy } from './copy'
import styles from './NewEventForm.module.css'

/** The problem being shown, if any: `field` is the id of the input it belongs to. */
export type Shown = { field: string; message: string } | null

export const ERROR_ID = 'new-event-error'
export const invalidProps = (shown: Shown, field: string) => shown?.field === field ? { 'aria-invalid': true as const, 'aria-describedby': ERROR_ID } : {}

export function FieldError({ shown, field }: { shown: Shown; field: string }) {
  return shown?.field === field ? <span id={ERROR_ID} className={styles.error}>{shown.message}</span> : null
}

export function ChangeRow({ label, value, lines, onChange }: { label: string; value?: ReactNode; lines?: readonly string[]; onChange?: () => void }) {
  return <div className={styles.row}>
    <div className={styles.rowText}>
      <span className={styles.rowLabel}>{label}</span>
      {value ? <span className={styles.rowValue}>{value}</span> : null}
      {lines && lines.length > 0 && <ul className={styles.lines}>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </div>
    {onChange && <button type="button" className={styles.change} aria-label={copy.changeLabel(label)} onClick={onChange}>{copy.change}</button>}
  </div>
}

export function TickRow({ checked, onChange, label, helper }: { checked: boolean; onChange: (checked: boolean) => void; label: string; helper?: string }) {
  return <label className={checked ? `${styles.tick} ${styles.tickOn}` : styles.tick}>
    <Checkbox checked={checked} onCheckedChange={onChange} />
    <span className={styles.tickText}><strong>{label}</strong>{helper ? <span>{helper}</span> : null}</span>
  </label>
}
