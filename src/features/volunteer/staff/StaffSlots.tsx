import { useState } from 'react'
import { Button } from '../../../components/ui/button'
import { formatCounts, formatSlotLabel } from '../format'
import { volunteerStaffCopy } from './copy'
import { spotElementId } from './openSpots'
import { ParentPicker } from './ParentPicker'
import { StaffConfirm } from './StaffConfirm'
import type { SlotActions, StaffSlot } from './types'

const copy = volunteerStaffCopy.detail

export function slotLabelOf(slot: StaffSlot): string {
  return slot.startsAt === null || slot.endsAt === null ? 'The whole event' : formatSlotLabel({ kind: slot.kind, startsAt: slot.startsAt, endsAt: slot.endsAt, allDay: slot.allDay })
}

/**
 * One spot: when, how full, who signed up (names, for staff only), Add a Parent, Remove (a volunteer) and Remove spot.
 * An empty spot that hasn't started is one compact line, so a ten-week list stays short. `canAdd` is false on a closed event:
 * volunteers can still be removed, nobody can be added.
 */
export function StaffSlotRow({ slot, now, actions, onDone, canAdd = true, raiseLabel = 'Families per slot', marked = false }: { marked?: boolean; slot: StaffSlot; now: number; actions: SlotActions; onDone: (message: string) => void; canAdd?: boolean; /** The field that raises the number of spots: Families per slot on a list, People needed on an event job. */ raiseLabel?: string }) {
  const [adding, setAdding] = useState(false)
  const label = slotLabelOf(slot)
  const ended = slot.endsAt !== null && slot.endsAt <= now
  // The spot an Open spots row pointed to: an outline and a "This spot" tag (words, not colour alone), reached by id and focus.
  const markProps = { id: spotElementId(slot.slotId), ...(marked ? { tabIndex: -1 } : {}) }
  const markClass = marked ? ' outline-2 outline-offset-2 outline-primary' : ''
  const tag = marked && <span className="rounded-sm bg-primary px-2 py-0.5 text-xs font-bold text-primary-foreground">{copy.thisSpot}</span>
  const counts = <span className={`text-sm font-bold ${slot.full ? 'text-[var(--go-dot)]' : 'text-muted-foreground'}`}>{formatCounts(slot)}</span>
  const addButton = canAdd && !ended && !adding && !slot.full && <Button type="button" variant="outline" onClick={() => setAdding(true)}>{copy.addParent}<span className="sr-only"> to {label}</span></Button>
  const removeSpot = actions.removeSlot && <StaffConfirm title={copy.removeSpotTitle(label)} description={copy.removeSpotBody(slot.filled)} confirmLabel={copy.removeSpot} onConfirm={async () => { await actions.removeSlot!(slot.slotId); onDone(copy.spotRemoved) }}>{copy.removeSpot}<span className="sr-only"> {label}</span></StaffConfirm>
  const picker = adding && <ParentPicker spotLabel={label} full={slot.full} onClose={() => setAdding(false)} onAdd={async parent => { await actions.addVolunteer(slot.slotId, parent); onDone(copy.volunteerAdded(parent.name)) }} />
  if (slot.volunteers.length === 0 && !ended) {
    return <li {...markProps} className={`grid gap-2 rounded-lg border border-border bg-card px-3 py-2${markClass}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong className="min-w-0 flex-1 basis-40 break-words">{label}{tag && <> {tag}</>}</strong>{counts}
        <span className="flex flex-wrap gap-2">{addButton}{removeSpot}</span>
      </div>
      {picker}
    </li>
  }
  return <li {...markProps} className={`grid gap-3 rounded-lg border border-border bg-card p-3${markClass}`}>
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0"><strong className="break-words">{label}</strong>{tag && <> {tag}</>}{ended && <span className="ml-2 text-sm text-muted-foreground">{copy.pastTag}</span>}</div>
      {counts}
    </div>
    {slot.volunteers.length === 0
      ? <p className="m-0 text-sm text-muted-foreground">{copy.nobody}</p>
      : <ul aria-label={`${copy.volunteers}, ${label}`} className="m-0 grid list-none gap-1 p-0">{slot.volunteers.map(person => <li key={person.signupId} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-1 first:border-t-0 first:pt-0">
        <span className="min-w-0 break-words font-semibold">{person.name}{person.addedByStaff && <span className="block text-xs font-normal text-muted-foreground">{copy.addedByStaff}</span>}</span>
        <StaffConfirm variant="outline" title={copy.removeVolunteerTitle(person.name)} description={copy.removeVolunteerBody(person.name)} confirmLabel={copy.remove} onConfirm={async () => { await actions.removeVolunteer(person.signupId, person.name); onDone(copy.volunteerRemoved(person.name)) }}>{copy.remove}<span className="sr-only"> {person.name}</span></StaffConfirm>
      </li>)}</ul>}
    {canAdd && !ended && slot.full && <p className="m-0 text-sm text-muted-foreground">{copy.fullHint(raiseLabel)}</p>}
    <div className="flex flex-wrap gap-2">{addButton}{removeSpot}</div>
    {picker}
  </li>
}
