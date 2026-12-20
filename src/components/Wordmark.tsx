import { cn } from 'cn'

export const brandName = 'Venom Status'
export const brandLogo = '/assets/logos/logo-mark-white-text.png'

/**
 * The "VenomStatus" wordmark: "Venom" plus a gold "Status", always set on a dark surface (docs/design/BRAND_ALIGNMENT.md).
 * Screen readers hear "Venom Status" (with a space), which is how the name is written everywhere else.
 */
export function Wordmark({ className, accentClassName }: { className?: string; accentClassName?: string }) {
  return <span className={cn('venom-wordmark', className)}><span className="sr-only">{brandName}</span><span aria-hidden="true">Venom<span className={cn('venom-wordmark-accent', accentClassName)}>Status</span></span></span>
}

/** Dark brand band at the top of sign-in and similar pages that have no app header. */
export function BrandBand() {
  return <div className="signin-brand"><img src={brandLogo} width={39} height={34} alt="" /><Wordmark /></div>
}
