import { useId } from 'react'
import { Check } from 'lucide-react'
import { AUDIENCE_GROUPS } from '../../../convex/lib/eventAudienceRules'
import { Button } from '@/components/ui/button'
import { subteamCopy } from './copy'
import { toggleGroup, type Choice } from './logic'

const copy = subteamCopy.choice
const size = 'h-auto min-h-11 min-w-11 gap-1.5 px-3 py-2 text-sm font-bold whitespace-normal'

function Toggle({ pressed, disabled, onClick, children }: { pressed: boolean; disabled: boolean; onClick: () => void; children: string }) {
  return <Button type="button" variant={pressed ? 'default' : 'outline'} aria-pressed={pressed} disabled={disabled} className={size} onClick={onClick}>
    {pressed && <Check size={16} aria-hidden="true" />}{children}
  </Button>
}

/** "Whole team" or "Certain subteams", then the groups; more than one group is allowed. */
export function GroupButtons({ choice, onChange, disabled = false }: { choice: Choice; onChange: (choice: Choice) => void; disabled?: boolean }) {
  const groupsId = useId()
  return <div className="grid gap-3">
    <div role="group" aria-label={copy.whoFor} className="flex flex-wrap gap-2">
      <Toggle pressed={choice.wholeTeam === true} disabled={disabled} onClick={() => onChange({ ...choice, wholeTeam: true })}>{copy.wholeTeam}</Toggle>
      <Toggle pressed={choice.wholeTeam === false} disabled={disabled} onClick={() => onChange({ ...choice, wholeTeam: false })}>{copy.certain}</Toggle>
    </div>
    {choice.wholeTeam === false && <div role="group" aria-labelledby={groupsId} className="grid gap-2">
      <span id={groupsId} className="text-sm font-semibold text-muted-foreground">{copy.groups}</span>
      <div className="flex flex-wrap gap-2">
        {AUDIENCE_GROUPS.map(group => <Toggle key={group} pressed={choice.groups.includes(group)} disabled={disabled} onClick={() => onChange({ ...choice, groups: toggleGroup(choice.groups, group) })}>{group}</Toggle>)}
      </div>
    </div>}
  </div>
}
