import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

const statusBadgeVariants = cva(
  'inline-flex min-h-[22px] w-fit shrink-0 items-center gap-1 rounded-full border px-2 py-px font-sans! text-xs leading-[1.35] font-bold whitespace-nowrap',
  {
    variants: {
      tone: {
        /** Soft red: "Overdue", phone "{n} closing soon". */
        urgent: 'border-vs-urgent-border bg-vs-urgent-soft text-vs-urgent',
        /** Solid red: "CLOSES FRI". */
        urgentStrong: 'border-transparent bg-vs-urgent-fill text-vs-on-urgent',
        /** Soft red on phones, solid red on desktop, as drawn for "{n} closing soon". */
        urgentResponsive: 'border-vs-urgent-border bg-vs-urgent-soft text-vs-urgent lg:border-transparent lg:bg-vs-urgent-fill lg:text-vs-on-urgent',
        warning: 'border-[color-mix(in_srgb,var(--chip-warning)_45%,transparent)] bg-[color-mix(in_srgb,var(--chip-warning)_12%,transparent)] text-(--chip-warning)',
        success: 'border-[color-mix(in_srgb,var(--chip-success)_45%,transparent)] bg-[color-mix(in_srgb,var(--chip-success)_12%,transparent)] text-(--chip-success)',
        /** Done, selected and neutral status: purple text on the soft purple fill (docs/design/BRAND_ALIGNMENT.md section 4). */
        calm: 'border-[color-mix(in_srgb,var(--venom-purple)_45%,transparent)] bg-(--purple-100) text-(--chip-done)',
      },
    },
    defaultVariants: { tone: 'calm' },
  },
)

export type StatusBadgeTone = NonNullable<VariantProps<typeof statusBadgeVariants>['tone']>

export function StatusBadge({ tone, className, ...props }: ComponentProps<'span'> & VariantProps<typeof statusBadgeVariants>) {
  return <span className={cn(statusBadgeVariants({ tone }), className)} {...props} />
}
