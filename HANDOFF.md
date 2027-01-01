# Handoff

January 1, 2027 | main (#205)

## Student Status

- Latest: January 1, 2027, one New event form (#205, main `3c11b37`; screens only, no Convex deploy): **+ New event** replaces the long form and the + Team meeting sheet. [Receipt](docs/releases/RELEASE_2027-01-01_NEW_EVENT_FORM.md), [decisions](docs/DECISIONS.md#one-new-event-form-december-31-2026).
- January 1, 2027, tablet meetings in Venom Status (#204, main `06ae9f7`; production Convex deployed the same day): a meeting started on VenomTime is also an event, and a Coach can rename it later. [Receipt](docs/releases/RELEASE_2027-01-01_TABLET_MEETINGS.md), [decisions](docs/DECISIONS.md#meetings-started-on-venomtime-in-venom-status-december-30-2026).
- January 1, subteam attendance (#198, main `30030eb`; production Convex deployed the same day): students, linked Parents and the Coach see meetings attended for each subteam, CAD and Leadership, and a Coach, or the Coach's assistant, can correct who a meeting was for. [Receipt](docs/releases/RELEASE_2027-01-01_SUBTEAM_ATTENDANCE.md), [decisions](docs/DECISIONS.md#subteam-attendance-and-who-a-meeting-is-for-december-28-and-30-2026).
- January 1, choosing which meetings are Required (#197, main `f8da46f`; production Convex deployed the same day): a Coach, or the Coach's assistant, can choose Required or Not required for one meeting, this and later ones or a whole series, before or after they are held. [Receipt](docs/releases/RELEASE_2027-01-01_REQUIRED_CHOICES.md), [decisions](docs/DECISIONS.md#choosing-required-for-one-meeting-or-a-series-december-30-2026).
- December 30, meetings made in Venom Status on VenomTime (#191, main `46315f0`; production Convex deployed the same day): a timed meeting of up to 18 hours is on VenomTime as soon as it is saved, on Team Calendar or not. [Receipt](docs/releases/RELEASE_2026-12-30_APP_MEETINGS_ON_VENOMTIME.md), [decisions](docs/DECISIONS.md#meetings-made-in-venom-status-on-venomtime-december-28-2026).
- December 28, running meetings and Team Calendar (#189, main `81ee398`; production Convex deployed the same day): a calendar change no longer ends or shortens a running meeting, Team Calendar is checked every 15 minutes, and one-time VenomTime events start as Not required. [Receipt](docs/releases/RELEASE_2026-12-28_RUNNING_MEETINGS.md), [decisions](docs/DECISIONS.md#team-calendar-and-running-meetings-december-28-2026).
- December 28, Required meetings after the fact (#187, main `9b6b7a7`; production Convex deployed the same day): a Coach, or the Coach's assistant, can mark held meetings Required or Not required, and every attendance number counts them the same way. [Receipt](docs/releases/RELEASE_2026-12-28_REQUIRED_MEETINGS.md), [decisions](docs/DECISIONS.md#required-meetings-after-the-fact-december-28-2026).
- December 25, assistant meetings, Past events and VenomTime (#185, main `3b6d960`; production Convex deployed the same day): AI assistants can manage repeating meetings, read signups, Past events and VenomTime, and start a one-time VenomTime event; they can't clock anyone in or out. [Receipt](docs/releases/RELEASE_2026-12-25_ASSISTANT_MEETINGS.md), [decisions](docs/DECISIONS.md#assistant-meetings-past-events-and-venomtime-december-25-2026).
- December 24, Coach Home (#181, main `9ec7753`; production Convex deployed the same day): a Coach’s first page is now Home, and the roster is on Team. [Receipt](docs/releases/RELEASE_2026-12-24_COACH_HOME.md).
- December 24, the Convex library (which the apps and their server are built on) updated from 1.46.0 to 1.48.0 (PR #175): no change in how the apps work; production Convex is deployed from main right after that merge and the result is recorded on PR #175.
- December 23, library updates (#174, main `6474512`): build, publishing and code-checking tools and one backend helper library refreshed, the `shadcn` package removed; the three built apps did not change.
- December 23, update message (#170, main `efdc892`; no Convex deploy needed): "A new version is ready" with Refresh after every release that changes the app. Checked on the live site; not tried on a real iPhone or Android phone. [Decisions](docs/DECISIONS.md#update-message-december-23-2026).
- December 22, three small fixes (#165 to #167; production Convex deployed for #165 and #167; 789 functions): the Attendance spreadsheet keeps its last numbers when a meeting changes during a build, and the next update builds it; VenomTime and the attendance pages share limits of 100 clock-ins and 500 corrections per student and meeting; nine rate limit tests use a fixed date (test only).
- Efficiency Phase 2a, PR #110, PRs #144 to #160, #162 and #163 (main `761c970`, deployed to production Convex amicable-eel-413 on December 20 and 22, 2026; 789 functions). [Receipt](docs/releases/RELEASE_2026-12-22_EFFICIENCY_PHASE2A.md).
- Earlier: [state machine fixes](docs/releases/RELEASE_2026-12-19_STATE_MACHINES.md) (#95, #96) and [Efficiency Phase 1](docs/releases/RELEASE_2026-12-19_EFFICIENCY_PHASE1.md) (#130 to #138), both December 19; [volunteer sign-ups Phase 2](docs/releases/RELEASE_2026-12-17_VOLUNTEER_PHASE2.md) (#128), December 18; [volunteer sign-ups](docs/releases/RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md) (#123), December 16. Older releases, including team spreadsheets, brand alignment, bulk invites and the Claude connector: CHANGELOG.md and docs/releases/.
- Receipts for #92, #93, #98, #100-#102 still say "prepared"; their code was on main for the December 15 production deploy (see the Media M1 and M4 receipts). #105 and #107-#109 have no receipts (see DECISIONS.md). Team Calendar meetings (PR #80, main `1e9768b`) has no receipt; its code reached production with the November 8, 2026 deploys from main. Behavior: docs/EVENT_CALENDAR_SYNC.md.

## Timeclock

- January 1, 2027 (#204): starting an unscheduled meeting now takes the operator PIN, because families see its name. Reload every VenomTime tablet once; until then meetings start as before, without an event. `TIMECLOCK_OPERATOR_PIN` is set on production (confirmed January 1, 2027; the value was not read). [Receipt](docs/releases/RELEASE_2027-01-01_TABLET_MEETINGS.md).
- January 1, 2027 (#198): starting an unscheduled meeting asks who it is for, the whole team or certain subteams. Reload every VenomTime tablet once; until then it starts whole-team meetings. [Receipt](docs/releases/RELEASE_2027-01-01_SUBTEAM_ATTENDANCE.md).
- December 23, VenomTime event limits and End event (#168, main `47ee8ab`; production Convex deployed the same day; 790 functions): at most 10 unscheduled events per person per Chicago day, no new ones once the month holds 100 VenomTime sessions, 18 hours at most for unscheduled and all-day events, and a Coach can end an open event early with the operator PIN. [Decisions](docs/DECISIONS.md#venomtime-event-limits-and-end-event-december-22-2026).
- Clocking, PIN controls, automatic closing, fixed event roster and historical import are implemented; rollout reached 100% (shown as VenomTime since the brand alignment). Calendar checks run every 15 minutes plus manual refresh (released December 28, 2026; before that 6 AM/3 PM Central). Coaches, Mentors and Travel Leads sign in; Group clock-in asks for the PIN ([receipt](docs/releases/RELEASE_2026-11-08_TIMECLOCK_ACCESS_GROUP_PIN.md)). Group clock-in and starting an unscheduled meeting need `TIMECLOCK_OPERATOR_PIN` on production, and it is set (confirmed January 1, 2027; the value was not read).

## Venom Media

- M1-M4 merged and deployed December 15 (`apps/media`; [M4 receipt](docs/releases/RELEASE_2026-12-15_MEDIA_M4_DIRECTORY_TEMPLATES.md)). M5, the Drive library, merged and deployed December 23 ([M5 receipt](docs/releases/RELEASE_2026-12-22_MEDIA_M5_DRIVE_LIBRARY.md)). M5a, the Drive index and Media library ([M5a receipt](docs/releases/RELEASE_2026-12-23_MEDIA_M5A_DRIVE_INDEX.md)), and M6, New post and graphic templates ([M6 receipt](docs/releases/RELEASE_2026-12-24_MEDIA_M6_COMPOSE_GRAPHICS.md)), merged and deployed December 24. A Media sign-out fix merged January 1, 2027, with no Convex deploy ([sign-out fix receipt](docs/releases/RELEASE_2026-12-31_MEDIA_SIGN_OUT.md)). Media sign-in stays off in production. Plan, design and its own current HANDOFF are in the `venom-media` repo.

## In progress

- Active checkout: feature work happens in `wt-*` worktrees made from origin/main (docs/REPOSITORY.md); the shared `student-status-app` checkout is stale and is left alone.
- `wt-roster-first` (branch `feat/roster-first-bulk`; verifying or sending back FIRST registration for several students at once, last touched November 13) holds unfinished work only as uncommitted files. Owner, December 23, 2026: keep it; finishing it needs the owner's go-ahead; do not remove the folder.
- Score, baseline and decisions D-1 to D-11: [docs/EFFICIENCY.md](docs/EFFICIENCY.md), [docs/DECISIONS.md](docs/DECISIONS.md#efficiency-audit-and-phase-1-december-18-2026). Last score: 87.4% on December 24, after Phase 2a (baseline 79.1%).

### Team meetings, steps still to come

- Live: Required choices (#197), subteam attendance (#198), meetings started on a tablet (#204) and the simpler New event form (#205). The owner gave the go-ahead to build all steps on December 30, 2026; each one goes live by itself with the owner's OK.
- Next, built and reviewed in its own local worktree, not pushed: entries from Team Calendar become meetings in Venom Status (`wt-google-import`, `feat/google-import`, `b4ba27a`). Both open points are closed. It is being joined with main; then run the full checks. It ships switched off.
- Before each pull request: merge the newest main, then the full checks, `feeBulk` alone and `check:media`.
- After those: copying new repeating meetings to Team Calendar, and adding a fee, forms or travel to an event that already exists. Neither is started.
- Don't remove `wt-event-form`, `wt-google-import` or `wt-meeting-import`. Session notes, the plan and the open points are on the owner's computer in `C:\dev\denham-venom\.pandacode\team-meetings\HANDOFF.md`, not in this repository.

## Owner decisions

- Owner (November 8, 2026): signed-in production walkthroughs are the owner's own routine; do not list them as open items. More: docs/DECISIONS.md "Roles and standing OKs".
- Owner (December 24, 2026): the lead may merge into main without asking only when no published app or backend changes; ask for anything that reaches production. Conditions: the merge rule in CLAUDE.md. Also ask before merging a change to the merge rule, the guard hook or the GitHub check.

## Top open risks

- Deploy evidence (VERIFY): Worker version IDs are not recorded for any release since 2026-11-07 ([audit receipt](docs/releases/RELEASE_2026-11-08_AUDIT_CLEANUP.md)); Node actions (push, email) are not confirmed running, because every production dry run since 2026-10-28 prints a blank "Change the server's version for Node.js actions" line and no receipt closes it.
- Team spreadsheets: production Google settings, folders, export switch and the one-time `startNow`, `refreshPastEvents` and backfill runs are not recorded (VERIFY). [Receipt](docs/releases/RELEASE_2026-11-12_TEAM_SPREADSHEETS.md)
- First production run of `volunteerNotices:hourly` and Google sign-in after the December 16 deploy are not confirmed (VERIFY). [Receipt](docs/releases/RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md)
- Not confirmed (VERIFY): the first `eventSeries:tick` run and the Tuesday "Team Meeting" series import ([receipt](docs/releases/RELEASE_2026-11-04_EVENT_AUDIENCES.md)); Mentor Home indexes finished backfilling ([receipt](docs/releases/RELEASE_2026-11-07_MENTOR_HOME.md)).
- App install and push have not been tried on a real iPhone or Android phone against production. [PWA receipt](docs/releases/RELEASE_2026-11-02_PWA_PUSH_NOTIFICATIONS.md)
- Recalculate attendance (Coach-only) must run before kickoff (January 9, 2027) and after any kickoff change. [Backlog](docs/BACKLOG.md#product)
- Real PDF signing stays deferred by the owner; backup/restore has not been proven. [Backlog](docs/BACKLOG.md#securityrecovery)
- Full-suite load timeouts (`feeBulk` and others) are an accepted known issue; never present targeted reruns as a clean suite. [Backlog](docs/BACKLOG.md#testing)

## Next

- The owner checks the Zeffy review list (after #110 and #153).
- PR #140 (Phase 1 removals) is merged and deployed. A copy of the app left open since before December 19 shows an error on Student Home, Readiness, attendance corrections or leave notices until it is reloaded.
- Phase 2a removals (December 23, 2026, PR #173): the four deprecated functions are removed from the code. Production Convex is deployed from main right after this merge on December 23, 2026, and the result is recorded on PR #173. Reload any VenomTime screen open since December 20 or earlier. A Venom Status tab open since December 22 or earlier shows an error on Team roster (since December 20 or earlier, also on the staff Events list) until it is reloaded. Re-scored on December 24 with rubric v1.1: Venom Status 82.3, VenomTime 92.5, overall 87.4 ([score](docs/EFFICIENCY.md#re-score-2026-12-24-after-phase-2a)). [Receipt](docs/releases/RELEASE_2026-12-22_EFFICIENCY_PHASE2A.md#compatibility).
- P2-4b (skip unchanged spreadsheets) is parked. Efficiency Phase 2b and Phases 3 to 5 are not approved.
- The owner picks other work from docs/BACKLOG.md.
