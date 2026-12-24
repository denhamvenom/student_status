import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, CircleAlert, Plus, RotateCcw } from 'lucide-react'
import { cn } from 'cn'
import { DashboardTile } from '@/components/dashboard/DashboardTile'
import { TileErrorBoundary } from '@/components/dashboard/TileErrorBoundary'
import { dashboardButtonVariants } from '@/components/dashboard/styles'
import { coachHomeCopy } from '@/copy/coach-home-copy'
import { blockTitle, headingLink, small } from './styles'

const copy = coachHomeCopy

export function RowChevron({ className }: { className?: string }) {
  return <ChevronRight size={18} aria-hidden="true" className={cn('shrink-0 text-vs-muted', className)} />
}

/** A block: its h2, an optional link on the right of the heading, then the content. */
export function Block({ title, link, className, children }: { title: string; link?: { to: string; text: string }; className?: string; children: ReactNode }) {
  const id = useId()
  return <DashboardTile aria-labelledby={id} className={cn('gap-2', className)}>
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
      <h2 id={id} className={blockTitle}>{title}</h2>
      {link && <Link to={link.to} className={headingLink}>{link.text}<ChevronRight size={16} aria-hidden="true" /></Link>}
    </div>
    {children}
  </DashboardTile>
}

/** The soft create button at the bottom of a block. */
export function CreateLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className={cn(dashboardButtonVariants({ tone: 'soft', size: 'md' }), 'mt-1 self-start')}><Plus size={16} aria-hidden="true" />{children}</Link>
}

export function Loading({ name }: { name: string }) {
  const bar = 'block rounded-md bg-vs-inset-raised motion-safe:animate-pulse'
  return <div aria-busy="true" className="flex flex-col gap-2">
    <p role="status" className={cn(small, 'm-0')}>{copy.states.loading(name)}</p>
    <span aria-hidden="true" className={cn(bar, 'h-11 w-full')} />
    <span aria-hidden="true" className={cn(bar, 'h-11 w-full')} />
  </div>
}

/** A block whose data did not load. Never red: red is for team blockers. */
export function Failed({ name, onRetry }: { name: string; onRetry?: () => void }) {
  return <div className="flex flex-col items-start gap-2">
    <p role="alert" className="m-0 flex items-start gap-2 text-[13px] text-vs-text"><CircleAlert size={16} aria-hidden="true" className="mt-px shrink-0 text-vs-muted" />{copy.states.failed(name)}</p>
    {onRetry && <button type="button" aria-label={`${copy.states.tryAgain}: ${name}`} onClick={onRetry} className={dashboardButtonVariants({ tone: 'soft', size: 'md' })}><RotateCcw size={16} aria-hidden="true" />{copy.states.tryAgain}</button>}
  </div>
}

/** A muted line for an empty block. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className={cn(small, 'm-0')}>{children}</p>
}

/** Keeps a render error inside its own block. */
export function Guard({ title, name, onRetry, children }: { title: string; name: string; onRetry: () => void; children: ReactNode }) {
  return <TileErrorBoundary title={title} message={copy.states.failed(name)} retryLabel={copy.states.tryAgain} onRetry={onRetry}>{children}</TileErrorBoundary>
}
