# Handoff

December 18, 2026 | main `822a9c2`

## Student Status

- Since the November 11 usability audit ([#88 receipt](docs/releases/RELEASE_2026-11-10_USABILITY_AUDIT.md)) main gained: Team spreadsheets ([#92](docs/releases/RELEASE_2026-11-12_TEAM_SPREADSHEETS.md), [#93](docs/releases/RELEASE_2026-11-12_TEAM_SPREADSHEETS_ALL.md), event sheet [attendance](docs/releases/RELEASE_2026-11-29_EVENT_SHEET_ATTENDANCE.md) and [backfill](docs/releases/RELEASE_2026-11-29_EVENT_SHEET_BACKFILL.md)), [attendance report months](docs/releases/RELEASE_2026-11-19_ATTENDANCE_REPORT_MONTHS.md), [brand alignment](docs/releases/RELEASE_2026-11-30_BRAND_ALIGNMENT.md), [bulk adult invites](docs/releases/RELEASE_2026-12-01_BULK_ADULT_INVITES.md), event audience edit (#105) and the assistant agent, team money and Claude connector (#107-#109; no receipts, see DECISIONS.md), and the CI `check` workflow (#120).
- Latest: Efficiency Phase 1, PRs #130 to #138 (main `4139f92`, deployed to production Convex amicable-eel-413 on 2026-12-19; 760 functions). [Receipt](docs/releases/RELEASE_2026-12-19_EFFICIENCY_PHASE1.md). Before it: Parent volunteer sign-ups, PR #123 (main `2d691bc`, deployed to production Convex amicable-eel-413 on 2026-12-16; 703 functions). [Receipt](docs/releases/RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md).
- Receipts for #92, #93, #98, #100-#102 still say "prepared"; their code was on main for the December 15 production deploy (see the Media M1 and M4 receipts). Docs PRs #122 (team instructions, persona kit) and #124 merged December 17. Older releases: CHANGELOG.md and docs/releases/. Team Calendar meetings (PR #80, main `1e9768b`) has no receipt; its code reached production with the November 8, 2026 deploys from main. Behavior: docs/EVENT_CALENDAR_SYNC.md.

## Timeclock

- Clocking, PIN controls, automatic closing, fixed event roster and historical import are implemented; rollout reached 100% (shown as VenomTime since the brand alignment). Calendar checks run at 6 AM/3 PM Central plus manual refresh. Coaches, Mentors and Travel Leads sign in; Group clock-in asks for the PIN ([receipt](docs/releases/RELEASE_2026-11-08_TIMECLOCK_ACCESS_GROUP_PIN.md)). Group clock-in needs `TIMECLOCK_OPERATOR_PIN` on production (VERIFY; no receipt records it).

## Venom Media

- M1-M4 merged and deployed December 15 (`apps/media`; [M4 receipt](docs/releases/RELEASE_2026-12-15_MEDIA_M4_DIRECTORY_TEMPLATES.md)). Plan, design and its own current HANDOFF are in the `venom-media` repo.

## In progress

- Active checkout: feature work happens in `wt-*` worktrees made from origin/main (docs/REPOSITORY.md); the shared `student-status-app` checkout is stale and is left alone. Open PRs: #95, #96 (state machines), #110 (Zeffy skip unlinked), #117 (Media M4a R2 storage). This docs refactor is PR #125 (branch `docs/agent-docs-refactor`; it supersedes #91 and #106, both closed).

- Efficiency Phase 1 (with the dependency and flaky-test fixes) was merged and deployed to production Convex amicable-eel-413 on 2026-12-19 with the owner's OK: PRs #130 to #138, 760 functions after. [Receipt](docs/releases/RELEASE_2026-12-19_EFFICIENCY_PHASE1.md). Score, baseline and decisions D-1 to D-11: [docs/EFFICIENCY.md](docs/EFFICIENCY.md), [docs/DECISIONS.md](docs/DECISIONS.md#efficiency-audit-and-phase-1-december-18-2026). PRs #95 and #96 were brought up to date by the lead on 2026-12-19: main merged into `feat/state-machines-w1` (`85071a8`) and w1 into `feat/state-machines-w2` (`a91cd5c`), no conflicts, CI passed on both PRs, and an Opus check of the merged tree found no High or Medium issues. Their merge and production deploy still need the owner's OK. When they ship, deploy Convex right after each merge: an older open copy of the site does not know the new "inactive" account status, and the new site's held-fundraiser close needs the new backend. This docs PR also records D-1 to D-11, the Timeclock roster wording (D-4) and the release receipt.

## Owner decisions

- Owner (November 8, 2026): signed-in production walkthroughs are the owner's own routine; do not list them as open items. More: docs/DECISIONS.md "Roles and standing OKs".

## Top open risks

- Deploy evidence (VERIFY): Worker version IDs are not recorded for any release since 2026-11-07 ([audit receipt](docs/releases/RELEASE_2026-11-08_AUDIT_CLEANUP.md)); Node actions (push, email) are not confirmed running, because every production dry run since 2026-10-28 prints a blank "Change the server's version for Node.js actions" line and no receipt closes it.
- Team spreadsheets: production Google settings, folders, export switch and the one-time `startNow`, `refreshPastEvents` and backfill runs are not recorded (VERIFY). [Receipt](docs/releases/RELEASE_2026-11-12_TEAM_SPREADSHEETS.md)
- First production run of `volunteerNotices:hourly` and Google sign-in after the December 16 deploy are not confirmed (VERIFY). [Receipt](docs/releases/RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md)
- Not confirmed (VERIFY): the first `eventSeries:tick` run and the Tuesday "Team Meeting" series import ([receipt](docs/releases/RELEASE_2026-11-04_EVENT_AUDIENCES.md)); Mentor Home indexes finished backfilling ([receipt](docs/releases/RELEASE_2026-11-07_MENTOR_HOME.md)).
- App install and push have not been tried on a real iPhone or Android phone against production. [PWA receipt](docs/releases/RELEASE_2026-11-02_PWA_PUSH_NOTIFICATIONS.md)
- Recalculate attendance (Coach-only) must run before kickoff (January 9, 2027) and after any kickoff change. [Backlog](docs/BACKLOG.md#product)
- Real PDF signing stays deferred by the owner; backup/restore has not been proven; the history secret scan and dependency vulnerability inventory have not been done. [Backlog](docs/BACKLOG.md#securityrecovery)
- Full-suite load timeouts (`feeBulk` and others) are an accepted known issue; never present targeted reruns as a clean suite. [Backlog](docs/BACKLOG.md#testing)

## Next

- Efficiency Phase 2 awaits the owner's go-ahead (the D-8 production calibration goes with it). Phases 3 to 5 are not approved yet.
- Phase 1 is released. The four deprecated functions (`attendanceOperations.workspace`, `withdrawals.wholeTeamLeaveNotices`, `app.readinessEvents`, `app.studentDashboard`) are removed in the perf/remove-deprecated-functions PR (pending merge and deploy).
- Media package follow-up: move `@convex-dev/auth` in `apps/media` to ^0.0.100 (the root `overrides` entry covers it until then).
- The owner picks other work from docs/BACKLOG.md.
