import { createContext, useContext, useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { userFacingError } from '@/lib/error-message'
import { api } from '../../../../convex/_generated/api'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { volunteerStaffCopy } from './copy'
import type { ParentOption } from './types'

const copy = volunteerStaffCopy.parentPicker

/** Looks up linked Parents of current students by name. The real one asks the server; the preview page supplies fictional names. */
export type UseParentSearch = (search: string) => ParentOption[] | undefined

const useServerParents: UseParentSearch = search => useQuery(api.volunteerStaff.searchParents, { search })
export const ParentSearchContext = createContext<UseParentSearch>(useServerParents)

/** Add a parent: type part of a name, pick from the linked Parents. The server only lists linked Parents of current students. */
export function ParentPicker({ spotLabel, full, onAdd, onClose }: { spotLabel: string; full: boolean; onAdd: (parent: ParentOption) => Promise<void>; onClose: () => void }) {
  const useParents = useContext(ParentSearchContext)
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => { const timer = window.setTimeout(() => setSearch(text.trim()), 250); return () => window.clearTimeout(timer) }, [text])
  const parents = useParents(search)
  async function add(parent: ParentOption) {
    setBusyId(parent.userId); setProblem('')
    try { await onAdd(parent); onClose() } catch (cause) { setProblem(userFacingError(cause)) } finally { setBusyId(null) }
  }
  return <section aria-label={`${copy.title}. ${copy.forSpot(spotLabel)}`} className="grid gap-3 rounded-lg border border-border bg-muted/40 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><strong>{copy.title}</strong><span className="text-sm text-muted-foreground">{copy.forSpot(spotLabel)}</span></div>
    {full && <p className="m-0 text-sm text-muted-foreground">{copy.full}</p>}
    <label className="grid gap-1 text-sm font-semibold">{copy.search}
      <Input value={text} onChange={event => setText(event.target.value)} maxLength={80} autoComplete="off" autoFocus />
      <span className="text-sm font-normal text-muted-foreground">{copy.searchHint}</span>
    </label>
    <div aria-live="polite">
      {parents === undefined ? <p className="m-0 text-sm text-muted-foreground">{copy.loading}</p>
        : parents.length === 0 ? <p className="m-0 text-sm text-muted-foreground">{copy.none}</p>
        : <ul className="m-0 grid max-h-64 list-none gap-1 overflow-auto p-0">{parents.map(parent => <li key={parent.userId} className="flex items-center justify-between gap-3 rounded-sm border border-border bg-card px-3 py-1">
          <span className="min-w-0 break-words"><span className="font-semibold">{parent.name}</span>{parent.studentNames.length > 0 && <span className="text-muted-foreground"> · {copy.parentOf(parent.studentNames)}</span>}</span>
          <Button type="button" variant="outline" disabled={full || busyId !== null} aria-label={`${copy.add} ${parent.name}${parent.studentNames.length ? `, ${copy.parentOf(parent.studentNames)}` : ''}`} onClick={() => void add(parent)}>{copy.add}</Button>
        </li>)}</ul>}
    </div>
    {problem && <p role="alert" className="m-0 rounded-sm border border-destructive p-3 text-sm font-semibold text-destructive">{problem}</p>}
    <div><Button type="button" variant="outline" onClick={onClose}>{copy.close}</Button></div>
  </section>
}
