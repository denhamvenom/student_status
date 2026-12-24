import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { ConvexReactClient } from 'convex/react'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { ThemeProvider } from 'next-themes'
import App from './App'
import { AboutPage, PrivacyPage, TermsPage } from './PublicPages'
import { PublicFooter } from './PublicFooter'
import { uiCopy } from './lib/ui-copy'
import { userFacingError } from './lib/error-message'
import { Toaster } from './components/ui/sonner'
import { toast } from 'sonner'
import { registerServiceWorker } from './pwa/register'
import { UPDATE_TOAST_ID, refreshToNewBuild, watchForNewBuild } from './pwa/appUpdate'
import { captureInstallPrompt } from './pwa/useInstallPrompt'
import { isInstalledApp, keepSignInStorage } from './lib/authReturn'
import { prepareTypography } from './lib/prepare-typography'
import './shadcn.css'
import './styles.css'

const convexUrl = import.meta.env.VITE_CONVEX_URL
// Development-only Student Home preview with synthetic fixtures; Vite drops this chunk from production builds.
const StudentHomePreview = import.meta.env.DEV ? lazy(() => import('./features/student-home/preview/StudentHomePreview')) : null
const ParentHomePreview = import.meta.env.DEV ? lazy(() => import('./features/parent-home/preview/ParentHomePreview')) : null
const MentorHomePreview = import.meta.env.DEV ? lazy(() => import('./features/mentor-home/preview/MentorHomePreview')) : null
const CoachHomePreview = import.meta.env.DEV ? lazy(() => import('./features/coach-home/preview/CoachHomePreview')) : null
const VolunteerStaffPreview = import.meta.env.DEV ? lazy(() => import('./features/volunteer/staff/preview/VolunteerStaffPreview')) : null
// next-themes renders an inline <script> for server-rendered pages; in this client-only app React never runs it and logs
// "Encountered a script tag while rendering React component". Marking it a data block silences that; the theme is still
// applied by ThemeProvider itself.
const themeScriptProps = { type: 'application/json' } as const
const client = convexUrl ? new ConvexReactClient(convexUrl) : null
class AppErrorBoundary extends React.Component<{children:React.ReactNode},{error:unknown}> {
  state={error:null as unknown}
  static getDerivedStateFromError(error:unknown){return {error}}
  render(){return this.state.error!==null?<div className="signin-content" role="alert"><h1>{uiCopy.errors.pageTitle}</h1><p>{userFacingError(this.state.error, uiCopy.errors.pageBody, false)}</p><button className="button button-primary" onClick={()=>window.location.reload()}>{uiCopy.errors.reload}</button></div>:this.props.children}
}
const app = <div className="app-frame">{client?<ConvexAuthProvider client={client}><App /></ConvexAuthProvider>:<App />}<PublicFooter /></div>
const router = createBrowserRouter([
  {path:'/about',element:<AppErrorBoundary><AboutPage /></AppErrorBoundary>},
  {path:'/privacy',element:<AppErrorBoundary><PrivacyPage /></AppErrorBoundary>},
  {path:'/terms',element:<AppErrorBoundary><TermsPage /></AppErrorBoundary>},
  ...(StudentHomePreview?[{path:'/__student-home-preview',element:<AppErrorBoundary><Suspense fallback={null}><StudentHomePreview /></Suspense></AppErrorBoundary>}]:[]),
  ...(ParentHomePreview?[{path:'/__parent-home-preview',element:<AppErrorBoundary><Suspense fallback={null}><ParentHomePreview /></Suspense></AppErrorBoundary>}]:[]),
  ...(MentorHomePreview?[{path:'/__mentor-home-preview',element:<AppErrorBoundary><Suspense fallback={null}><MentorHomePreview /></Suspense></AppErrorBoundary>}]:[]),
  ...(CoachHomePreview?[{path:'/__coach-home-preview',element:<AppErrorBoundary><Suspense fallback={null}><CoachHomePreview /></Suspense></AppErrorBoundary>}]:[]),
  ...(VolunteerStaffPreview?[{path:'/__volunteer-staff-preview',element:<AppErrorBoundary><Suspense fallback={null}><VolunteerStaffPreview /></Suspense></AppErrorBoundary>}]:[]),
  {path:'*',element:<AppErrorBoundary>{app}</AppErrorBoundary>},
])
captureInstallPrompt()
// Installed app only: ask the browser not to clear the storage that holds the sign-in, so Parents stay signed in.
void keepSignInStorage({ standalone: isInstalledApp(), storage: typeof navigator === 'undefined' ? undefined : navigator.storage })
registerServiceWorker(to => void router.navigate(to))
watchForNewBuild(
  () => toast('A new version is ready', { id: UPDATE_TOAST_ID, duration: Infinity, action: { label: 'Refresh', onClick: () => void refreshToNewBuild() } }),
  () => toast.dismiss(UPDATE_TOAST_ID),
)
await prepareTypography()
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange scriptProps={themeScriptProps}><RouterProvider router={router}/><Toaster richColors position="top-right" /></ThemeProvider></React.StrictMode>,
)
