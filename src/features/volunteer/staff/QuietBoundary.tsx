import { Component, type ReactNode } from 'react'

/**
 * Keeps a failed volunteer query (a stale backend, a dropped connection) from taking down the page around it.
 * `fallback` gets a retry that clears the error and tries again; a card with nothing to say can return null.
 */
export class QuietBoundary extends Component<{ fallback: (retry: () => void) => ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { console.warn('Volunteer overview unavailable', error) }
  retry = () => this.setState({ failed: false })
  render() { return this.state.failed ? this.props.fallback(this.retry) : this.props.children }
}
