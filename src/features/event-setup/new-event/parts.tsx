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
  return shown?.field === field ? <span id={ERROR_ID} role="alert" className={styles.error}>{shown.message}</span> : null
}

/** `action` names the button when it does something other than Change. */
export function ChangeRow({ label, value, lines, onChange, action }: { label: string; value?: ReactNode; lines?: readonly string[]; onChange?: () => void; action?: string }) {
  return <div className={styles.row}>
    <div className={styles.rowText}>
      <span className={styles.rowLabel}>{label}</span>
      {value ? <span className={styles.rowValue}>{value}</span> : null}
      {lines && lines.length > 0 && <ul className={styles.lines}>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </div>
    {onChange && <button type="button" className={styles.change} aria-label={action ? undefined : copy.changeLabel(label)} onClick={onChange}>{action ?? copy.change}</button>}
  </div>
}

export function TickRow({ checked, onChange, label, helper }: { checked: boolean; onChange: (checked: boolean) => void; label: string; helper?: string }) {
  return <label className={checked ? `${styles.tick} ${styles.tickOn}` : styles.tick}>
    <Checkbox checked={checked} onCheckedChange={onChange} />
    <span className={styles.tickText}><strong>{label}</strong>{helper ? <span>{helper}</span> : null}</span>
  </label>
}
