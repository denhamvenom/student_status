import { Component, type ReactNode } from 'react'
import { userFacingError } from '@/lib/error-message'

/**
 * The site publishes a few minutes before the backend, so a new query may not exist yet. Then this shows nothing and the page
 * around it works as before. A message the server wrote on purpose (a ConvexError) is shown.
 */
export class OptionalBlock extends Component<{ children: ReactNode; show: (message: string) => ReactNode }, { error: unknown }> {
  state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) { return { error } }
  componentDidCatch(error: unknown) { console.warn('Subteam attendance unavailable', error) }
  render() {
    const { error } = this.state
    if (error === null) return this.props.children
    const written = typeof error === 'object' && 'data' in error
    return written ? this.props.show(userFacingError(error)) : null
  }
}
