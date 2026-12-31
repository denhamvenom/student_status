# Language: Student and Parent screens

Area file of [LANGUAGE.md](LANGUAGE.md) (global rules, Roles and Terms live there). Student Home and the Attendance page.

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

## Events list and Home events window (December 18)

Students and Parents (efficiency plan P1-5, owner decision D-11); Coaches and Travel Leads get the same paging and wording on their Events list (P2-10b); Mentors have no Events list. The Events list shows events starting in the next 60 days (and those under way) first, then more on request; Home reads the same 60 days plus every later one-off event (not repeating meetings). Strings live in `src/lib/live-copy.ts` (`events`) and `src/features/student-home/copy.ts` (`agenda.cut`).

| Place | Words | Avoid |
|---|---|---|
| Events list, more events | Show more events (button); Loading more events… (status line) | Load more, Older events, Next page |
| Events list, later events not loaded (above the button, every role; the empty-list line is not shown then) | Later events are not shown yet. | No events to show. (while later events are not loaded) |
| Events list, more events failed | More events could not load. Reload the page and try again. | |
| Events list, events missing (only when too many start at the same time, or a loaded page no longer fits its events after changes) | Some events could not be shown here. Reload the page, or ask a Coach for the full list. (Students and Parents) Staff: Some events could not be shown here. Reload the page. | Some events could not be shown because too many end at the same time (replaced December 18) |
| Home, events missing (only when more than 200 events start in the next 60 days, or more than 100 one-off events come after that) | Home shows only some upcoming events. Open Events to see them all. | Home shows only some events in the next 60 days (replaced December 18) |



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
| Monthly report, details of an optional meeting not attended | Student: This was optional, so missing it does not count against your required attendance. Parent: This was optional, so missing it does not count against your student’s required attendance. | does not count against you |
| No linked student | No student is linked to this account yet. | |
| Event settings and New event (Coach, Travel Lead) | Outreach event; Students see this event under Outreach on their Attendance page, not under Other meetings. | |

The Team spreadsheets card, Google Drive connection and spreadsheet words that used to sit under this heading are in [LANGUAGE_SPREADSHEETS.md](LANGUAGE_SPREADSHEETS.md).

## Subteam meetings (December 30)

On the attendance report, below the tiles, for Students and Parents; the Coach's student record shows the same lines. Strings live in `src/features/subteam-attendance/copy.ts` (`lines`). Encouraging and neutral: no goal or target, no red or warning colors, and no one number across groups. Hidden for a student who has never been in a group.

| Place | Words | Avoid |
|---|---|---|
| Heading and note | Subteam meetings; This season’s meetings for certain subteams, counted only while in each group. A meeting counts as attended after at least 30 minutes in a row. Whole-team meetings aren’t included. This is separate from required attendance. | goal, target, behind |
| One line per group the student is or was in | {group}: {a} of {h} meeting(s) ({p}%); Not in it now (tag on a group the student has left) | former, removed, absent, missed, earlier |
| Nothing counted yet | No {group} meetings to count yet. | 0%, 0 of 0, none held |
| Numbers not ready | Subteam meeting numbers are being worked out. Check back in a few minutes. | rebuilding, projection |
| Numbers could not be worked out | Subteam meeting numbers couldn’t be worked out. Ask a Coach to check Attendance. On the Coach's student record: … Open Attendance to recalculate them. | error, failed |
