import { cn } from 'cn'
import { focusRing, inset } from '@/components/dashboard/styles'

/* Global h1-h4, a and p rules are unlayered and beat Tailwind utilities, so those properties carry "!". */

/** A block's h2. It can take focus after "Try again". */
export const blockTitle = cn('m-0! rounded-sm font-sans! text-[17px]! leading-[1.25]! font-semibold! tracking-normal! text-vs-heading!', focusRing)

/** "See all events ›" at the end of a heading row. */
export const headingLink = cn('inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-lg text-[13px] font-semibold! text-vs-accent-text! no-underline! hover:underline!', focusRing)

/** An inset list of rows with a hairline between them. */
export const rowList = cn(inset, 'm-0 flex list-none flex-col divide-y divide-vs-border-subtle p-0')

/** One whole-row link. The focus ring sits inside the row so the panel never hides it. */
export const rowLink = cn(
  'flex min-h-11 items-center gap-3 p-3 text-vs-text! no-underline! hover:bg-vs-inset-raised hover:no-underline!',
  focusRing, 'focus-visible:-outline-offset-3!',
)

export const rowTitle = 'text-[15px] font-semibold text-vs-heading [overflow-wrap:anywhere]'
export const small = 'text-[13px] leading-[1.4] font-normal text-vs-muted'
export const tiny = 'text-[12px] leading-[1.4] font-normal text-vs-muted'
