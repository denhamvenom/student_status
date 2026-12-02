import { RoleSwitchButton } from "./RoleChoice"
import { userFacingError } from '@/lib/error-message'
import { observeStickyHeader } from './lib/sticky-header'
import { phoneLabel, uiCopy } from './lib/ui-copy'
import { menu, navigationCopy, staysOnCurrentGroup } from './lib/navigation-copy'
import { useState, useRef, useLayoutEffect, type ReactNode } from 'react'
import { useMutation } from 'convex/react'
import { Link, useLocation } from 'react-router'
import { useTheme } from 'next-themes'
import { Calendar, CalendarPlus, SquareCheck, Ellipsis, Moon, Users, DollarSign, FileText, Home, UserRound, Settings, Car } from 'lucide-react'
import { api } from '../convex/_generated/api'
import { Button } from './components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from './components/ui/sheet'
import { readinessCopy as copy } from './features/design-review/readinessCopy'
import styles from './features/design-review/ReadinessReview.module.css'
import { StudentShell } from './components/student-shell/StudentShell'
import { OfflineBanner } from './pwa/OfflineBanner'
import { NotificationBell, NotificationSync, useSignOut } from './notifications'
import { mentorHomeCopy } from './copy/mentor-home-copy'
import { MentorAboutYou } from './features/mentor-home/MentorHome'
import { AssistantNavBadge } from './features/assistant-keys/AssistantKeys'
import { assistantKeysCopy } from './features/assistant-keys/copy'
import { ASSISTANT_KEYS_PATH } from '../shared/assistant-keys'
type ShellViewer = { user: { name: string; email: string } | null; season: { name: string } | null }
export { menu }
export const primaryPaths:Record<string,string[]>={student:['/','/events','/finances','/profile'],parent:['/','/events','/forms','/finances'],coach:['/','/events','/readiness','/finances'],travelLead:['/readiness','/events','/','/drivers'],mentor:['/','/events/new','/invited']}
/** A Mentor's pages: Home, Create and Schedule on the phone bar; About you (Profile, Team report) and Settings under More. */
/** Shown inside About you in the Mentor's More menu instead of as plain links. */
const aboutPaths = new Set(['/myprofile', '/report'])
export const mentorMenu:[string,string][]=[[mentorHomeCopy.nav.home,'/'],[mentorHomeCopy.nav.create,'/events/new'],[mentorHomeCopy.nav.schedule,'/invited'],[mentorHomeCopy.nav.report,'/report'],[mentorHomeCopy.nav.profile,'/myprofile'],[mentorHomeCopy.nav.settings,'/settings']]

export function AppShell({ children, viewer, familyContext, role = "coach", profileLabel }: { children: ReactNode; viewer: ShellViewer; familyContext?: ReactNode; role?: string; /** Parent menu: "{Student's name}'s profile". */ profileLabel?: string }) {
  const shellRef=useRef<HTMLDivElement>(null), headerRef=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{if(shellRef.current&&headerRef.current)return observeStickyHeader(headerRef.current,shellRef.current)},[])
  // Student and Parent Home share the redesign palette (src/shadcn.css).
  useLayoutEffect(()=>{if(role!=='student'&&role!=='parent')return;const root=document.documentElement;root.dataset.design='student';return()=>{delete root.dataset.design}},[role])
  const { theme, resolvedTheme, setTheme } = useTheme()
  const saveTheme = useMutation(api.app.setTheme)
  const signOut = useSignOut()
  const [more, setMore] = useState(false)
  const { pathname } = useLocation()
  const activePath = pathname === '/attendance/report' ? '/attendance' : pathname.startsWith('/events/archive') ? '/events/archive' : role === 'mentor' && pathname.startsWith('/events/') ? (pathname === '/events/new' ? pathname : '/') : pathname.startsWith('/events/') ? '/events' : role === 'coach' && (pathname === '/team' || pathname.startsWith('/team/')) ? '/' : pathname
  const [previousPath, setPreviousPath] = useState(pathname)
  if (previousPath !== pathname) { setPreviousPath(pathname); setMore(false) }
  const [themeError, setThemeError] = useState('')
  const [signOutError, setSignOutError] = useState('')
  const exit = async () => { setSignOutError(''); try { await signOut() } catch (cause) { setSignOutError(userFacingError(cause, copy.signOutFailed)) } }
  const changeTheme = async () => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark'
    setTheme(next); setThemeError('')
    try { await saveTheme({ theme: next }) } catch (cause) { setTheme(theme ?? 'system'); setThemeError(userFacingError(cause, copy.themeFailed)) }
  }
  if (role === 'student') return <><OfflineBanner/><NotificationSync viewingInbox={pathname === '/inbox'}/><StudentShell userName={viewer.user?.name} familyContext={familyContext} dark={resolvedTheme === 'dark'} onToggleTheme={() => void changeTheme()} onSignOut={() => void exit()} themeError={themeError} signOutError={signOutError}>{children}</StudentShell></>
  const nav = navigationCopy.groups
  const groups: Record<string, [string, string][]> = {
    [nav.team]: [[nav.team, '/'], [nav.joinRequests, '/enroll'], [nav.attendance, '/attendance'], [nav.reports, '/reports']],
    [nav.events]: [[nav.events, '/events'], [mentorHomeCopy.nav.schedule, '/invited'], ['Past events', '/events/archive'], [nav.readiness, '/readiness'], [nav.permissionForms, '/permissions'], [nav.drivers, '/drivers'], [nav.withdrawals, '/withdrawals'], [navigationCopy.labels.announcements, '/announcements']],
    [nav.money]: [[nav.money, '/finances'], [nav.fundraising, '/fundraising']],
    [nav.admin]: [[nav.users, '/adults'], [nav.season, '/season'], [nav.archived, '/retention'], ['Money tools', '/money-tools'], [assistantKeysCopy.title, ASSISTANT_KEYS_PATH], [nav.settings, '/settings']],
  }
  if (role === 'travelLead') { groups[nav.money].push(['Money tools', '/money-tools']); delete groups[nav.admin]; groups[uiCopy.navigation.account] = [[navigationCopy.labels.myProfile, '/myprofile'], [nav.settings, '/settings']] }
  // A Travel Lead is a Mentor too: their own Schedule (/invited) sits in the Events group, and under More on a phone.
  const baseMenu = role === 'mentor' ? mentorMenu : role === 'travelLead' ? [...menu.travelLead, [mentorHomeCopy.nav.schedule, '/invited'] as [string, string]] : menu[role] ?? mentorMenu
  const allowed = role === 'parent' && profileLabel ? baseMenu.map(([label, path]): [string, string] => [path === '/profile' ? profileLabel : label, path]) : baseMenu
  const staff = role === 'coach' || role === 'travelLead'
  const allowedPaths = new Set(allowed.map(([, path]) => path))
  const filteredGroups = Object.fromEntries(Object.entries(groups).map(([label, links]) => [label, links.filter(([, path]) => allowedPaths.has(path))]).filter(([, links]) => links.length)) as Record<string, [string, string][]>
  const groupedPaths = new Set(Object.values(filteredGroups).flat().map(([, path]) => path))
  const extra = allowed.filter(([, path]) => !groupedPaths.has(path))
  if (extra.length) filteredGroups[role==='travelLead'?uiCopy.navigation.account:nav.admin] = [...(filteredGroups[role==='travelLead'?uiCopy.navigation.account:nav.admin] ?? []), ...extra]
  const group = Object.keys(filteredGroups).find(label => filteredGroups[label].some(([, path]) => path === activePath)) ?? Object.keys(filteredGroups)[0]
  const primary = primaryPaths[role] ?? primaryPaths.mentor
  const additionalLinks = allowed.filter(([, path]) => !primary.includes(path))
  const moreGroups = staff ? Object.entries(filteredGroups).map(([label, links]) => [label, links.filter(([, path]) => !primary.includes(path))] as const).filter(([, links]) => links.length > 0) : []
  const roleLabel = role === 'travelLead' ? navigationCopy.travelLeadRole : role[0].toUpperCase() + role.slice(1)
  const icon = (path: string) => path === '/events/new' ? <CalendarPlus size={21}/> : path === '/events' || path === '/invited' ? <Calendar size={21}/> : path === '/finances' ? <DollarSign size={21}/> : path === '/readiness' ? <SquareCheck size={21}/> : path === '/' ? (staff ? <Users size={21}/> : <Home size={21}/>) : path === '/profile' || path === '/myprofile' ? <UserRound size={21}/> : path === '/settings' ? <Settings size={21}/> : path === '/drivers' ? <Car size={21}/> : <FileText size={21}/>
  return <div ref={shellRef} className={styles.review}>
    <OfflineBanner/>
    <NotificationSync viewingInbox={pathname === '/inbox'}/>
    <header ref={headerRef} className={styles.header}>
      <div className={styles.headerInner}><Link to="/" aria-label={copy.brand} className={styles.brand}><img src="/assets/logos/logo-mark-white-text.png" alt="" /><span className={styles.brandCopy}><span className={styles.wordmark}>{copy.brand}</span><span className={styles.product}>{copy.product} · {viewer.season?.name ?? copy.seasonFallback}</span></span></Link><div className={styles.headerActions}><NotificationBell className={styles.headerButton}/><RoleSwitchButton compact className={styles.headerButton}/><span className={styles.viewerName}><strong>{viewer.user?.name}</strong><small>{roleLabel} · {viewer.user?.email}</small></span><Button type="button" variant="outline" role="switch" aria-checked={resolvedTheme === 'dark'} className={styles.headerButton} onClick={() => void changeTheme()} aria-label={copy.themeLabel(resolvedTheme === 'dark')}><Moon size={18} aria-hidden="true"/><span className={styles.themeTrack}><span className={styles.themeKnob}/></span></Button><Button type="button" variant="outline" className={`${styles.headerButton} ${styles.signOut}`} onClick={() => void exit()}>{nav.signOut}</Button></div></div>
      {themeError && <p role="alert" className={styles.themeError}>{themeError}</p>}
      {signOutError && <p role="alert" className={styles.themeError}>{signOutError}</p>}
      {staff ? <><nav className={styles.groupNav} aria-label={navigationCopy.main}><div className={styles.navInner}>{Object.entries(filteredGroups).map(([label, links]) => <Link key={label} to={links[0][1]} aria-current={group === label ? 'page' : undefined} onClick={event => { if (staysOnCurrentGroup(pathname, links.map(([, path]) => path)) && !(links[0][1] === '/finances' && pathname !== '/finances')) event.preventDefault() }}>{label}{role === 'coach' && label === nav.admin && <AssistantNavBadge/>}</Link>)}</div></nav>
      <nav className={styles.subNav} aria-label={`${group} ${navigationCopy.subSuffix}`}><div className={styles.navInner}>{filteredGroups[group]?.map(([label, path]) => <Link key={path} to={path} aria-current={path === activePath ? 'page' : undefined}>{label}{path === ASSISTANT_KEYS_PATH && <AssistantNavBadge/>}</Link>)}</div></nav></> : <nav className={styles.groupNav} aria-label={navigationCopy.main}><div className={styles.navInner}>{allowed.map(([label, path]) => <Link key={path} to={path} aria-current={path === activePath ? 'page' : undefined}>{label}</Link>)}</div></nav>}

      {familyContext && <div className={styles.familyContext}>{familyContext}</div>}
    </header>
    {import.meta.env.DEV && <div className={styles.development} role="status">{copy.development}</div>}
    <main className={`${styles.main} app-content`}>{children}</main>
    <Sheet open={more} onOpenChange={setMore}>
      <nav className={styles.mobileNav} style={{gridTemplateColumns:`repeat(${primary.length+1},minmax(0,1fr))`}} aria-label={navigationCopy.mobile}>{primary.map((path, index) => { const item = allowed.find(([, to]) => to === path); return item && <Link key={path} to={path} aria-current={path === activePath ? 'page' : undefined}><span aria-hidden="true">{icon(path)}</span>{role === 'mentor' || path === '/forms' ? item[0] : phoneLabel(role,index,item[0])}</Link> })}<SheetTrigger><Ellipsis size={21} aria-hidden="true"/>{nav.more}</SheetTrigger></nav>
      <SheetContent side="bottom" className={styles.moreSheet}><SheetHeader><SheetTitle>{nav.more}</SheetTitle></SheetHeader><nav aria-label={navigationCopy.more}>{staff ? moreGroups.map(([heading, links]) => <section key={heading} className={styles.moreGroup} aria-label={heading}><h3>{heading}</h3>{links.map(([label, path]) => <Link key={path} to={path} onClick={() => setMore(false)}>{label}{path === ASSISTANT_KEYS_PATH && <AssistantNavBadge/>}</Link>)}</section>) : <>{role === 'mentor' && <MentorAboutYou className={styles.moreGroup} onNavigate={() => setMore(false)}/>}{additionalLinks.filter(([, path]) => role !== 'mentor' || !aboutPaths.has(path)).map(([label, path]) => <Link key={path} to={path} onClick={() => setMore(false)}>{label}</Link>)}</>}<button type="button" onClick={() => void exit()}>{nav.signOut}</button></nav></SheetContent>
    </Sheet>
  </div>
}
