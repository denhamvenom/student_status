import { Button } from '../../../components/ui/button'
import { ConfirmAction } from '../../../ConfirmAction'
import { JobFields } from './JobFields'
import { blankJob, type JobDraft } from './logic'
import { volunteerStaffCopy } from './copy'

const copy = volunteerStaffCopy.newEvent

/**
 * The optional last step of New event: "Help needed from families". Skip is the default; jobs are saved when the event is
 * created. Several jobs can be drafted here; a job without time slots follows the event's own start and end.
 */
export function NewEventHelpStep({ jobs, onJobs, event, onSkip, className }: { jobs: JobDraft[]; onJobs: (jobs: JobDraft[]) => void; event: { startsAt: number; endsAt: number } | null; onSkip: () => void; className?: string }) {
  return <div className={className ?? 'grid gap-4'}>
    <p className="m-0 text-sm text-muted-foreground">{copy.intro}</p>
    {jobs.map((job, index) => <section key={job.id} aria-label={copy.jobTitle(index + 1)} className="grid gap-3 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2"><strong>{copy.jobTitle(index + 1)}</strong><Button type="button" variant="outline" onClick={() => onJobs(jobs.filter(item => item.id !== job.id))}>{copy.remove}<span className="sr-only"> {copy.jobTitle(index + 1)}</span></Button></div>
      <JobFields job={job} event={event} onChange={next => onJobs(jobs.map(item => item.id === job.id ? next : item))} />
    </section>)}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant={jobs.length ? 'outline' : 'default'} onClick={() => onJobs([...jobs, blankJob()])}>{jobs.length ? copy.addMore : copy.add}</Button>
      {jobs.length > 0
        ? <ConfirmAction title={copy.skipConfirmTitle} description={copy.skipConfirm(jobs.length)} confirmLabel={copy.skip} onConfirm={async () => onSkip()}>{copy.skip}</ConfirmAction>
        : <Button type="button" variant="outline" onClick={onSkip}>{copy.skip}</Button>}
    </div>
    {jobs.length === 0 && <p className="m-0 text-sm text-muted-foreground">{copy.skipHelp}</p>}
  </div>
}
