# Language

The agreed words for Student Status. Owner-approved October 25, 2026, from the "Student Status Language Dictionary" workbook (extracted at `749005e`). The `?review=` fixture screens are out of scope. The Timeclock app is shown to people as **VenomTime** (November 30).

Write every new or changed user-facing string to this page or to the area file listed below (words used on every screen stay here). Rewrite screen by screen with the screenshot beside the change, never as a find-and-replace (typography in "Writing rules" is the one exception).

## Where each area lives

This file holds the global rules, Roles, Terms and the wordmark. Screen-by-screen wording is split into the area files below; each former heading is listed so older references (code comments, DECISIONS.md, release notes) still resolve.

| Former heading or topic | Now in |
|---|---|
| Writing rules; Roles (incl. Parent with staff access); Terms (incl. "Sign up", "signup"); Wordmark and VenomTime (November 30) | this file |
| Assistant keys (November 13) | [LANGUAGE_ASSISTANT_KEYS.md](LANGUAGE_ASSISTANT_KEYS.md) |
| Student Home (October 27); Attendance page (October 27) | [LANGUAGE_STUDENT_SCREENS.md](LANGUAGE_STUDENT_SCREENS.md) |
| Team spreadsheets card, Connecting Google Drive, Drive states, file names and contents (were listed under "Attendance page"); Team spreadsheets — sheet names and headers | [LANGUAGE_SPREADSHEETS.md](LANGUAGE_SPREADSHEETS.md) |
| Edit students on an event (November 30); Bulk adult invitations (November 30); Venom Media access (December 15); Coach Home (December 24); Meeting still running notices (December 28); Meetings started on VenomTime (December 31); New event (December 31) | [LANGUAGE_COACH_SCREENS.md](LANGUAGE_COACH_SCREENS.md) |
| Volunteering (December 16): intro, Spot and slot, Words used everywhere (Parent side), Notices, Parent Home: Help needed and Your volunteer spots, Parent sign-up steps | [LANGUAGE_VOLUNTEERING.md](LANGUAGE_VOLUNTEERING.md) |
| Volunteering (December 16), staff side: Words used everywhere (staff), Volunteer lists page and wizard, list detail, the Volunteers section of an event, the New event step, Refusals from the server; Open spots, Home card and Events list counts (December 17) | [LANGUAGE_VOLUNTEER_STAFF.md](LANGUAGE_VOLUNTEER_STAFF.md) |
| Error standard (see Writing rules, the two lines on errors) and the mechanism behind it | [ACTIONABLE_ERRORS.md](ACTIONABLE_ERRORS.md) |
| Phone and email input formats | [CONTACT_INPUT_FORMATS.md](CONTACT_INPUT_FORMATS.md) |

## Writing rules

- The app is **Venom Status** (renamed from Student Status, owner decision October 25). Repository, Convex project, Worker and domain names are unchanged.
- Wordmark (November 30): **VenomStatus** and **VenomTime** (one word, "Venom" plus a gold suffix) appear only in app headers and as the installed-app names. Everywhere else, in sentences, page titles, emails and PDFs, write **Venom Status** with a space. The header link's accessible name stays "Venom Status". "VENOM STATUS" in capitals is retired.
- The Timeclock app is called **VenomTime** wherever people read its name ("Check VenomTime attendance", "VenomTime meeting"). Say "clock in" for the action and keep "Timeclock" only in file, folder and code names and in text that comes from the backend (see below).
- US spelling: canceled, canceling; "cancellation" is also correct.
- Use the ellipsis character `…`, never three dots, in "Loading…", "Saving…".
- Role titles are always capitalized: Student, Parent, Coach, Mentor, Travel Lead.
- When a Coach or a Travel Lead can act, say "a Coach or Travel Lead". Say "a Coach" only when only a Coach can.
- Students are addressed in second person ("your events").
- Parent screens use the student's name wherever possible ("Dev Student's profile", "Dev Student still needs…"). Never repeat the name twice in one sentence.
- Every error says what happened and what to do next, following [ACTIONABLE_ERRORS.md](ACTIONABLE_ERRORS.md). If nothing can be done, say who to contact.
- No engineering words reach people: revision, evidence, snapshot, transaction/retry/batch key, integrity check, SHA-256, hash, cursor, read budget, immutable, exact-cent, job (except a volunteer job: "Add a job", "Cook dinner" is a job; owner decision December 16), actor. Say what happened instead, e.g. "This changed since you opened it. Reload to see the latest, then try again."
- Show a PDF as "PDF" only when people download or print the copy.

## Roles

| Role | Who they are | How to write about or to them |
|---|---|---|
| Student | A team member in the active season, signed in with their own account. | Second person. |
| Parent | A parent or guardian linked to one or more students. | Use the student's name; "parent or guardian" only on forms and invitations. |
| Coach | Runs the team; full access, including money editing and health exports. | "a Coach" when any Coach can act. |
| Mentor | Adult volunteer without travel or money access. | Capitalized. |
| Travel Lead | A Mentor given travel access: events, readiness, drivers, rooming, permission forms. | Never "travel lead", "Mentor Lead", "Mentor + Travel Lead" or "Travel Team". |
| Parent with staff access | A Parent who can also switch to Mentor or Travel Lead. | The switch is labeled "Switch role"; the dialog lists Parent, Mentor and Travel Lead. |

## Terms

| Idea | Students & Parents | Staff | Avoid |
|---|---|---|---|
| The money section | Money | Money (section); account (one student's money: "Dev Student's account") | Finances, Finance, Student accounts (as a section name) |
| Landing page after sign-in | Home | Home (Coach); Team (Travel Lead); Profile (Mentor) | Status (as a page name) |
| The Coach's front page | (not shown) | Home (Coach); the roster is Team | Dashboard, Status |
| Students at the shop now | (not shown) | clocked in ("14 students clocked in") | people clocked in, checked in |
| Profile pages | Profile (Student menu); {Student's name}'s profile (Parent menu, one or several students) | Profile (own); student record (a student's staff page) | Profile & health, health profile, Parent health and contact profile, My profile, Student profile |
| Health section | Health information: Allergies, Medications, Insurance, Physician | Health information | Medical (as a step name), Prescriptions |
| Event permission form | Permission form; Permission forms (menu) | Permission form; Permission forms (menu) | Forms (menu), field trip form, field trip PDF, consent snapshot/evidence, PDF wording version |
| FIRST's registration | FIRST registration (includes FIRST's Consent & Release, explained once) | FIRST registration | team invitation (say "FIRST team invitation link") |
| Waiting for staff | Waiting for Coach approval; Waiting for Coach or Travel Lead approval | Needs review (your queue); Pending approval (status label) | Awaiting approval, Awaiting review, Pending review, Waiting on the Coach |
| What a student is billed | fee; travel fee when tied to an event | Fee settings (what an event or the season costs); fee / travel fee (on one student) | charge, Charges |
| Money already used to pay a fee | Paid so far | Paid ("Paid $60 of $100") | Applied, Applied funds, Used toward this charge |
| Money still owed | Balance due | Balance due; Unpaid (status chip only) | debt, outstanding amount, owed, Due (alone) |
| Total money on a student's account | Available funds | Available funds | Personal available |
| Payments not yet used for a fee | Unused payments (small breakdown line under Available funds) | Unused payments (always shown under Available funds) | Personal payments, Unused personal payments |
| Student's share of fundraiser money | Fundraising credit (breakdown line) | Fundraising credit | travel credit, Student travel, travel share, Earned from fundraisers, Fundraising available |
| Fundraiser money that belongs to the team (December 3) | not shown | Team money (card on a fundraiser); "Add team money"; "Includes $1,115.00 of team money" (directly under Recorded amount raised); each line has a name, an amount and an optional note; Remove asks "Why are you removing it?" (at least 8 characters) and the line stays in the history; the Add team money dialog has two steps, Who and how much, then Check and add, and its reason is optional | sponsor income, donation, other income, general fund, team-only |
| Adults who run the team | team staff (only when it means all adults); otherwise name the role | Coach, Mentor, Travel Lead | Mentor/Staff, adult accounts |
| Parent or guardian | parent; parent or guardian (forms and invitations) | parent | Parent / guardian, Legal guardian (except on the signed form) |
| Putting a student on an event | Sign up (verb), signup (noun); Signed up, Waitlisted, Waiting for approval, Not signed up | Signups | registered (for events), enrollment, Participants |
| Joining the team | Join the team; invitation code (6 digits) | Join requests; invitation code | individual code, team code vs student code, enroll |
| Hotel rooms | Rooms (page); Room type (Boys / Girls); Room choice | Rooming; Room type | Rooming category |
| Readiness signups | {n} signed up ({m} needed); No students yet (readiness picker) | | |
| Returning students (season transition) | All returning students; Use these choices for all returning students | | |
| Mentor Join filter | Show only my subteams; Whole team | | |
| Student room page | Room invitations; Leave room group | Invitations; Leave group | |
| Fee details button | Details and history for {fee} (accessible name of each fee's button) | | |
| Record payment | Balance due: $X (shown on Record payment) | | |
| Leaving an event | Withdraw from this event; withdrawal request (statuses say refunded, moved to Available funds, or still owed) | Withdrawal requests | Financial work complete, Returned to travel accounts |
| Ended events | Past events | Past events; Record review (the `/retention` page) | Archived, retention |
| What a student still needs | What's left (Home); requirements | Event readiness | Readiness (alone), Open Readiness |
| Travel Lead / Travel Team | Travel Lead (adult role); Travel Team (students chosen by application for out-of-state events and the local event) | Same | Mentor Lead; Travel Team for adults |
| Extra staff permissions | (not shown) | access: "Money editing access", "Health export access" | grant, capability, health-record grant |
| Trying again | Try again | Try again (an action); Reload (fresh data) | Retry |
| Longer lists | Show more {items} | Show more {items} | Load more, More …, Older … |
| Getting to an event | Transport; ride with a team driver; own transport | Transport; drivers; vehicles | independent travel, travel on their own (mixed with own transport) |
| Signing in | sign in (verb), sign-in (noun) | Same | log in, login |
| Team reports | (not shown) | Reports (Coach, Travel Lead); Team report (Mentor); menu label matches heading | Report (alone) |
| Attendance | Attendance; meetings | Attendance; meetings | sessions, practices, Attendance fixes (as a menu name) |
| Messaging the Coach (November 9) | Ask a Coach (button/form; topic and message) | (not shown) | Contact admin (that is Coach-only setup errors) |
| Changing a recorded payment (November 9) | (not shown) | Edit payment (reason required) | Fix payment, Reverse |
| Roster bulk actions (November 9) | (not shown) | Copy reminder (text only, nothing sent); Export list | Send reminder |
| Open-only filter (November 9) | Show only open | Show only open | Hide closed |
| Mentor subteam scope (November 9) | (not shown) | Showing: {subteam} · Show all subteams | |
| Mentor Team report too large to load (December 18; from the server, replaces the whole report) | (not shown) | This report has too many events and students to show at once. Ask a Coach for the full list. | Use Show only my subteams (the toggle is not on screen, and fewer subteams may not help) |
| Calendar progress (November 9) | (not shown) | Adding to Team Calendar… | |
| Wrong Google account (November 9) | Use a different Google account | Same | Use another account (for the generic sign-in switch only) |
| View-only money screens (November 9) | (not shown) | "A Coach or a Travel Lead with Money editing access can record and edit payments." | grant, capability |
| Custom event requirement kinds (November 10) | Something to know (information only) | Something to know; Checked off by a Coach or Travel Lead | task (for an information-only note), Info, Checkoff |
| Unfinished Parent setup (November 10) | Finish setup (Home card, opens the setup wizard on Home) | Same | Complete setup, Continue setup |
| Season transition (November 10) | (not shown) | Mark all as Returning | Set all Returning |
| Fees on Money (November 10) | (not shown) | Add a fee (a fee on one student's account; replaces "Add a charge") | Add a charge |
| Recording payments (November 10) | (not shown) | Record another; Choose how it was paid | |

## Wordmark and VenomTime (November 30)

Owner-approved with the brand alignment. Strings live in `src/lib/ui-copy.ts`, `src/features/design-review/readinessCopy.ts` and `apps/timeclock/src/main.tsx`.

| Place | Words | Avoid |
|---|---|---|
| Header wordmark (Venom Status) | VenomStatus (white "Venom", gold "Status"); link name "Venom Status" | VENOM STATUS, 8044 Denham Venom (as a header line) |
| Header wordmark (VenomTime) | VenomTime (the page heading; tab title "VenomTime") | Timeclock |
| Installed-app names | VenomStatus; VenomTime | Denham Venom · Venom Status |
| Avatar menu (Venom Status header) | Account menu (button name); Switch role; Dark mode; Sign out | |
| VenomTime header and footer | FIRST TEAM 8044 (small note; " · DEVELOPMENT" on development builds); Denham Venom · VenomTime; About; Privacy; Terms | |
| VenomTime access | Access unavailable; VenomTime is available only to approved Coaches, Mentors, and Travel Leads. Contact the Coach if you need access.; Sign out and use another account | Timeclock is available only to… |
| VenomTime sign-out | Enter the operator PIN to sign out of VenomTime. | sign out of Timeclock |
| VenomTime unavailable | VenomTime is unavailable. Please contact the Coach for help. | Timeclock is unavailable |
| Venom Status pages that name the app | VenomTime roster names; Check VenomTime attendance and fix mistakes.; the separate VenomTime app; VenomTime meeting; No VenomTime meetings have been opened in this season.; Attendance from VenomTime (Reports); Check VenomTime for the full list. (Mentor Home) | Timeclock roster names, Timeclock meeting |

Still to change (needs a backend sync): strings returned from `convex/` that say "Timeclock" (errors, the Event spreadsheet note "more than one Timeclock session"). Not yet changed in the app because they are outside the brand-alignment scope: the About, Privacy and Terms sentences in `src/PublicPages.tsx`, and `src/features/attendance-report/copy.ts`.

(Stale as of 2026-12-17: `src/features/attendance-report/copy.ts` now holds "Timeclock" only in a code comment (line 3), so that item looks done; `src/PublicPages.tsx` (lines 45 and 81) still prints `VENOM STATUS &amp; TIMECLOCK`, so the rest is still open.)

### VenomTime calendar lines (December 28)

Released December 28, 2026. Strings are on the VenomTime screen (`apps/timeclock/src/main.tsx`). The skipped-entry banner is not the delayed-updates warning: everything else is up to date.

| Place | Words | Avoid |
|---|---|---|
| Line beside Refresh Calendar (hidden while the calendar is not configured) | Calendar updates every 15 minutes. | 6 AM and 3 PM |
| Banner, updates delayed | Calendar updates are delayed. Last updated {time}. (or No successful update yet.) Open events may use the last confirmed schedule. Select Refresh Calendar to try again. | sync, occurrence, error |
| Banner, not configured | Calendar is not configured. Last updated {time}. (or No successful update yet.) Open events may use the last confirmed schedule. | Select Refresh Calendar |
| Banner, one entry skipped | 1 entry on Team Calendar was skipped because it couldn't be read. Everything else is up to date. In Google Calendar, make sure it has a title and ends after it starts. Then select Refresh Calendar. | sync, occurrence, error |
| Banner, more than one | {n} entries on Team Calendar were skipped because they couldn't be read. Everything else is up to date. In Google Calendar, make sure each one has a title and ends after it starts. Then select Refresh Calendar. | sync, occurrence, error |
| Create unscheduled event dialog, note | Starts as Not required. A Coach can change this in Venom Status, under Attendance. (For certain subteams, the note below replaces it.) | optional, override |

### VenomTime: who a meeting is for (December 30)

Asked when starting an unscheduled meeting, before its name and length. Strings live in `apps/timeclock/src/main.tsx`. Nothing is chosen at first; Whole team takes one tap.

| Place | Words | Avoid |
|---|---|---|
| Step 1 | Step 1 of 2; Who is this meeting for?; Anyone can still clock in. For certain subteams, only their students get subteam attendance, after at least 30 minutes in a row.; Whole team; Certain subteams; Choose one or more.; Build; Electrical; Machining; Programming; Business/Media; CAD; Leadership; Cancel; Next | audience, restrict, invite |
| Step 2 | Step 2 of 2; For: {Whole team or the chosen groups}; Event name; Duration in minutes; Cancel; Back; Create event | session |
| Step 2 note, certain subteams | Starts as Not required. It counts toward subteam attendance for students there at least 30 minutes in a row. | override, goal |
| Step 2, certain subteams and a length under 45 minutes | The note is only: Starts as Not required. Under the length: Subteam meetings under 45 minutes don't count toward subteam attendance. | too short, invalid |
| End this event?, a subteam meeting under 45 minutes so far | It has run for less than 45 minutes, so it won't count toward subteam attendance. (a whole-team meeting under 1 hour: It has run for less than 1 hour, so nobody will be counted as having attended.) | |
| Server not updated yet | No event was created. VenomTime is still finishing an update and can't start a meeting for certain subteams yet. Wait a few minutes and try again. If it keeps happening, contact the Coach. | backend, deploy, version |
| Group not on the list | One of those subteams isn't on the list, so no event was created. Reload VenomTime and choose again. | error codes |
| Step 2, above Event name (only when the server shows these meetings in Venom Status) | Students and parents will see this name in Venom Status. / Students in {chosen groups} and their parents will see this name in Venom Status. | published, public, visible, sync |
| Step 2, under Event name, a name with a web address | This name has a web address, so it won't be added to Events. Students and parents can still see it on Attendance. Take the address out. (certain subteams: Students in {chosen groups} and their parents can still see it on Attendance.) | link, URL, blocked, not allowed |
| Step 2, with the sentence about who will see the name | Operator PIN; a wrong one: That PIN was not accepted. | password, code |
