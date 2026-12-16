import { useState, type ReactNode } from 'react'
import { userFacingError } from '@/lib/error-message'
import { Button } from '../../../components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'

/**
 * Like the shared ConfirmAction, but the button can be styled (Remove spot, Remove list and Remove job use the destructive look so
 * they are never mistaken for Add a Parent). The dialog names what will happen; the action runs only on the confirm button.
 */
export function StaffConfirm({ children, title, description, confirmLabel, variant = 'destructive', onConfirm }: { children: ReactNode; title: string; description: string; confirmLabel: string; variant?: 'destructive' | 'outline'; onConfirm: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    if (busy) return
    setBusy(true); setError('')
    try { await onConfirm(); setOpen(false) } catch (cause) { setError(userFacingError(cause, `That change was not saved. Select ${confirmLabel} to try again. If it keeps happening, contact a Coach.`)) } finally { setBusy(false) }
  }
  return <>
    <Button type="button" variant={variant} onClick={() => { setError(''); setOpen(true) }}>{children}</Button>
    <Dialog open={open} disablePointerDismissal onOpenChange={next => { if (!next && !busy) setOpen(false) }}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{title}</DialogTitle>
        <p>{description}</p>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={() => void confirm()}>{busy ? 'Saving…' : confirmLabel}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button></div>
      </DialogContent>
    </Dialog>
  </>
}
