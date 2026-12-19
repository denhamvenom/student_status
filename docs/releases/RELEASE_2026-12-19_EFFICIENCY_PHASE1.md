# Release 2026-12-19: Efficiency Phase 1 (with dependency advisories and flaky tests)

**Status: merged to main and deployed to production Convex (amicable-eel-413) on 2026-12-19, each step with the owner's explicit OK. Production function count after: 760.**

Plan, decisions and score: [EFFICIENCY.md](../EFFICIENCY.md) and `docs/DECISIONS.md` (Efficiency audit and Phase 1, December 18, 2026). Go-ahead covered Phase 1 (P1-1 to P1-8), P4-1 and P4-2; Phases 2 to 5 are not approved.

| Item | Value |
| --- | --- |
| Rollback baseline | main `822a9c2`, 754 functions on amicable-eel-413 |
| Convex deploy | Yes, per backend PR below. Every backend change is additive: old public functions are kept for one release |
| New indexes | Four (listed below). No indexes deleted |
| Frontend | Venom Status and VenomTime publish from main automatically. Logo smaller on both sites; Venom Status screens changed as listed |

## Scope and order
Each PR was merged only after its branch was up to date with origin/main and PR CI was green on that exact tree. Deploy times are UTC.

| PR | What | Merge commit | Production deploy | Functions after |
| --- | --- | --- | --- | --- |
| #131 | Three flaky tests made deterministic (tests only) | `ae67528` | none | 754 |
| #130 | Smaller logo, sized, on both sites | `d5b50b3` | none (frontend only) | 754 |
| #132 | `@convex-dev/auth` 0.0.100 (chosen over 0.0.99: later patch on the same 0.0.x line), dependency advisories | `cc8ca8d` | 18:11:01 to 18:11:35 | 754 |
| #134 | Calendar full refresh limited to the active season; new index `timeclockOccurrences.by_source_and_seasonId_and_cancelled` | `cea2b11` | 18:17:24 to 18:17:58 | 754 |
| #136 | Student participation read per listed event (permission page and five other places) | `145eb33` | 18:24:42 to 18:25:16 | 754 |
| #138 | Home and Events 60-day window; new indexes `events.by_seasonId_and_archived_and_startsAt` and `events.by_seasonId_and_archived_and_seriesId_and_startsAt` | `e85332a` | 18:31:04 to 18:31:38 | 755 |
| #133 | Attendance corrections picker paged | `f5c6fc8` (merged 18:36:13) | done 18:37:52 | 757 |
| #135 | Leave notices paged, Dismiss all | `5456e8f` (merged 18:42:26) | done 18:43:41 | 759 |
| #137 | Readiness list and spreadsheet status cuts; new index `sheetExportFiles.by_seasonId_and_kind_and_updatedAt` | `4139f92` (merged 18:50:18) | done 18:51:29 | 760 |

Notes:
- #138 was stacked on #136; it was retargeted to main after #136 merged, and the `perf/participation-index` branch was kept.
- #132: main CI passed on `cc8ca8d` first; `@convex-dev/auth` 0.0.100 and `convex` 1.46.0 (the owner's pin) were installed in `wt-release` before the deploy.
- For #133, #135 and #137 the deploy ran right after the merge and finished 1m11s to 1m39s later, so the backend was ready about when the site build published.
- Deprecated, kept for one release: `attendanceOperations.workspace` (#133), `withdrawals.wholeTeamLeaveNotices` (#135), `app.readinessEvents` (#137), `app.studentDashboard` (#138).

## What people see
- **Logo (#130):** the hornet logo is a small picture (11 KB instead of 135 KB) with its space reserved, on both sites. Same artwork.
- **Attendance corrections (Coach, #133):** meetings load 25 at a time, newest first, with "Show more meetings".
- **Student and Parent Home (#138):** events starting within 60 days, plus later one-off events (up to 100). Over a cap Home says "Home shows only some upcoming events. Open Events to see them all." Home no longer reads the full events list.
- **Events list (Students and Parents, #138):** the first page is the 60-day window; "Show more events" loads 50 more. The staff Events list is unchanged.
- **Withdrawals, Left Whole Team events (Coach and Travel Lead, #135):** 50 notices at a time with "Show more notices". Coaches get "Dismiss all {n} shown" (or "Dismiss all {n}" once everything is loaded), confirmed with "Dismiss all {n} leave notices?" and "They will be hidden from this list for good. Notices not shown yet stay."
- **Readiness page (#137):** shows up to 100 events, soonest upcoming first, then the most recent past ones. When more exist: "Not every event is listed here. This page shows up to 100 events: the soonest upcoming ones first, then the most recent past ones."
- **Team spreadsheets card (#137):** "This list shows {n} events: current events first, then the most recent past events. Other events are not listed here." When a run skipped events: "Venom Status makes spreadsheets for up to 500 events at a time, so spreadsheets for events further away are added as the earlier ones finish."
- **Mentor student list and team reports (#136):** a report too large to show says "This report has too many events and students to show at once. Ask a Coach for the full list." instead of failing or silently showing "unknown".
- **No screen change:** calendar refresh (#134), permission page and other participation reads (#136, same results), sign-in library (#132), tests (#131).
- Edge cases (#136): a student with two sign-up rows for one event (not expected) now shows the earliest row on Home, and the team report counts that event once. The Add-a-fee picker no longer lists archived events among sign-ups (it only offers current events).
- Known (#138): a single meeting moved more than 60 days out shows on Home only once it is within 60 days (always on Events).

## Not changed
- Data, permissions and access rules; no environment variables were set.
- Parent Home's next-event lookup and the staff Events list (Phase 2).
- Google's `timeMax` horizon for the calendar sync (deferred).

## Validation
From the PR descriptions. Each PR's CI passed before merge (see Scope and order).
- #131: Tier 1 (Sonnet) approved. Failures reproduced before, 20/20 sequential and 48/48 under load after; the second commit fixed two more flaky tests (Sonnet re-review: approve).
- #130: Tier 1 (Sonnet) approved; renders identical at displayed size and 3x.
- #132: Tier 3. Opus correctness approved; Opus Reviewer security approved (13 lockfile integrity hashes checked against npm). `bun audit`: 41 advisories (5 critical, 14 high) before, 30 (0 critical, 8 high) after. Sign-in was not using the fixed flows before either; no code change was needed.
- #134: Tier 3. Opus correctness approved (four Lows addressed); Opus Reviewer security approved.
- #136: Tier 3. Opus correctness approved with changes (Mentor-list bound fixed, re-check resolved); Opus Reviewer security approved (duplicate-row hardening added, re-check resolved); Sonnet wording done. New read tests: 9 (5 of the original 6 fail on the old code).
- #138: Tier 3. Opus correctness requested changes (three Mediums), fixed and confirmed by the lead from tests and diff; Opus Reviewer security approved; Sonnet wording approved with changes. 25 new window tests.
- #133: Tier 2. Opus correctness approved with changes, all done. Paging test walks 520 meetings.
- #135: Tier 3. Opus correctness approved with changes, done; Opus Reviewer security approved with changes, resolved on re-check; Sonnet wording approved after five changes.
- #137: Tier 3. Opus correctness approved with changes, done; Opus Reviewer security approved; Sonnet wording done (two strings).

## Deploy method (each backend PR)
`wt-release` pulled (HEAD equal to origin/main, clean), `bun install --frozen-lockfile`, then `bunx convex deploy --env-file .env.release-production --typecheck enable --codegen disable --dry-run`: target amicable-eel-413, "No indexes are deleted by this push", and the known blank "Change the server's version for Node.js actions" line. Then the same command with `-y`, then `bunx convex function-spec --env-file .env.release-production`.

## Checks after
- Main CI green on `4139f92`.
- students.team8044.org serves a new build: entry `assets/index-CUW5BsPI.js` (was `index-DYc923C8.js` before the release).
- timeclock.team8044.org serves `assets/index-yPEg__cx.js` (unchanged name). Later PRs changed no VenomTime screens; #132 raised its sign-in library to `@convex-dev/auth` ^0.0.100 and Vite to ^8.4.4 in `apps/timeclock/package.json`, and the live entry file name stayed `index-yPEg__cx.js`. Whether the Timeclock site rebuilt after #132: VERIFY in the Cloudflare dashboard.
- The logo is 11,290 bytes on both sites.
- Production function counts after each deploy are in the table above, from `function-spec`.

## Limits
- Exact Worker version IDs per commit are not recorded here. (VERIFY in the Cloudflare dashboard.)
- The efficiency score has not been re-scored after the release; the plan projects about 81.4% overall after Phase 1 (baseline 79.1%). Re-score with [EFFICIENCY.md](../EFFICIENCY.md).
- Whether Node actions (push, email) run on production is still unconfirmed, as in earlier releases (the blank dry-run line above).
- Real read savings are not measured on production; the plan's numbers are estimates (D-8 calibration is scheduled with Phase 2).

## Rollback
Every backend change is additive and the old functions are kept. Roll back with a revert PR on main, then deploy main from `wt-release`: behavior returns to `822a9c2`. The four new indexes can stay.

## Follow-ups
- Remove the four deprecated functions in a later PR once old copies of the app are gone.
- Move Venom Media to `@convex-dev/auth` ^0.0.100 in a Media PR, then drop the root `overrides` entry.
- Phase 2 needs the owner's go-ahead (D-8 calibration with it).
- Re-score with `docs/EFFICIENCY.md`.
