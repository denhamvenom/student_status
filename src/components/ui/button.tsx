import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// src/styles.css styles every a (color:var(--text-link), weight 600, underline on hover) outside any layer, so it beats
// Tailwind utilities. A Button rendered as a link (render={<Link/>} nativeButton={false}) keeps its own foreground through
// the anchor-only, important [a&]: utilities below; buttons are unaffected. Override them on a link with [a&]:text-…!.
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-bold whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [a&]:font-bold!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-[var(--purple-900)] disabled:border-[var(--border-default)] disabled:bg-[var(--surface-metal)] disabled:text-[var(--text-muted)] [a&]:text-primary-foreground! [a&]:no-underline!",
        outline:
          "border-[var(--venom-purple)] bg-background text-[var(--accent-text)] hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground [a&]:text-[var(--accent-text)]! [a&]:hover:text-accent-foreground! [a&]:no-underline!",
        secondary:
          "border-[var(--border-default)] bg-secondary text-secondary-foreground hover:bg-[var(--purple-100)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground [a&]:text-secondary-foreground! [a&]:no-underline!",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50 [a&]:text-inherit! [a&]:hover:text-foreground! [a&]:no-underline!",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40 [a&]:text-destructive! [a&]:no-underline!",
        link: "text-[var(--text-link)] underline-offset-4 hover:underline",
      },
      size: {
        default:
          "min-h-11 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        xs: "min-h-11 gap-1 px-3 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: "min-h-11 gap-1 px-3 text-[0.8rem] [&_svg:not([class*='size-'])]:size-3.5",
        lg: "min-h-11 gap-2 px-5",
        icon: "size-11",
        "icon-xs": "size-11 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-11",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
