import { useRef, useState, type FormEvent } from 'react'
import { useMutation } from 'convex/react'
import { toast } from 'sonner'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { canSaveName, readersLine, renameArgs, renameCopy as copy, saveName, type PastMeeting } from './rename-past-meeting'

/** "Rename" on a past meeting's card, and its dialog. `schedule` tells meetings with the same name apart for a screen reader. */
export function RenamePastMeeting({ event, schedule }: { event: PastMeeting; schedule: string }) {
  const update = useMutation(api.eventCalendar.update)
  // What the box holds while the dialog is open, with the revision it opened on; null when it is closed.
  const [draft, setDraft] = useState<{ name: string; revision: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const open = () => { setError(''); setDraft({ name: event.name, revision: event.calendarRevision ?? 0 }) }
  async function save(submit: FormEvent) {
    submit.preventDefault()
    if (!draft || busy || !canSaveName(event.name, draft.name)) return
    setBusy(true); setError('')
    const problem = await saveName(update, renameArgs(event._id as Id<'events'>, draft.name, draft.revision))
    setBusy(false)
    if (problem) { setError(problem); return }
    toast.success(copy.saved)
    setDraft(null)
  }
  return <>
    <Button ref={button} type="button" variant="outline" aria-label={copy.buttonName(event.name, schedule)} onClick={open}>{copy.button}</Button>
    <Dialog open={draft !== null} disablePointerDismissal onOpenChange={value => { if (!value && !busy) setDraft(null) }}>
      <DialogContent showCloseButton={false} finalFocus={button} className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md">
        {draft && <form className="form-grid" onSubmit={submit => void save(submit)}>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{readersLine(event)}</DialogDescription>
          <label>{copy.name}<Input value={draft.name} maxLength={250} onChange={change => setDraft({ ...draft, name: change.target.value })} /></label>
          {error && <p role="alert" className="open-text">{error}</p>}
          <div className="action-row">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(null)}>{copy.cancel}</Button>
            <Button type="submit" disabled={busy || !canSaveName(event.name, draft.name)}>{busy ? copy.saving : copy.save}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  </>
}
