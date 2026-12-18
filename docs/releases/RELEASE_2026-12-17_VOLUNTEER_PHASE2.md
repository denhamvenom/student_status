# Release 2026-12-17: Parent volunteer sign-ups, Phase 2 (team-wide views and reporting)

**Status: merged and deployed on 2026-12-18. PR #128 merged as `822a9c2` at 13:58 UTC; production Convex deploy from main `822a9c2`.**

Branch `feat/volunteer-phase2`, based on origin/main `c0bb746`. Commits: `faec0d2` (Phase 2), `5e5663c` (review and walkthrough fixes), `d179028` (security re-check fixes) and `7199623` (merge of origin/main `2adda9e`, PR #127, a VenomTime fix that this release does not change). This release note is added after them. Phase 1 is [RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md](RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md). Owner decisions are in `docs/DECISIONS.md` (Parent volunteering, Phase 2, December 17).

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new functions in `convex/volunteerStaff.ts`, two new sheet modules and two additive validator changes. No new tables and no new indexes |
| Frontend | Venom Status (students.team8044.org) publishes from main automatically. VenomTime is unchanged |

## Scope
- **Goal:** give Coaches and Travel Leads a team-wide view of what volunteer help is still needed, and reporting on top of Phase 1. Parents notice almost nothing.
- **Volunteers page** (was Volunteer lists; same address `/volunteer-lists`; the menu name and heading are now "Volunteers"):
  - "Open spots" comes first: every unfilled spot across Volunteer lists and event jobs, soonest first.
  - Filter "Next 2 weeks" (the default) or "All upcoming"; the choice is kept in the address.
  - A summary line above the rows.
  - A row for a list spot marks that spot on the list. A row for an event job opens the event's Volunteers section.
  - The lists follow below, as before.
- **Home card (Coach and Travel Lead):** "{n} volunteer spots open in the next 2 weeks", linking to Volunteers. Shown only when n is above 0. It shows nothing while loading and never breaks Home if it fails.
- **Events cards (Coach and Travel Lead):** "Volunteers {filled} of {needed}" when the event has jobs.
- **Spreadsheet:** a new season file "Volunteers" in the General folder, with tabs Spots and Families. Names only: no phone numbers, emails or addresses.
- **Assistant:** a new area "Volunteering", see only. Look-ups `volunteering.openSpots`, `volunteering.signups` and `volunteering.family`. It is off on every existing key and connection until a Coach turns it on.
- **Parent cancel deadline:** when the deadline is exactly midnight, the app says "until the end of {day}" instead of "{next day} at 12:00 AM". Other deadlines keep the old wording.
- **Privacy:**
  - A Parent name that is really an email address shows as "Parent" in assistant results (including `roster.get`) and in the spreadsheet.
  - The family look-up lists only families who signed up.
  - In the assistant's `events.list`, an event creator whose saved name is empty or an email now shows as their role (Coach, Mentor or Travel Lead). This was older than Phase 2.
  - A page cursor the assistant sends back for a volunteering look-up is checked against the same limits as fresh dates: a recent clock (at most 2 days old), a range in order and at most 92 days, open spots starting no earlier than the cursor's clock, and a position inside the range. Otherwise it is refused.
- **Server:**
  - New functions `openSpots`, `openSpotsSummary` and `eventCounts` in `convex/volunteerStaff.ts` (Coach and Travel Lead only).
  - New sheet modules `convex/sheetKinds/volunteers.ts` and `convex/sheetData/volunteers.ts`.
  - Assistant operations in `convex/lib/assistantVolunteerOps.ts`; shared helpers `convex/lib/volunteerOverview.ts` and `convex/lib/parentDisplayName.ts`.
  - Validator changes (both additive): the sheet kind list gains `volunteers`, and stored assistant scopes gain an optional `volunteering` field. Existing rows read as none. The assistant category list also gains `volunteering`.
  - `convex/schema.ts` is unchanged.
- **Docs:** `docs/DECISIONS.md`, `docs/LANGUAGE*.md`, `docs/TEAM_SPREADSHEETS.md`.

## Not changed
- Parent screens, apart from the cancel deadline wording.
- Phase 1 tables, indexes, the hourly cron and notifications.
- Assistant changes (writes): the new area is see only.
- Event shifts, readiness, Student and Mentor screens.
- VenomTime and sign-in.

## Validation
Results are from the branch at `7199623`. Everything here was run before this note; the note itself needs no application tests.
- Full suite: 5386 of 5388 passed. The 2 failures are known load timeouts in `bulkInvites` and `feeBulk`; both files pass 38 of 38 alone.
- Lint, typecheck, build and `check:timeclock` pass.
- `check:media` with the placeholder address passes (18 files, 236 tests).
- Development deployment `third-bandicoot-18` synced with the branch's final code before the PR opened.
- Reviews (Tier 3):
  - Correctness (Opus): no Blocker or High; its Medium and Lows fixed.
  - Security (Opus Reviewer): no Critical or High; M1 (email-shaped names) and L1 (family look-up) fixed. The same reviewer re-checked `5e5663c` and found M1 and L1 closed. It named two more items, both fixed in `d179028` and confirmed closed by a second re-check: the `events.list` email-as-name case (older than Phase 2) and the unchecked page cursor.
  - Wording (Sonnet): no High; its Medium fixed.
- Walkthroughs on the development deployment at `faec0d2`: Coach (desktop) and Travel Lead (desktop and phone). All tasks done, no High. Their Medium findings (marking the opened spot, the filter resetting, the count wording) were fixed. Not re-walked after the fixes; the screens were checked in the preview and by tests.

## Known limitations
- On a phone the Home card sits below other staff cards.
- The Events list has no volunteer filter.
- The Spreadsheet card shows "Not made yet" for Volunteers until the first update after the deploy.
- The assistant tool tests in `tools/assistant-mcp` were not run (no packages installed there). Only a description string changed.
- Read limits can shorten very large lists; they then say so.
- An assistant that waits more than 2 days between pages of a volunteering look-up must start the look-up again.

## Production checks after deploy
- Rollout order: the frontend build starts on merge and the backend deploy follows minutes later. In that gap the Home card and Events counts quietly show nothing, and Open spots shows its Try again message. The rest of the app is unaffected.
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` "Production releases". Expect no indexes added or deleted and schema validation complete.
- `function-spec` on production lists `openSpots`, `openSpotsSummary` and `eventCounts`.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- If spreadsheet updates are on in production (VERIFY), the next scheduled update (5 AM or 6 PM Central) creates the Volunteers file in the General folder, shared like the other General files. Check it afterwards.
- Existing assistant keys and connections show Volunteering as off. (VERIFY)
- **Receipt, 2026-12-18:**
  - The deploy ran from the clean `wt-release` worktree on `main` with HEAD equal to origin/main `822a9c2`, target `prod:amicable-eel-413`.
  - Dry run: no indexes deleted, no indexes added, schema validation complete. It also showed the blank "Change the server's version for Node.js actions" line seen in every dry run since 2026-10-28 (see docs/DEPLOYMENT.md).
  - Deploy: 13:59:44 to 14:00:17 UTC, exit 0, "Deployed Convex functions".
  - `function-spec` on production lists `volunteerStaff:openSpots`, `volunteerStaff:openSpotsSummary`, `volunteerStaff:eventCounts` and the sheet loaders `sheetData/volunteers:jobs` and `sheetData/volunteers:spots`.
  - Cloudflare Workers Builds for `denham-venom-student-status` and `denham-venom-timeclock` succeeded on `822a9c2`. At 14:02 UTC the live Venom Status files contained the new Open spots and Home card wording.
  - https://students.team8044.org and https://timeclock.team8044.org returned 200.
  - The GitHub check on `822a9c2` passed. On the PR, the first run failed only on the flaky `eventCalendar` "409 race" test (older than this release; it also failed on main at `c0bb746` and `c47b536`) and passed on rerun.
  - Still to confirm (VERIFY): the next scheduled production spreadsheet update creates the Volunteers file in the General folder; existing assistant keys and connections show Volunteering as off.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The changes are additive, so existing data is unaffected. An existing Volunteers spreadsheet file stays in Drive and stops updating.
