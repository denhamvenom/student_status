import { useId } from 'react'
import { ASSISTANT_CATEGORIES, ASSISTANT_CATEGORY_INFO, ASSISTANT_CONFIRMATION_MODES, type AssistantConfirmationMode, type AssistantScopes } from '../../../shared/assistant-keys'
import { assistantKeysCopy as copy } from './copy'
import { categoriesNeedingApproval, categoryLabels, levelChoices, levelLabel, sensitiveAreaLabels, withLevel } from './logic'

export const choiceCard = 'flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-border bg-card px-4 py-3 has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring'
export const radio = 'mt-1 size-5 shrink-0 accent-[var(--accent-text)]'

/** The "What can it see and change?" grid, shared by the key wizard and the Connect Claude wizard. */
export function AccessStep({ scopes, onChange }: { scopes: AssistantScopes; onChange: (next: AssistantScopes) => void }) {
  const id = useId()
  return <>
    <p className="m-0 text-sm text-muted-foreground">{copy.wizard.access.hint}</p>
    <div className="grid gap-3">
      {ASSISTANT_CATEGORIES.map(category => <fieldset key={category} className="m-0 grid min-w-0 gap-2 rounded-md border border-border p-3">
        <legend className="px-1 font-bold">{ASSISTANT_CATEGORY_INFO[category].label}</legend>
        <p className="m-0 text-sm text-muted-foreground">{ASSISTANT_CATEGORY_INFO[category].description}</p>
        <div className="flex flex-wrap gap-2">
          {levelChoices(category).map(level => <label key={level} className={`${choiceCard} flex-1 basis-[7rem] items-center`}>
            <input type="radio" className={`${radio} mt-0`} name={`${id}-${category}`} checked={scopes[category] === level} onChange={() => onChange(withLevel(scopes, category, level))} />
            <span className="font-semibold">{levelLabel(category, level)}</span>
          </label>)}
        </div>
        {category === 'health' && <p className="m-0 text-sm text-muted-foreground">{copy.wizard.access.healthNote}</p>}
      </fieldset>)}
    </div>
  </>
}

/** The "When should it ask you first?" choice, shared by both wizards. */
export function ConfirmStep({ mode, scopes, onChange }: { mode: AssistantConfirmationMode; scopes: AssistantScopes; onChange: (next: AssistantConfirmationMode) => void }) {
  const id = useId()
  const needing = categoriesNeedingApproval(mode, scopes)
  const canChange = ASSISTANT_CATEGORIES.some(category => scopes[category] === 'write')
  return <>
    <p className="m-0 text-sm text-muted-foreground">{copy.wizard.confirm.hint}</p>
    <div className="grid gap-2" role="radiogroup" aria-label={copy.wizard.confirm.heading}>
      {ASSISTANT_CONFIRMATION_MODES.map(option => <label key={option} className={choiceCard}>
        <input type="radio" className={radio} name={`${id}-confirm`} checked={mode === option} onChange={() => onChange(option)} />
        <span className="grid min-w-0 gap-1">
          <span className="font-bold">{copy.wizard.confirm.options[option].label}</span>
          <span className="text-sm text-muted-foreground">{copy.wizard.confirm.options[option].help}</span>
          {option === 'sensitive' && <ul className="m-0 grid list-disc gap-0.5 pl-5 text-sm text-muted-foreground">{sensitiveAreaLabels().map(areaLabel => <li key={areaLabel}>{areaLabel}</li>)}</ul>}
        </span>
      </label>)}
    </div>
    {mode === 'assistant' && canChange && <p className="m-0 rounded-md border border-border bg-muted p-3 text-sm font-semibold" role="note">{copy.wizard.confirm.assistantCaution}</p>}
    <p className="m-0 text-sm font-semibold" role="status">{!canChange ? copy.wizard.confirm.noChanges : mode === 'assistant' ? copy.wizard.confirm.affectsAssistant : needing.length ? copy.wizard.confirm.affects(categoryLabels(needing)) : copy.wizard.confirm.affectsNone}</p>
  </>
}
