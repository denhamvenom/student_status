import { useId, type ReactNode } from 'react'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { DashboardTile, TileTitle } from '@/components/dashboard/DashboardTile'
import { subteamCopy } from './copy'
import { lineText, stateMessage } from './logic'
import { OptionalBlock } from './OptionalBlock'

const copy = subteamCopy.lines

function Frame({ coach, children }: { coach: boolean; children: ReactNode }) {
  const id = useId()
  return <DashboardTile tone="quiet" aria-labelledby={id} className={coach ? 'my-3 gap-2 font-sans' : 'gap-2 font-sans'}>
    <TileTitle id={id}>{copy.title}</TileTitle>
    {children}
  </DashboardTile>
}

function Lines({ studentId, coach }: { studentId: Id<'students'>; coach: boolean }) {
  const data = useQuery(api.subteamAttendance.student, { studentId })
  // Nothing while loading, so nothing flashes and disappears on a backend that doesn't have this yet.
  if (!data) return null
  const message = stateMessage(data.state, { updating: copy.updating, failed: coach ? copy.failedCoach : copy.failed })
  // A student in no group, with nothing held for an earlier one, has nothing to see here.
  if (!data.groups.length) return null
  return <Frame coach={coach}>
    <p className="m-0 text-[13px] text-vs-muted">{copy.intro}</p>
    {message ? <p role="status" className="m-0 text-[14px] text-vs-text">{message}</p>
      : <ul className="m-0 flex list-none flex-col p-0">
        {data.groups.map(line => <li key={line.group} className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-vs-border-subtle py-2 text-[14px] text-vs-text wrap-anywhere">
          <span className="min-w-0">{lineText(line.group, line)}</span>
          {!line.current && <span className="rounded-full border border-vs-border bg-vs-inset px-2 py-0.5 text-[12px] font-bold text-vs-text">{copy.notInNow}</span>}
        </li>)}
      </ul>}
  </Frame>
}

/** One student's subteam meetings, for the Student, a linked Parent, or (`coach`) the student record. */
export function SubteamMeetings({ studentId, coach = false }: { studentId: Id<'students'>; coach?: boolean }) {
  return <OptionalBlock show={message => <Frame coach={coach}><p role="alert" className="m-0 text-[14px] text-vs-text">{message}</p></Frame>}>
    <Lines studentId={studentId} coach={coach} />
  </OptionalBlock>
}
