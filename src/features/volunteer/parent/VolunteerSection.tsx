import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { TileError } from '@/components/dashboard/TileErrorBoundary'
import { volunteerCopy } from './copy'
import { HelpNeededCard } from './HelpNeededCard'
import { helpRows, VOLUNTEER_ANCHOR } from './logic'
import { useScrollToVolunteer } from './useScrollToVolunteer'
import type { JobId, MySignup, VolunteerActions, VolunteerData } from './types'
import { VolunteerWizard } from './VolunteerWizard'
import { spotName, YourVolunteerSpots } from './YourVolunteerSpots'

/**
 * Your volunteer spots (when there are any), then Help needed, stacked in one column: Parent Home puts it between What's left and Money. Each card is left out when it has
 * nothing to show (no open spots, no spots of the Parent's own); a card that failed to load says so with Try again.
 */
export function VolunteerSection({ data, actions, retry }: { data: VolunteerData; actions: VolunteerActions; retry: () => void }) {
  const { open, mine } = data
  const anchor = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => open === undefined || open instanceof Error ? [] : helpRows(open), [open])
  const [wizard, setWizard] = useState<{ jobId: JobId | null; title: string }>({ jobId: null, title: '' })
  // Cancelling confirms with the app's usual toast, which clears itself.
  const cancel = async (spot: MySignup) => {
    await actions.cancel(spot.signupId)
    toast.success(volunteerCopy.mine.canceled(spotName(spot)))
  }
  const spots = mine === undefined || mine instanceof Error ? [] : mine
  const showHelp = open instanceof Error || rows.length > 0
  const showMine = mine instanceof Error || spots.length > 0
  // Notices link to /#volunteer. Wait for both lists, so the cards have settled before the page scrolls to them.
  useScrollToVolunteer(anchor, open !== undefined && mine !== undefined)
  if (!showHelp && !showMine) return null
  return <>
    <div ref={anchor} id={VOLUNTEER_ANCHOR} className="flex min-w-0 scroll-mt-20 flex-col gap-3 lg:gap-4">
      {mine instanceof Error ? <TileError title={volunteerCopy.mine.title} message={volunteerCopy.mine.loadFailed} retryLabel={volunteerCopy.help.retry} onRetry={retry} />
        : showMine && <YourVolunteerSpots spots={spots} onCancel={cancel} />}
      {open instanceof Error ? <TileError title={volunteerCopy.help.title} message={volunteerCopy.help.loadFailed} retryLabel={volunteerCopy.help.retry} onRetry={retry} />
        : rows.length > 0 && <HelpNeededCard rows={rows} onSignUp={row => { setWizard({ jobId: row.jobId, title: row.title }) }} />}
    </div>
    <VolunteerWizard jobId={wizard.jobId} title={wizard.title} open={open instanceof Error ? undefined : open} actions={actions} onClose={() => setWizard(previous => ({ ...previous, jobId: null }))} />
  </>
}
