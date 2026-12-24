import reference from './ui-copy.reference.json'
import { readinessCopy } from '../features/design-review/readinessCopy'
import { announcementsCopy } from '../features/announcements/copy'
import { assistantKeysCopy } from '../features/assistant-keys/copy'
import { ASSISTANT_KEYS_PATH } from '../../shared/assistant-keys'

const student = reference.navigation.desktop.student
const coach = reference.navigation.desktop.coachGroups as [string, string[]][]

export const navigationCopy = {
  groups: readinessCopy.navigation,
  labels: {
    status: 'Home', events: student[1], finances: 'Money', attendance: student[3],
    profileHealth: 'Profile', studentProfile: 'Profile', parents: student[5], settings: student[6],
    permissionForm: 'Permission forms', team: coach[0][1][0], joinRequests: coach[0][1][1],
    usersRoles: readinessCopy.navigation.users, readiness: readinessCopy.navigation.readiness, drivers: coach[1][1][2],
    permissionForms: coach[1][1][3], fundraising: coach[2][1][1], reports: readinessCopy.navigation.reports,
    season: coach[4][1][1], myProfile: 'Profile', teamReport: 'Team report', invitations: 'Invitations',
    withdrawals: readinessCopy.navigation.withdrawals, announcements: announcementsCopy.title,
  },
  main: 'Main navigation', mobile: 'Mobile navigation', more: 'More navigation',
  subSuffix: 'navigation', travelLeadRole: 'Travel Lead',
} as const

const n = navigationCopy.labels
export const menu: Record<string, [string, string][]> = {
  student: [[n.status,'/'],[n.events,'/events'],[n.finances,'/finances'],[n.attendance,'/attendance'],[n.profileHealth,'/profile'],[n.parents,'/parents'],[n.settings,'/settings']],
  parent: [[n.status,'/'],[n.events,'/events'],[n.finances,'/finances'],[n.attendance,'/attendance'],[n.studentProfile,'/profile'],[n.permissionForm,'/forms'],[n.settings,'/settings']],
  coach: [[readinessCopy.navigation.home,'/'],[n.team,'/team'],[n.events,'/events'],['Past events','/events/archive'],[n.readiness,'/readiness'],[n.withdrawals,'/withdrawals'],[n.announcements,'/announcements'],[n.drivers,'/drivers'],[n.finances,'/finances'],[n.fundraising,'/fundraising'],[n.permissionForms,'/permissions'],[n.reports,'/reports'],[n.joinRequests,'/enroll'],[n.usersRoles,'/adults'],[readinessCopy.navigation.attendance,'/attendance'],[n.season,'/season'],['Money tools','/money-tools'],[readinessCopy.navigation.archived,'/retention'],[assistantKeysCopy.title,ASSISTANT_KEYS_PATH],[n.myProfile,'/myprofile'],[n.settings,'/settings']],
  travelLead: [[n.team,'/'],[n.joinRequests,'/enroll'],[n.events,'/events'],['Past events','/events/archive'],[n.readiness,'/readiness'],[n.withdrawals,'/withdrawals'],[n.announcements,'/announcements'],[n.drivers,'/drivers'],[n.finances,'/finances'],[n.fundraising,'/fundraising'],[n.permissionForms,'/permissions'],[n.reports,'/reports'],['Money tools','/money-tools'],[n.myProfile,'/myprofile'],[n.settings,'/settings']],
  mentor: [[n.myProfile,'/'],[n.invitations,'/invited'],[n.teamReport,'/report'],[n.settings,'/settings']],
}

/** The menu path marked as current. Only a Coach has a Team page at '/team', so only their student records belong to it. */
export function activePathFor(pathname: string, role: string): string {
  if (pathname === '/attendance/report') return '/attendance'
  if (pathname.startsWith('/volunteer-lists')) return '/volunteer-lists'
  if (pathname.startsWith('/events/archive')) return '/events/archive'
  if (role === 'mentor' && pathname.startsWith('/events/')) return pathname === '/events/new' ? pathname : '/'
  if (pathname.startsWith('/events/')) return '/events'
  if (role === 'coach' && pathname.startsWith('/team/')) return '/team'
  return pathname
}

// A Coach's Home is its own page at '/', and the roster lives at '/team'. Everyone else keeps '/team' inside '/'.
export function staysOnCurrentGroup(pathname: string, groupPaths: readonly string[], role?: string): boolean {
  const teamIsHome = role !== 'coach'
  return groupPaths.some(path => pathname === path || (path === '/events' && pathname.startsWith('/events/')) || (teamIsHome && path === '/' && (pathname === '/team' || pathname.startsWith('/team/'))))
}
