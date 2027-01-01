import { ArchivedEvents, EventAccessBoundary } from "./ArchivedEvents"
import { RoleChoice, RoleSwitchContext, type OperatingRole } from "./RoleChoice"
import { onsiteLocation, transportationOptions } from '../convex/lib/transportation'
import { eventLocation, hasTravel, onsiteTravel, transportationLabel, virtualPlace } from './lib/event-place'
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
import { eventDraftIssue } from './lib/new-event-validation'
import { chicagoDisplayTime, chicagoInputTime, parseChicagoInput } from './lib/chicago-time'
import { eventSchedule } from './lib/event-schedule'
import { EventPageSignup } from './features/event-signup/EventPageSignup'
import { MySignupExtras } from './features/event-signup/MySignupExtras'
import { ParentShifts } from './features/event-signup/ParentShifts'
import { eventWindow, shiftLimits, shiftLimitsIssue } from './features/event-setup/shift-plan'
import { eventSetupCopy } from './copy/event-setup-copy'
import { QuestionsStep, RequirementsStep, SkipButton, SlotsStep } from './features/event-setup/NewEventSteps'
import { NewEventReview, type ReviewRow } from './features/event-setup/NewEventReview'
import { NewEventHelpStep } from './features/volunteer/staff/NewEventHelpStep'
import { jobArgs, jobIssue, jobSummary, type JobDraft } from './features/volunteer/staff/logic'
import { volunteerStaffCopy } from './features/volunteer/staff/copy'
import { TeamMeetingButton } from './features/event-setup/TeamMeetingSheet'
import { readPrefill } from './features/event-setup/team-meeting'
import { useMentorModeLists } from './features/event-setup/mentor-mode-lists'
import { EventsMoreMenu } from './features/event-setup/EventsMoreMenu'
import setupStyles from './features/event-setup/EventSetup.module.css'
import { shiftReviewText, reviewDetails, extrasIssue, extrasIssues, withoutInvalid, questionArgs, requirementArgs, shiftArgs, type DraftQuestion, type DraftRequirement, type DraftShift } from './features/event-setup/new-event-extras'
import { CoachStudentRecord } from './CoachStudentRecord'
import { AudiencePicker, WherePicker, MentorInvitePicker, RepeatPicker, audienceCopy, audienceIssue, defaultAudience, defaultMentorInvite, mentorInviteIssue, needsPermissionForm, repeatIssue, repeatPreview, repeatSummary, whereFields, whereOf, type AudienceValue, type LocationType, type MentorInviteValue, type PickerIssue, type RepeatValue } from './features/event-setup/audience'
import { audienceCreateArgs, capacityApplies, mentorMeetingCreateArgs, mentorMeetingEventArgs, mentorReviewText, whoCopy, whoReviewText, whoSignupMode, type WhoChoice } from './features/event-setup/event-audience-wiring'
import { seriesBlocker, useCreateSeries } from './features/event-setup/series-support'
import { calendarChoiceArg, calendarChoiceCopy, calendarOffDay, calendarReviewText, dateTimeBounds, defaultCalendarChoice, eventTypeDefaults, isLinkedCalendar, newEventStepOrder, newEventWizardCopy, serverProblemStep, shownStep, stepChecks, EXTRAS_STEP, VOLUNTEER_STEP, initialRepeat, repeatOnBasics } from './features/event-setup/new-event-defaults'
import { MentorInvitedEvents } from './features/mentor-invites/MentorInvitedEvents'
import { eventMentorsCopy } from './features/mentor-invites/copy'
import { MentorHome, TravelLeadSchedule } from './features/mentor-home/MentorHome'
import { MentorMeetingPage, MentorPlans } from './features/mentor-home/MentorMeetingPage'
import { mentorHomeCopy } from './copy/mentor-home-copy'
import { MentorSubteamsEditor } from './MentorSubteamsEditor'
import { inRosterGroup, rosterGroupOptions } from './lib/roster-filter'
import { StudentGroupsEditor, leadershipLabel, secondaryLabel, studentGroupsCopy, studentGroupsKnown, studentGroupsSummary } from './StudentGroups'
import type { FunctionArgs } from 'convex/server'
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
import { useAction, useMutation, useQuery, usePaginatedQuery } from 'convex/react'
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
type CalendarCandidate = { id:string; title:string; location:string; startsAt:number; endsAt:number; recurring:boolean; allDay:boolean }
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
const mCreateEvent=api.admin.createEvent
const sid=(id:string)=>id as Id<'students'>
const eid=(id:string)=>id as Id<'events'>

const money=(n:number)=> (n/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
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
function EventList({viewer,studentId,staffCounts=true}:{viewer:Viewer;studentId:string|null;staffCounts?:boolean}){const location=useLocation();const restoredFocus=useRef(false);const family=viewer.user?.role==='student'||viewer.user?.role==='parent';const{pages,rows}=useEventListRows(viewer.user?.role,viewer.user?.role==='parent'&&studentId?sid(studentId):null);const loaded=rows!==undefined;useEffect(()=>{if(loaded&&location.pathname==='/events'&&location.state?.focusNewEvent&&!restoredFocus.current){document.getElementById('new-event-link')?.focus();restoredFocus.current=true}},[loaded,location.pathname,location.state]);const showSignup=family&&(pages.state==='ready'||viewer.user?.role==='student');if(!rows)return <State>{liveCopy.states.loadingEvents}</State>;return <><Heading title={liveCopy.events.title} description={liveCopy.events.description}/>{(viewer.user?.role==='coach'||viewer.user?.travelLead)&&<p className="action-row"><Link id="new-event-link" className="button button-primary" to="/events/new">{liveCopy.events.newEvent}</Link><TeamMeetingButton isCoach={viewer.user?.role==='coach'} seasonYear={viewer.season?.year??null}/><Link className="button button-outline" to="/events/archive">Past events</Link>{viewer.user?.role==='coach'&&<EventsMoreMenu/>}</p>}{role(viewer)==='coach'&&<CalendarSyncAlert/>}<StaffEventCounts enabled={staffCounts&&(viewer.user?.role==='coach'||!!viewer.user?.travelLead)} eventIds={rows.filter(row=>!('cancelled' in row.event&&row.event.cancelled)).map(row=>row.event._id)}>{counts=><StaffWaitingSignups enabled={staffCounts&&(viewer.user?.role==='coach'||!!viewer.user?.travelLead)} eventIds={rows.map(row=>row.event._id)}>{waiting=><EventListSections rows={rows} moreToLoad={pages.state==='ready'&&(pages.more||pages.moreFailed)} types={eventTypeOrder} sectionTitle={type=>eventSectionTitle[type as EventType]} renderSeriesExtras={x=><><EventBadges event={x.event}/><MentorMeetingTag createdBy={'createdBy' in x?x.createdBy:null}/></>} renderCard={x=><Box key={x.event._id}><span className="eyebrow">{eventTypeLabel(x.event.type)}</span><h3><EventTitleLink eventId={x.event._id} name={x.event.name}/></h3><EventBadges event={x.event}/><MentorMeetingTag createdBy={'createdBy' in x?x.createdBy:null}/>{'cancelled' in x.event&&x.event.cancelled&&<span className="badge badge-open">Canceled</span>}<p>{eventSchedule(x.event)}</p>{!noTravelYet(x.event)&&<p className="muted">{eventLocation(x.event)}{'travel' in x.event && x.event.travel && hasTravel(x.event) ? <> · {transportationLabel(x.event.travel)}</> : null}</p>}{showSignup&&(x.participation||!noSignups(x.event))&&<p><span className="badge badge-pending">{participation(x.participation)}</span></p>}{waitingLine(waiting.get(x.event._id))&&<p>{waitingLine(waiting.get(x.event._id))}</p>}{(viewer.user?.role==='coach'||viewer.user?.travelLead)&&eventCountLine(counts,x.event._id)&&<p>{eventCountLine(counts,x.event._id)}</p>}<Link className="button button-outline" to={`/events/${x.event._id}`} aria-label={viewEventLabel(liveCopy.events.viewEvent,x.event.name)}>{liveCopy.events.viewEvent}</Link></Box>}/>}</StaffWaitingSignups>}</StaffEventCounts>{pages.state==='ready'&&<EventsMore pages={pages} staff={!family}/>}</>}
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
function NewEvent({viewer,studentId,mentor=false}:{viewer:Viewer;studentId:string|null;mentor?:boolean}){const create=useMutation(mCreateEvent);const createMeeting=useMutation(api.mentorMeetings.createMeeting);const findCalendar=useAction(api.eventCalendar.candidates);const navigate=useNavigate();const location=useLocation();const routeState=useLocation().state;
// "More options" on the Team meeting sheet opens this wizard with its answers filled in (router state, read once).
const [prefill]=useState(()=>readPrefill(routeState));
const [step,setStep]=useState(0),[name,setName]=useState(prefill?.name??''),[type,setType]=useState<EventType>(mentor?'Team':prefill?.type??'Competition'),[onsite,setOnsite]=useState(mentor||prefill?.where==='shop'),[start,setStart]=useState(prefill?.start??''),[end,setEnd]=useState(prefill?.end??''),[destination,setDestination]=useState(''),[capacity,setCapacity]=useState(''),[fee,setFee]=useState('0'),[permission,setPermission]=useState(!prefill&&!mentor),[first,setFirst]=useState(!prefill&&!mentor),[mediaSupportRequested,setMediaSupportRequested]=useState(false),[isOutreach,setIsOutreach]=useState(false),[calendarChoice,setCalendarChoice]=useState<string>(()=>prefill?.addToCalendar!==undefined&&!initialRepeat(prefill.repeat).repeats?(prefill.addToCalendar?'create':'none'):defaultCalendarChoice(mentor?'Team':prefill?.type??'Competition',initialRepeat(prefill?.repeat).repeats,parseChicagoInput(prefill?.start??''),viewer.season?.year??null)),[calendarCandidates,setCalendarCandidates]=useState<CalendarCandidate[]>([]),[calendarError,setCalendarError]=useState<string|null>(null),[calendarLoading,setCalendarLoading]=useState(false),[travel,setTravel]=useState(''),[overnight,setOvernight]=useState(false),[rooming,setRooming]=useState(false),[roomDeadline,setRoomDeadline]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);const labels=[...eventCopy.steps,...eventSetupCopy.newEventSteps.labels,newEventWizardCopy.extras,volunteerStaffCopy.newEvent.heading];
const [invalidField,setInvalidField]=useState<string|null>(null);
const [shifts,setShifts]=useState(false),[maxShifts,setMaxShifts]=useState('1'),[minShifts,setMinShifts]=useState('1'),[slotList,setSlotList]=useState<DraftShift[]>([]),[questionList,setQuestionList]=useState<DraftQuestion[]>([]),[requirementList,setRequirementList]=useState<DraftRequirement[]>([]);
// "Help needed from families" (optional last step): volunteer jobs added once the event exists. Not for Mentor meetings, repeating events or Mentors-only events.
const [jobDrafts,setJobDrafts]=useState<JobDraft[]>([]),[helpAsked,setHelpAsked]=useState(false);const addEventJob=useMutation(api.volunteerStaff.addEventJob);
// Only a Coach may assign the Travel Team or Whole Team automatically; Travel Leads create Open Registration events.
const isCoach=viewer.user?.role==='coach';
// Who's going: the Coach's one-tap Travel Team, or the audience picker (Everyone, subteams, specific students or mentors only).
const [travelTeam,setTravelTeam]=useState(isCoach&&!prefill),[audience,setAudience]=useState<AudienceValue>(()=>prefill?.audience??defaultAudience()),[mentorInvite,setMentorInvite]=useState<MentorInviteValue>(defaultMentorInvite),[locationType,setLocationType]=useState<LocationType>(prefill?whereFields(prefill.where).locationType:'inPerson'),[repeat,setRepeat]=useState<RepeatValue>(()=>initialRepeat(prefill?.repeat));
// A Team meeting (every role) asks "One time or repeating?" right on Basics, one time by default; other events keep Repeat
// under "More" with Team Calendar. More opens by itself for a prefilled repeating meeting or a problem inside it.
const [moreOpen,setMoreOpen]=useState(!!prefill?.repeat.repeats);
// A Team meeting skips Extras (questions, things to do, forms, fee) until the Coach asks for it from Review.
const [extrasAsked,setExtrasAsked]=useState(false),[extrasSections,setExtrasSections]=useState<Record<string,boolean>>({});
// Answers the Coach changed by hand; choosing another type only resets the untouched ones to that type's defaults.
const [touched,setTouched]=useState<ReadonlySet<string>>(()=>new Set(prefill?.addToCalendar!==undefined?['calendar']:[])),touch=(key:string)=>setTouched(prior=>prior.has(key)?prior:new Set(prior).add(key));
const [confirmDiscard,setConfirmDiscard]=useState(false);
// Team Calendar default for a type, repeat and start ("YYYY-MM-DDTHH:MM"): a one-time Team meeting on a Required weekday
// starts off it (defaultCalendarChoice). Re-applied when they change, until the choice is changed by hand ('calendar' touched).
const seasonYear=viewer.season?.year??null,calendarDefault=(t:EventType,repeats:boolean,startInput:string)=>defaultCalendarChoice(t,repeats,parseChicagoInput(startInput),seasonYear);
// A Mentor's one-time meeting may get its own Team Calendar entry (checked by default); repeating meetings never do.
const mentorOnCalendar=mentor&&!repeat.repeats&&calendarChoice==='create';
const who:WhoChoice={travelTeam,audience,mentors:mentorInvite},mode=whoSignupMode(who),virtual=locationType==='virtual',noTravel=onsite||virtual,linked=isLinkedCalendar(calendarChoice),where=whereOf(locationType,onsite),team=type==='Team';
// A Mentor reads students from the Mentor report and can't use the Coach roster or connect existing Team Calendar entries. The Mentor list is
// read without throwing: while it is unavailable to Mentors, they invite by subteam only (see mentorInvitesAvailable).
const staffMentorOptions=useQuery(api.studentSubteams.listMentorsForInvite,mentor?'skip':{});
const mentorModeLists=useMentorModeLists(mentor,audience.kind==='students');
const mentorInvitesAvailable=!mentor||Array.isArray(mentorModeLists.mentors);
const mentorOptions=(mentor?(Array.isArray(mentorModeLists.mentors)?mentorModeLists.mentors as NonNullable<typeof staffMentorOptions>:[]):staffMentorOptions)??[];
const roster=useQuery(qRoster,mentor?'skip':{}) as Student[]|undefined;
const mentorStudents=Array.isArray(mentorModeLists.students)?(mentorModeLists.students as {student:Student}[]).map(row=>row.student):undefined;
const audienceStudents=((mentor?mentorStudents:roster)??[]).filter(s=>s.active!==false).map(s=>({id:s._id,name:s.legalName||s.preferredName||'Student',subteam:s.subteam}));
// A repeating event is saved as an event series (convex/eventSeries.ts) instead of a single event.
const createSeries=useCreateSeries(),startDate=start.slice(0,10);
const whoIssue=(at?:number)=>{if(at!==undefined&&at!==1)return null;if(mentor&&!mentorInvitesAvailable&&audience.kind==='mentors')return {step:1,field:'event-mentors-mentors',message:mentorHomeCopy.wizard.mentorsOnlyUnavailable};const picked=travelTeam?null:audienceIssue(audience,isCoach);if(picked)return {step:1,field:`event-audience-${picked.field}`,message:picked.message};const mentorsIssue=mentorInviteIssue(mentorInvite,mentorOptions,travelTeam?defaultAudience():audience);return mentorsIssue?{step:1,field:`event-mentors-${mentorsIssue.field}`,message:mentorsIssue.message}:null};
const repeatStepIssue=(at?:number)=>{if(at!==undefined&&at!==0)return null;const issue=repeatIssue(startDate,repeat);return issue?{step:0,field:issue.field==='start'?'event-start':`event-repeat-${issue.field}`,message:issue.message}:null};
const pickerIssue=(prefix:string):PickerIssue|null=>invalidField?.startsWith(`${prefix}-`)&&error?{field:invalidField.slice(prefix.length+1),message:error}:null;
// Each type has starting answers (eventTypeDefaults): Team meetings are at the shop for Everyone with no forms (and, when
// one time, their own Team Calendar entry: defaultCalendarChoice); Fundraisers are at the shop with open signup. Answers changed by hand are kept when the type changes.
// Fundraisers also get no fee and suggested shifts the first time Fundraiser is chosen.
const fundraiserDefaulted=useRef(false);
const clearDestinationIssue=()=>{if(invalidField==='event-destination'){setError('');setInvalidField(null)}};
const chooseType=(next:EventType)=>{setType(next);const d=eventTypeDefaults(next,isCoach);if(!touched.has('onsite')&&!virtual){setOnsite(d.onsite);if(d.onsite)clearDestinationIssue()}if(!touched.has('who')){setTravelTeam(d.travelTeam);setAudience(defaultAudience())}if(!touched.has('permission'))setPermission(d.permission);if(!touched.has('first'))setFirst(d.first);if(!touched.has('calendar')&&!linked)setCalendarChoice(calendarDefault(next,repeat.repeats,start));if(next==='Fundraiser'&&!fundraiserDefaulted.current){fundraiserDefaulted.current=true;setFee('0');setShifts(true)}};
// Steps 6-8 (Time slots, Signup questions, Things students must do) follow Who's going; Time slots only when students pick shifts, and on-site events skip Travel.
const helpAvailable=!mentor&&!repeat.repeats&&(travelTeam||audience.kind!=='mentors'),helpJobs=helpAvailable?jobDrafts:[];
const helpIssueText=()=>{for(const [i,job] of helpJobs.entries()){const found=jobIssue(job,Date.now());if(found)return helpJobs.length>1?`Job ${i+1}: ${found}`:found}return ''};
const stepOrder=newEventStepOrder({shifts:shifts&&!mentor,noTravel:noTravel||mentor,team,extras:!mentor&&(extrasAsked||step===EXTRAS_STEP),volunteers:helpAvailable&&(!team||helpAsked||step===VOLUNTEER_STEP)}),stepPosition=Math.max(0,stepOrder.indexOf(step));
const goToStep=(at:number)=>{const shown=shownStep(at);if(shown===EXTRAS_STEP)setExtrasAsked(true);setStep(shown)};
// "Step X of N": on Basics N follows the type and place answers live (they decide how many steps follow, so a frozen 6 would turn into 3); on later steps N comes from the answers so far but is only recalculated when the Coach moves to another step, so it
// never jumps while they are answering (for example 8 to 7 when a Team meeting turns on "At our shop").
// A Team meeting's Extras is optional: it is not counted, so opening it from Review never renumbers the steps.
const optionalExtras=team&&(step===EXTRAS_STEP||step===VOLUNTEER_STEP),countedOrder=team?stepOrder.filter(at=>at!==EXTRAS_STEP&&at!==VOLUNTEER_STEP):stepOrder;
const countPosition=Math.max(0,countedOrder.indexOf(optionalExtras?stepOrder.slice(0,stepPosition).reverse().find(at=>countedOrder.includes(at))??0:step));
const [shownTotal,setShownTotal]=useState({step,total:countedOrder.length});if(shownTotal.step!==step)setShownTotal({step,total:countedOrder.length});const stepTotal=Math.max(step===0||shownTotal.step!==step?countedOrder.length:shownTotal.total,countPosition+1);
const shiftIssue=(at?:number)=>{if(!shifts||(at!==undefined&&at!==6))return null;const issue=shiftLimitsIssue(minShifts,maxShifts);return issue?{step:6,field:`event-${issue.field}-shifts`,message:issue.message}:null};
const separateDraft=useRef<{name:string;start:string;end:string;destination:string}|null>(null);
const selectCalendarChoice=(choice:string)=>{if(!isLinkedCalendar(choice)){if(separateDraft.current){setName(separateDraft.current.name);setStart(separateDraft.current.start);setEnd(separateDraft.current.end);setDestination(separateDraft.current.destination);separateDraft.current=null}setCalendarChoice(choice);return}const candidate=calendarCandidates.find(item=>item.id===choice);if(!candidate)return;if(!separateDraft.current)separateDraft.current={name,start,end,destination};setName(candidate.title);setStart(chicagoInputTime(candidate.startsAt));setEnd(chicagoInputTime(candidate.endsAt));setDestination(candidate.location);setCalendarChoice(choice)};
// Repeating meetings can't connect one existing Calendar entry; they get their own series or stay off Team Calendar.
const changeRepeat=(next:RepeatValue)=>{setRepeat(next);if(next.repeats&&linked)selectCalendarChoice(calendarDefault(type,true,start));else if(!touched.has('calendar')&&!linked)setCalendarChoice(calendarDefault(type,next.repeats,start))};
const details=reviewDetails({shifts:slotList,questions:questionList,requirements:requirementList});
// Virtual events skip the destination and Travel checks the same way on-site events do.
// A Mentor meeting has no travel step: "Somewhere else" still needs a place, but never transportation.
const draft={name,start,end,destination,calendarChoice,mode,capacity:mentor?'':capacity,fee,travel:mentor?'None':travel,overnight,rooming,roomDeadline,onsite:noTravel};
const startMs=parseChicagoInput(start),endMs=parseChicagoInput(end);
// Why a one-time Team meeting is off Team Calendar: its Required weekday (shown under the Team Calendar choice).
const calendarOff=!repeat.repeats&&calendarChoice==='none'?calendarOffDay(type,startMs,seasonYear):null;
const extrasDraft={shiftsOn:shifts,shifts:slotList,questions:questionList,requirements:requirementList,event:{startsAt:startMs,endsAt:endMs}};
useEffect(()=>{if(mentor)return;if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs){setCalendarCandidates([]);setCalendarError(null);setCalendarLoading(false);setCalendarChoice(choice=>isLinkedCalendar(choice)?'create':choice);return}let cancelled=false;setCalendarLoading(true);setCalendarError(null);const timer=window.setTimeout(()=>{void findCalendar({startsAt:startMs,endsAt:endMs}).then(result=>{if(cancelled)return;setCalendarCandidates(result.items);setCalendarError(result.error)}).catch(cause=>{if(cancelled)return;setCalendarError(userFacingError(cause, newEventWizardCopy.calendarError))}).finally(()=>{if(!cancelled)setCalendarLoading(false)})},350);return()=>{cancelled=true;window.clearTimeout(timer)}},[findCalendar,startMs,endMs,mentor]);
// Skip on Extras drops only the unfinished signup questions and things students must do; finished ones stay.
const skipped=(at:number)=>{if(at===EXTRAS_STEP){const q=withoutInvalid(extrasDraft,7),r=withoutInvalid(extrasDraft,8);return {shifts:extrasDraft.shifts,questions:q.questions,requirements:r.requirements,removed:q.removed+r.removed}}return at===6||at===7||at===8?withoutInvalid(extrasDraft,at):null};
const skipStep=()=>{const kept=skipped(step);if(kept){if(kept.removed>0){setSlotList([...kept.shifts]);setQuestionList([...kept.questions]);setRequirementList([...kept.requirements])}}setError('');setInvalidField(null);setStep(stepOrder[stepPosition+1]??5)};
const reveal=(id:string)=>{const el=document.getElementById(id);if(!el)return;el.focus();el.scrollIntoView?.({block:'center'})};
const skipCount=skipped(step)?.removed??0;
useEffect(()=>{if(invalidField)reveal(invalidField)},[invalidField,step]);
const issueAt=(at?:number)=>eventDraftIssue(draft,at)??repeatStepIssue(at)??whoIssue(at)??shiftIssue(at)??extrasIssue(extrasDraft,at);
const validate=(at?:number)=>{const issue=at===undefined?issueAt():stepChecks(at).reduce<ReturnType<typeof issueAt>>((found,check)=>found??issueAt(check),null);if(issue){setError(issue.message);goToStep(issue.step);setInvalidField(issue.field);reveal(issue.field);return false}setError('');setInvalidField(null);return true};
// A Basics problem (name, start, end) clears as soon as that field is fixed, not only on the next Continue.
const clearFixedBasics=(next:Partial<typeof draft>)=>{if(invalidField!=='event-name'&&invalidField!=='event-start'&&invalidField!=='event-end')return;if(eventDraftIssue({...draft,...next},0)?.field!==invalidField){setError('');setInvalidField(null)}};
const updateEventDate=(field:'start'|'end',value:string)=>{if(linked||(field==='start'&&!touched.has('calendar')))setCalendarChoice(calendarDefault(type,repeat.repeats,field==='start'?value:start));if(linked)separateDraft.current=null;if(field==='start')setStart(value);else setEnd(value);clearFixedBasics(field==='start'?{start:value}:{end:value})};
const submitMentor=async()=>{if(!validate())return;setError('');const startsAt=parseChicagoInput(start),endsAt=parseChicagoInput(end);setBusy(true);try{const meeting={name,startsAt,endsAt,where,destination,audience,inviteSubteamMentors:mentorInvite.includeSubteamMentors,mentorIds:mentorInvite.mentorIds.filter(id=>mentorOptions.some(option=>option.id===id)),addToCalendar:mentorOnCalendar};const id=repeat.repeats?await createSeries(mentorMeetingEventArgs(meeting),repeat,start):await createMeeting(mentorMeetingCreateArgs(meeting));toast.success(repeat.repeats?mentorHomeCopy.wizard.seriesCreated:mentorHomeCopy.wizard.created);navigate(id?`/events/${id}`:'/')}catch(err){const message=userFacingError(err);setError(message);const problem=serverProblemStep(message);if(problem&&stepOrder.includes(problem.step)){goToStep(problem.step);setInvalidField(problem.field)}}finally{setBusy(false)}};
const addHelpJobs=async(eventId:Id<'events'>,jobs:JobDraft[])=>{const failed:string[]=[];for(const job of jobs){try{await addEventJob({eventId,...jobArgs(job)})}catch{failed.push(job.title.trim())}}if(failed.length)toast.warning(failed.length===1?volunteerStaffCopy.newEvent.createdWithoutJobs(failed[0]):volunteerStaffCopy.newEvent.createdWithoutSeveral(failed.length))};
const skipHelp=()=>{setJobDrafts([]);setError('');setInvalidField(null);setStep(stepOrder[stepPosition+1]??5)};
const submit=async()=>{if(mentor){await submitMentor();return}if(!validate())return;setError('');{const found=helpIssueText();if(found){setError(found);goToStep(VOLUNTEER_STEP);return}}const startsAt=parseChicagoInput(start),endsAt=parseChicagoInput(end);const feeCents=Math.round(Number(fee)*100),limits=shiftLimits(minShifts,maxShifts);if(!name.trim()||(!linked&&!noTravel&&!destination.trim())||(!noTravel&&!travel.trim())||!Number.isFinite(startsAt)||!Number.isFinite(endsAt)||endsAt<startsAt){setError(eventCopy.errors.required);return}if(!Number.isSafeInteger(feeCents)||feeCents<0){setError(eventCopy.errors.fee);return}if(linked&&!calendarCandidates.some(item=>item.id===calendarChoice)){setError('Choose an available Calendar event, create a separate entry, or leave it off Team Calendar.');return}const seriesProblem=repeat.repeats?seriesBlocker({travelTeam,hasExtras:shifts||slotList.length>0||questionList.length>0||requirementList.length>0,linksCalendar:linked}):null;if(seriesProblem){setError(seriesProblem);return}setBusy(true);try{const args:FunctionArgs<typeof mCreateEvent>={name:name.trim(),type,startsAt,endsAt,destination:onsite?onsiteLocation:virtual?virtualPlace:destination.trim(),travel:onsite?onsiteLocation:virtual?'None':travel.trim(),overnight:!noTravel&&overnight,roomingEnabled:!noTravel&&overnight&&rooming,...(!noTravel&&overnight&&rooming&&roomDeadline?{roomDeadline:parseChicagoInput(roomDeadline)}:{}),...(onsite&&!virtual?{onsite:true}:{}),feeCents,...audienceCreateArgs(who,mentorOptions,locationType),...(capacityApplies(who)&&capacity?{capacity:Number(capacity)}:{}),allowWithdrawal:mode!=='assigned',permissionRequired:needsPermissionForm(locationType,permission),firstRequired:type==='Competition'||first,requirements:requirementArgs(requirementList),...(questionList.length?{questions:questionArgs(questionList)}:{}),mediaSupportRequested,...(isOutreach?{isOutreach:true}:{}),...(shifts?{shiftsEnabled:true,...(slotList.length?{shifts:shiftArgs(slotList)}:{}),...(limits.max!==null?{maxShiftsPerStudent:limits.max}:{}),...(limits.min!==null?{minShiftsPerStudent:limits.min}:{})}:{}),calendarChoice:calendarChoiceArg(calendarChoice)};const id=repeat.repeats?await createSeries(args,repeat,start):await create(args);if(id&&helpJobs.length)await addHelpJobs(id as Id<'events'>,helpJobs);navigate(id?`/events/${id}`:'/events')}catch(err){const message=userFacingError(err);setError(message);const problem=serverProblemStep(message);if(problem&&(stepOrder.includes(problem.step)||shownStep(problem.step)===EXTRAS_STEP)){goToStep(problem.step);setInvalidField(problem.field)}}finally{setBusy(false)}};
const dirty=!!(name.trim()||start||end||destination.trim()||capacity.trim()||travel||roomDeadline||fee!=='0'||overnight||mediaSupportRequested||isOutreach||slotList.length||questionList.length||requirementList.length||jobDrafts.length||repeat.repeats||mentorInvite.mentorIds.length||type!==(mentor?'Team':'Competition')||locationType!=='inPerson'||touched.size);
// Extras sections stay closed until opened, except the one holding a problem (and Forms for non-Team events).
const extrasForced=invalidField?.startsWith('new-event-question')?'questions':invalidField?.startsWith('new-event-requirement')?'requirements':null;
const extrasOpen=(key:string,openByDefault:boolean)=>extrasForced===key||(extrasSections[key]??openByDefault);
const typeDefaults=eventTypeDefaults(type,isCoach),formsChosen=[...(!virtual&&permission?[eventCopy.fields.permission]:[]),...(type==='Competition'||first?[eventCopy.fields.first]:[]),...(mediaSupportRequested?[newEventWizardCopy.media]:[]),...(isOutreach?[operationsCopy.event.outreachEvent]:[])],formsSummary=formsChosen.join(' · ');
const linkedCandidate=linked?calendarCandidates.find(item=>item.id===calendarChoice):undefined;
const mentorInviteReview=mentorInvitesAvailable?mentorReviewText(who,mentorOptions):audience.kind==='subteams'&&mentorInvite.includeSubteamMentors?mentorHomeCopy.wizard.invitesBySubteam:whoCopy.noMentors;
const mentorReviewKeys=new Set(['event','type','dates','repeat','where','who','mentors','calendar']);
const allReviewRows:ReviewRow[]=[
  {key:'event',label:eventCopy.review.event,value:linkedCandidate?.title??name,changed:true},
  {key:'type',label:eventCopy.review.type,value:eventTypeLabel(type),changed:true},
  {key:'dates',label:eventCopy.review.dates,value:linkedCandidate?eventWindow(linkedCandidate):Number.isFinite(startMs)&&Number.isFinite(endMs)?eventWindow({startsAt:startMs,endsAt:endMs}):eventCopy.review.notEntered,changed:true},
  {key:'repeat',label:audienceCopy.repeat.legend,value:repeat.repeats?`${repeatSummary(repeat)} · ${audienceCopy.repeat.total(repeatPreview(startDate,repeat).total,repeatPreview(startDate,repeat).capped)}`:team?audienceCopy.repeat.meeting.none:audienceCopy.repeat.none,changed:repeat.repeats},
  {key:'where',label:audienceCopy.location.legend,value:where==='elsewhere'?(linked?linkedCandidate?.location||'No location listed':destination)||eventCopy.review.notEntered:where==='shop'?`${audienceCopy.location.shop.label} · ${audienceCopy.location.shop.helper}`:virtualPlace,changed:where==='elsewhere'||where!==(typeDefaults.onsite?'shop':'elsewhere')},
  {key:'who',label:eventCopy.review.audience,value:whoReviewText(who),changed:true},
  {key:'mentors',label:'Mentors',value:mentorInviteReview,changed:mentorInviteReview!==whoCopy.noMentors},
  {key:'calendar',label:newEventWizardCopy.moreCalendar,value:linked?<>{calendarReviewText(calendarChoice)}<span className={newEventStyles.note} style={{display:'block'}}>{calendarChoiceCopy.linkNote}</span></>:calendarReviewText(calendarChoice),changed:true},
  {key:'fee',label:eventCopy.review.fee,value:money(Math.round(Number(fee||0)*100)),changed:Number(fee||0)!==0},
  ...(capacityApplies(who)&&capacity.trim()?[{key:'capacity',label:eventCopy.review.capacity,value:capacity.trim(),changed:true}]:[]),
  {key:'forms',label:newEventWizardCopy.extrasForms,value:formsSummary||eventCopy.review.notEnabled,changed:(!virtual&&permission)!==(!virtual&&typeDefaults.permission)||(type==='Competition'||first)!==(type==='Competition'||typeDefaults.first)||mediaSupportRequested||isOutreach},
  {key:'shifts',label:eventSetupCopy.newEvent.review,value:shifts?shiftReviewText(minShifts,maxShifts,slotList.length):eventSetupCopy.newEvent.reviewOff,changed:shifts},
  ...(shifts&&slotList.length?[{key:'slots',label:eventSetupCopy.newEventSteps.laterSlots,value:<ul>{details.slots.map((line,i)=><li key={i}>{line}</li>)}</ul>,changed:true}]:[]),
  ...(questionList.length?[{key:'questions',label:eventSetupCopy.newEventSteps.laterQuestions,value:<ul>{details.questions.map((line,i)=><li key={i}>{line}</li>)}</ul>,changed:true}]:[]),
  ...(requirementList.length?[{key:'requirements',label:eventSetupCopy.newEventSteps.laterRequirements,value:<ul>{details.requirements.map((line,i)=><li key={i}>{line}</li>)}</ul>,changed:true}]:[]),
  ...(!helpAvailable&&!mentor&&jobDrafts.length>0?[{key:'help',label:volunteerStaffCopy.newEvent.review,value:<><span role="status">{repeat.repeats?volunteerStaffCopy.newEvent.notAddedRepeats:volunteerStaffCopy.newEvent.notAddedMentors}</span><ul>{jobDrafts.map(job=><li key={job.id}>{jobSummary(job)}</li>)}</ul></>,changed:true}]:[]),
  ...(helpAvailable?[{key:'help',label:volunteerStaffCopy.newEvent.review,value:jobDrafts.length?<ul>{jobDrafts.map(job=><li key={job.id}>{jobSummary(job)}</li>)}</ul>:volunteerStaffCopy.newEvent.reviewNone,changed:jobDrafts.length>0,onEdit:()=>goToStep(VOLUNTEER_STEP)}]:[]),
  ...(!virtual?[{key:'travel',label:eventCopy.review.travel,value:onsite?onsiteTravel:travel?transportationLabel(travel):eventCopy.review.notEntered,changed:!onsite},{key:'rooming',label:eventCopy.review.rooming,value:!onsite&&overnight&&rooming?eventCopy.review.enabled:eventCopy.review.notEnabled,changed:!onsite&&overnight&&rooming}]:[]),
];
const reviewRows=mentor?allReviewRows.filter(row=>mentorReviewKeys.has(row.key)).map(row=>row.key==='type'?{...row,value:mentorHomeCopy.wizard.typeNote}:row.key==='calendar'?{...row,value:mentorOnCalendar?mentorHomeCopy.wizard.onCalendar:mentorHomeCopy.wizard.offCalendar}:row):allReviewRows;
const leave=()=>mentor?(location.key!=='default'?navigate(-1):navigate('/')):navigate('/events',{state:{focusNewEvent:true}}),requestCancel=()=>{if(busy)return;if(dirty)setConfirmDiscard(true);else leave()};
return <>{mentor?<MentorHome name={viewer.user?.name??''} userId={viewer.user?.id??''} email={viewer.user?.email}/>:<EventList viewer={viewer} studentId={studentId} staffCounts={false}/>}<Dialog open disablePointerDismissal onOpenChange={(open,details)=>{/* Only Escape or Cancel closes the wizard. A stray focus-out when /events/new is opened directly must not send the Coach to the events list. */if(!open&&(details.reason==='escape-key'||details.reason==='close-press'))requestCancel()}}><DialogPortal><DialogOverlay className={newEventStyles.overlay}/><DialogPrimitive.Popup className={newEventStyles.panel}>
    <div className={newEventStyles.stepHeader}>
      <span className={newEventStyles.stepCount}>{optionalExtras?newEventWizardCopy.optionalStep(stepTotal):eventCopy.stepCount(countPosition + 1, stepTotal)}</span>
      <DialogTitle id="new-event-step">{labels[step]}</DialogTitle>
      <div className={newEventStyles.progress} aria-hidden="true">{Array.from({length:stepTotal},(_,i)=><span key={i} data-complete={i<=countPosition}/>)}</div>
    </div>
    <div className={newEventStyles.body}>
      {step===0&&<>
        <label>{eventCopy.fields.name}<Input id="event-name" aria-invalid={invalidField==='event-name'} aria-describedby={invalidField==='event-name'?'new-event-error':undefined} value={name} readOnly={linked} onChange={e=>{setName(e.target.value);clearFixedBasics({name:e.target.value})}} placeholder={eventCopy.placeholders.name} required/>{invalidField==='event-name'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label>
        {mentor?<p className={newEventStyles.note}>{mentorHomeCopy.wizard.typeNote}</p>:<label>{eventCopy.fields.type}<NativeSelect value={type} onChange={e=>chooseType(e.target.value as EventType)}>{eventTypeOrder.map(option=><NativeSelectOption key={option} value={option}>{eventTypeLabel(option)}</NativeSelectOption>)}</NativeSelect></label>}{type==='Fundraiser'&&<p className={newEventStyles.note}>{eventCopy.notes.fundraiser}</p>}
        <div className={newEventStyles.dateGrid}><label>{eventCopy.fields.starts} (Central Time)<Input id="event-start" aria-invalid={invalidField==='event-start'} aria-describedby={invalidField==='event-start'?'new-event-error':undefined} type="datetime-local" min={dateTimeBounds.min} max={dateTimeBounds.max} value={start} readOnly={linked} onChange={e=>updateEventDate('start',e.target.value)} required/>{invalidField==='event-start'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label><label>{eventCopy.fields.ends} (Central Time)<Input id="event-end" aria-invalid={invalidField==='event-end'} aria-describedby={invalidField==='event-end'?'new-event-error':undefined} type="datetime-local" min={dateTimeBounds.min} max={dateTimeBounds.max} value={end} readOnly={linked} onChange={e=>updateEventDate('end',e.target.value)} required/>{invalidField==='event-end'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label></div>
        <WherePicker id="event-onsite" value={where} onChange={next=>{touch('onsite');const fields=whereFields(next);setLocationType(fields.locationType);setOnsite(fields.onsite);if(next!=='elsewhere')clearDestinationIssue()}}/>
        {where==='elsewhere'&&<label>{eventCopy.fields.destination}<Input id="event-destination" aria-invalid={invalidField==='event-destination'} aria-describedby={invalidField==='event-destination'?'new-event-error':undefined} value={destination} readOnly={linked} onChange={e=>setDestination(e.target.value)} placeholder={eventCopy.placeholders.destination} required={!linked}/>{invalidField==='event-destination'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label>}
        {repeatOnBasics(type)&&<RepeatPicker id="event-repeat" meeting value={repeat} onChange={changeRepeat} startDate={startDate} issue={pickerIssue('event-repeat')}/>}
        {mentor&&<fieldset id="event-calendar" tabIndex={-1} className={newEventStyles.checkboxes} aria-invalid={invalidField==='event-calendar'||undefined}><legend>{newEventWizardCopy.moreCalendar}</legend>{repeat.repeats?<p className={newEventStyles.note}>{mentorHomeCopy.wizard.repeatingOffCalendar}</p>:<><label><Checkbox checked={mentorOnCalendar} disabled={busy} onCheckedChange={checked=>{touch('calendar');setCalendarChoice(checked?'create':'none')}}/>{mentorHomeCopy.wizard.addToCalendar}</label><p className={newEventStyles.note}>{mentorHomeCopy.wizard.addToCalendarNote}</p>{calendarOff&&<p className={newEventStyles.note}>{calendarChoiceCopy.requiredDayHint(calendarOff)}</p>}</>}{invalidField==='event-calendar'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</fieldset>}
        {(!repeatOnBasics(type)||(!mentor&&Number.isFinite(startMs)&&Number.isFinite(endMs)&&endMs>=startMs))&&<details className={setupStyles.disclosure} open={moreOpen||(!repeatOnBasics(type)&&!!invalidField?.startsWith('event-repeat'))||invalidField==='event-calendar'||linked} onToggle={e=>setMoreOpen(e.currentTarget.open)}><summary>{newEventWizardCopy.more}{' '}<small>· {repeatOnBasics(type)?newEventWizardCopy.moreCalendar:repeat.repeats?repeatSummary(repeat):newEventWizardCopy.moreDetail}</small></summary>
          {!repeatOnBasics(type)&&<RepeatPicker id="event-repeat" value={repeat} onChange={changeRepeat} startDate={startDate} issue={pickerIssue('event-repeat')}/>}
          {!mentor&&Number.isFinite(startMs)&&Number.isFinite(endMs)&&endMs>=startMs&&<fieldset id="event-calendar" tabIndex={-1} className={newEventStyles.calendarChoices} aria-invalid={invalidField==='event-calendar'||undefined}><legend>Team Calendar</legend>{!repeat.repeats&&(calendarLoading||!calendarCandidates.length)&&<p className={newEventStyles.note}>{calendarLoading?calendarChoiceCopy.checking:calendarChoiceCopy.noMatches}</p>}{!repeat.repeats&&calendarError&&<p role="status" className={newEventStyles.note}>{newEventWizardCopy.calendarError}</p>}{linked&&!calendarCandidates.some(item=>item.id===calendarChoice)&&<p role="alert" className={newEventStyles.error}>The selected Calendar entry is no longer in the current matches. Choose a current entry, a separate entry, or leave it off Team Calendar.</p>}{!repeat.repeats&&calendarCandidates.map(item=><label key={item.id}><input type="radio" name="calendar-choice" checked={calendarChoice===item.id} aria-describedby={calendarChoice===item.id?'event-calendar-link-note':undefined} onChange={()=>{touch('calendar');selectCalendarChoice(item.id)}}/><span>{item.title} · {chicagoDisplayTime(item.startsAt)} – {chicagoDisplayTime(item.endsAt)}{item.location?` · ${item.location}`:''}{item.allDay?' · All-day':''}{item.recurring?' · Repeating occurrence':''}{calendarChoice===item.id&&<small id="event-calendar-link-note" className={newEventStyles.note}>{calendarChoiceCopy.linkNote}</small>}</span></label>)}<label><input type="radio" name="calendar-choice" checked={calendarChoice==='create'} onChange={()=>{touch('calendar');selectCalendarChoice('create')}}/><span>{calendarChoiceCopy.create}</span></label><label><input type="radio" name="calendar-choice" checked={calendarChoice==='none'} onChange={()=>{touch('calendar');selectCalendarChoice('none')}}/><span>{calendarChoiceCopy.none}</span></label>{calendarOff&&<p className={newEventStyles.note}>{calendarChoiceCopy.requiredDayHint(calendarOff,'choice')}</p>}{invalidField==='event-calendar'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</fieldset>}
        </details>}
      </>}
      {step===1&&<div id="event-who" tabIndex={-1} className={newEventStyles.whoStep}>
        <AudiencePicker id="event-audience" value={audience} onChange={next=>{touch('who');setTravelTeam(false);setAudience(next)}} students={audienceStudents} canAutoAssign={isCoach} issue={travelTeam?null:pickerIssue('event-audience')} travelTeam={isCoach?{selected:travelTeam,label:whoCopy.travelTeam,helper:newEventWizardCopy.travelTeamHelper,onSelect:()=>{touch('who');setTravelTeam(true)}}:undefined} optionalOnly={mentor?mentorHomeCopy.wizard.optionalNote:undefined}/>
        {!mentor&&capacityApplies(who)&&<label>{eventCopy.fields.capacity}<Input id="event-capacity" aria-invalid={invalidField==='event-capacity'} aria-describedby={invalidField==='event-capacity'?'new-event-error':undefined} type="number" min="1" value={capacity} onChange={e=>setCapacity(e.target.value)} placeholder={eventCopy.placeholders.capacity}/>{invalidField==='event-capacity'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label>}
        {mentorInvitesAvailable?<MentorInvitePicker id="event-mentors" value={mentorInvite} onChange={setMentorInvite} mentors={mentorOptions} audience={travelTeam?defaultAudience():audience} issue={pickerIssue('event-mentors')}/>
          :<fieldset id="event-mentors-mentors" tabIndex={-1} className={newEventStyles.checkboxes}><legend>{mentorHomeCopy.wizard.invitesLegend}</legend>{audience.kind==='subteams'?<label><Checkbox checked={mentorInvite.includeSubteamMentors} onCheckedChange={checked=>setMentorInvite({...mentorInvite,includeSubteamMentors:checked})}/>{mentorHomeCopy.wizard.inviteBySubteam}</label>:<p className={newEventStyles.note}>{mentorHomeCopy.wizard.inviteNeedsSubteams}</p>}<p className={newEventStyles.note}>{mentorHomeCopy.wizard.inviteNote}</p>{invalidField==='event-mentors-mentors'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</fieldset>}
        {!mentor&&<><div className={newEventStyles.checkboxes}><label><Checkbox checked={shifts} onCheckedChange={checked=>setShifts(checked)}/>{eventSetupCopy.newEvent.shifts}{type==='Fundraiser'&&shifts&&<span className={newEventStyles.checkNote}>{eventCopy.notes.fundraiserDefault}</span>}</label></div>
        <p className={newEventStyles.note}>{eventSetupCopy.newEvent.shiftsDetail}</p></>}
      </div>}
      {step===6&&<SlotsStep event={{startsAt:startMs,endsAt:endMs}} shifts={slotList} onShifts={setSlotList} max={maxShifts} min={minShifts} onMax={setMaxShifts} onMin={setMinShifts} invalid={{field:invalidField,message:error}} onSkip={skipStep} skipCount={skipCount}/>}
      {step===EXTRAS_STEP&&<div className={setupStyles.stack}><details className={setupStyles.disclosure} open={extrasOpen('questions',false)} onToggle={e=>{const open=e.currentTarget.open;setExtrasSections(prior=>prior['questions']===open?prior:{...prior,['questions']:open})}}><summary>{newEventWizardCopy.extrasQuestions}<small>{questionList.length?eventSetupCopy.newEventSteps.questionsCount(questionList.length):''}</small></summary><QuestionsStep questions={questionList} onQuestions={setQuestionList} invalid={{field:invalidField,message:error}}/></details><details className={setupStyles.disclosure} open={extrasOpen('requirements',false)} onToggle={e=>{const open=e.currentTarget.open;setExtrasSections(prior=>prior['requirements']===open?prior:{...prior,['requirements']:open})}}><summary>{newEventWizardCopy.extrasRequirements}<small>{requirementList.length?eventSetupCopy.newEventSteps.requirementsCount(requirementList.length):''}</small></summary><RequirementsStep requirements={requirementList} onRequirements={setRequirementList} invalid={{field:invalidField,message:error}}/></details><details className={setupStyles.disclosure} open={extrasOpen('forms',!team)} onToggle={e=>{const open=e.currentTarget.open;setExtrasSections(prior=>prior['forms']===open?prior:{...prior,['forms']:open})}}><summary>{newEventWizardCopy.extrasForms}<small>{formsSummary}</small></summary><><div className={newEventStyles.checkboxes}>{!virtual&&<label><Checkbox checked={permission} onCheckedChange={checked=>{touch('permission');setPermission(checked)}}/>{eventCopy.fields.permission}</label>}{type==='Competition'?<p>FIRST registration is required automatically.</p>:<label><Checkbox checked={first} onCheckedChange={checked=>{touch('first');setFirst(checked)}}/>{eventCopy.fields.first}</label>}<label><Checkbox checked={mediaSupportRequested} onCheckedChange={checked=>setMediaSupportRequested(checked)}/>{newEventWizardCopy.media}</label>{<label><Checkbox checked={isOutreach} onCheckedChange={checked=>setIsOutreach(checked)}/>{operationsCopy.event.outreachEvent}</label>}</div>{Number(fee)>0&&<p className={newEventStyles.note}>{eventCopy.notes.requiredPayment}</p>}</></details>{skipCount>0&&<SkipButton onSkip={skipStep} skipCount={skipCount}/>}</div>}
      {step===2&&<><label>{eventCopy.fields.fee}<Input id="event-fee" aria-invalid={invalidField==='event-fee'} aria-describedby={invalidField==='event-fee'?'new-event-error':undefined} type="number" min="0" step="0.01" value={fee} onChange={e=>setFee(e.target.value)}/>{invalidField==='event-fee'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label><p className={newEventStyles.note}>{eventCopy.notes.fee}</p></>}
      {step===4&&<><label>{eventCopy.fields.travelArrangement}<NativeSelect id="event-travel" aria-invalid={invalidField==='event-travel'} aria-describedby={invalidField==='event-travel'?'new-event-error':undefined} value={travel} onChange={e=>setTravel(e.target.value)} required><NativeSelectOption value="">Choose transportation</NativeSelectOption>{transportationOptions.map(option=><NativeSelectOption key={option} value={option}>{transportationLabel(option)}</NativeSelectOption>)}</NativeSelect>{invalidField==='event-travel'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label><div className={newEventStyles.checkboxes}><label><Checkbox checked={overnight} onCheckedChange={checked=>setOvernight(checked)}/>{eventCopy.fields.overnight}</label>{overnight&&<label><Checkbox checked={rooming} onCheckedChange={checked=>setRooming(checked)}/>{eventCopy.fields.rooming}</label>}</div>{overnight&&rooming&&<label>{eventCopy.fields.roomDeadline}<Input id="event-room-deadline" aria-invalid={invalidField==='event-room-deadline'} aria-describedby={invalidField==='event-room-deadline'?'new-event-error':undefined} type="datetime-local" min={dateTimeBounds.min} max={dateTimeBounds.max} value={roomDeadline} onChange={e=>setRoomDeadline(e.target.value)}/>{invalidField==='event-room-deadline'&&error&&<span id="new-event-error" className={newEventStyles.error}>{error}</span>}</label>}<p className={newEventStyles.note}>{travel==='Provide your Own'?eventCopy.notes.ownRide:eventCopy.notes.drivers}</p></>}
      {step===VOLUNTEER_STEP&&<NewEventHelpStep jobs={jobDrafts} onJobs={next=>{setJobDrafts(next);if(error){setError('')}}} event={Number.isFinite(startMs)&&Number.isFinite(endMs)?{startsAt:startMs,endsAt:endMs}:null} onSkip={skipHelp} className={setupStyles.stack}/>}
      {step===5&&<NewEventReview className={newEventStyles.review} rows={reviewRows}/>}
      {step===5&&team&&!mentor&&!extrasAsked&&<Button type="button" data-primary={false} onClick={()=>goToStep(EXTRAS_STEP)}>{newEventWizardCopy.addExtras}<span className={newEventStyles.checkNote}> · {newEventWizardCopy.addExtrasDetail}</span></Button>}
      {step===5&&team&&helpAvailable&&!helpAsked&&<Button type="button" data-primary={false} onClick={()=>{setHelpAsked(true);setStep(VOLUNTEER_STEP)}}>{volunteerStaffCopy.newEvent.addExtras}<span className={newEventStyles.checkNote}> · {volunteerStaffCopy.newEvent.addExtrasDetail}</span></Button>}
      {step===5&&extrasIssues(extrasDraft).length>0&&<div role="alert"><h3 className={newEventStyles.note}>{eventSetupCopy.newEventSteps.reviewFixTitle}</h3><ul>{extrasIssues(extrasDraft).map(issue=>{const stepName=issue.step===6?eventSetupCopy.newEventSteps.laterSlots:issue.step===7?eventSetupCopy.newEventSteps.laterQuestions:eventSetupCopy.newEventSteps.laterRequirements;return <li key={issue.field}>{eventSetupCopy.newEventSteps.reviewFix(stepName,issue.item,issue.message)} <Button type="button" data-primary={false} onClick={()=>{setError(issue.message);goToStep(issue.step);setInvalidField(issue.field)}}>{eventSetupCopy.newEventSteps.reviewFixGo(stepName)}</Button></li>})}</ul></div>}
    </div>
    {error&&<p role="alert" className={newEventStyles.error}>{error}</p>}
    {confirmDiscard?<div className={newEventStyles.actions} role="group" aria-labelledby="new-event-discard"><p id="new-event-discard" className={newEventStyles.discardQuestion}>{newEventWizardCopy.discardQuestion}</p><span className={newEventStyles.spacer}/><Button type="button" data-primary={false} autoFocus onClick={()=>setConfirmDiscard(false)}>{newEventWizardCopy.keepEditing}</Button><Button type="button" data-primary={true} onClick={leave}>{newEventWizardCopy.discard}</Button></div>:<div className={newEventStyles.actions}><button type="button" className={newEventStyles.cancel} disabled={busy} onClick={requestCancel}>{eventCopy.actions.cancel}</button><span className={newEventStyles.spacer}/>{step>0&&<Button type="button" data-primary={false} disabled={busy} onClick={()=>{setError('');setInvalidField(null);setStep(stepOrder[stepPosition-1]??0)}}>{eventCopy.actions.back}</Button>}{step!==5?<Button type="button" data-primary={true} onClick={()=>{if(step===VOLUNTEER_STEP){const found=helpIssueText();if(found){setError(found);return}}if(validate(step))setStep(stepOrder[stepPosition+1]??5)}}>{eventCopy.actions.continue}</Button>:<Button type="button" data-primary={true} disabled={busy||eventDraftIssue(draft)!==null||repeatStepIssue()!==null||whoIssue()!==null||shiftIssue()!==null||extrasIssue(extrasDraft)!==null} onClick={()=>void submit()}>{eventCopy.actions.create}</Button>}</div>}
  </DialogPrimitive.Popup></DialogPortal></Dialog></>}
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
