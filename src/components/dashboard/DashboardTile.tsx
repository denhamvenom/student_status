import type { ComponentProps, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

/*
 * One card shell for every dashboard tile. Tone sets a 4px left stripe (docs/design/BRAND_ALIGNMENT.md,
 * section 4): urgent = warning color, overdue = red. Every other tone (done, quiet, coach, none) has no
 * stripe, and the card always also carries a chip or text, so the stripe never means anything alone.
 */
const tileVariants = cva('relative isolate flex min-w-0 flex-col overflow-hidden border text-vs-text', {
  variants: {
    surface: {
      tile: 'rounded-tile border-vs-border bg-vs-card-fill p-4 shadow-vs-card',
      hero: 'rounded-hero border-vs-border bg-vs-hero-fill p-[18px] shadow-vs-hero lg:p-6',
      compact: 'rounded-[14px] border-vs-border-subtle bg-vs-compact px-4 py-3.5 shadow-vs-compact',
    },
  },
  defaultVariants: { surface: 'tile' },
})

const barVariants = cva('pointer-events-none absolute inset-y-0 left-0 w-1', {
  variants: {
    tone: {
      none: 'hidden',
      urgent: 'bg-vs-warning',
      overdue: 'bg-vs-urgent-fill',
      done: 'hidden',
      quiet: 'hidden',
      coach: 'hidden',
    },
  },
  defaultVariants: { tone: 'none' },
})

export type TileTone = NonNullable<VariantProps<typeof barVariants>['tone']>
export type TileSurface = NonNullable<VariantProps<typeof tileVariants>['surface']>

type DashboardTileProps = Omit<ComponentProps<'section'>, 'children'> & {
  tone?: TileTone
  surface?: TileSurface
  children: ReactNode
}

export function DashboardTile({ tone = 'none', surface = 'tile', className, children, ...props }: DashboardTileProps) {
  return <section data-tone={tone} className={cn(tileVariants({ surface }), className)} {...props}>
    <span aria-hidden="true" className={barVariants({ tone })} />
    {children}
  </section>
}

/** Tile heading: card-title scale (1rem), display font. */
export function TileTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('m-0! font-heading! text-base! leading-[1.3]! font-normal! tracking-[0.02em]! text-vs-heading', className)} {...props} />
}
