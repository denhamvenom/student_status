import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTheme } from 'next-themes'
import { ConvexReactClient } from 'convex/react'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { AppShell } from '../../../AppShell'
import { CoachHomeView } from '../CoachHomeView'
import type { CoachHomeViewProps } from '../CoachHomeView'
import { coachHomeFixtures } from '../fixtures'

type State = keyof typeof coachHomeFixtures | 'loading' | 'failed'
const states: State[] = ['busy', 'twoBlocked', 'paused', 'calm', 'moneyUpdating', 'moneyFailed', 'loading', 'failed']
const retry = () => console.info('Coach Home preview: Try again re-subscribes that block’s query')
const handlers = { retrySummary: retry, retryHere: retry, retryMoney: retry, retryPinned: retry }

// The shared frame needs a Convex client for its bell, badge and theme. This address can never resolve (".invalid"), so
// those lookups stay waiting and nothing is sent anywhere.
const client = new ConvexReactClient('https://preview.invalid', { unsavedChangesWarning: false })
const viewer = { user: { name: 'Casey Rivera', email: 'coach@example.com' }, season: { name: '2026–27' } }

/**
 * Development-only Coach Home with synthetic data (no backend), registered in src/main.tsx, inside the app's own staff frame:
 * `/__coach-home-preview?state=busy&theme=light`. States: busy (the approved boards), twoBlocked (one combined red card and every
 * kind of row), paused (signing paused), calm (nothing waiting), moneyUpdating, moneyFailed, loading and failed.
 */
export default function CoachHomePreview() {
  const [params] = useSearchParams()
  const requested = params.get('state')
  const state: State = states.includes(requested as State) ? requested as State : 'busy'
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
  const { setTheme } = useTheme()
  useEffect(() => { setTheme(theme) }, [setTheme, theme])
  const fixture = coachHomeFixtures[state === 'loading' || state === 'failed' ? 'busy' : state]
  const fail = new Error('Preview failure')
  const data: Pick<CoachHomeViewProps, 'summary' | 'here' | 'money' | 'pinned'> = state === 'loading'
    ? { summary: undefined, here: undefined, money: undefined, pinned: undefined }
    : state === 'failed' ? { summary: fail, here: fail, money: fail, pinned: fail }
      : { summary: fixture.summary, here: fixture.here, money: fixture.money, pinned: fixture.pinned }
  const chip = 'inline-flex min-h-11 items-center rounded-full border border-vs-border px-3 text-vs-text! aria-[current=page]:bg-vs-inset-raised'
  return <ConvexAuthProvider client={client}>
    <AppShell viewer={viewer} role="coach">
      <CoachHomeView name={fixture.name} now={fixture.now} handlers={handlers} {...data} />
      <nav aria-label="Preview states" className="mt-10 flex flex-wrap gap-2 border-t border-dashed border-vs-border pt-4 text-[12px]">
        {states.map(name => <Link key={name} to={`?state=${name}&theme=${theme}`} aria-current={name === state ? 'page' : undefined} className={chip}>{name}</Link>)}
        <Link to={`?state=${state}&theme=${theme === 'dark' ? 'light' : 'dark'}`} className={chip}>{theme === 'dark' ? 'Light' : 'Dark'}</Link>
      </nav>
    </AppShell>
  </ConvexAuthProvider>
}
