# Persona-to-screen matrix

Companion to [PERSONAS.md](PERSONAS.md). Built December 17, 2026 from the app's role-based navigation, not from a browser run. Screens are named as the app menu shows them. Re-check the evidence lines after a navigation change.

Evidence key: **NAV** = `src/lib/navigation-copy.ts` (`menu`, lines 27-31); **SHELL** = `src/AppShell.tsx`; **ROUTES** = `LiveRoutes` in `src/LiveApp.tsx:618` (one line; each route is gated there by role); **DENY** = `unavailableMessage`, `src/LiveApp.tsx:578-592`, the "this page is for ..." text a wrong role sees; **DEV** = `convex/lib/developerSignIn.ts:24-30` (the seven fictional accounts).

## 1. Who can reach which screen

All roles also reach `/settings` and `/inbox` (ROUTES) and the assistant consent screen `/connect` (ROUTES, `shared/assistant-keys.ts:464`).

| Persona (account) | Screens (route) | Phone bar | Evidence |
|---|---|---|---|
| Student (Student) | Home `/`, Events `/events` and event pages (sign up, rooming `/events/:id/rooming`, withdrawal), Money `/finances`, Attendance `/attendance` and `/attendance/report`, Profile & health `/profile`, Parents `/parents`, first-time Setup `/setup`, Settings | Home, Events, Money, Profile | NAV:27; SHELL:30 (`primaryPaths`); SHELL:58 (own Student shell); ROUTES (`/setup`, `/parents`, `/profile`, `/attendance/report`, event signup at `LiveApp.tsx:217-225`); DEV:30 |
| Parent (Parent) | Home `/`, Events (shifts and sign-up view), Money `/finances`, Attendance for the chosen child, Student profile `/profile`, Permission forms `/forms`, Setup `/setup`, Settings. No Parents page and no staff screens | Home, Events, Forms, Money | NAV:28; SHELL:30; SHELL:71 (profile label is the child's name); ROUTES (`/forms`, `/profile`, `/setup`); DENY:586-588; DEV:28 |
| Parent with staff access (Parent with staff access) | Everything a Parent sees, plus a Switch role button that opens the Mentor or Travel Lead view of the same account; each view then follows its own row | follows the chosen role | `src/RoleChoice.tsx:6-12` (roles parent, mentor, travelLead); `src/LiveApp.tsx:533-547` (role picker, `availableRoles`); `src/AppShell.tsx:95-102` (button, menu item); DEV:29; granted by a Coach in `src/ParentStaffAccess.tsx:52` |
| Coach (Coach) | Home `/`, Team `/team` and student records `/team/:id`, Events and New event `/events/new`, Past events `/events/archive`, Event readiness `/readiness`, Withdrawals, Announcements, Drivers, Money `/finances`, Fundraising, Permission forms `/permissions`, Team reports `/reports` (with Team spreadsheets), Join requests `/enroll`, Users & roles `/adults`, Attendance fixes `/attendance`, Season `/season`, Money tools `/money-tools`, Archived `/retention`, Assistant keys, Volunteer lists `/volunteer-lists`, My profile `/myprofile`, Settings | Home, Team, Events, Money | NAV:29; SHELL:30, 60-65 (groups), 70 (volunteer lists); ROUTES (`/team`, `/adults`, `/season`, `/retention`, `ASSISTANT_KEYS_PATH`, `/attendance` all `r==='coach'`); DENY:580; DEV:24 (also holds Money editing and Health export) |
| Travel Lead (Travel Lead) | Team is `/` redirect only (no student records), Join requests, Events and New event, Past events, Readiness, Withdrawals, Announcements, Drivers, Money (read-only), Fundraising (read-only), Permission forms, Team reports, Money tools, Volunteer lists, Schedule `/invited`, My profile, Settings. No Attendance, Users, Season, Archived, Assistant keys | Readiness, Events, Home, Drivers | NAV:30; SHELL:30, 66-70 (Travel Lead groups, Schedule added); ROUTES (`/team` redirects for `r==='travelLead'`; `/invited` for Travel Lead); DENY:580-584; DEV:26 |
| Travel Lead with Money editing access (Travel Lead with Money editing access) | Same screens as Travel Lead; the Money, Fundraising and Money tools screens add fee, payment, money-returned and credit-transfer entry | same | DEV:27; edit gate `src/LiveApp.tsx:286` (`role==='coach'\|\|financialEdit`) and `:324` (Money tools) |
| Mentor (Mentor) | Home `/` (Who's here now, Next event), Create `/events/new` (Mentor version), Schedule `/invited` (Going, Join, Created by me), Team report `/report`, Profile `/myprofile`, Settings. `/events` sends a Mentor home | Home, Create, Schedule | SHELL:34 (`mentorMenu`), :30 (`primaryPaths.mentor`), :68; ROUTES (`/report`, `/invited`, `/events/new` with `mentor`, `/events` redirect); DENY:589-591; DEV:25; NAV:31 is the legacy list that the Shell replaces with `mentorMenu` |

## 2. Other apps (own rows; PERSONAS.md defines no brief for them yet)

| App | Who can reach it | Screens | Evidence |
|---|---|---|---|
| Timeclock (VenomTime, port 5174) | Approved Coaches, Mentors and Travel Leads (Google or email code); Parents and Students see "Access unavailable" | one console: pick event, Clock students (single or Group with operator PIN), calendar refresh | `apps/timeclock/src/main.tsx:133-138` (sign-in and access gate), `:316-329` (console panels); CLAUDE.md Timeclock section |
| Venom Media (`apps/media`, port 5175) | Editors, Reviewers, Admins; access is granted by a Coach in Student Status | Calendar, My posts (Editor), Review queue (Reviewer, Admin), Media, Directory, Templates, Settings | `apps/media/src/nav.ts:16-22` (audience per screen); `apps/media/src/access.ts:11-20` (role landing page); grants: `src/Adults.tsx:22`, `src/CoachStudentRecord.tsx:59`, `src/ParentStaffAccess.tsx:12` |

## 3. Changed area to personas to run

Area names follow the CLAUDE.md code map. "Run" means one pass of the roles that use the changed screen (PERSONAS.md section 1); none for backend-only changes.

| Changed area | Personas to run | Screens to name in the brief | Evidence |
|---|---|---|---|
| App entry and navigation (`main.tsx`, `LiveApp.tsx`, `AppShell.tsx`, `navigation-copy.ts`) | every role the change touches; a whole-app pass for menu changes | menus and phone bar per row in section 1 | SHELL:30, 60-79; NAV:27-31 |
| Coach Home (`src/features/coach-home/`, `convex/coachHome.ts`) | Coach | `/`, `/team`, `/events` | ROUTES |
| Accounts, auth, Developer sign-in | none by persona; check sign-in on `localhost` by hand | sign-in panel | `src/SignIn.tsx:62`; DEV |
| Parent linking, Setup and FIRST | Parent, Student; Coach for Join requests and Users | `/setup`, `/parents`, `/enroll`, `/adults` | ROUTES; `src/LiveApp.tsx:545-547` |
| Events, Repeating meetings, Calendar sync | Student, Parent (list and sign-up), Coach, Travel Lead (New event, readiness), Mentor (Create, Schedule) | `/events`, `/events/new`, `/invited` | ROUTES; `src/features/operations/EventOperations.tsx:112` |
| Withdrawals, Rooms and transport, Announcements | Coach, Travel Lead; Student for withdrawal and rooming | `/withdrawals`, `/drivers`, `/announcements`, `/events/:id/rooming` | ROUTES; `src/LiveApp.tsx:225` |
| Mentor Home, meetings, invitations | Mentor; Travel Lead for Schedule | Home, Create, Schedule | SHELL:34; ROUTES (`/invited`) |
| Attendance report, Reports | Student, Parent (own attendance); Coach (Attendance fixes, Team reports); Travel Lead and Mentor (reports) | `/attendance`, `/attendance/report`, `/reports`, `/report` | ROUTES |
| Finance, Fees, Zeffy | Student, Parent (Money); Coach; Travel Lead with Money editing access for entry, plain Travel Lead to check it is blocked | `/finances`, `/fundraising`, `/money-tools` (Zeffy and fees sit here for the Coach) | `src/LiveApp.tsx:286, 324, 618`; DEV:26-27 |
| Season and history | Coach | `/season`, `/retention` | ROUTES |
| Consent and PDF | Parent (`/forms`), Coach and Travel Lead (`/permissions`) | Permission forms | ROUTES |
| Notifications, push, PWA | Parent, Student (phone first); any role that gets the bell | Inbox `/inbox`, install prompt | SHELL:58; `src/main.tsx:48-51` |
| Volunteer sign-ups | Parent (sign up on an event), Coach and Travel Lead (Volunteer lists) | event page, `/volunteer-lists` | `src/LiveApp.tsx:224`; SHELL:70 |
| Team spreadsheets | Coach (Team reports card) | `/reports` | `src/LiveApp.tsx:618` (`TeamSpreadsheetsCard`) |
| Assistant keys and the Claude connector | Coach (Assistant keys), any signed-in role (Connect screen) | `ASSISTANT_KEYS_PATH`, `/connect` | ROUTES |
| Timeclock frontend or backend | Coach, Mentor, Travel Lead on the Timeclock console | clock students, Group clock-in | `apps/timeclock/src/main.tsx:133-138` |
| Venom Media (`apps/media`, `convex/media/`) | Media has no persona brief; the lead decides. Student Status side: Coach (access grants) | Users & roles, student record | section 2 |
| Shared UI, schema, generated contracts | the roles whose screens use the changed component; none for schema alone | per the screens that import it | `git grep` the component |
