// "A new version is ready". The build writes its id into index.html and /build.json (appBuild.ts at the repository root); an open
// page compares its own id with the one the site serves now. Nothing here reloads unless the person in this tab asks for it.
import { serviceWorkerRegistration } from './register'

export const CHECK_INTERVAL_MS = 60 * 60 * 1000
export const CHECK_TIMEOUT_MS = 10_000
export const TAKEOVER_TIMEOUT_MS = 4000
export const UPDATE_TOAST_ID = 'sw-update'

/** The served id, or null when the answer is not the id file: the site answers unknown paths with index.html and status 200. */
async function servedBuild(response: Response): Promise<string | null> {
  if (!response.ok) return null
  try {
    const body = await response.json() as { build?: unknown } | null
    return typeof body?.build === 'string' && body.build ? body.build : null
  } catch {
    return null
  }
}

/**
 * Checks once at the start, then when the person comes back. Calls onNewBuild when the site serves another build than this page
 * runs, and onCurrent when it serves this one, so that an earlier message can be withdrawn.
 */
export function watchForNewBuild(onNewBuild: () => void, onCurrent: () => void) {
  if (!import.meta.env.PROD || typeof document === 'undefined') return
  const running = document.querySelector('meta[name="app-build"]')?.getAttribute('content')
  if (!running) return
  let checking = false
  let cameBackMeanwhile = false
  let answeredAt: number | null = null
  const check = async () => {
    if (answeredAt !== null && Date.now() - answeredAt < CHECK_INTERVAL_MS) return
    if (checking) { cameBackMeanwhile = true; return }
    checking = true
    cameBackMeanwhile = false
    let answered = false
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    try {
      const response = await fetch('/build.json', { cache: 'no-store', signal: controller.signal })
      // Any answer from the server counts toward the hour. No connection does not, so the next return tries again.
      answeredAt = Date.now()
      answered = true
      const served = await servedBuild(response)
      if (!served) return
      if (served === running) { onCurrent(); return }
      onNewBuild()
      // A changed service worker can then be waiting by the time the person taps Refresh.
      void serviceWorkerRegistration().then(registration => registration?.update()).catch(() => {})
    } catch {
      // No connection, or no answer in time.
    } finally {
      window.clearTimeout(timer)
      checking = false
      // A phone that wakes can start a check before its network is back; the return that came during it gets one more try.
      if (!answered && cameBackMeanwhile) comeBack()
    }
  }
  function comeBack() { if (document.visibilityState === 'visible') void check() }
  document.addEventListener('visibilitychange', comeBack)
  window.addEventListener('focus', comeBack)
  window.addEventListener('online', comeBack)
  if (document.readyState === 'complete') void check()
  else window.addEventListener('load', () => void check(), { once: true })
}

let refreshing = false

/**
 * For the person's Refresh tap. A waiting service worker is asked to take over first. Page loads are network-first, so a plain reload
 * gives the new version too: with no waiting worker (another tab may have activated it) or a slow one, this reloads anyway.
 */
export async function refreshToNewBuild() {
  if (refreshing) return
  refreshing = true
  await new Promise<void>(resolve => {
    window.setTimeout(resolve, TAKEOVER_TIMEOUT_MS)
    serviceWorkerRegistration().then(registration => {
      const waiting = registration?.waiting
      if (!waiting) return resolve()
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
    }).catch(() => resolve())
  })
  window.location.reload()
  refreshing = false
}
