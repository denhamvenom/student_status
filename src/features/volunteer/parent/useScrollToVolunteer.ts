import { useEffect, type RefObject } from 'react'
import { useLocation } from 'react-router'
import { reducedMotionQuery } from '@/components/dashboard/useMediaQuery'
import { shouldScrollToVolunteer } from './logic'

// Module-level so that Home remounting (for example after the setup wizard closes) does not scroll a second time for the same visit.
let handledKey: string | null = null

/**
 * Scrolls `target` into view when Parent Home is opened at `/#volunteer` (a notice from the Inbox or a push), once its data
 * has loaded, and again when a notice is tapped while already on Home. Smooth unless the person asked for less motion.
 */
export function useScrollToVolunteer(target: RefObject<HTMLElement | null>, ready: boolean) {
  const { hash, key } = useLocation()
  useEffect(() => {
    if (!shouldScrollToVolunteer({ hash, key, handledKey, ready })) return
    // Hidden cards (nothing open, none of the Parent's own): nothing to scroll to, and a later change should not jump the page.
    handledKey = key
    const element = target.current
    if (!element) return
    element.scrollIntoView({ behavior: window.matchMedia(reducedMotionQuery).matches ? 'auto' : 'smooth', block: 'start' })
  }, [hash, key, ready, target])
}
