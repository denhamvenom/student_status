import { ArchivedEvents, EventAccessBoundary } from "./ArchivedEvents"
import { RoleChoice, RoleSwitchContext, type OperatingRole } from "./RoleChoice"
import { eventLocation, hasTravel, onsiteTravel, transportationLabel } from './lib/event-place'
import { userFacingError } from '@/lib/error-message'
import SignIn from './SignIn'
import { subteamOptions, canonicalSubteam, subteamDisplay } from './lib/subteams'
import { ConfirmAction } from './ConfirmAction'
import { SetupWizard } from './SetupWizard'
import { shouldRedirectToSetup } from './features/parent-home/setup-landing'
import { StaffSetupGate } from './StaffSetupWizard'
import { setupWizardCopy } from './lib/setup-wizard-copy'
import { FirstInvitationSettings } from './FirstRegistration'
import { PendingJoin } from './PendingJoin'
import { AccountTurnedOff } from './AccountTurnedOff'
import { BulkInvite } from './BulkInvite'
import { WithdrawnEventFee } from './WithdrawnEventFee'
import { eventSchedule } from './lib/event-schedule'
import { EventPageSignup } from './features/event-signup/EventPageSignup'
import { MySignupExtras } from './features/event-signup/MySignupExtras'
import { ParentShifts } from './features/event-signup/ParentShifts'
import { volunteerStaffCopy } from './features/volunteer/staff/copy'
import { NewEventForm } from './features/event-setup/new-event/NewEventForm'
import { EventsMoreMenu } from './features/event-setup/EventsMoreMenu'
import { CoachStudentRecord } from './CoachStudentRecord'
import { MentorInvitedEvents } from './features/mentor-invites/MentorInvitedEvents'
import { eventMentorsCopy } from './features/mentor-invites/copy'
import { MentorHome, TravelLeadSchedule } from './features/mentor-home/MentorHome'
import { MentorMeetingPage, MentorPlans } from './features/mentor-home/MentorMeetingPage'
import { MentorSubteamsEditor } from './MentorSubteamsEditor'
import { inRosterGroup, rosterGroupOptions } from './lib/roster-filter'
import { StudentGroupsEditor, leadershipLabel, secondaryLabel, studentGroupsCopy, studentGroupsKnown, studentGroupsSummary } from './StudentGroups'
import { MentorStudentReport, TeamReports } from './TeamReports'
import { TeamSpreadsheetsCard } from './features/team-spreadsheets/TeamSpreadsheetsCard'
import { CoachRosterManagement } from './CoachRosterManagement'
import { rosterManagementCopy } from './lib/roster-management-copy'
import { PaymentAdministration, RecordPaymentForm } from './PaymentAdministration'
import { EventRequirementRows } from './features/event-signup/EventRequirementRows'
import { AskCoachButton } from './AskCoachButton'
import { SeasonAdministration } from './SeasonAdministration'
import { FamilyLinkMaintenance } from './FamilyLinkMaintenance'
import { CoachFinanceAccounts, CoachFinanceChanges } from './CoachFinanceWorkspace'
import { FinanceExport } from './FinanceExport'
import financeLayoutStyles from './CoachFinanceTable.module.css'
import { financeWorkspaceCopy } from './lib/finance-admin-copy'
import { AdultProfile } from './AdultProfile'
import { FamilyFundraiserLink, FundraiserLinkSettings } from './FundraiserLinks'
import { FundraiserAnchor } from './features/student-home/FundraiserAnchor'
import { StudentHome } from './features/student-home/StudentHome'
import { ParentHome } from './features/parent-home/ParentHome'
import { HomeInstallBanner } from './pwa/HomeInstallBanner'
import { ZeffySync } from './ZeffySync'
import { DriverOwnerReconciliation } from './DriverOwnerReconciliation'
import FeeAdministration from './FeeAdministration'
import { RetentionReview } from './RetentionReview'
import { AssistantKeys } from './features/assistant-keys/AssistantKeys'
import { CoachHome } from './features/coach-home/CoachHome'
import ConnectApp from './features/assistant-keys/ConnectApp'
import { assistantKeysCopy } from './features/assistant-keys/copy'
import { ASSISTANT_CONNECT_PATH, ASSISTANT_KEYS_PATH } from '../shared/assistant-keys'
import { operationsCopy } from './lib/operations-copy'
import { FamilyAttendanceBreakdown } from './features/attendance/FamilyAttendanceBreakdown'
import { attendanceCopy } from './features/attendance/copy'
import { AttendanceReport } from './features/attendance-report/AttendanceReport'
import { reportCopy as attendanceReportCopy } from './features/attendance-report/copy'
import { ChargeAdministration, chargeCurrency } from './ChargeAdministration'
import { chargeAdministrationCopy } from './lib/charge-administration-copy'
import { Fundraising } from './Fundraising'
import Adults, { AdultInvitationLanding } from './Adults'
import { RequestProfileCorrection, ProfileCorrectionQueue } from './ProfileCorrections'
import { EventEnrollmentNotice } from './EventEnrollmentNotice'
import { RoomViewBoundary } from './RoomViewBoundary'
import { FamilyFunding, TeamFinanceOverview } from './DashboardReports'
import { reportCopy } from './lib/report-copy'
import familyStyles from './FamilyDashboard.module.css'
import { familyCopy, moneyMeanings } from './lib/family-copy'
import { liveCopy } from './lib/live-copy'
import { Checkbox } from './components/ui/checkbox'
import { NativeSelect, NativeSelectOption } from './components/ui/native-select'
import { uiCopy, statusLabel, familyParticipationLabel } from './lib/ui-copy'
import newEventStyles from './NewEvent.module.css'
import { eventCopy, eventTypeLabel, eventTypeOrder, type EventType } from './lib/event-copy'
import { AppShell, menu } from './AppShell'
import { ReadinessReview } from './features/design-review/ReadinessReview'
import { Announcements } from './features/announcements/Announcements'
import { StaffHomeAnnouncements } from './features/announcements/StaffHomeAnnouncements'
import { dueDateCopy, owedCopy, owedSummary } from './copy/due-date-copy'
import { announcementsCopy } from './features/announcements/copy'
import { Inbox, NotificationSettings, useSignOut } from './notifications'
import { notificationsCopy } from './copy/notifications-copy'
import { Component, Fragment, createContext, useContext, useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, usePaginatedQuery } from 'convex/react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { ParentPermissionWorkflow, OperatorPermissionWorkflow } from './PermissionWorkflow'
import { ConsentProfileV2Form } from './ConsentProfileV2Form'
import { AttendanceOperations } from './features/operations/AttendanceOperations'
import { Tabs, TabsList, TabsTrigger } from './components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogOverlay, DialogPortal, DialogTitle } from './components/ui/dialog'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import operationsStyles from './features/operations/Operations.module.css'
import { EventOperations } from './features/operations/EventOperations'
import { VolunteerListRoutes, isVolunteerListPath } from './features/volunteer/staff/VolunteerListPages'
import { StaffWaitingSignups, waitingLine } from './features/events-list/waitingSignups'
import { StaffEventCounts, VolunteerHomeCard } from './features/volunteer/staff/OpenSpotsViews'
import { eventCountLine } from './features/volunteer/staff/openSpots'
import { noPlaceYet, noSignups, noTravelYet, scheduleAndPlace } from './lib/tablet-meeting'
import { EventCalendarOperations } from './features/operations/EventCalendarOperations'
import { CalendarSyncAlert } from './features/operations/CalendarSyncAlert'
import { EventBadges, EventPageHeader } from './features/operations/EventPageHeader'
import { EventAttendance } from './features/operations/RequiredChoice'
import { costLabel, requiredMeaning } from './features/operations/event-page'
import { EventListSections, EventTitleLink, MentorMeetingTag, viewEventLabel } from './features/events-list/EventListSections'
import { useEventListRows } from './features/events-list/useEventListRows'
import { EventsMore } from './features/events-list/EventsMore'
import { RoomOperations } from './features/operations/RoomOperations'
import { FinanceOperations } from './features/operations/FinanceOperations'
import { DriversPage, EventTransport, IndependentTravel } from './Travel'
import { StudentWithdrawal, WithdrawalQueue } from './Withdrawals'
import { CoachParentAccess, ParentInvitationLanding, StudentParents } from './ParentInvites'

type Student = { _id:string; secondarySubteam?:string|null; leadership?:boolean; fundraiserConnected?:boolean; profileRevision?:number; profileSetupRequired?:boolean; preferredName:string; legalName?:string; subteam:string; travelTeam?:boolean; active?:boolean; roomCategory?:string|null; email?:string; shirtSize?:string|null; allergies?:{state:string;text?:string}; medications?:{state:string;text?:string} }
type Event = { _id:string; name:string; type:string; startsAt:number; endsAt:number; calendarAllDayStartDate?:string; calendarAllDayEndDate?:string; destination:string; onsite?:boolean; travel?:string; overnight?:boolean; roomingEnabled?:boolean; feeCents?:number; signupMode?:string; allowWithdrawal?:boolean; archived?:boolean; cancelled?:boolean; mediaSupportRequested?:boolean; enrollmentState?:"running"|"failed"|"complete"|"cancelled"; locationType?:string; seriesId?:string }
type Viewer = { availableRoles?:OperatingRole[]; operatingRole?:OperatingRole; roleSelectionRequired?:boolean; status:'signedOut'|'pending'|'inactive'|'active'; user:{id:string;name:string;email:string;role:'student'|'parent'|'coach'|'mentor';travelLead:boolean;financialEdit:boolean;theme:string}|null; students:Student[]; season:{_id?:string;name:string;year:number}|null }
const qViewer=api.app.viewer
const qEvents=api.app.listEvents
const qFinances=api.app.studentFinances
const qProfile=api.app.studentProfile
const qRoster=api.app.teamRoster
const qEventDetail=api.app.eventDetail
const mSetTheme=api.app.setTheme
const mUpdateProfile=api.app.updateStudentProfile
const mUpdateRoster=api.admin.updateRoster
const qJoinRequests=api.admin.listJoinRequests
const mJoinDecision=api.admin.approveJoin
const mCreateJoinCode=api.admin.createJoinCode
const sid=(id:string)=>id as Id<'students'>
const eid=(id:string)=>id as Id<'events'>

const date=(n:number)=>new Date(n).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})
const status=statusLabel
/** Students and Parents see their own signup in family words; staff screens keep `status`. */
const participation=familyParticipationLabel
const name=(s:Student)=>s.legalName||s.preferredName||'Student'
const role=(v:Viewer)=>v.user?.travelLead?'travelLead':v.user?.role??'student'
const SeasonContext=createContext('Current season')
function Heading({title,description}:{title:string;description?:string}){const season=useContext(SeasonContext);return <div className="page-head"><div><p className="eyebrow">{season}</p><h1>{title}</h1>{description&&<p className="muted lead">{description}</p>}</div></div>}
function Box({title,children}:{title?:string;children:React.ReactNode}){return <section className="card">{title&&<div className="card-head"><h2>{title}</h2></div>}{children}</section>}
function State({children}:{children:React.ReactNode}){return <div className="card"><p>{children}</p></div>}


function Home({viewer,studentId}:{viewer:Viewer;studentId:string|null}){const r=role(viewer);if(r==='mentor')return <MentorHome name={viewer.user?.name??''} userId={viewer.user?.id??''} email={viewer.user?.email}/>;if(r==='coach')return <CoachHome name={viewer.user?.name??''}/>;if(r==='travelLead')return <>{viewer.user?.role!=='coach'&&<TravelLeadSchedule/>}<StaffHomeAnnouncements/><VolunteerHomeCard/><CalendarSyncAlert/><Roster viewer={viewer}/></>;if(!studentId)return <State>{liveCopy.states.noLinkedStudent}</State>;if(r==='student')return <><HomeInstallBanner role={r}/><StudentHome studentId={sid(studentId)} email={viewer.user?.email}/></>;const student=viewer.students.find(s=>s._id===studentId);return <><HomeInstallBanner role={r}/><p><Link className="button button-outline" to="/setup?edit=1">Edit profile</Link></p><ParentHome key={studentId} studentId={sid(studentId)} studentName={student?name(student):'Student'} email={viewer.user?.email}/></>}
const eventSectionTitle:Record<EventType,string>={Competition:liveCopy.events.competitions,Outreach:liveCopy.events.outreach,Team:eventCopy.types.team,Fundraiser:liveCopy.events.fundraisers}
/*
 * Students and Parents read their list page by page (app.familyEventsPage: the next 60 days first, then "Show more events"), with
 * each row's signup, so the list no longer loads app.studentDashboard. Coaches and Travel Leads read the same pages from
 * app.staffEventsPage (Mentors have no Events list). If the first page fails (a backend from before the page queries), the list falls back to app.listEvents;
 * Parents' rows then show no signup status.
 */
function EventList({viewer,studentId,staffCounts=true}:{viewer:Viewer;studentId:string|null;staffCounts?:boolean}){const location=useLocation();const restoredFocus=useRef(false);const family=viewer.user?.role==='student'||viewer.user?.role==='parent';const{pages,rows}=useEventListRows(viewer.user?.role,viewer.user?.role==='parent'&&studentId?sid(studentId):null);const loaded=rows!==undefined;useEffect(()=>{if(loaded&&location.pathname==='/events'&&location.state?.focusNewEvent&&!restoredFocus.current){document.getElementById('new-event-link')?.focus();restoredFocus.current=true}},[loaded,location.pathname,location.state]);const showSignup=family&&(pages.state==='ready'||viewer.user?.role==='student');if(!rows)return <State>{liveCopy.states.loadingEvents}</State>;return <><Heading title={liveCopy.events.title} description={liveCopy.events.description}/>{(viewer.user?.role==='coach'||viewer.user?.travelLead)&&<p className="action-row"><Link id="new-event-link" className="button button-primary" to="/events/new">{liveCopy.events.newEvent}</Link><Link className="button button-outline" to="/events/archive">Past events</Link>{viewer.user?.role==='coach'&&<EventsMoreMenu/>}</p>}{role(viewer)==='coach'&&<CalendarSyncAlert/>}<StaffEventCounts enabled={staffCounts&&(viewer.user?.role==='coach'||!!viewer.user?.travelLead)} eventIds={rows.filter(row=>!('cancelled' in row.event&&row.event.cancelled)).map(row=>row.event._id)}>{counts=><StaffWaitingSignups enabled={staffCounts&&(viewer.user?.role==='coach'||!!viewer.user?.travelLead)} eventIds={rows.map(row=>row.event._id)}>{waiting=><EventListSections rows={rows} moreToLoad={pages.state==='ready'&&(pages.more||pages.moreFailed)} types={eventTypeOrder} sectionTitle={type=>eventSectionTitle[type as EventType]} renderSeriesExtras={x=><><EventBadges event={x.event}/><MentorMeetingTag createdBy={'createdBy' in x?x.createdBy:null}/></>} renderCard={x=><Box key={x.event._id}><span className="eyebrow">{eventTypeLabel(x.event.type)}</span><h3><EventTitleLink eventId={x.event._id} name={x.event.name}/></h3><EventBadges event={x.event}/><MentorMeetingTag createdBy={'createdBy' in x?x.createdBy:null}/>{'cancelled' in x.event&&x.event.cancelled&&<span className="badge badge-open">Canceled</span>}<p>{eventSchedule(x.event)}</p>{!noTravelYet(x.event)&&<p className="muted">{eventLocation(x.event)}{'travel' in x.event && x.event.travel && hasTravel(x.event) ? <> · {transportationLabel(x.event.travel)}</> : null}</p>}{showSignup&&(x.participation||!noSignups(x.event))&&<p><span className="badge badge-pending">{participation(x.participation)}</span></p>}{waitingLine(waiting.get(x.event._id))&&<p>{waitingLine(waiting.get(x.event._id))}</p>}{(viewer.user?.role==='coach'||viewer.user?.travelLead)&&eventCountLine(counts,x.event._id)&&<p>{eventCountLine(counts,x.event._id)}</p>}<Link className="button button-outline" to={`/events/${x.event._id}`} aria-label={viewEventLabel(liveCopy.events.viewEvent,x.event.name)}>{liveCopy.events.viewEvent}</Link></Box>}/>}</StaffWaitingSignups>}</StaffEventCounts>{pages.state==='ready'&&<EventsMore pages={pages} staff={!family}/>}</>}
function EventPage({eventId,viewer,studentId}:{eventId:string;viewer:Viewer;studentId:string|null}){
  const args={eventId:eid(eventId),...(studentId?{studentId:sid(studentId)}:{})};const detail=useQuery(qEventDetail,args)
  if(detail===undefined)return <State>{liveCopy.states.loadingEvent}</State>
  if(detail===null)return <State>This event is archived and is no longer available. Any unpaid fees remain in Money. <Link to="/finances">Open Money</Link></State>
  const e:Event=detail.event
  if(e.archived)return <Navigate to={`/events/archive/${eventId}`} replace/>
  const role=viewer.user?.role,isCoach=role==='coach',adult=isCoach||!!viewer.user?.travelLead
  const reader=role==='student'||role==='parent'?role:null
  // A meeting started on VenomTime asks for no sign-up and has no place until a Coach adds them.
  const quiet=noSignups(e)
  const canSign=role==='student'&&!e.cancelled&&e.signupMode!=='assigned'&&!detail.participation&&!quiet
  const virtual=e.locationType==='virtual'
  const ride=!virtual&&!noTravelYet(e)
  const header=<><Link className="back" to="/events">{liveCopy.events.back}</Link><Heading title={e.name} description={scheduleAndPlace(eventSchedule(e),eventLocation(e))}/><EventPageHeader event={detail.event} series={'series' in detail?detail.series:null} creator={'createdBy' in detail?detail.createdBy:null} staff={adult} isCoach={isCoach}/></>
  const canceled=e.cancelled&&<p role="status" className="open-text">{uiCopy.event.canceled}</p>
  // Staff only: Media Support sits behind a disclosure, shown only when it was requested; Students and Parents don't see it.
  const media=e.mediaSupportRequested&&<details className={operationsStyles.detailsMore}><summary>{uiCopy.event.moreDetails}</summary><div className="detail"><span>{uiCopy.event.media}</span><strong>{e.mediaSupportRequested?uiCopy.event.yes:uiCopy.event.no}</strong></div></details>
  if(e.enrollmentState==="running"||e.enrollmentState==="failed")return <>{header}<EventEnrollmentNotice eventId={eid(eventId)} staff={adult} coach={isCoach} failed={e.enrollmentState==="failed"}/>{adult&&media}{adult&&<EventCalendarOperations eventId={eid(eventId)} coach={true} event={e}/>}{canceled}</>
  const travelRow=ride&&<div className="detail"><span>{liveCopy.events.travel}</span><strong>{e.onsite?onsiteTravel:e.travel&&transportationLabel(e.travel)}</strong></div>
  const withdrawn=detail.participation==='withdrawn'
  const fee=withdrawn&&studentId?<WithdrawnEventFee eventId={eid(eventId)} studentId={sid(studentId)} feeCents={e.feeCents??0}/>:costLabel(e.feeCents)
  const meaning=reader?requiredMeaning(detail.event,reader):null
  const readiness=detail.readiness
  // Empty sections stay hidden: staff reach student requirements through the Event readiness chip instead of a box.
  const showRequirements=!!reader&&readiness?.state!=='notApplicable'
  // "Something to know" requirements are plain notes: no status, nothing to open or check off.
  const infoNotes=reader?detail.requirements.filter(r=>r.kind==='info'):[]
  const notesList=infoNotes.length?<div className="simple-list">{infoNotes.map(r=><div key={r.key}><p>{r.label}</p>{r.instructions&&<p className="muted">{r.instructions}</p>}{r.url&&<p><a href={r.url} target="_blank" rel="noopener noreferrer">{r.url}</a></p>}</div>)}</div>:null
  return <>{header}
    {viewer.user?.travelLead&&!isCoach&&<MentorPlans eventId={eventId}/>}
    {adult&&<nav className={`event-workspace-nav ${operationsStyles.navChips}`} aria-label={liveCopy.events.sections} onClick={ev=>{const target=ev.target;if(target instanceof HTMLAnchorElement&&target.hash){const section=document.getElementById(target.hash.slice(1));if(section instanceof HTMLDetailsElement)section.open=true}}}><a href="#event-overview">{uiCopy.event.overview}</a><a href="#event-participants">{uiCopy.event.participants}</a><a href="#event-mentors">{eventMentorsCopy.mentorsTitle}</a>{(e as {audienceKind?:string}).audienceKind!=='mentorsOnly'&&<a href="#event-volunteers">{volunteerStaffCopy.job.section}</a>}{isCoach&&<a href="#event-requirements">{uiCopy.event.requirements}</a>}<Link to="/readiness">{uiCopy.event.readiness}</Link>{ride&&<a href="#event-transport">{uiCopy.event.transport}</a>}{e.overnight&&e.roomingEnabled&&<a href="#event-rooming">{uiCopy.event.rooming}</a>}</nav>}
    <div className={showRequirements?'two-col':undefined} id="event-overview"><Box title={liveCopy.events.details}>{canceled}
      {reader?<>
        <div className="detail"><span>{uiCopy.event.when}</span><strong>{eventSchedule(e)}</strong></div>
        {!noPlaceYet(e)&&<div className="detail"><span>{uiCopy.event.where}</span><strong>{eventLocation(e)}</strong></div>}
        {virtual&&reader==='parent'&&<p className="muted">{uiCopy.event.noDriving}</p>}
        {travelRow}
        {meaning&&!quiet&&<div className="detail"><span>{uiCopy.event.signup}</span><strong>{meaning}</strong></div>}
        <div className="detail"><span>{withdrawn?liveCopy.events.originalFee:uiCopy.event.cost}</span><strong>{fee}</strong></div>
        {(!quiet||detail.participation)&&<div className="detail"><span>{uiCopy.event.status}</span><strong>{participation(detail.participation)}</strong></div>}
      </>:<>
        <div className="detail"><span>{liveCopy.events.type}</span><strong>{eventTypeLabel(e.type)}</strong></div>
        {travelRow}
        <div className="detail"><span>{liveCopy.events.fee}</span><strong>{costLabel(e.feeCents)}</strong></div>
        {adult&&<EventAttendance key={`attendance:${eventId}`} eventId={eid(eventId)} eventName={e.name} when={eventSchedule(e)} isCoach={isCoach}/>}
        {adult&&media}
      </>}
      {detail.participation==='pending'&&<p className="muted">{liveCopy.events.feePending}</p>}
      {role==='student'&&!e.cancelled&&e.signupMode!=='assigned'&&!quiet&&<EventPageSignup key={`signup:${eventId}`} eventId={eid(eventId)} eventName={e.name} label={liveCopy.events.signup} canSign={canSign}/>}
      {canSign&&e.signupMode==='approval'&&<p className="muted">The Coach will review your signup. Any fee is charged when you are confirmed.</p>}
      {e.overnight&&e.roomingEnabled&&role==='student'&&detail.participation==='confirmed'&&<p><Link className="button button-outline" to={`/events/${eventId}/rooming`}>{liveCopy.events.chooseRoommates}</Link></p>}
    </Box>
    {showRequirements&&<Box title={liveCopy.events.requirements}>{readiness?<><span className={`badge badge-${readiness.state==='ready'?'ready':readiness.state==='open'?'open':'pending'}`}>{readiness.state==='open'?liveCopy.events.open:status(readiness.state)}</span>{readiness.open.length?reader?<EventRequirementRows reader={reader} eventId={eid(eventId)} eventName={e.name} studentId={studentId?sid(studentId):null} studentName={viewer.students.find(x=>x._id===studentId)?.preferredName} open={readiness.open} openLabel={liveCopy.events.open}/>:<div className="simple-list">{readiness.open.map((x:string)=><div className="split-line" key={x}><span>{x}</span><span className="badge badge-open">{liveCopy.events.open}</span></div>)}</div>:<p>{uiCopy.readiness.allComplete}</p>}</>:<p className="muted">{liveCopy.events.selectStudent}</p>}{notesList&&<><h3>{liveCopy.events.somethingToKnow}</h3>{notesList}</>}</Box>}</div>
    {!showRequirements&&notesList&&<Box title={liveCopy.events.somethingToKnow}>{notesList}</Box>}
    {role==='student'&&!e.cancelled&&(detail.participation==='confirmed'||detail.participation==='pending'||detail.participation==='waitlist')&&<MySignupExtras key={`signup-extras:${eventId}`} eventId={eid(eventId)} eventName={e.name} participation={detail.participation}/>}
    {role==='parent'&&studentId&&!e.cancelled&&(detail.participation==='confirmed'||detail.participation==='pending')&&<ParentShifts key={`parent-shifts:${eventId}-${studentId}`} eventId={eid(eventId)} studentId={sid(studentId)} studentName={viewer.students.find(x=>x._id===studentId)?.preferredName||'Your student'}/>}
    {role==='student'&&studentId&&detail.participation&&<StudentWithdrawal key={`withdrawal:${eventId}-${studentId}`} eventId={eid(eventId)} studentId={sid(studentId)}/>}
    {adult&&<><EventOperations key={`operations:${eventId}`} eventId={eid(eventId)} coach={isCoach}/>{ride&&<details id="event-transport" className={operationsStyles.disclosure}><summary><strong>{uiCopy.event.transport}</strong><span>{e.onsite?onsiteTravel:e.travel?transportationLabel(e.travel):liveCopy.events.travelUnavailable}</span></summary><div className={operationsStyles.disclosureBody}>{e.onsite?<p className="muted">{eventCopy.notes.onsite}</p>:<EventTransport key={`transport:${eventId}`} id={eventId} coach={isCoach}/>}</div></details>}{e.overnight&&e.roomingEnabled&&<details id="event-rooming" className={operationsStyles.disclosure}><summary><strong>{uiCopy.event.rooming}</strong><span>{eventCopy.workspace.roomingSummary}</span></summary><div className={operationsStyles.disclosureBody}><RoomOperations key={`room:${eventId}`} eventId={eid(eventId)} mode="adult"/></div></details>}</>}
    {studentId&&hasTravel(e)&&reader&&<IndependentTravel key={`independent:${eventId}-${studentId}`} id={eventId} student={studentId} ownProfile={role==='student'}/>}
  </>
}
function FinancePage({studentId,showHeading=true,allowChargeEditing=false}:{studentId:string|null;showHeading?:boolean;allowChargeEditing?:boolean}) {
  const [chargeDetail,setChargeDetail]=useState<{studentId:string;chargeId:Id<'charges'>}|null>(null)
  const events=useQuery(qEvents,{})
  const data=useQuery(qFinances,studentId?{studentId:sid(studentId)}:'skip')
  const chargesPage=usePaginatedQuery(api.financeDetails.charges,studentId?{studentId:sid(studentId)}:'skip',{initialNumItems:25})
  const historyPage=usePaginatedQuery(api.financeDetails.history,studentId?{studentId:sid(studentId)}:'skip',{initialNumItems:25})
  const owedTotals=useQuery(api.financeDetails.owedSummary,studentId&&showHeading?{studentId:sid(studentId)}:'skip')
  if(!studentId)return <State>{familyCopy.finance.selectStudent}</State>
  if(!data)return <State>{familyCopy.finance.loading}</State>
  if(chargesPage.status==='LoadingFirstPage'||historyPage.status==='LoadingFirstPage')return <State>{familyCopy.finance.loading}</State>
  const chargeGroups=Array.from(new Set(chargesPage.results.map(c=>c.eventId??'standalone')))
  // Computed server-side across every unpaid charge (not just the loaded page), using each charge's effective due date.
  const owed=data.state==='ready'&&owedTotals?owedSummary(owedTotals.owedCents,[{dueCents:owedTotals.soonestDueCents,dueAt:owedTotals.soonestDueAt}]):null
  const openCharge=chargeDetail?chargesPage.results.find(c=>c._id===chargeDetail.chargeId):undefined
  return <>
    {showHeading&&<Heading title={familyCopy.finance.title} description={uiCopy.finance.description}/>}
    {showHeading&&owed&&<section className="card" aria-label={owedCopy.label}><p className="metric-value">{owed.owes?<>{owedCopy.owe(chargeCurrency(owed.totalDueCents))} · {owed.next===null?owedCopy.noDate:owed.next.dueCents<owed.totalDueCents?owedCopy.partDue(chargeCurrency(owed.next.dueCents),owed.next.dueAt):owedCopy.due(owed.next.dueAt)}</>:owedCopy.nothing}</p></section>}
    {showHeading&&<FundraiserAnchor><FamilyFundraiserLink key={studentId} studentId={sid(studentId)}/></FundraiserAnchor>}
    {data.state==='ready'?<><div className={familyStyles.financeMetrics}>
      <Box><span className="metric-label">{familyCopy.finance.due}</span><strong className="metric-value">{chargeCurrency(data.summary.dueCents)}</strong><p className="muted">{moneyMeanings.due}</p></Box>

      <Box><span className="metric-label">{familyCopy.finance.charged}</span><strong className="metric-value">{chargeCurrency(data.summary.chargedCents)}</strong><p className="muted">{moneyMeanings.charged}</p></Box>
      <Box><span className="metric-label">{familyCopy.finance.applied}</span><strong className="metric-value">{chargeCurrency(data.summary.paidCents)}</strong><p className="muted">{moneyMeanings.applied}</p></Box>
      <Box><span className="metric-label">{familyCopy.finance.available}</span><strong className="metric-value">{chargeCurrency(data.summary.travelBalanceCents)}</strong><p className="muted">{moneyMeanings.available}</p></Box>
    </div>
    <Box title={familyCopy.finance.bySource}><div className={familyStyles.sourceBalances}><span>{familyCopy.finance.personal} <strong>{chargeCurrency(data.summary.personalAvailableCents)}</strong><small>{moneyMeanings.personal}</small></span><span>{familyCopy.finance.fundraising} <strong>{chargeCurrency(data.summary.fundraisingAvailableCents)}</strong><small>{moneyMeanings.fundraising}</small></span></div><p className="muted">{familyCopy.finance.returnNote}</p></Box></>:<State>{data.state==='failed'?reportCopy.reportFailed:reportCopy.reportUpdating}</State>}
    <FamilyFunding studentId={sid(studentId)}/>
    <section className={familyStyles.chargeGroups} aria-label={familyCopy.finance.charges}>
      {chargeGroups.some(group=>group!=='standalone')&&<h2>{familyCopy.finance.chargesByEvent}</h2>}
      {chargeGroups.length?chargeGroups.map(group=><div className={familyStyles.chargeGroup} key={group}>
        <h3>{group==='standalone'?familyCopy.finance.otherCharges:events?.find(row=>row.event._id===group)?.event.name??familyCopy.finance.eventCharges}</h3>
        <div className={familyStyles.chargeCards}>{chargesPage.results.filter(c=>(c.eventId??'standalone')===group).map(c=>{
          const charged=c.amountCents+(c.adjustedCents??0)-(c.cancelledCents??0)
          const due=charged-c.appliedCents
          const dueAt='dueAt' in c?c.dueAt:undefined
          return <article className={`card ${familyStyles.chargeCard}`} key={c._id}>
            <div className={familyStyles.chargeCardHead}>{(group==='standalone'||c.label!==events?.find(row=>row.event._id===group)?.event.name)&&<strong>{c.label}</strong>}<span className={`badge ${due<=0?'badge-done':'badge-todo'}`}>{charged===0&&(c.cancelledCents??0)>0?familyCopy.finance.canceled:due<=0?familyCopy.finance.covered:familyCopy.finance.balanceDue}</span></div>
            {due>0&&dueAt!==undefined&&<p className="muted">{dueDateCopy.short(dueAt)}</p>}
            {!(charged===0&&c.appliedCents===0&&(c.cancelledCents??0)>0)&&<div className={familyStyles.chargeAmounts}><div><span>{familyCopy.finance.charge}</span><strong>{chargeCurrency(charged)}</strong></div><div><span>{familyCopy.finance.appliedShort}</span><strong>{chargeCurrency(c.appliedCents)}</strong></div><div><span>{familyCopy.finance.dueShort}</span><strong>{chargeCurrency(due)}</strong></div></div>}
            {(c.adjustedCents??0)!==0&&<p className="muted">{chargeCurrency(c.adjustedCents??0)} {chargeAdministrationCopy.adjusted}</p>}
            <Button type="button" variant="outline" aria-label={familyCopy.finance.detailsFor(c.label)} onClick={()=>setChargeDetail({studentId,chargeId:c._id})}>{chargeAdministrationCopy.details}</Button>
            {(c.cancelledCents??0)>0&&<p className="muted">{chargeCurrency(c.cancelledCents??0)} {familyCopy.finance.canceledLower}. {familyCopy.finance.canceledFeeNote}</p>}
          </article>
        })}</div>
      </div>):<Box title={familyCopy.finance.charges}><p className="muted">{familyCopy.finance.noCharges}</p></Box>}
    </section>
    {chargesPage.status!=='Exhausted'&&<Button disabled={chargesPage.status!=='CanLoadMore'} onClick={()=>chargesPage.loadMore(25)}>{reportCopy.moreCharges}</Button>}
    {chargeDetail?.studentId===studentId&&<ChargeAdministration key={chargeDetail.chargeId} chargeId={chargeDetail.chargeId} effectiveDueAt={openCharge?.dueAt} allowEditing={allowChargeEditing} onClose={()=>setChargeDetail(null)}/>}
    <Box title={familyCopy.finance.history}>{historyPage.results.length?<div className="simple-list">{historyPage.results.map(x=><div className="split-line" key={x._id}><span>{date(x.recordedAt)} · {x.safeDescription}{x.method?' / '+status(x.method):''}{!showHeading&&'reason' in x&&x.reason&&<span className="muted"> · {x.reason}</span>}</span><strong>{chargeCurrency(x.amountCents)}</strong></div>)}</div>:<p className="muted">{familyCopy.finance.noTransactions}</p>}</Box>{historyPage.status!=='Exhausted'&&<Button disabled={historyPage.status!=='CanLoadMore'} onClick={()=>historyPage.loadMore(25)}>{reportCopy.moreHistory}</Button>}
  </>
}
function AdminFinance({viewer}:{viewer:Viewer}) {
  const [details,setDetails]=useState<{id:string;name:string}|null>(null)
  const [selection,setSelection]=useState<{id:string;name:string}|null>(null)
  const detailsTrigger=useRef<HTMLElement|null>(null)
  const paymentTrigger=useRef<HTMLElement|null>(null)
  const canEdit=viewer.user?.role==='coach'||!!viewer.user?.financialEdit
  const studentId=selection?.id
  const accountState=useQuery(api.financeOperations.operationOptions,canEdit&&studentId?{studentId:sid(studentId)}:'skip')
  const closeDetails=()=>{setDetails(null);requestAnimationFrame(()=>detailsTrigger.current?.focus())}
  const closePayment=()=>{setSelection(null);requestAnimationFrame(()=>paymentTrigger.current?.focus())}
  const open=(id:string,name:string,mode:'details'|'record')=>{const trigger=document.activeElement instanceof HTMLElement?document.activeElement:null;if(mode==='details'){detailsTrigger.current=trigger;setDetails({id,name})}else{paymentTrigger.current=trigger;setSelection({id,name})}}
  const scrollBody={display:'flex',flexDirection:'column',gap:16,minHeight:0,overflowY:'auto'} as const
  return <>
    <Heading title={familyCopy.finance.title} description={canEdit?financeWorkspaceCopy.description:"View balances and account history. You do not have financial editing access."}/>
    <div className={financeLayoutStyles.workspace}>
      <CoachFinanceAccounts onOpen={(id,name)=>open(id,name,'details')} onRecord={(id,name)=>open(id,name,'record')}/>
    </div>
    <TeamFinanceOverview/>
    <p><Link to="/money-tools">Money tools</Link> · Fee order and fee due dates, fee matching, bulk payments, exports and recent changes.</p>
    <Dialog open={!!details} onOpenChange={value=>{if(!value)closeDetails()}}>
      <DialogPortal><DialogOverlay className={newEventStyles.overlay}/><DialogPrimitive.Popup className={newEventStyles.panel} style={{maxWidth:960}}>
        {details&&<>
          <DialogTitle>{details.name} · {financeWorkspaceCopy.accountDetails}</DialogTitle>
          <div style={scrollBody}>
            {!canEdit&&<p className="muted">{liveCopy.financeAdmin.viewOnlyNotice}</p>}
            <FinancePage key={details.id} studentId={details.id} showHeading={false} allowChargeEditing={viewer.user?.role==='coach'}/>
            {canEdit&&<FinanceOperations key={`finance:${details.id}`} studentId={sid(details.id)} studentName={details.name}/>}
          </div>
        </>}
        <Button type="button" variant="outline" onClick={closeDetails}>{financeWorkspaceCopy.close}</Button>
      </DialogPrimitive.Popup></DialogPortal>
    </Dialog>
    <Dialog open={!!selection} onOpenChange={value=>{if(!value)closePayment()}}>
      <DialogPortal><DialogOverlay className={newEventStyles.overlay}/><DialogPrimitive.Popup className={newEventStyles.panel}>
        <DialogTitle>{liveCopy.financeAdmin.recordPayment}</DialogTitle>
        <div style={scrollBody}>
          {canEdit&&studentId&&(accountState?.state!=='ready'?<p role="status" className="muted">{operationsCopy.finance.financialEditsWait}</p>:<RecordPaymentForm key={studentId} studentId={sid(studentId)} onClose={closePayment}/>)}
        </div>
        <Button type="button" variant="outline" onClick={closePayment}>{financeWorkspaceCopy.close}</Button>
      </DialogPrimitive.Popup></DialogPortal>
    </Dialog>
  </>
}
function MoneyTools({viewer}:{viewer:Viewer}) {const canEdit=viewer.user?.role==='coach'||!!viewer.user?.financialEdit;return <><Heading title="Money tools" description="Manage fees and their due dates, match earlier fees, import payments and review exports and changes."/><Link to="/finances">← Money</Link>{!canEdit&&<p className="muted">{liveCopy.financeAdmin.viewOnlyNotice}</p>}{viewer.user?.role==='coach'&&<><FundraiserLinkSettings/><ZeffySync/></>}<FeeAdministration isCoach={viewer.user?.role==='coach'} canSetDueDates={viewer.user?.role==='coach'||(!!viewer.user?.travelLead&&!!viewer.user?.financialEdit)}/>{canEdit&&<PaymentAdministration mode="bulk"/>}<FinanceExport/><CoachFinanceChanges/></>}
function CorrectionNotice(){const data=useQuery(api.workflowSummaries.profileCorrections,{});return data&&data.count>0?<p><Link to="/adults#profile-corrections">{data.count}{data.more?'+':''} profile corrections waiting</Link></p>:null}
function ProfileEditor({studentId,student}:{studentId:string;student:Student}){
  const update=useMutation(mUpdateProfile)
  const[revision,setRevision]=useState(student.profileRevision??0),[preferred,setPreferred]=useState(student.preferredName),[shirt,setShirt]=useState(student.shirtSize??'')
  const[error,setError]=useState(''),[saved,setSaved]=useState(''),[busy,setBusy]=useState(false)
  async function submit(event:FormEvent){event.preventDefault();setBusy(true);setError('');setSaved('');try{await update({studentId:sid(studentId),expectedRevision:revision,preferredName:preferred.trim(),shirtSize:shirt});setRevision(revision+1);setSaved(liveCopy.profile.saved)}catch(cause){setError(userFacingError(cause))}finally{setBusy(false)}}
  return <Box title={liveCopy.profile.edit}><form className="form-grid" onSubmit={event=>void submit(event)}><label>{liveCopy.profile.preferred}<Input required value={preferred} onChange={event=>setPreferred(event.target.value)}/></label><label>{liveCopy.profile.shirt}<NativeSelect value={shirt} onChange={event=>setShirt(event.target.value)}><NativeSelectOption value="">{liveCopy.profile.chooseSize}</NativeSelectOption>{(['XS','S','M','L','XL','2XL','3XL'] as const).map(size=><NativeSelectOption value={size} key={size}>{liveCopy.profile.shirtSizeLabels[size]}</NativeSelectOption>)}</NativeSelect></label><Button type="submit" disabled={busy}>{liveCopy.profile.save}</Button></form>{error&&<p role="alert" className="open-text">{error}</p>}{saved&&<p role="status" className="ready-text">{saved}</p>}</Box>
}
function Profile({studentId,role,accountEmail}:{studentId:string|null;role:'student'|'parent';accountEmail?:string}){
  const data=useQuery(qProfile,studentId?{studentId:sid(studentId)}:'skip')
  if(!studentId)return <State>{liveCopy.states.noSelectedStudent}</State>
  if(!data)return <State>{liveCopy.states.loadingProfile}</State>
  const report=(value?:{state:string;text?:string})=>value?.state==='none'?liveCopy.profile.none:value?.state==='reported'?value.text||liveCopy.profile.reported:role==='student'?'Your parent adds this. You cannot see it here.':liveCopy.profile.unknownPunctuated
  return <><Heading title={liveCopy.profile.title} description={name(data)}/><Box title={liveCopy.profile.studentDetails}><div className="detail"><span>{liveCopy.profile.legalName}</span><strong>{data.legalName}</strong></div><div className="detail"><span>{liveCopy.profile.preferred}</span><strong>{data.preferredName}</strong></div><div className="detail"><span>{liveCopy.profile.subteam}</span><strong>{data.subteam||'Not set. A Coach assigns this.'}</strong></div>{studentGroupsKnown(data)&&!!data.secondarySubteam?.trim()&&<div className="detail"><span>{studentGroupsCopy.secondary}</span><strong>{secondaryLabel(data)}</strong></div>}{studentGroupsKnown(data)&&data.leadership===true&&<div className="detail"><span>{studentGroupsCopy.leadership}</span><strong>{leadershipLabel(data)}</strong></div>}<div className="detail"><span>{liveCopy.profile.shirt}</span><strong>{data.shirtSize||liveCopy.profile.unknownPunctuated}</strong></div><div className="detail"><span>{liveCopy.profile.roomCategory}</span><strong>{data.roomCategory||liveCopy.profile.unknownPunctuated}</strong></div><p className="muted">{setupWizardCopy.travelTeamHelp}</p></Box>
    {role==='parent'?<ConsentProfileV2Form studentId={sid(studentId)} studentName={data.preferredName||data.legalName} accountEmail={accountEmail}/>:<><Box title={liveCopy.profile.health}><div className="detail"><span>{liveCopy.profile.allergies}</span><strong>{report(data.allergies)}</strong></div><div className="detail"><span>{liveCopy.profile.medications}</span><strong>{report(data.medications)}</strong></div></Box><ProfileEditor key={studentId} studentId={studentId} student={data}/></>}
    <details className="card"><summary>{setupWizardCopy.correctionLink}</summary><RequestProfileCorrection key={`correction:${studentId}:${data.profileRevision??0}`} studentId={sid(studentId)} revision={data.profileRevision??0} ownProfile={role==='student'}/></details>
  </>
}
function StudentGroupsActions({student}:{student:Student}){const [open,setOpen]=useState(false);const label=`${name(student)}: ${studentGroupsCopy.editSummary}`;return <><Button type="button" variant="outline" className="min-h-11 min-w-11" aria-label={label} title={label} onClick={()=>setOpen(true)}>⋯</Button><Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogHeader><DialogTitle>{studentGroupsCopy.editSummary}</DialogTitle><DialogDescription>{name(student)}</DialogDescription></DialogHeader><StudentGroupsEditor studentId={sid(student._id)} studentName={name(student)} student={student} canEdit/></DialogContent></Dialog></>}
function RosterRow({student,canEdit,groupsEditable=false,showFundraiser=false}:{student:Student;canEdit:boolean;groupsEditable?:boolean;showFundraiser?:boolean}){const update=useMutation(mUpdateRoster);const [error,setError]=useState(''),[busy,setBusy]=useState(false);const change=async(patch:{subteam?:string;travelTeam?:boolean})=>{setError('');setBusy(true);try{await update({studentId:sid(student._id),...patch})}catch(err){setError(userFacingError(err))}finally{setBusy(false)}};return <tr><td data-label={liveCopy.roster.student}><strong>{name(student)}</strong>{error&&<span role="alert" className="open-text">{error}</span>}</td><td data-label={liveCopy.roster.subteam}>{canEdit?<NativeSelect aria-label={`${name(student)} ${liveCopy.roster.subteamSuffix}`} value={canonicalSubteam(student.subteam)} disabled={busy||!student.active} onChange={e=>void change({subteam:e.target.value})}>{['',...subteamOptions].map(x=><NativeSelectOption value={x} key={x}>{subteamDisplay(x)}</NativeSelectOption>)}</NativeSelect>:subteamDisplay(student.subteam)}{studentGroupsSummary(student)&&<><br/><small className="muted">{studentGroupsSummary(student)}</small></>}{groupsEditable&&student.active&&<> <StudentGroupsActions student={student}/></>}</td><td data-label={liveCopy.roster.travelTeam}>{canEdit?<label className="checkbox-label"><Checkbox checked={!!student.travelTeam} disabled={busy} onCheckedChange={checked=>void change({travelTeam:checked})}/> {liveCopy.roster.travelTeam}</label>:student.travelTeam?liveCopy.roster.yes:liveCopy.roster.no}</td>{showFundraiser&&<td data-label="Fundraiser Link">{student.fundraiserConnected?'Connected':'Disconnected'}</td>}</tr>}
const travelTeamHelp='Travel Team: students chosen by mentors and Coaches through an application. They go to all out-of-state events and our local event.'
function Roster({viewer}:{viewer:Viewer}){return viewer.user?.role==='coach'?<><Heading title={liveCopy.roster.title} description={rosterManagementCopy.currentSeasonOnly}/><CorrectionNotice/><CoachRosterManagement/></>:<ReadOnlyRoster viewer={viewer}/>}
function ReadOnlyRoster({viewer}:{viewer:Viewer}){const rows=useQuery(qRoster,{});const [search,setSearch]=useState('');const [subteam,setSubteam]=useState('');const [travelOnly,setTravelOnly]=useState(false);const [travelHelp,setTravelHelp]=useState(false);const [showFundraiser,setShowFundraiser]=useState(false);if(!rows)return <State>{liveCopy.states.loadingTeam}</State>;const filteredRows=rows.filter(student=>(!search||name(student).toLowerCase().includes(search.toLowerCase()))&&inRosterGroup(student,subteam)&&(!travelOnly||student.travelTeam));return <><Heading title={liveCopy.roster.title} description={liveCopy.roster.description}/><p className="muted" role="status">{filteredRows.length===rows.length?`${rows.length} students`:`Showing ${filteredRows.length} of ${rows.length} students`}</p><div className="roster-filters"><Input aria-label={liveCopy.roster.search} placeholder={liveCopy.roster.search} value={search} onChange={event=>setSearch(event.target.value)}/><NativeSelect aria-label={liveCopy.roster.filterSubteam} value={subteam} onChange={event=>setSubteam(event.target.value)}><NativeSelectOption value="">{liveCopy.roster.allSubteams}</NativeSelectOption>{rosterGroupOptions.map(team=><NativeSelectOption key={team} value={team}>{team}</NativeSelectOption>)}</NativeSelect><Button variant="outline" aria-describedby="readonly-travel-team-help" aria-pressed={travelOnly} onClick={()=>setTravelOnly(!travelOnly)}>{liveCopy.roster.travelTeam}</Button><Button type="button" variant="outline" className="min-h-11 min-w-11" aria-label="What is Travel Team?" onClick={()=>setTravelHelp(true)}>?</Button><Button type="button" variant="outline" aria-pressed={showFundraiser} onClick={()=>setShowFundraiser(!showFundraiser)}>Show Fundraiser Link</Button></div><span id="readonly-travel-team-help" className="sr-only">{travelTeamHelp}</span><Dialog open={travelHelp} onOpenChange={setTravelHelp}><DialogContent><DialogTitle>{liveCopy.roster.travelTeam}</DialogTitle><p>{travelTeamHelp}</p></DialogContent></Dialog><Box title={liveCopy.roster.heading}><div className="table-wrap"><table><thead><tr><th>{liveCopy.roster.student}</th><th>{liveCopy.roster.subteam}</th><th aria-describedby="readonly-travel-team-help">{liveCopy.roster.travelTeam}</th>{showFundraiser&&<th>Fundraiser Link</th>}</tr></thead><tbody>{filteredRows.length?filteredRows.map(s=><RosterRow key={s._id} student={s} canEdit={viewer.user?.role==='coach'} groupsEditable={!!viewer.user?.travelLead} showFundraiser={showFundraiser}/>):<tr><td colSpan={showFundraiser?4:3}>{liveCopy.roster.noMatches}</td></tr>}</tbody></table></div></Box></>}
function JoinRequest({request,matches}:{request:{_id:Id<'joinRequests'>;firstName:string;lastName:string;email:string;createdAt:number};matches:Student[]}){const decide=useMutation(mJoinDecision);const [existing,setExisting]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');const act=async(approve:boolean)=>{setBusy(true);setError('');try{await decide({requestId:request._id,approve,...(approve&&existing?{existingStudentId:sid(existing)}:{})})}catch(err){setError(userFacingError(err))}finally{setBusy(false)}};return <Box><div className="split-line"><strong>{request.firstName} {request.lastName}</strong><span className="muted">{date(request.createdAt)}</span></div><p>{request.email}</p>{matches.length>0&&<label>{liveCopy.joinReview.existingMatch} <NativeSelect value={existing} onChange={e=>setExisting(e.target.value)}><NativeSelectOption value="">{liveCopy.joinReview.addNew}</NativeSelectOption>{matches.map(s=><NativeSelectOption value={s._id} key={s._id}>{liveCopy.joinReview.link} {name(s)}</NativeSelectOption>)}</NativeSelect></label>}<div className="action-row"><Button className="button button-primary" disabled={busy||matches.length>0&&!existing} onClick={()=>void act(true)}>{liveCopy.joinReview.approve}</Button><ConfirmAction title={`Decline ${request.firstName} ${request.lastName}?`} disabled={busy} description={`Decline the request from ${request.firstName} ${request.lastName} (${request.email})? They will not join the team and will need a new invitation code to ask again.`} onConfirm={()=>act(false)}>{liveCopy.joinReview.decline}</ConfirmAction></div>{matches.length>0&&!existing&&<p className="muted tiny">{liveCopy.joinReview.chooseExisting}</p>}{error&&<p role="alert" className="open-text">{error}</p>}</Box>}
function JoinCodes(){const [asOf]=useState(()=>Date.now());const codes=useQuery(api.admin.activeJoinCodes,{asOf});const revoke=useMutation(api.admin.revokeJoinCode);return <><p>Students use this code to ask to join. A Coach or Travel Lead approves each request.</p>{codes?.items.map(code=><div className="split-line" key={code.codeId}><span>{code.code} · Expires {date(code.expiresAt)}</span><ConfirmAction title="Revoke this team code?" description="Revoke this team code? Students will need another valid code for new join requests." onConfirm={()=>revoke({codeId:code.codeId})}>Revoke code</ConfirmAction></div>)}{codes?.truncated&&<p>Only the latest 100 codes were checked.</p>}</>}
function JoinRequestsContent({viewer}:{viewer:Viewer}){const requests=useQuery(qJoinRequests,{});const roster=useQuery(qRoster,{});const create=useMutation(mCreateJoinCode);const [duration,setDuration]=useState<'24h'|'1w'|'2w'>('1w'),[code,setCode]=useState(''),[expiry,setExpiry]=useState(0),[error,setError]=useState(''),[creating,setCreating]=useState(false);return <><div className="section-head"><h2>{liveCopy.joinReview.pending} · {requests?.length??0}</h2></div>{!requests||!roster?<State>{liveCopy.states.loadingRequests}</State>:requests.length?<div className="two-col">{requests.map(req=><JoinRequest key={req._id} request={req} matches={roster.filter(s=>'email' in s&&typeof s.email==='string'&&s.email.toLowerCase()===req.email.toLowerCase())}/>)}</div>:<State>{liveCopy.joinReview.noRequests}</State>}{viewer.user?.role==='coach'&&<Box title={liveCopy.joinReview.teamCode}><JoinCodes/><div className="picker-row"><label htmlFor="join-duration">{liveCopy.joinReview.expiresAfter}</label><NativeSelect id="join-duration" value={duration} onChange={e=>setDuration(e.target.value as '24h'|'1w'|'2w')}><NativeSelectOption value="24h">{liveCopy.joinReview.day}</NativeSelectOption><NativeSelectOption value="1w">{liveCopy.joinReview.week}</NativeSelectOption><NativeSelectOption value="2w">{liveCopy.joinReview.twoWeeks}</NativeSelectOption></NativeSelect><Button className="button button-primary" disabled={creating} onClick={()=>{if(creating)return;setCreating(true);void create({duration}).then(x=>{setCode(x.code);setExpiry(x.expiresAt);setError('')}).catch(e=>setError(userFacingError(e))).finally(()=>setCreating(false))}}>{creating?'Creating…':liveCopy.joinReview.createCode}</Button></div>{code&&<p role="status"><strong>{code}</strong> · {liveCopy.joinReview.expires} {date(expiry)}</p>}{error&&<p role="alert" className="open-text">{error}</p>}</Box>}{viewer.user?.role==='coach'&&<CoachParentAccess roster={roster?.map(s=>({_id:s._id,name:name(s)}))??[]}/ >}</>}
function JoinPage({viewer}:{viewer:Viewer}){const {search}=useLocation();const [tab,setTab]=useState<'requests'|'bulk'>(()=>new URLSearchParams(search).get('tab')==='bulk'?'bulk':'requests');return <><Heading title={liveCopy.joinReview.title} description={liveCopy.joinReview.description}/>{viewer.user?.role==='coach'&&<Tabs value={tab} onValueChange={value=>setTab(value as 'requests'|'bulk')}><TabsList variant="line" aria-label="Join requests sections"><TabsTrigger value="requests">Requests & team code</TabsTrigger><TabsTrigger value="bulk">Bulk Invite</TabsTrigger></TabsList></Tabs>}{tab==='bulk'&&viewer.user?.role==='coach'?<BulkInvite/>:<JoinRequestsContent viewer={viewer}/>}</>}
function NewEvent({viewer,studentId,mentor=false}:{viewer:Viewer;studentId:string|null;mentor?:boolean}){const role=mentor?'mentor':viewer.user?.role==='coach'?'coach':'travelLead';return <NewEventForm role={role} year={viewer.season?.year??null}>{mentor?<MentorHome name={viewer.user?.name??''} userId={viewer.user?.id??''} email={viewer.user?.email}/>:<EventList viewer={viewer} studentId={studentId} staffCounts={false}/>}</NewEventForm>}
function Settings({viewer}:{viewer:Viewer}){const saveTheme=useMutation(mSetTheme);const {theme,setTheme}=useTheme();const signOut=useSignOut();const [error,setError]=useState('');const choose=(choice:'light'|'dark'|'system')=>{setError('');void saveTheme({theme:choice}).then(()=>{setTheme(choice);toast.success(liveCopy.settings.saved)}).catch(e=>setError(userFacingError(e)))};return <><Heading title={liveCopy.settings.title}/><NotificationSettings/><Box title={liveCopy.settings.appearance}><div className="action-row" role="group" aria-label={liveCopy.settings.theme}>{(['light','dark','system'] as const).map(choice=><Button key={choice} className={`button ${theme===choice?'button-primary':'button-outline'}`} aria-pressed={theme===choice} onClick={()=>choose(choice)}>{liveCopy.settings.themeLabels[choice]}</Button>)}</div>{error&&<p role="alert" className="open-text">{error}</p>}</Box>{(viewer.user?.role==='student'||viewer.user?.role==='parent'||(viewer.user?.role==='mentor'&&!viewer.user.travelLead))&&<Box title="Ask a Coach"><p>Questions about events, money or forms? Send a Coach a message.</p><AskCoachButton email={viewer.user?.email}/></Box>}<Box title={liveCopy.settings.account}><p>{viewer.user?.email}</p><Button className="button button-outline" onClick={()=>void signOut().catch(e=>toast.error(userFacingError(e)))}>{liveCopy.settings.signOut}</Button></Box></>}
export default function LiveApp(){
  const latestViewer=useQuery(qViewer,{}) as Viewer|undefined
  // "Connecting…" is for the first load only: a reloading viewer query keeps the last answer so open pages stay mounted.
  const [loadedViewer,setLoadedViewer]=useState(latestViewer)
  if(latestViewer!==undefined&&latestViewer!==loadedViewer)setLoadedViewer(latestViewer)
  const viewer=latestViewer??loadedViewer
  const location=useLocation()
  const {setTheme}=useTheme()
  useEffect(()=>{if(viewer?.user?.theme)setTheme(viewer.user.theme)},[viewer?.user?.theme,setTheme])
  // The invitation pages only know signed-out, pending and active; a turned-off account is treated as pending there, as before.
  const landingViewer=viewer?{...viewer,status:viewer.status==='inactive'?'pending' as const:viewer.status}:viewer
  if(location.pathname==='/invite-adult')return <AdultInvitationLanding viewer={landingViewer}/>
  if(location.pathname==='/invite-parent')return <ParentInvitationLanding viewer={landingViewer}/>
  if(!viewer)return <div className="signin-content"><State>{liveCopy.states.connecting}</State></div>
  if(viewer.status==='signedOut')return <SignIn/>
  if(viewer.status==='inactive')return <AccountTurnedOff/>
  if(viewer.status==='pending')return <PendingJoin/>
  return <RoleSession key={viewer.user?.id} viewer={viewer}/>
}
function RoleSession({viewer}:{viewer:Viewer}) {
  const choose=useMutation(api.accounts.selectOperatingRole)
  const signOut=useSignOut()
  const navigate=useNavigate()
  const [open,setOpen]=useState(false)
  const [pendingRole,setPendingRole]=useState<OperatingRole|null>(null)
  const roles=viewer.availableRoles??[]
  const required=viewer.roleSelectionRequired===true
  if(pendingRole!==null && (viewer.operatingRole===pendingRole&&!required || !roles.includes(pendingRole)))setPendingRole(null)
  const switching=pendingRole!==null && roles.includes(pendingRole) && (viewer.operatingRole!==pendingRole || required)
  const select=async(next:OperatingRole)=>{
    setPendingRole(next)
    try { await choose({role:next}); navigate('/',{replace:true}); setOpen(false) }
    catch(error){setPendingRole(null);throw error}
  }
  let content:React.ReactNode=null
  if(!required&&!open&&!switching){
    const key=`${viewer.user?.id}:${role(viewer)}:${viewer.season?._id}`
    if(viewer.user?.role==='parent')content=<SetupEntryGate key={key} role={viewer.user?.role} userId={viewer.user?.id}><ParentRosterGate viewer={viewer}/></SetupEntryGate>
    else if(viewer.user?.role==='student')content=<SetupEntryGate key={key} role={viewer.user?.role} userId={viewer.user?.id}><LiveRoutes viewer={viewer}/></SetupEntryGate>
    else content=<StaffSetupGate key={key} userId={viewer.user?.id}><LiveRoutes viewer={viewer}/></StaffSetupGate>
  }
  return <RoleSwitchContext.Provider value={roles.length>1?()=>setOpen(true):null}>
    {content}
    {switching&&!open&&!required&&<p role="status" className="content">Switching role…</p>}
    <RoleChoice key={`${roles.join(':')}:${required}`} roles={roles} currentRole={viewer.operatingRole??'parent'} required={required} open={required||open} onClose={()=>setOpen(false)} onChoose={select} onSignOut={signOut}/>
  </RoleSwitchContext.Provider>
}
function SetupEntryGate({children,role,userId}:{children:React.ReactNode;role:string|undefined;userId:string|undefined}) {
  const getSummary=useMutation(api.setupWizard.summary)
  const signOut=useSignOut()
  const [ready,setReady]=useState(false)
  const [error,setError]=useState('')
  const [signOutError,setSignOutError]=useState('')
  const [signingOut,setSigningOut]=useState(false)
  const navigate=useNavigate(),location=useLocation(),checked=useRef(false)
  const exit=async()=>{setSignOutError('');setSigningOut(true);try{await signOut()}catch(error){setSignOutError(userFacingError(error, liveCopy.join.signOutFailed))}finally{setSigningOut(false)}}
  useEffect(()=>{
    if(checked.current)return
    checked.current=true
    void getSummary({}).then(summary=>{
      if(shouldRedirectToSetup({pathname:location.pathname,needsSetup:summary.students.some(student=>student.needsSetup),role}))navigate('/setup',{replace:true})
      setReady(true)
    }).catch(error=>setError(userFacingError(error, 'We could not check your setup information. Please reload to try again.')))
  },[getSummary,navigate,location.pathname,role,userId])
  if(error)return <div className="content"><p role="alert">{error}</p><div className="action-row"><Button onClick={()=>window.location.reload()}>Reload</Button><Button variant="outline" disabled={signingOut} onClick={()=>void exit()}>{liveCopy.settings.signOut}</Button></div>{signOutError&&<p role="alert">{signOutError}</p>}</div>
  if(!ready)return <div className="content"><p role="status">Checking setup information…</p></div>
  return children
}

type FamilyPaging = { status: 'LoadingFirstPage'|'LoadingMore'|'CanLoadMore'|'Exhausted'; onMore:()=>void }
function unavailableMessage(path:string) {
  if(path==='/setup')return 'Setup is for students and parents.'
  if(path==='/team'||path.startsWith('/team/')||path==='/adults'||path==='/season'||path==='/retention'||path===ASSISTANT_KEYS_PATH)return 'This page is for Coaches.'
  if(path==='/events/new'||path==='/enroll')return 'This page is for Coaches and Travel Leads.'
  if(path==='/events'||path.startsWith('/events/'))return 'Events are for students, parents, Coaches, and Travel Leads.'
  if(path==='/readiness'||path==='/reports'||path==='/fundraising'||path==='/withdrawals'||path==='/drivers'||path==='/permissions'||path==='/announcements')return 'This page is for Coaches and Travel Leads.'
  if(path==='/attendance')return 'Attendance is for students, parents, and Coaches.'
  if(path==='/finances')return 'Money is for students, parents, Coaches, and Travel Leads.'
  if(path==='/forms')return 'Permission forms are for parents.'
  if(path==='/profile')return 'Student profiles are for students and parents. Open Profile for your own details.'
  if(path==='/parents')return 'Parent connections are for students.'
  if(path==='/report')return 'This report is for Mentors.';
  if(path==='/invited')return 'Schedule is for Mentors and Travel Leads.'
  if(path==='/myprofile')return 'This profile is for Coaches, Mentors and Travel Leads.'
  return 'We could not find this page.'
}
const unavailableNextStep='Use the menu to open a page you can use, or return home.'
function ParentRosterGate({viewer}:{viewer:Viewer}) {
  const [attempt,setAttempt]=useState(0)
  return <ParentRosterBoundary key={`${viewer.user?.id}:${viewer.season?._id}:${attempt}`} onRetry={()=>setAttempt(value=>value+1)}><ParentRoutes viewer={viewer}/></ParentRosterBoundary>
}
/** Keeps a failing page inside the app shell so the menu stays and the message names the page, not the whole app. */
class PageBoundary extends Component<{children:React.ReactNode},{error:unknown;attempt:number}> {
  state={error:null as unknown,attempt:0}
  static getDerivedStateFromError(error:unknown){return{error}}
  render(){return this.state.error!==null?<div className="card"><p role="alert">{userFacingError(this.state.error, liveCopy.states.pageFailed, false)}</p><Button type="button" variant="outline" onClick={()=>this.setState(s=>({error:null,attempt:s.attempt+1}))}>{liveCopy.shell.retryFamily}</Button></div>:<Fragment key={this.state.attempt}>{this.props.children}</Fragment>}
}
class ParentRosterBoundary extends Component<{children:React.ReactNode;onRetry:()=>void},{error:unknown}> {
  state={error:null as unknown}
  static getDerivedStateFromError(error:unknown){return{error}}
  render(){return this.state.error!==null?<div className="content"><p role="alert">{userFacingError(this.state.error, liveCopy.shell.familyUnavailable, false)}</p><Button type="button" variant="outline" onClick={this.props.onRetry}>{liveCopy.shell.retryFamily}</Button></div>:this.props.children}
}
function ParentRoutes({viewer}:{viewer:Viewer}) {
  const linked=usePaginatedQuery(api.seasonFamilyLinks.currentSeasonPage,{}, {initialNumItems:20})
  return <LiveRoutes viewer={{...viewer,students:linked.results}} familyPaging={{status:linked.status,onMore:()=>linked.loadMore(20)}}/>
}
function ParentRosterPaging({status,onMore}:FamilyPaging) {
  if(status==='Exhausted')return null
  return <div className="student-switch">{status==='LoadingFirstPage'?<p role="status">{liveCopy.shell.loadingFamily}</p>:<><p role="status">{status==='LoadingMore'?liveCopy.shell.loadingMoreFamily:liveCopy.shell.moreFamilyAvailable}</p><Button type="button" variant="outline" disabled={status==='LoadingMore'} onClick={onMore}>{liveCopy.shell.moreFamily}</Button></>}</div>
}
function LiveRoutes({viewer,familyPaging}:{viewer:Viewer;familyPaging?:FamilyPaging}) {const location=useLocation();const [studentId,setStudentId]=useState<string|null>(null);const navigate=useNavigate();const r=role(viewer);const chosen=viewer.students.some(s=>s._id===studentId)?studentId:viewer.students[0]?._id??null;const path=location.pathname;if(path==='/readiness'&&(r==='coach'||r==='travelLead'))return <ReadinessReview/>;let body:React.ReactNode;if(familyPaging&&viewer.students.length===0&&familyPaging.status!=='Exhausted')body=<State>{familyPaging.status==='LoadingFirstPage'?liveCopy.shell.loadingFamily:familyPaging.status==='LoadingMore'?liveCopy.shell.loadingMoreFamily:liveCopy.shell.moreFamilyAvailable}</State>;else if(path==='/setup'&&(r==='student'||r==='parent'))body=<SetupWizard role={r} accountEmail={viewer.user?.email} onExit={()=>navigate('/')} />;else if(path==='/team'&&r==='travelLead')body=<Navigate to="/" replace/>;else if(path==='/')body=<Home viewer={viewer} studentId={chosen}/>;else if(path==='/team'&&r==='coach')body=<Roster viewer={viewer}/>;else if(/^\/team\/[^/]+$/.test(path)&&r==='coach')body=<CoachStudentRecord key={path} studentId={sid(path.split('/')[2])}/>;else if(path==='/report'&&r==='mentor')body=<MentorStudentReport/>;else if(path==='/invited'&&(r==='mentor'||(r==='travelLead'&&viewer.user?.role!=='coach')))body=<MentorInvitedEvents travelLead={r==='travelLead'}/>;else if(path==='/reports'&&(r==='coach'||r==='travelLead'))body=<TeamReports role={r} afterHeading={<TeamSpreadsheetsCard coach={r==='coach'}/>}/>;else if(path==='/myprofile'&&(r==='coach'||r==='mentor'||r==='travelLead'))body=<AdultProfile/>;else if(path==='/retention'&&r==='coach')body=<RetentionReview/>;else if(path===ASSISTANT_CONNECT_PATH)body=<ConnectApp/>;else if(path===ASSISTANT_KEYS_PATH&&r==='coach')body=<><Heading title={assistantKeysCopy.title} description={assistantKeysCopy.description}/><AssistantKeys/></>;else if(path==='/adults'&&r==='coach')body=<><Adults/><MentorSubteamsEditor/><ProfileCorrectionQueue/></>;else if(path.startsWith('/events/archive'))body=r==='coach'||r==='travelLead'?<ArchivedEvents eventId={path.split('/')[3]?eid(path.split('/')[3]):undefined}/>:<State>Past events are available to Coaches and Travel Leads only.</State>;else if(path==='/events'&&r!=='mentor')body=<EventList viewer={viewer} studentId={chosen}/>;else if(path==='/events'&&r==='mentor')body=<Navigate to="/" replace/>;else if(path==='/attendance'&&r==='coach')body=<AttendanceOperations/>;else if(path==='/attendance/report'&&(r==='student'||r==='parent'))body=chosen?<><Heading title={r==='parent'?attendanceReportCopy.titleParent(name(viewer.students.find(s=>s._id===chosen)!)):attendanceReportCopy.titleStudent} description={attendanceReportCopy.description}/><AttendanceReport key={chosen} studentId={sid(chosen)} parent={r==='parent'}/></>:<State>{liveCopy.states.noLinkedStudent}</State>;else if(path==='/attendance'&&(r==='student'||r==='parent'))body=chosen?<><Heading title={reportCopy.attendance} description={attendanceCopy.description}/><FamilyAttendanceBreakdown key={chosen} studentId={sid(chosen)}/></>:<State>{liveCopy.states.noLinkedStudent}</State>;else if(path.endsWith('/rooming')&&(r==='student'||r==='coach'||r==='travelLead'))body=<RoomViewBoundary key={path} eventId={path.split('/')[2]}><RoomOperations eventId={eid(path.split('/')[2])} mode={r==='student'?'student':'adult'}/></RoomViewBoundary>;else if(path==='/events/new'&&(r==='coach'||r==='travelLead'))body=<NewEvent viewer={viewer} studentId={chosen}/>;else if(path==='/events/new'&&r==='mentor')body=<NewEvent viewer={viewer} studentId={chosen} mentor/>;else if(path==='/events/new')body=<State>This page is for Coaches, Travel Leads and Mentors.</State>;else if(r==='mentor'&&/^\/events\/[^/]+$/.test(path))body=<MentorMeetingPage key={path} eventId={path.split('/')[2]}/>;else if(path.startsWith('/events/')&&r!=='mentor')body=<EventAccessBoundary key={`${path}:${r}`}><EventPage eventId={path.split('/')[2]} viewer={viewer} studentId={chosen}/></EventAccessBoundary>;else if(isVolunteerListPath(path)&&(r==='coach'||r==='travelLead'))body=<VolunteerListRoutes path={path}/>;else if(path==='/fundraising'&&(r==='coach'||r==='travelLead'))body=<Fundraising/>;else if(path==='/money-tools'&&(r==='coach'||r==='travelLead'))body=<MoneyTools viewer={viewer}/>;else if(path==='/finances'&&(r==='coach'||r==='travelLead'))body=<AdminFinance viewer={viewer}/>;else if(path==='/finances'&&(r==='student'||r==='parent'))body=<FinancePage studentId={chosen}/>;else if(path==='/profile'&&(r==='student'||r==='parent'))body=<Profile studentId={chosen} role={viewer.user?.role==='parent'?'parent':'student'} accountEmail={viewer.user?.email}/>;else if(path==='/parents'&&r==='student')body=<StudentParents student={viewer.students.find(s=>s._id===chosen)?{_id:chosen!,name:name(viewer.students.find(s=>s._id===chosen)!)}:null}/>;else if(path==='/enroll'&&(r==='coach'||r==='travelLead'))body=<JoinPage viewer={viewer}/>;else if(path==='/withdrawals'&&(r==='coach'||r==='travelLead'))body=<><Heading title={liveCopy.shell.withdrawalTitle} description={liveCopy.shell.withdrawalDescription}/><WithdrawalQueue coach={viewer.user?.role==='coach'}/></>;else if(path==='/announcements'&&(r==='coach'||r==='travelLead'))body=<><Heading title={announcementsCopy.title} description={announcementsCopy.description}/><Announcements coach={r==='coach'}/></>;else if(path==='/drivers'&&(r==='coach'||r==='travelLead'))body=<><DriversPage/>{r==='coach'&&<details><summary>More options</summary><DriverOwnerReconciliation/></details>}</>;else if(path==='/forms'&&r==='parent')body=<ParentPermissionWorkflow key={chosen??'none'} studentId={chosen?sid(chosen):null}/>;else if(path==='/permissions'&&(r==='coach'||r==='travelLead'))body=<OperatorPermissionWorkflow/>;else if(path==='/season'&&r==='coach')body=<SeasonAdministration/>;else if(path==='/inbox')body=<><Heading title={notificationsCopy.inbox.title} description={notificationsCopy.inbox.description}/><Inbox/></>;else if(path==='/settings')body=<><Settings viewer={viewer}/>{r==='coach'&&<><FirstInvitationSettings/><FamilyLinkMaintenance/></>}</>;else body=<><Heading title={menu[r].find(x=>x[1]===path)?.[0]??liveCopy.states.pageUnavailable}/><div className="card"><p>{unavailableMessage(path)} {unavailableNextStep}</p><Link to="/">{liveCopy.states.returnHome}</Link></div></>;return <SeasonContext.Provider value={viewer.season?.name??liveCopy.states.currentSeason}><AppShell viewer={viewer} role={r} profileLabel={r==='parent'?(()=>{const s=viewer.students.find(x=>x._id===chosen);return s?`${s.preferredName||s.legalName}’s profile`:undefined})():undefined} familyContext={path!=='/setup'&&<>{familyPaging&&<ParentRosterPaging status={familyPaging.status} onMore={familyPaging.onMore}/>}{viewer.students.length>1&&<div className="student-switch" role="group" aria-label={liveCopy.shell.chooseStudent}>{viewer.students.map(s=><button key={s._id} className={chosen===s._id?'selected':''} aria-pressed={chosen===s._id} onClick={()=>setStudentId(s._id)}>{name(s)}</button>)}</div>}{viewer.user?.role==='parent'&&chosen&&<p className="viewing" role="status">{liveCopy.shell.viewing} {name(viewer.students.find(s=>s._id===chosen)!)}</p>}</>}><PageBoundary key={`${path}:${chosen??""}`}>{body}</PageBoundary></AppShell></SeasonContext.Provider>}
