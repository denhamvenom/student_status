# Release 2026-12-22: Efficiency Phase 2a (with the Zeffy unlinked-page change)

**Status: merged to main and deployed to production Convex (amicable-eel-413) on December 20 and 22, 2026, each step with the owner's explicit OK. Main after: `761c970`. Production function count after: 789.**

Plan, decisions and score: [EFFICIENCY.md](../EFFICIENCY.md) and [DECISIONS.md](../DECISIONS.md#efficiency-audit-and-phase-1-december-18-2026). The owner approved Phase 2a on December 19 and 20, 2026; Phases 3 to 5 are not approved. Before this: [Efficiency Phase 1](RELEASE_2026-12-19_EFFICIENCY_PHASE1.md).

Before this release, main was `df5e1eb` and production had 769 functions. Both sites publish from main on merge, before the Convex deploy.

## Scope and order

Times are UTC merge times; deploy times are not recorded.

| # | PR | What | Merge commit | Merged | Convex deploy | Functions after |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | #110 | Zeffy: skip payments from campaigns not linked to a student | `8fc9662` | 2026-12-20 17:43 | yes | not recorded |
| 2 | #146 | P2-8: archive sweep hourly | `e671698` | 2026-12-20 17:49 | yes | not recorded |
| 3 | #144 | P2-1: Parent Home refresh | `493885c` | 2026-12-20 17:54 | yes | not recorded |
| 4 | #149 | P2-7: reminders read only due deadlines | `d57fd75` | 2026-12-20 18:02 | yes | not recorded |
| 5 | #148 | P2-6: volunteer eligibility check daily | `097562b` | 2026-12-20 18:08 | yes | not recorded |
| 6 | #150 | P2-10: staff "waiting" counts in batches | `84f5ad8` | 2026-12-20 18:14 | yes | not recorded |
| 7 | #145 | P2-12a: VenomTime reads less per tap | `5f69ca9` | 2026-12-20 18:22 | yes | not recorded |
| 8 | #147 | P2-11: Team reports stop reloading each minute | `5acb754` | 2026-12-20 18:28 | none (frontend only) | - |
| 9 | #151 | P2-14: skip unchanged finance writes | `abd779b` | 2026-12-20 22:18 | yes | 773 |
| 10 | #152 | P2-9: Team roster loads in parallel | `fe3bb27` | 2026-12-20 22:26 | **refused** by Convex's typecheck | 773 (unchanged) |
| 11 | #156 | Fix: typecheck Convex files with the deploy config | `cd7e9dc` | 2026-12-22 17:20 | yes; also delivered #152's backend | 774 |
| 12 | #154 | P2-2: Mentor Home reads current invites | `74be04f` | 2026-12-22 17:29 | yes | 775 |
| 13 | #155 | P2-12b: report state at close, receipt purge | `c589046` | 2026-12-22 17:30 | yes | 776 |
| 14 | #153 | P2-5: Zeffy handles new or changed payments | `7264c41` | 2026-12-22 17:31 | yes | 782 |
| 15 | #159 | P2-4a: Attendance spreadsheet from stored totals | `3047acf` | 2026-12-22 17:40 | yes | 784 |
| 16 | #158 | P2-3: Parent volunteer card | `0529e68` | 2026-12-22 17:41 | yes | 784 |
| 17 | #157 | P2-10b: staff Events list in pages | `9decfb2` | 2026-12-22 17:44 | yes | 785 |
| 18 | #160 | P2-15: notifications in batches | `d3a9bb5` | 2026-12-22 17:50 | yes | 789 |
| 19 | #162 | P2-9b: Team roster screen uses `coachRoster.overview` | `6fb2a58` | 2026-12-22 18:32 | none (frontend only) | 789 (unchanged) |
| 20 | #163 | P2-13: closed-meeting attendance rebuilt in batches | `761c970` | 2026-12-22 18:39 | yes | 789 (unchanged) |

The refused deploy stopped before upload. The Team roster screen published by #152 calls only functions that were already in production.

## What people see

- **Coach and Travel Lead, Events (#157):** the list loads the next 60 days first, then "Show more events" adds more. The "N waiting" counts look the same (#150).
- **Everyone with an Events list (#157):** "Show more events" no longer blanks the screen. While later events are not loaded, "Later events are not shown yet." shows above the button.
- **Coach and Travel Lead, Team reports (#147):** the report no longer reloads each minute or jumps back to the first page. The header shows "As of {Mon D, h:mm a}" and a "Reload report" button.
- **Coach, Zeffy (#110):** payments to team forms and other pages that are not student fundraising pages are skipped. A student fundraising page not connected to a student shows one review item, not one per payment. The summary and footer text say so.
- **VenomTime (#145):** a tap for a student who is no longer on the active roster now says so and asks to reload VenomTime, instead of locking the kiosk's commands.
- **Volunteer spots (#148):** a few kinds of change now free a spot only at the daily 4 PM Chicago check (list under D-2 in DECISIONS.md).
- **Attendance after a meeting closes or is corrected (#163):** "updating" should show for less time. Not measured on a deployment.

## Backend changes

Numbers are from the PR tests on synthetic data, not measured on production. "Reads" means documents read.

| PR | Measure | Before | After |
| --- | --- | --- | --- |
| #144 | Parent summary reads, 150 future events | 316 | 165 |
| #154 | Mentor Home reads, 450 past invites | about 900 | at most 60 (once older invites are stamped) |
| #154, #158 | Times Mentor Home and the volunteer card re-ask in a quiet hour | about 60 | 1 |
| #158 | `openJobs` / `mySignups` reads with others' and past history | 337 / 312 | 73 / 47 |
| #159 | Attendance spreadsheet reads, 50 students and 40 sessions | 4,635 | 674 |
| #153 | Zeffy check, 1,800 recorded and 5 new payments | about 1,867 mutations, about 11,000 reads (estimate) | 4 mutations, 1,451 reads |
| #153 | Zeffy check, nothing new | not recorded | 3 mutations, 373 reads |
| #148 | Volunteer eligibility check | every hour | once a day, and right after most changes |
| #149 | Idle reminder hour, 250 events and 500 requirements | about 1,250 reads | at most 3 |
| #146 | Archive safety sweep runs a day | 1,440 | 24 |
| #150 | "N waiting" requests | one per event card | one per 100 events |
| #157 | Staff Events, 300 events | 204 reads, 200 events shown | 65 reads for the first 60; all 300 reachable |
| #152, #162 | Team roster, request rounds at 120 students | about 6 to 9 | 2 (3 between #152 and #162) |
| #145 | VenomTime activity reads, 60 students after 30 taps | 126 | 66 |
| #155 | Report-state writes per tap on an open session | 1 | 0 |
| #155 | Timeclock command receipts kept | forever | about 7 days |
| #151 | Writes when a finance refresh changes nothing | 11 | 0 |
| #160 | Notice to 200 people without devices: transactions / reads | 201 / 800 | 1 / 200 |
| #160 | Notice to 200 people with devices, 20 unread: transactions / reads | 601 / 6,000 | 13 / 6,400 |
| #163 | Background steps to rebuild a 30-student meeting | 36 | 8 |
| #163 | Queries, 30 students: close with no earlier meetings / close with 30 earlier / one correction with 30 earlier | 2,271 / 2,811 / 4,033 | 2,069 / 2,609 / 3,831 |

#163 mostly saves function calls and shortens "updating". A correction still rebuilds the whole meeting.

Production calibration (D-8, December 20, 2026, read only, with the owner's OK): production is well below the sizes the rubric assumes and there were no read-limit warnings in the 72 hours before it, so Phase 2a is mostly about staying cheap as the season grows.

## New indexes, tables and fields

No indexes were deleted.

| PR | Added |
| --- | --- |
| #149 | `events.by_seasonId_and_archived_and_signupClosesAt`, `events.by_seasonId_and_archived_and_roomDeadline`, `requirements.by_dueAt` |
| #153 | `students.by_fundraiserLinkKey_and_fundraiserUrl`; optional `students.fundraiserLinkKey`; table `zeffyPaymentDigests` (`by_bucket`) |
| #154 | `eventMentorInvites.by_mentorUserId_and_status_and_eventEndsAt`, `eventMentorInvites.by_eventEndsAt`; optional `eventMentorInvites.eventEndsAt` |
| #155 | `timeclockCommands.by_at`; daily receipt purge at 10:00 UTC |
| #158 | `volunteerSlots.by_seasonId_and_removedAt_and_endsAt` |
| #159 | tables `attendanceStudentTotals` (`by_seasonId_and_studentId`) and `attendanceStudentTotalsBackfills` (`by_key`) |

## Compatibility

Public function changes are additive for one release. #163 changes no public function, schema or access rule.

- New: `coachRoster.overview` (#152), `workflowSummaries.waitingSignupsForEvents` (#150), `timeclockRoster.clockActivity` (#145), `app.staffEventsPage` (#157).
- New optional return fields: `nextChangeAt` (Parent summary, Mentor Home, "who is here", `volunteer.openJobs`), `truncated` (`volunteer.openJobs`), and the console status fields VenomTime uses (#145).
- Deprecated at this release, then removed from the code on December 23, 2026 (PR #173; production Convex is deployed from main right after that merge on December 23, 2026, and the result is recorded on PR #173):

| Function or use | Still used by at this release | December 23, 2026 |
| --- | --- | --- |
| `coachRoster.directory` | no current screen (the Team roster screen stopped calling it in #162) | removed |
| `coachRoster.list` | no current screen | removed |
| `timeclockRoster.clockStatus` | VenomTime's fallback when the backend does not offer `clockActivity` | removed, with the fallback; `consoleStatus` still returns `activityStatus` for screens already open |
| `workflowSummaries.waitingSignups` | no current screen | removed |
| `studentHome.parentSummary` with a moving `asOf` (the function stays) | the event page's requirement rows (`EventRequirementRows.tsx`) passed a 30-second clock | the rows now move `asOf` only at the server's next change |

`app.listEvents` is not deprecated.

Copies left open from before these dates stop working, until reloaded, once the removal is deployed: a VenomTime screen from December 20 or earlier (when an event is selected), and a Venom Status tab's Team roster (December 22 or earlier) and staff Events list (December 20 or earlier).

## Operating notes and rollback

- Rollback: a revert PR on main, then deploy main. Keep the added schema fields and tables in `convex/schema.ts`: Convex refuses a schema that existing rows do not match.
- **Attendance spreadsheet (#159):** the next scheduled update after the deploy starts filling the stored totals; the one after that uses them. Nobody runs anything by hand. If the backend is rolled back and later deployed again, a Coach chooses **Recalculate attendance** once.
- **Notifications (#160):** avoid rolling back on a weekday between 7:30 AM and 4 PM Chicago. Pushes held for quiet hours would be lost; Inbox notices are safe.
- **Push (#160):** the push address check for saved devices is stricter, and each push has a 15-second limit. A saved device whose address is not a plain address of the four known push services is removed at its next push, and that person turns notifications on again.
- **Zeffy (#110, #153):** the owner checks the Zeffy review list. The first check after the #153 deploy is one larger run that fills the digest.
- **Mentor invites (#154):** the hourly sweep stamps older invites, normally within the first hour.
- **Archive (#146):** an event whose own timer is missing archives up to an hour after it ends.
- **Attendance rebuild (#163):** rolling back is safe at any time. How long one step takes was not measured on a deployment.

## Not released yet

- P2-4b (skip spreadsheets whose data did not change): parked. It needs change tracking on every write in the app, and after #159 two updates a day are already cheap.
- Removal of the deprecated functions above (not part of this release): removed from the code December 23, 2026 with the owner's OK (PR #173). Production Convex is deployed from main right after that merge on December 23, 2026, and the result is recorded on PR #173.
- [#140](https://github.com/denhamvenom/student_status/pull/140) (Phase 1 removals): on hold until on or after December 26, 2026.
- Re-score with rubric v1.1 after the removal PR.

## Validation

Review results are from the PR texts and the lead's review records.

| PR | Reviews |
| --- | --- |
| #110 | Opus correctness, two rounds, no High. Zeffy screen not checked in a browser |
| #144 | Tier 2: Opus correctness, approve with changes, fixed |
| #145 | Tier 3: security approved; correctness found two Mediums, fixed. VenomTime browser check not run |
| #146 | Tier 3: correctness and security approved |
| #147 | Tier 1 (Sonnet) |
| #148, #149, #150 | Tier 3: correctness approved with changes or Lows, fixed; security approved |
| #151 | Tier 3: correctness approved, no High or Medium; security approved, its one Low (a rebuild must rewrite every aggregate entry) fixed |
| #152 | Tier 3: correctness found one High (the screen called a function added in the same PR), fixed and re-checked; security approved |
| #153 | Tier 3: correctness approved with one Medium, fixed; security found two Lows, fixed and re-checked |
| #154 | Tier 3: correctness approved with changes, fixed; security approved |
| #155 | Tier 3: correctness and security approved, no High or Medium; the Lows are fixed |
| #156 | Tier 1 (Sonnet) |
| #157 | Tier 3 with Sonnet wording and screen; all findings fixed and re-checked. Not checked in a browser |
| #158 | Tier 3: both approved with fixes; the security fix was re-checked and approved |
| #159 | Tier 3: both approved, no High |
| #160 | Tier 3: all findings fixed; security re-checked and approved. Real push delivery not tested |
| #162 | Tier 1: one Sonnet review, passed. Not checked in a browser |
| #163 | Tier 3: Opus correctness and Opus security, no High |

CI results per PR, production dry-run output and the published site builds are not recorded. [#164](https://github.com/denhamvenom/student_status/pull/164), which carries these notes, also fixes two invitation limit tests that failed now and then (test only).

## Lessons

- Convex typechecks with `convex/tsconfig.json`, which has no `@/` alias; CI did not use it, so #152 passed CI and the deploy was refused. Since #156 `bun run typecheck` covers both.
- Sites publish on merge, before the Convex deploy: a screen must not call a public function added in the same PR unless it falls back (#152, #157).
