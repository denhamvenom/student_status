# Release 2026-11-29: Event spreadsheets keep updating after the event, with attendance

**Status: prepared on branch `feat/event-sheet-attendance` (from origin/main `d3e06db`); not merged and not deployed.** Production needs the owner's approval. The merge commit, deploy time and production checks go in the PR and HANDOFF.md after release.

(Update 2026-12-17: merged as PR #100, `2af25cb`, 2026-11-29. The deploy time and production checks were not recorded here or in HANDOFF.md; production state not recorded; VERIFY.)

| Item | Value |
| --- | --- |
| Commits | Recorded in the PR |
| Development Convex deploy | Not synced from this branch |
| Production Convex deploy | Pending: `bunx convex deploy` from a clean main equal to origin/main after the PR is merged |

## Scope
- **Problem:** per-event spreadsheets are meant to update until 7 days after an event ends. `convex/eventArchive.ts` marks every event archived the minute it ends, and the export skipped archived events, so each event file stopped at its end time, before clock-ins arrived, and the Attendance tab never appeared. Seen on production: an outreach event on 2026-11-21 had a Timeclock session with 17 clock-ins, but its file was last written at 5 AM that day.
- **Fix (`convex/lib/sheetEvents.ts`, `convex/sheetExports.ts`):** `eventQualifies` no longer looks at `archived`; the 7-day end-time window decides. Canceled events, Team meetings and repeating-meeting occurrences stay excluded. `qualifyingEvents` reads both archived values of the existing `by_seasonId_and_archived_and_endsAt` index. The Events card ("current" or frozen, `status`) and the run step that drops files (`claimNext`) use the same rule.
- **Manual archive:** nothing else sets an event's `archived` to true. Only `eventArchive.sweep` and `eventArchive.atEnd` do, and both fire only after the end time (the sweep also un-archives an event whose end moves into the future). So archived always means ended and the time window is the only rule needed.
- **Who's going tab (`convex/sheetKinds/event.ts`):** when the event has attendance data, three columns are added: Showed up (1 hour or more) (Yes at 1 hour or more clocked across all of the event's sessions together; exactly 60 minutes is Yes), First clock-in and Last clock-out, in the same date and time format as the Attendance tab. The headers avoid "Clocked in", which the Attendance tab uses as a Yes/No column. A student who never clocked in has empty times and No. Without attendance data the tab is unchanged. The Attendance tab's columns are unchanged.
- **Still clocked in:** while a student's last clock-in is open (session open, no clock-out), Last clock-out shows "Still clocked in" instead of the capped time, and Showed up (1 hour or more) is blank, not No, if their total is under an hour (Yes once it reaches an hour). The loader gets this from a new `effectiveIntervalRows` in `convex/lib/effectiveIntervals.ts` (the same intervals plus an `open` flag); `effectiveIntervals` returns exactly what it did before, so its other callers are unaffected.
- **Overlapping clock-ins:** clocked time merges overlapping intervals before adding, so the same minutes are never counted twice. This applies to Showed up and to the Attendance tab's Total hours.
- **Summary tab:** the existing Showed up row (anyone who clocked in) is renamed Clocked in (any time), and a new row Showed up (1 hour or more) is added, so the two counts cannot be confused. Wording is in docs/LANGUAGE.md.
- **One-time refresh (`sheetExports:refreshPastEvents`, internal):** rewrites the event files of every event of the active season that is not canceled, not a Team meeting or repeating-meeting occurrence, and starts within 60 days, including events past the 7-day window. Outside the window it rewrites only files that already exist: it never makes a file for an old event, and if an old event's spreadsheet is missing, in the trash or moved in Drive it is skipped (`pastEvents.notFound` counts them, and the run's total drops by that many). Events inside the window behave as in any update. It reuses the normal run machinery (`sheetExportRuns`, trigger `server`, pending list, lease, `GOOGLE_SHEETS_EXPORT_ENABLED` and credential checks) and writes at most 150 files per run; when more are left the next batch starts by itself (`refreshNextBatch`, retried every 5 minutes up to 12 times while another run holds the update). Ordinary runs plan only events inside the window, so old files are frozen again afterwards.

Run once, after deploy, with the owner's approval for the deployment: `npx convex run sheetExports:refreshPastEvents` (add `--prod` only when the owner has approved production). It answers `{ status, files, moreToCome }`; `alreadyUpdating` means another update is running, so run it again after that one ends.

## Operating notes for the refresh
- Run it away from the 5 AM and 6 PM Chicago updates (for example midday). While a refresh holds the update, a scheduled update that comes due is skipped (it answers already updating), and the next one is hours away.
- If it stops partway (its hold was taken over, it was stopped, or the next batch gave up after 12 retries), just run the command again. Files already rewritten are unchanged by a second pass, so it only redoes the work that is left.
- Batches are cut by position in the list of events. If events are added, canceled or moved while it runs, the cut can shift; running it again covers anything missed.

## Schema
Additive: `sheetExportRuns.pastEvents` (optional object with optional `nextOffset` and `notFound`) marks a refresh run. No new index, no backfill.

## Verification (implemented, reviewed, tested)
- `bun run typecheck` (root config, which includes `convex/`) and `bunx tsc --noEmit -p convex/tsconfig.json`: pass.
- `bunx vitest run` on `convex/lib/sheetEvents.test.ts`, `convex/sheetKinds/event.test.ts`, `convex/sheetExports.test.ts`, `convex/sheetExportsAll.test.ts`, `convex/sheetArchive.test.ts` and `convex/eventArchive.test.ts`: 138 of 138 passed. `convex/timeclock.test.ts`, `convex/timeclockHistoryImport.test.ts` and `convex/lib` (they share `effectiveIntervals`): 310 of 310 passed.
- New or changed tests: an archived event qualifies within 7 days of its end and not after; canceled, Team and repeating events are excluded; an archived ended event keeps its file updating and then freezes on the card; Who's going with 59 minutes (No), exactly 60 minutes (Yes) and 61 minutes over two clock-ins (Yes); overlapping clock-ins counted once in Who's going and Total hours; Still clocked in with the blank or Yes Showed up cell; first and last times; no-attendance case unchanged; the refresh includes an old event that has a file, skips canceled, Team and never-written events, never makes a file for an old event whose spreadsheet is gone, trashed or moved (while making one for an event in the window), refuses while another run holds the lease or updates are off, batches past 150 files and schedules the next batch.
- `eslint` clean on the changed files.

## Validation limits
- Not run against Google or a Convex deployment; the Google calls are the existing fake in the tests.
- The full `bun run check` (lint, whole test suite, build) was not run for this branch.
- Open production check after deploy and refresh: the 2026-11-21 outreach event's file shows the Attendance tab and the new Who's going columns.

## Rollback
- Revert the merge commit on main and redeploy main. The new schema field is optional, so older code and existing data are unaffected.
- Files already rewritten stay as written; the next ordinary update rewrites files inside the window with the old layout, and old files outside it stay as they were refreshed.
