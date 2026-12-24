import { Component, createRef, useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, CircleAlert, Plus, RotateCcw } from 'lucide-react'
import { cn } from 'cn'
import { DashboardTile } from '@/components/dashboard/DashboardTile'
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
      {/* Focusable so "Try again" can leave focus here when its button goes away. */}
      <h2 id={id} tabIndex={-1} className={blockTitle}>{title}</h2>
      {link && <Link to={link.to} className={headingLink}>{link.text}<ChevronRight size={16} aria-hidden="true" /></Link>}
    </div>
    {children}
  </DashboardTile>
}

/** The soft create button at the bottom of a block. */
export function CreateLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className={cn(dashboardButtonVariants({ tone: 'soft', size: 'md' }), 'mt-1 self-start')}><Plus size={16} aria-hidden="true" />{children}</Link>
}

export function Loading({ text }: { text: string }) {
  const bar = 'block rounded-md bg-vs-inset-raised motion-safe:animate-pulse'
  return <div className="flex flex-col gap-2">
    <p role="status" className={cn(small, 'm-0')}>{text}</p>
    <span aria-hidden="true" className={cn(bar, 'h-11 w-full')} />
    <span aria-hidden="true" className={cn(bar, 'h-11 w-full')} />
  </div>
}

/**
 * A block whose data did not load. Never red: red is for team blockers. Only Needs you interrupts a screen reader (`urgent`);
 * the other blocks can all fail at once, so they wait their turn.
 */
export function Failed({ heading, message, urgent = false, onRetry }: { heading: string; message: string; urgent?: boolean; onRetry: () => void }) {
  return <div className="flex flex-col items-start gap-2">
    <p role={urgent ? 'alert' : 'status'} className="m-0 flex items-start gap-2 text-[13px] text-vs-text"><CircleAlert size={16} aria-hidden="true" className="mt-px shrink-0 text-vs-muted" />{message}</p>
    <button type="button" aria-label={copy.states.tryAgainFor(heading)} className={dashboardButtonVariants({ tone: 'soft', size: 'md' })} onClick={event => {
      // The button disappears while the data loads again, so focus moves to the block's heading first.
      event.currentTarget.closest('section')?.querySelector('h2')?.focus()
      onRetry()
    }}><RotateCcw size={16} aria-hidden="true" />{copy.states.tryAgain}</button>
  </div>
}

/** A muted line for an empty block. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className={cn(small, 'm-0')}>{children}</p>
}

type GuardProps = { title: string; message: string; urgent?: boolean; onRetry: () => void; children: ReactNode }

class BlockBoundary extends Component<GuardProps, { failed: boolean }> {
  state = { failed: false }
  private holder = createRef<HTMLDivElement>()
  static getDerivedStateFromError() { return { failed: true } }
  componentDidUpdate(_props: GuardProps, previous: { failed: boolean }) {
    // The block is drawn again from scratch after "Try again", so focus goes to its new heading.
    if (previous.failed && !this.state.failed) this.holder.current?.querySelector('h2')?.focus()
  }
  retry = () => { this.setState({ failed: false }); this.props.onRetry() }
  render() {
    const { title, message, urgent, children } = this.props
    return <div ref={this.holder} className="min-w-0">
      {this.state.failed ? <Block title={title}><Failed heading={title} message={message} urgent={urgent} onRetry={this.retry} /></Block> : children}
    </div>
  }
}

/** Keeps a render error inside its own block. */
export function Guard(props: GuardProps) {
  return <BlockBoundary {...props} />
}
