# Release 2026-11-29: Make spreadsheets for named past events

**Status: prepared on branch `feat/event-sheet-backfill` (from origin/main `2af25cb`, which includes PR #100); not merged and not deployed.** Production needs the owner's approval. The merge commit, deploy time and the one run on production go in the PR and HANDOFF.md after release.

(Update 2026-12-17: merged as PR #101, `2121777`, 2026-11-29. The deploy time and whether the one-time run happened on production were not recorded; production state not recorded; VERIFY.)

| Item | Value |
| --- | --- |
| Commits | Recorded in the PR |
| Development Convex deploy | Not synced from this branch |
| Production Convex deploy | Pending: `bunx convex deploy` from a clean main equal to origin/main after the PR is merged |

## Scope
- **Problem:** two past events (2026-10-22 and 2026-11-06) ended before team spreadsheets launched, so they never got files. `sheetExports:refreshPastEvents` (PR #100) rewrites old event files that exist but never makes one for an event outside the 7-day window.
- **Fix (`convex/sheetExports.ts`, `convex/schema.ts`):** `refreshPastEvents` takes an optional `makeFor` list of event ids (at most 20; more is refused with no run started). For each listed event of the active season that could have files (not canceled, not a Team meeting or repeating-meeting occurrence, starting within 60 days), the run plans exactly the files a normal in-window update would make: the event file, plus Fees and Travel emergency where `eventKindApplies` says so. It plans them even when no file exists, and lets the step make the spreadsheet (`noCreate` is false for listed events only). Files land in the normal Events, Money and Health folders with normal names, and they are frozen afterwards because they are outside the window, so ordinary updates leave them alone.
- **Unchanged:** unlisted old events keep today's rule (rewrite existing files only, never make one). Without `makeFor` the behaviour and the answer (`{ status, files, moreToCome }`) are identical to before. The usual checks stay: lease, `GOOGLE_SHEETS_EXPORT_ENABLED` and credentials, active season.
- **Ignored ids:** a listed id that is in another season, canceled, a Team or repeating event, more than 60 days ahead, or not an event is skipped, and the answer adds `ignored: [...]` with those ids. `ignored` appears only when `makeFor` was given and the run started.
- **Batches:** the valid listed ids are stored on `sheetExportRuns.pastEvents.makeFor` and passed to each follow-up batch (`refreshNextBatch` takes an optional `makeFor`, also across its 5-minute retries), so a listed event that falls in a later batch is still made.

## Command
Run once, after deploy, with the owner's approval for the deployment (add `--prod` only when approved for production). Get the two event ids from the Events data first.

`npx convex run sheetExports:refreshPastEvents '{"makeFor":["<id>","<id>"]}'`

It answers `{ status, files, moreToCome, ignored }`. `alreadyUpdating` means another update is running: run it again after that one ends. Run it away from the 5 AM and 6 PM Chicago updates. Running it again is safe: files already made are only rewritten.

## Schema
Additive: `sheetExportRuns.pastEvents.makeFor` (optional array of event ids). No new index, no backfill.

## Verification (implemented, tested)
- `bun run typecheck` and `bunx tsc --noEmit -p convex/tsconfig.json`: pass.
- `bunx vitest run` on `convex/lib/sheetEvents.test.ts`, `convex/sheetKinds/event.test.ts`, `convex/sheetExports.test.ts`, `convex/sheetExportsAll.test.ts` and `convex/sheetArchive.test.ts`: 141 of 141 passed.
- `eslint` clean on `convex/sheetExports.ts`, `convex/sheetExports.test.ts` and `convex/schema.ts`.
- New tests (`convex/sheetExports.test.ts`, "makeFor"): a listed old event gets its Event, Fees and Travel emergency files in the normal folders with normal names and stays frozen after the next ordinary update; an unlisted old event without a file is not made; the Travel emergency file is skipped for a listed event that does not need it; canceled, Team, too-far-ahead and other-season events are ignored and reported; an empty or absent list changes nothing; more than 20 ids is refused; the list is stored, handed to the next batch and lets that batch make the listed event (and not an unlisted one).

## Validation limits
- Not run against Google or a Convex deployment; the Google calls are the existing fake in the tests.
- The full `bun run check` was not run for this branch.
- Open production check after the run: both events show their files in the Events card and in Drive.

## Rollback
- Revert the merge commit on main and redeploy main. The new field is optional, so older code and existing data are unaffected. Files already made stay in Drive and in the files list; the Coach can move them to the Archive like any other.
