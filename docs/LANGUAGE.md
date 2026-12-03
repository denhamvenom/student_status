# Language

The agreed words for Student Status. Owner-approved October 25, 2026, from the "Student Status Language Dictionary" workbook (extracted at `749005e`). The `?review=` fixture screens are out of scope. The Timeclock app is shown to people as **VenomTime** (November 30).

Write every new or changed user-facing string to this page. Rewrite screen by screen with the screenshot beside the change, never as a find-and-replace (typography in "Writing rules" is the one exception).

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
- No engineering words reach people: revision, evidence, snapshot, transaction/retry/batch key, integrity check, SHA-256, hash, cursor, read budget, immutable, exact-cent, job, actor. Say what happened instead, e.g. "This changed since you opened it. Reload to see the latest, then try again."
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
| Landing page after sign-in | Home | Team (Coach, Travel Lead); Profile (Mentor) | Status (as a page name) |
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
| Calendar progress (November 9) | (not shown) | Adding to Team Calendar… | |
| Wrong Google account (November 9) | Use a different Google account | Same | Use another account (for the generic sign-in switch only) |
| View-only money screens (November 9) | (not shown) | "A Coach or a Travel Lead with Money editing access can record and edit payments." | grant, capability |
| Custom event requirement kinds (November 10) | Something to know (information only) | Something to know; Checked off by a Coach or Travel Lead | task (for an information-only note), Info, Checkoff |
| Unfinished Parent setup (November 10) | Finish setup (Home card, opens the setup wizard on Home) | Same | Complete setup, Continue setup |
| Season transition (November 10) | (not shown) | Mark all as Returning | Set all Returning |
| Fees on Money (November 10) | (not shown) | Add a fee (a fee on one student's account; replaces "Add a charge") | Add a charge |
| Recording payments (November 10) | (not shown) | Record another; Choose how it was paid | |

## Assistant keys (November 13)

Coach only. Strings live in `src/features/assistant-keys/copy.ts`; approval questions are built on the server (`convex/lib/assistant*Ops.ts`). An assistant key lets an assistant app help as the Coach, within limits the Coach chooses. December 2 owner decisions: approvals are one narrative question per request, and there is no "No confirmation" choice.

| Place | Words | Avoid |
|---|---|---|
| Page (Admin menu) | Assistant keys; Your assistant keys; Create an assistant key; Waiting for your approval; Nothing is waiting for you. | API key, token, bot, scope |
| Create wizard (6 steps) | What is this key for? (with one sentence: An assistant key lets one assistant app, such as Claude on your laptop, help in Venom Status as you…); What can it see and change?; When should it ask you first?; How long should it work?; Review the key; Your new key | permissions grid, TTL |
| Access levels | None; See; See and change; See only (Health information, Attendance, Permission forms, Rooms and travel) | read, write, read-only |
| Confirmation | Confirm every change; Confirm sensitive changes only (Permission forms, Fees and payments, Student funds, Health information, Announcements, roster changes, new events, event details, canceling an event, Edit students); Sensitive changes always ask first. | approval mode, No confirmation |
| Turned off | Assistant keys are turned off for this Venom Status site. Keys don’t work and new keys can’t be made. | feature flag, disabled |
| Recent activity (per key) | Show recent activity; Approved; Denied; Expired; Not made; Made right away; Nothing yet. | log, audit |
| Other Coaches’ keys | Other Coaches’ keys; Belongs to {name}; Any Coach can pause or revoke a key that should stop working. Its owner is told. | |
| Pause (December 3) | Pause; Resume; Paused (badge); Paused by {name}. The assistant is refused until a Coach resumes this key.; Venom Status paused this key. {reason} The assistant is refused until a Coach resumes it.; “{name}” is paused. It won’t work until a Coach resumes it.; “{name}” was resumed. It works again.; On a waiting request: This key is paused, so this request can’t be approved yet. Resume the key on this page to approve it. You can still deny it. Assistant sees: This key is paused. A Coach can resume it on Admin → Assistant keys. | suspend, disable, frozen |
| Unusual-use alerts (December 3) | Title Unusual assistant key use: Your assistant key “{name}” made {n} reads in the last day. / was refused {n} times in the last hour. It may be set up wrong, or someone else may have it. / was used today after {n} days without use. / asked for approval {n} times in the last day. Each ends: Pause or revoke it on Admin → Assistant keys if this wasn’t you. Automatic pause, title Assistant key paused: We paused your assistant key “{name}” because it made {n} reads in the last day (or: it was refused {n} times in the last hour). It won’t work until a Coach resumes it on Admin → Assistant keys. Recent activity label: Unusual use. No student names in any of these. | suspicious, anomaly, rate limit, threshold |
| Length | 30 days; 90 days; 1 year; Renew (Adds time to the expiry date. An expired key starts again from today.); Revoke key | rotate, TTL |
| Connected apps (December 3) | Connected app (label on Admin → Assistant keys); Connect Claude to Venom Status; {app} wants to help in Venom Status as you. It will come back to {host}.; Only a Coach can connect an app to Venom Status. Ask a Coach to connect it.; This connection request expired or was already answered. Start connecting again from Claude.; Length: 30 days; 60 days (preselected); 90 days; 1 year; Asked from {host}; Only continue if you started this from Claude yourself just now. If someone sent you this link, choose Don’t connect.; Finish within {n} minutes, or start again from Claude.; Allow Claude; Don’t connect (the button that says no); Connected from {host}. There is no key to copy. It signed in through Venom Status.; Revoke connection; Revoke wording for a connected app: It stops working right away, and anything it was waiting to do is denied. You can’t undo this. Claude will need to connect again. Notifications: Claude was connected to Venom Status / “{name}” can now help in Venom Status as you. Pause or revoke it on Admin → Assistant keys.; Connected app disconnected / Venom Status disconnected “{name}” because an old sign-in for it was used again, which can mean someone else copied it. Connect it again from Claude if you still use it. | token, OAuth, scope, client, grant, authorize, consent |
| Key shown once | You won’t see this again.; Copy key; Copied; I’ve saved this key somewhere safe; Done | secret, token |
| Requests | Approve; Deny; Asked by {key name}; Sensitive; Approved: {question}; Approved. Venom Status is making the change now. (fundraiser posting, fee corrections, Edit students); Denied. Nothing was changed. | pending operation, run |
| Request card (Home and Assistant keys, December 2) | One question built by Venom Status from its records, naming the student when there is one: "Can I record 12 check payments totaling $1,450.00?", "Can I cancel Robotics Night on Dec 5, 2026? 14 students and their Parents will be told.", "Can I post Freezer Raffle totals for 23 students: $1,840.00 in Fundraising credit for students and $1,226.67 for the team?" ("$X more" or "$X less" only when totals were posted before for that fundraiser). On Record payment the details line reads "Balance due $12.75 → $7.75" ("Balance due updating" while the money is). When a student has open fees, new Fundraising credit pays them first, so the note says "Credit pays open fees first: $20.75 goes to 2 students' fees right away." and the student's line adds "; pays $7.75 of open fees" ("open fees may be paid first" while money is updating). Sent again with the same requestKey, an already-done change returns the first answer with "This was already done earlier; nothing new was changed.". Under it at most two lines the Coach must know (families told, fees added, forms needing a new signature, Team Calendar updated, students not added yet, Reason: …). Details behind Show details ({n}) / Hide details. Approve is the large button, Deny an outline button. Decide by {date and time}, or it expires and nothing changes. | gross (say raised), held (say not added yet) |
| Request refused at approval | The change was not made. Something changed after the assistant asked (for example a payment or a student record). Ask the assistant to look again and send a new request. App messages that end in "Reload…" end instead with: Wait a moment, then ask the assistant to send it again. Key problems: This assistant key has expired, so nothing was changed. Renew it on Admin → Assistant keys, then ask the assistant to send the request again. | changed since, revision, conflict |
| Request link no longer waiting | That request expired or was already answered. Nothing was changed. If it’s still needed, ask the assistant to send it again.; Denied because the assistant key was revoked. Nothing was changed. | |

## Student Home (October 27)

Owner-approved October 26–27 for the redesigned Student Home. Strings live in `src/features/student-home/copy.ts`; this table records the words, not every sentence.

| Place | Words | Avoid |
|---|---|---|
| Greeting | Hey, {first name}; {Weekday, Mon D} — Here's what needs your attention; {Weekday, Mon D} — You're all set (desktop); {Weekday, Mon D} · Hey, {first name} (phone) | Season · Week N |
| Done state | You're all set | Paid up, All clear, All caught up |
| Top card stack | Highlights (screen-reader name); Previous card, Next card, Show card {n} of {m}; Nothing new from the team right now. | Coach's tile (in the app) |
| Highlights to-do cards | Invite a parent; Remind your parent to finish FIRST registration and Consent & Release.; Finish FIRST registration; The fee for {event} is past due. Your parent needs to review the payment due.; Remind your parent to complete the permission form for {event}.; Open event; Open Money; Overdue; Due {weekday} (under 7 days); Due {Mon D} (7 or more days); Due today | Tasks, To-do |
| Room choice card | Room choice; Closes {weekday}; Closes today; {n} days left (with the date after it only when the pill shows a weekday); Last day; Your room group; Not chosen yet; Start a group, accept an invitation or ask to be assigned.; Assignment requested; Final; Invitations; {name} invited you; Waiting for your reply; No changes after the {Mon D} deadline; Choose your room | Pick your room type, Pending your reply |
| Announcement card | Coach announcement; Travel Lead announcement; Show full message | |
| Countdown card | Countdown; {n} days to kickoff; {n} hours to kickoff; {n} days to go (the Competition name on its own line below); Now; Kickoff · {Mon D}; Upcoming milestones | Weeks to kickoff, Pre-season |
| Open signups | Open signups; {n} closing soon; {n} open; Closes {Weekday, Mon D}; Closes today; Starts {Weekday, Mon D}; Show more signups; No open signups right now. New events show up here. | sign-up (noun) |
| Signup sheet | When; Fee; No fee; Spots; {n} spots left; Full; What happens; You're signed up when you press Sign up. The fee is added to Money.; A Coach or Travel Lead reviews your signup. Any fee is charged when you're confirmed.; You'll join the waitlist.; A Coach assigns students to this event, so it has no signup. Ask a Coach if you still need to go.; You're signed up.; You're waitlisted.; Your signup is waiting for Coach or Travel Lead approval.; Close | Register |
| What's left | What's left; {n} left for you; Nothing for you right now; {n} due soon; Due {Weekday, Mon D}; Show all; For you; Waiting for your parent; Waiting for Coach approval; Waiting for Coach or Travel Lead approval; {n} waiting for others; Nothing left. You're all set. Item names: Invite a parent, Finish your setup, Health information, FIRST registration, Balance due, Permission form, Choose your room, Your signup, Event records, Event requirement | Tasks not yet complete |
| Balance due | Balance due; Your parent needs to review the payment due.; Fundraise (only when the Student has a fundraiser link); Available funds {amount}; Money is updating. Check back in a few minutes. | Pay now (on Home), Balance (alone) |
| Participation | Participation; Required meetings; Outreach; Build hours; {a} / {h} attended; of {n} events; {h}h; of {t} target; since kickoff; Starts at kickoff; No required meetings yet; Updating; Participation shows here once required meetings start. | practices, sessions, Meetings (alone) |
| Errors | {Tile} could not load. Try again. If it keeps happening, contact a Coach. | Retry |
| Student shell | VenomStatus (wordmark, header and sidebar); Team 8044 (account footer); Dark mode; Profile (avatar link) | |
| Event status for Students and Parents | Signed up; Waiting for approval; Waitlisted; Not signed up; Withdrawn (staff keep Pending approval) | Confirmed, Pending, Waitlist, Not registered |
| Parent invitations | Waiting for your parent to accept · expires {date} (Student); Waiting for the parent to accept · expires {date} (staff); Expired · {date}; Accepted · {date}; Revoked; Replaced by a newer invitation | pending (lowercase status) |
| Announcements page (Coach, Travel Lead) | Announcements; Pin up to five messages to Student Home. Students see the newest pin first.; New announcement; Edit announcement; Title (optional); Message; {n} of 500 characters; Show until (optional); Pin to Student Home; Pinned ({n} of 5); Not pinned ({n}); Pin; Unpin; Edit; Remove; Five announcements are already pinned. Unpin one first. | |
| Season page (Coach) | Build hours target; Hours each Student aims to log at Build meetings from kickoff. Shown on Student Home.; No target set.; Current target: {n} hours.; Enter whole hours from 1 to 2000, or leave the box empty to clear the target. | |

## Attendance page (October 27)

Students and Parents. Strings live in `src/features/attendance/copy.ts`. The page has four tiles; each opens a list, newest first.

| Place | Words | Avoid |
|---|---|---|
| Page | Attendance; Your team's meetings and events this season, by type. | |
| Monthly report (full attendance report), first month | That's the first month with meetings. (small note under the month name when Previous month is off) | |
| Tiles | Required meetings; Other meetings; Outreach; Build hours | Tuesday, Thursday, Meetings (alone) |
| Required meetings tile | {n}%; {a} / {h} attended; No required meetings yet | |
| Other meetings tile | {a}; of {h} meeting(s) attended; None yet | |
| Outreach tile | {a}; of {n} event(s) | |
| Build hours tile | {h}h; of {t} target; since kickoff; Starts at kickoff (same as Home) | |
| Tile buttons | See meetings; See events; See build days | Details |
| Updating | Updating; Attendance is updating. Check back in a few minutes. | |
| List | Attended; Missed; {n} minute(s) (Build hours only); Loading…; Show more sessions; Nothing to show yet. Meetings show here after they end. | Load more |
| List sheet titles | Required meetings; Other meetings; Outreach; Build hours. Descriptions: Every required meeting so far this season, newest first.; Optional meetings so far this season, newest first.; Outreach events so far this season, newest first.; Build meetings since kickoff, newest first. | |
| Build hours by day type | Weekday; Weekend (Saturday and Sunday); {a} of {h} day(s) · {h} hour(s) {m} minute(s), under the total and on each Build row | Saturday/Sunday split |
| Team attendance table (Coach, Travel Lead) | Build weekday; Build weekend; Build hours; {a} / {h}; {h}h {m}m; — when none held | |
| Build total (top of the Build hours list) | {h} hour(s) {m} minute(s) from {n} day(s) (days appear once every day has loaded) | |
| Meeting with no title | Required meeting; Meeting (Other); Outreach event; Build meeting | Untitled |
| No linked student | No student is linked to this account yet. | |
| Event settings and New event (Coach, Travel Lead) | Outreach event; Students see this event under Outreach on their Attendance page, not under Other meetings. | |
| Team spreadsheets (Reports page card, Coach and Travel Lead; shown inside the Team reports page, after its heading) | Team spreadsheets; Update spreadsheets; Updating spreadsheets… {n} of {m} spreadsheets (one line while updating); Updated {Mon D, h:mm a}; Up to date as of {Mon D, h:mm a} (a file checked and found unchanged in a later update; its own change time shows only if it changed after the last check); Open {spreadsheet}; Not made yet; Not updated yet; Not updated; Last tried {Mon D, h:mm a}; Some spreadsheets couldn't be updated. Details are below. Press Update spreadsheets to try again. (when every file failed the same way, that one reason replaces this line and each file says Not updated); Google Drive didn't let Venom Status save this spreadsheet. A Coach can open Connect Google Drive and press Check access.; Events (group; each event listed on its own row); {n} event(s); Show all {n} events; Show fewer; Open event spreadsheet, Open fees, Open travel emergency sheet (links on an event's row; the date is on its own line under the event name); Event spreadsheet: not made yet, Fees: not made yet, Travel emergency: not made yet; {label}: not made yet; This event is over, so its spreadsheets are no longer updated. They stay in Google Drive.; Venom Status updates up to 150 spreadsheets at a time, so {n} spreadsheet(s) for the events furthest away is/are added as those events get closer. | Same | sync, export, job, run, retry, API, frozen, cap |
| Team spreadsheets when Drive isn't connected (Travel Lead) | One line: Team spreadsheets. Google Drive isn't connected yet. A Coach can connect it on this page. | Same | |
| Connecting Google Drive (Coach only, step by step) | Connect Google Drive; Change Drive folders; Step {n} of 6; Give Venom Status access to the shared drive; General folder / Money folder / Health folder / Events folder; General folder link, Money folder link, Health folder link, Events folder link; Copy address; Review and check access; Link added; Not set; Change; Fix; Back to review; Continue; Check access | Same | service account setup, OAuth, credentials |
| Connect Google Drive, step 1 | Venom Status needs permission to add spreadsheets to your team's shared drive. In Google Drive, open the team's shared drive and choose Manage members. Add Venom Status's Google address below and set its role to Content manager. You need to be a manager of the drive to do this. When you've added it, come back here and press Continue. / This is an address for Venom Status, not a person. It won't get any email. / Keep the shared drive's members to yourself and Venom Status. Share each folder with the people who need it. | Same | service account |
| Connect Google Drive, folder steps | General: Spreadsheets any Coach or Travel Lead can open, such as the student roster and shirt sizes. Money: Coaches and Travel Leads see links to these. Health: Only Coaches and Travel Leads with Health export access see links to these. Events: Spreadsheets for each event, such as who's going and question answers. Any Coach or Travel Lead can open these. Archive: Where last season's spreadsheets will be kept when the season changes. You can leave this blank for now. | Same | |
| Connect Google Drive, success | Google Drive is connected; Press Update spreadsheets to fill the folders now, or wait for the next scheduled update. | Same | |
| Connect Google Drive, problems | This doesn't look like a Google Drive folder link…; The {A} folder is inside the {B} folder. Use folders that aren't inside each other.; You've checked access several times. Wait a few minutes, then try again.; The Venom Status Google key can't be read. Ask the person who set up Venom Status for your team to check it.; Google didn't accept the Venom Status Google account. Ask the person who set up Venom Status for your team to check its key. | Same | stack traces, Google error codes |
| Drive not connected / not turned on / no season | Google Drive isn't connected yet. A Coach can connect it on this page. (everyone but a Coach, also from the server); Spreadsheet updates aren't turned on yet. Ask the person who set up Venom Status for your team to turn them on.; There's no active season yet, so there's nothing to put in the spreadsheets. A Coach can start a season on the Season page. | Same | disabled, feature flag, whoever manages the settings |
| Update already in progress / pressed too often | Spreadsheets are already updating. This takes a few minutes.; You've pressed Update spreadsheets several times. Wait a few minutes, then try again. | Same | run in progress, lease, rate limit |
| Season archived (Team spreadsheets card, one line after the move) | Last season's spreadsheets were moved to an Archive folder inside each folder (for example General > Archive > {season name}). | 2026–27 |
| A spreadsheet was missing or moved | This spreadsheet was missing in Google Drive, so Venom Status made it again.; This spreadsheet was no longer in its folder, so Venom Status made a new one there. The old one is still in Google Drive. | Same | trashed, parents |
| Health folder reminder (Coach only) | Share the Health folder only with people who have Health export access. | Same | |
| Spreadsheet file names | {Spreadsheet} - {season name} (team files); {Event name} - {Mon D, YYYY} (an event's file); {Event name} - {Mon D, YYYY} - Fees; {Event name} - {Mon D, YYYY} - Travel emergency | Same | |
| Spreadsheet contents (Student roster and Shirt sizes; every other file is listed in "Team spreadsheets — sheet names and headers" below) | Student roster (Students tab: Preferred name, Legal name, Grade, Subteam, Second subteam, Leadership role, Travel Team, Student email, Parent or guardian name / relationship / phone / email, Parent accounts (linked)); Shirt sizes (Counts with Students and Adults columns, Details, Missing size tabs; column Student or adult with values Student and Adult); Other (a size outside the usual list, shown as entered); top note "Updated {date time} Central Time by Venom Status. Don't type changes here. They're replaced at the next update. Make changes in Venom Status." Text starting with = + - @ shows with a leading apostrophe so a CSV download can't run it, except text that is entirely a number or phone number (digits, spaces, parentheses, + - . /). | Same | export, dump, formula |

## Team spreadsheets — sheet names and headers

Every tab and column heading in the Google spreadsheets Venom Status writes (checked against `convex/sheetKinds/*.ts`, November 12, 2026). Dates of birth and other plain dates are written like "Apr 5, 2009". The first column says "Student" on tabs where every row is a student and "Name" on tabs that mix people. Every tab starts with the note "Updated {date time} Central Time by Venom Status. Don't type changes here. They're replaced at the next update. Make changes in Venom Status." File names: "{Spreadsheet} - {season name}"; event files "{Event name} - {Mon D, YYYY}" with " - Fees" or " - Travel emergency".

| File (folder) | Tab | Columns |
| --- | --- | --- |
| Student roster (General) | Students | Preferred name; Legal name; Grade; Subteam; Second subteam; Leadership role; Travel Team; Student email; Parent or guardian name; Parent or guardian relationship; Parent or guardian phone; Parent or guardian email; Parent accounts (linked) |
| Shirt sizes (General) | Counts | Size; Students; Adults; Total |
| | Details | Name; Student or adult; Subteam; Size |
| | Missing size | Name; Student or adult; Subteam |
| Adult roster (General) | Coaches and mentors | Name; Role; Travel Lead; Subteams; Email; Phone; Students (linked). Role is Coach, Travel Lead or Mentor. A Parent who is also a Mentor or Travel Lead is listed here only, with their students |
| | Parents | Name; Email; Phone; Students |
| Drivers (General) | Drivers | Name; Phone; Email; Passenger seats; Vehicle; Can tow; Approved; Active |
| Readiness (General) | Readiness | Student; Subteam; Profile complete; FIRST registration; Permission form; Needs attention; What is left. No money is shown: fee items are left out of What is left (see the Money folder) |
| Attendance (General) | Summary | Student; Subteam; Build hours; All clocked hours; Required meetings attended; Required meetings held; Required %; Other meetings attended; Other meetings held; Other %; Outreach attended; Outreach held; Outreach %. Build hours is whole minutes at Build meetings since kickoff, the same as the app; All clocked hours is all clocked time at held meetings |
| | By subteam | Subteam; Students; Build hours; All clocked hours; (the nine meeting columns above); Average clocked hours per student |
| | Weekly hours | Student; Subteam; one column per week, each headed "Week of {Mon D, YYYY} (all clocked hours)" |
| Money (Money) | Balances | Student; Total fees; Paid so far; Paid with payments; Paid from fundraising credit; Balance due; Unused payments; Fundraising credit; Available funds (plus a Total row) |
| | Fees | Student; Fee; Event; Amount; Paid so far; Balance due; Status (Paid, Partly paid, Unpaid or Canceled) |
| | Fundraising | Student; Fundraiser; Raised; Team share; Fundraising credit |
| | Team money | Fundraiser; Name; Amount; Note (plus its own Total row; removed lines are left out; the student tables above do not include it) |
| Health (Health) | Students | Student; Grade; Date of birth (like Apr 5, 2009); Emergency contact name; Emergency contact relationship; Emergency contact phone; Allergies; Medications; Medicine permissions; Insurance provider; Insurance policy number; Physician name; Physician phone; Permission forms accepted; Permission forms not accepted yet |
| | Adults | Name; Role; Emergency contact name; Emergency contact relationship; Emergency contact phone |
| Event (Events) | Summary | Detail; Answer. Details: Name; Type; Starts; Ends; Place; Fee (always "See the Money folder"); Capacity (a number or "No limit"); Permission form required; Overnight; Signed up; Confirmed; Ready (not counting fees); Waitlisted; Waiting for approval; Withdrew; Mentors accepted; and, once attendance exists, Clocked in (any time); Showed up (1 hour or more); No-shows; Walk-ins |
| | Who's going | Student; Subteam; Status; Ready (not counting fees); What's missing; and, once attendance exists, Showed up (1 hour or more) (Yes at 1 hour or more clocked in all of the event's sessions, with overlapping clock-ins counted once; blank while a student is still clocked in with under an hour); First clock-in; Last clock-out ("Still clocked in" while a clock-in is open). Note: "Fees and payments are not shown here. See the Money folder." |
| | Question answers | Student; Status; one column per question (a removed question shows "(removed)") |
| | Mentors | Name; Response; Can drive students; Needs hotel room |
| | Rooming | Student; Room; Final room; Needs review; Status |
| | Rides | Type (Bus, Driver, Own transport, Seats available, Seats needed, Still open); Name; Vehicle; Seats |
| | Shifts | Shift; Starts; Ends; Spots; Signed up; Open spots; Who; Worked (only when clock-ins exist) |
| | Attendance | Student; Subteam; Signed up; Clocked in; Time in; Time out; Total hours; Times fixed by a Coach; Note (No-show or Walk-in). Students no longer active are left out. If the event has more than one Timeclock session, all that were not canceled are combined |
| Event fees (Money) | Fees | Fee; Type (Main fee, Extra fee or Other fee); Amount per student; Status (Active or Canceled); Students charged (each student counted once); Total charged; Paid so far; Balance due |
| | Students | Student; Status; Total fees; Paid so far; Balance due |
| Travel emergency (Health) | Event | Event; Date; Place |
| | Students | the Health Students columns up to Physician phone (first column Student); Permission form (Accepted, Not required, New signature requested, Waiting for review, Needs correction or Not signed) |
| | Mentors | Name; Role; Emergency contact name; Emergency contact relationship; Emergency contact phone |

Tabs on the Event spreadsheet appear only when they apply (Question answers, Mentors, Rooming, Rides, Shifts, Attendance).

Statuses and phrases in these files: Paid, Partly paid, Unpaid, Canceled (fees); Main fee, Extra fee, Other fee; Active, Canceled (fee settings); No-show, Walk-in; See the Money folder; Ready (not counting fees); No limit; Unavailable; Accepted, Declined and the other signup words come from the app's own status names.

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

## Edit students on an event (November 30)

Coach and Travel Lead event page, inside Who it's for, for "Specific students" events. Strings live in `src/features/mentor-invites/copy.ts` (`eventStudentsCopy`), `src/lib/operations-copy.ts` (`notOnList`) and the server messages in `convex/eventAudienceEdit.ts`.

| Place | Words | Avoid |
|---|---|---|
| List | Students ({n}); Loading students…; The students couldn't be loaded. Reload the page to try again.; No students chosen yet.; signup chips Signed up, Pending approval, Waitlisted, Withdrawn, Not signed up; Being removed (a Coach removed them and the fee is still being canceled); Removal stopped, with "The fee wasn't canceled. A Coach can try it again on the Withdrawal requests page." | Students · {n} students, Participants, registered |
| Button and choose step | Edit students; Check the students this event is for. Students you add are signed up automatically. (required) / Check the students this event is for. Students you add can sign up for it themselves. (optional); the New event student search (Find a student, Type a name or subteam., {n} students chosen, Clear chosen students); No changes yet. Check or uncheck students to change the list.; Continue (the dialog has one Close button, at the bottom; no X) | Manage audience |
| Review step | Check the changes; Nothing changes until you press Save changes.; for a repeating meeting, the choice is in this step: This meeting is part of a series. Which meetings should get this change to the students? with This meeting only (Other meetings stay the same) / This and all future meetings (Earlier meetings stay the same); Checking the changes…; The changes couldn't be checked. Go back, then try again.; Adding {n} students; Removing {n} students; This is a required event, so students you add are signed up automatically and get a notice. If the event has a fee, it is added to each student's account.; This is an optional event, so students you add get a notice and can sign up for it. They are not signed up yet.; Students you remove come off this event's list. Their signup, room and shifts for this event end too.; Go back; Save changes; Saving… | Choose meetings |
| Coach removing a student with a fee, payment or form on a required event (December 1 owner decision; review step, above the lists) | {name} has a fee / a payment for this event[ on {Weekday, Mon D}, for each affected meeting of a series]. Removing them cancels the fee. Any money already paid goes back to their account shortly and pays their other open fees.[ Their permission form stays on record.]; {name} has a permission form for this event[ on {Weekday, Mon D}]. Removing them keeps the form on record. The review step runs every check Save runs (adds and removals); a reason the change can't be saved (from the server) shows, and Save changes stays off. | refund, reversed, done (the money finishes a few seconds later) |
| Can't remove (shown above the lists in the review step, and from the server; a Coach on a required event sees it only for a withdrawal request) | {name} has {a fee / a payment / a permission form / a withdrawal request, joined with "and"} for this event[ on {Weekday, Mon D} for a repeating meeting], so they can't be removed here. Then one of: Their withdrawal request is on the Withdrawal requests page. / To take them off, the student chooses Withdraw from this event, then a Coach or Travel Lead decides it on the Withdrawal requests page. / This event doesn't take withdrawal requests, so they stay on the list. A student with a fee who is no longer active: {name} is no longer active on the team roster, so their fee for this event[ on {Weekday, Mon D}] can't be canceled here, and they stay on the list. Make them active on the roster first, then try again. | charge, refund, withdrawal steps |
| After saving | Students updated. (toast); Students updated. The removed student's fee is / Removed students' fees are being canceled, and any money already paid goes back to their account / their accounts shortly. (toast, when a Coach removed students with fees); {names} withdrew from this event earlier, so they are listed again but not signed up. Use Put back on event under Signups and capacity to sign them up. (stays in the section until Dismiss); The students were not changed. Please try again. | |
| Signups and capacity, Withdrawn list | Not on this event's list. Add them with Edit students under Who it's for, then put them back. (instead of Put back on event) | |
| Signups and capacity, Withdrawn list, a student a Coach removed with Edit students (December 1 walkthrough; not shown as a family withdrawal) | Removed by a Coach; Fee canceled. Any money paid went back to their account. / Fee being canceled. Any money paid goes back to their account shortly. (only when a fee was involved); To bring them back, add them with Edit students under Who it's for, then put them back. The line "Money moved by the withdrawal decision is not reversed." is not shown for these | Withdrawal, withdrew, not reversed |
| Who it's for section (event page; opens by itself for people who can use Edit students) | rows: Signup (Required — signed up automatically / Optional — students choose) and Where; the section name is not repeated as a row | Required (as a row name for the signup choice) |
| Review step when a check refuses the change (nothing is saved) | Staying on the list: {n} student(s); Not added: {n} student(s); Nothing is saved yet. Fix the problem above, or go back and change who is checked. (the fee and form warnings are hidden) | Removing {n} students (while blocked) |
| Repeating meeting choice, review step | This and all future meetings ({n} meetings) (the count includes this meeting and later current ones; (1 meeting) when only one) | |
| Not allowed (from the server) | Only a Coach or Travel Lead can change who an event is for.; Only a Coach can change the students on a required event. Ask a Coach to make this change.; This event is canceled or over, so its students can't be changed.; This event is for Mentors only, so students can't be added to it.; You can only change students on an event set to Specific students.; Signups for this event are still updating. Wait a minute, then try again.; {Weekday, Mon D}: (before any of these when a later meeting of a series is the one refused); This student is no longer on this event's list. Add them with Edit students first, then put them back. (Put back on event) | |
| Limits (from the server) | You can add or remove up to 200 students at a time.; You can change up to 100 students at a time on an event with a fee. Choose fewer students, then change the rest after. (adds and fee removals together); That's too many students to change across this series at once. Choose fewer students, or choose This meeting only.; This series has too many upcoming meetings to change at once. Choose This meeting only instead.; This series has ended or needs review, so later meetings can't be changed. Choose This meeting only instead.; An event can be for up to 200 chosen students. Remove some students first.; A series can be for up to 200 chosen students. Remove some students first.; This event's student list is too long to change at once. Remove a few students at a time, then try again.; This event has more signups than Venom Status can update at once, so its students can't be changed here. | Contact a Coach (Coaches see these too) |
| Capacity (from the server; capacity can't be changed on a required event's page, so no other step is offered) | This event has room for {n} students[ on {Weekday, Mon D}], so this change would put too many on it. Choose fewer students.; Each meeting in this series has room for {n} students, so this change would put too many on them. Choose fewer students. | raise the capacity |
| Out of date (from the server) | This event is no longer available. Reload to see current events.; A chosen student is no longer on the current roster. Reload and choose again.; {name} is no longer on this event's list. Reload to see the latest.; A student can't be added and removed at the same time. Reload and choose again.; Choose students to add or remove, then try again.; This event isn't part of a repeating series. Reload to see the latest.; This series is no longer available. Reload to see the latest. | |
| Removal refusals (from the server, nothing is changed) | {name} has fees on more than one of these meetings. Choose This meeting only, then remove them from each later meeting after the first one finishes.; {name}'s money is still being updated, so they can't be removed right now. Try again in a minute.; {name}'s money records need a Coach to finish updating them on Money before they can be removed. Check their account on Money, then try again.; adding them back while a withdrawal is open: {name} is still being removed from this event[ on {Weekday, Mon D}]. Try again in a minute. / {name}'s removal from this event[ on {Weekday, Mon D}] stopped before the fee was canceled. A Coach can try it again on the Withdrawal requests page. / {name} has a withdrawal request for this event[ on {Weekday, Mon D}] waiting on the Withdrawal requests page. Decide it there first.; {name}'s fee couldn't be canceled, so nothing was changed. Check their account on Money, then try again.; This student has too many fees on this event to remove them here. Choose fewer students, then try again. | |
| Notice when a Coach removes a student with a fee (sent when the money finishes, instead of Withdrawal approved; links to the events list; no student name, per the notification privacy rule) | Removed from {event}. Student: A Coach took you off this event. Its fee is canceled, and any money already paid goes back to your account. Parent: A Coach took your student off this event. Its fee is canceled, and any money already paid goes back to their account. | Withdrawal approved (for these) |
| Withdrawal record for that removal (shown where withdrawal reasons are shown) | A Coach removed this student from the event with Edit students. The fee is canceled, and any money already paid goes back to the student's account. | |
| Notices to added students and Parents | Creation's own notices: You're assigned to {event} / New event for your student: {event} (required); New event: {event}, {day} (optional). One per student per change. | |

## Bulk adult invitations (November 30)

Coach only, on Users & Roles: invite many Mentors and Travel Leads from a CSV file. Strings live in `src/lib/account-copy.ts` (`adults.bulk`) and `shared/adult-invite-rows.ts`. Two steps, then an unnumbered done screen. Coaches are always invited one at a time.

| Place | Words | Avoid |
|---|---|---|
| Entry button | Invite many people from a file (top of Users & Roles; scrolls to the wizard below the other forms) | Bulk, import, batch |
| Card and steps | Invite many people from a file; Step 1 of 2 · Choose a file; Step 2 of 2 · Review and send; Invitations queued (done screen) | Bulk, import, batch |
| Choose a file | Invite up to 50 Mentors and Travel Leads at once. Coaches are invited one at a time with the form above.; Download template; Choose your file (.csv); Nothing is sent until you review the people and press Send. | |
| Saving the file | In Excel, choose File, Save As, then CSV UTF-8 (Comma delimited). In Google Sheets, choose File, Download, then Comma Separated Values (.csv). | |
| Columns | Name, Email, Role, Money editing, Health export (the headings Money editing access and Health export access also work). Role is Mentor or Travel Lead. Money editing access and Health export access are Yes or No, and only Travel Leads can have them. | grant, capability |
| File problems | The file is too large. Use a file under 128 KB, or split it into smaller files.; The first row must have the headings Name, Email, Role, Money editing and Health export. Start from the template, then upload it again.; Add at least one person below the heading row, then upload the file again.; Upload at most 50 people at a time. Split the file, then try again.; The file couldn’t be read. Try again. If it keeps happening, contact the person who set up Venom Status. | parse, malformed |
| Review | {n} ready · {n} need a fix · {n} skipped (people, not rows); Ready; Remove; Remove the {n} rows that need a fix; People to invite (table name); Only Travel Leads can have this access. (shown once under the Access column heading on desktop; repeated above the access checkboxes on each phone card); Gets Travel Lead access; Checking who already has access…; You removed everyone. Choose a different file. | invalid, error (as a row status) |
| Why a row needs a fix | Add an email address.; This email address doesn’t look right. Use the form name@example.com.; Remove the example row before sending.; Remove the hidden or unusual characters from this name.; Remove the web address or email address from this name.; This name has characters that didn’t read correctly. Save the file as CSV UTF-8, then upload it again.; Use a name of 100 characters or fewer.; Coaches can’t be invited from a file. Remove this row, then invite the Coach one at a time with the form on this page.; Choose Mentor or Travel Lead as the role.; Money editing access and Health export access are only for Travel Leads. Change the role to Travel Lead, or turn those options off.; Money editing access must be Yes or No. Choose it here, or fix the file and upload it again.; This email address is also in row {n}. Remove one of the two rows. | |
| Why a row is skipped | Already has an account; Already has an open invitation; Too many open invitations. Revoke them first.; Invited less than an hour ago | replaced, conflict |
| Before sending | Access to check before sending; These people will get Travel Lead access. Check that each one is right.; {name} ({email}) · Travel Lead, then · Money editing access and · Health export access when given; You are about to send {n} invitation(s). Each person gets an email with a private link that expires in 7 days. They sign in and accept it before they get access.; {n} person is / {n} people are skipped and not included.; Send {n} invitation(s); Sending… | |
| Why Send is off | Invitation email isn’t set up yet, so nothing can be sent. Ask the person who set up Venom Status for your team to turn it on. (shown right under the summary line, and in short form, Invitation email isn’t set up yet, so Send is off., next to the Send button; the “You are about to send” sentence is hidden while email is off; the reason beside Send is announced as a status message); Fix or remove the row that needs a fix to send. / Fix or remove the {n} rows that need a fix to send.; Everyone in this file already has an account or an open invitation, so there’s nobody to send to. (shown only when every row is skipped; the Choose a different file button is then the main action) | Remove the skipped rows (skipped rows never need removing) |
| Done | Invitations queued; {n} sent · {n} sending · {n} not sent · {n} skipped; The emails go out over the next minute or so. The new invitations are in the Invitations list, where you can resend or revoke them.; Sent; Sending; Not sent; Skipped; The email couldn’t be sent. Use Resend invitation in the Invitations list, or check the address.; Invite more people | |
| Errors from the server | These invitations were already sent. Reload the page and check the Invitations list.; Invitation email isn't set up yet, so nothing was sent. Ask the person who set up Venom Status for your team to turn it on.; You can send up to 100 invitations from files at once, and the allowance refills gradually over a day. This upload would go over it. You can send this many in about {n} hours. (or "Try again later.") You can also send fewer now, or invite people one at a time with the form on this page.; {email}: {reason the row needs a fix}; {email} appears more than once in this upload. Remove the extra row, then try again.; The invitations couldn’t be sent. Try again. If it keeps happening, contact the person who set up Venom Status. | |
| Invitations list and email | The invitation's Name (when the Coach gave one) is the first line of each card, with the email under it. The email starts "Hi {name}," when there is a name. | |
| Results after 30 days | The results of this upload are no longer available. Check the Invitations list to see each invitation. | deleted, purged, expired record |
