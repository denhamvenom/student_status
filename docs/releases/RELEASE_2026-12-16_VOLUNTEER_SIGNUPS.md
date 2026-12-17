# Release 2026-12-16: Parent volunteer sign-ups (Phase 1)

**Status: merged and deployed to production on 2026-12-16 ([PR #123](https://github.com/denhamvenom/student_status/pull/123), merge commit `2d691bc5a283a28aab90b4d19c943188c86a86fa`).** The owner approved the merge and the production Convex deploy. The deploy to `amicable-eel-413` ran from the clean release worktree on main at `2d691bc`, 16:24:51 to 16:25:37 UTC.

Branch `feat/volunteer-signups`, based on origin/main `2752127`. Commits (merge commits left out): `11487f6`, `f336bf9`, `857c405`, `16ba6a7` (this release note).

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new tables, new functions, a new hourly cron and a new notification category. The tables are additive |
| Frontend | Venom Status (students.team8044.org) publishes from main automatically. VenomTime is unchanged |

## Scope
- **Goal:** Parents sign themselves up to help the team: bring snacks or drinks to the build site, cook for an event, help at Field Build Day.
- **Who signs up:** only a linked Parent of an active current-season student. A Parent with staff access counts as a Parent. Students and Mentors who are not Parents cannot.
- **Parent screens:**
  - **Help needed** on Parent Home, between What's left and Money.
  - **Your volunteer spots** on Parent Home.
  - A sign-up wizard. Parents see counts only (“1 of 2 filled”, “Full”), never other volunteers' names.
  - Cancel is allowed until 48 hours before the spot starts.
- **Staff screens (Coach and Travel Lead):**
  - A Volunteer lists page and a New volunteer list wizard (each week, or on chosen days).
  - A Volunteers section on the event page, for jobs and time slots on an event.
  - A “Help needed from families” step in New event.
  - Staff see volunteers' names, can add or remove volunteers, and can edit or remove jobs and slots.
- **Rules:**
  - Event jobs reach only Parents whose student the event is for.
  - Meetings that belong to a repeating series take no jobs.
  - A list can't outlast the season.
  - Times are America/Chicago.
- **Server:**
  - Tables: `volunteerJobs`, `volunteerSlots`, `volunteerSignups`.
  - Indexes added:
    - `volunteerJobs`: `by_seasonId_and_kind_and_removedAt`, `by_eventId_and_removedAt`.
    - `volunteerSlots`: `by_jobId_and_removedAt`, `by_removedAt_and_startsAt`.
    - `volunteerSignups`: `by_slotId`, `by_slotId_and_userId`, `by_userId_and_createdAt`.
  - Functions: `convex/volunteer.ts` (Parent), `convex/volunteerStaff.ts` (Coach and Travel Lead), `convex/volunteerNotices.ts`, with helpers in `convex/lib/`.
  - New hourly cron `volunteerNotices:hourly`: an eligibility sweep frees the future spots of a Parent who no longer qualifies, then day-before reminders are queued at 4 PM Chicago (sent once).
  - New Parent-only notification category “Volunteering” (on by default, in the 5 PM summary, never urgent). It covers new spots, day-before reminders, removed or changed spots, and event time changes.
- **Docs:** `docs/DECISIONS.md` (Parent volunteering), `docs/LANGUAGE.md`, one `docs/BACKLOG.md` line.

## Not changed
- Student signups, event shifts (`eventShifts`, `shiftSignups`) and readiness.
- The other notification categories and their defaults.
- VenomTime and sign-in.
- Mentor and Student signups, Google Calendar sync of volunteer slots.

## Validation
Results are from the work on the branch (round 3); they were not re-run for this note.
- Full suite: 4980 of 4983 passed. The 3 failures are known load timeouts in `feeBulk` and `wholeTeam`; they pass alone.
- Lint, typecheck and build pass.
- Targeted volunteer, notification and event-setup tests: 738 of 738.
- Development deployment `third-bandicoot-18` synced at `857c405`.
- Reviews:
  - Security (Opus Reviewer): no Critical or High.
  - Correctness (Opus): no Blocker or High; Mediums fixed.
  - Senior review: “ready after fixes”; fixed.
  - Round-2 re-review: Mediums fixed in round 3.
- Walkthroughs:
  - Coach and Travel Lead (Sonnet) on the development deployment; their findings were fixed.
  - Parent: Haiku persona runs were unreliable (they judged loading screens), so a Sonnet builder checked by hand at 390×844 as the fictional Parent. Help needed shows between What's left and Money. Signing up for a week and canceling it both work. Nothing was left signed up.

## Known limitations
- Phase 2 is not included: a Coach-wide open-spots overview, a Team spreadsheet tab, and assistant look-ups.
- Staff Home has no volunteer pointer, and Events cards show no counts.
- Old signups are not deleted yet; retention is in `docs/BACKLOG.md`.
- The cancel deadline is shown as “Sat, Jan 9 at 12:00 AM” (midnight); the owner may want different wording.
- The cron's real scheduled run on production has not been seen yet. (VERIFY)

## Production checks after deploy
- Rollout order: the frontend build starts on merge and the backend deploy follows minutes later. In that gap Parent Home may show “Help needed could not load. Try again.” It never breaks the rest of Home. The new backend is additive, so the old frontend is unaffected.
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- `function-spec` on production shows the volunteer functions.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- Google sign-in still works. (VERIFY, by the owner)
- The first scheduled run of `volunteerNotices:hourly` completes on production. (VERIFY)
- **Receipt, 2026-12-16:** merged as `2d691bc`. The PR's Check workflow passed on the PR head `16ba6a7` (3 min 29 s). The tree on main at `2d691bc` is identical to `16ba6a7`, so the application tests were not re-run locally on main. `bun run check:timeclock` passed on the branch. The dry run reported no indexes deleted and schema validation complete, with 7 indexes to add. The deploy added the 7 indexes listed under Scope and removed none. `function-spec` afterwards lists 703 functions, including all 25 volunteer functions (`volunteer`, `volunteerStaff`, `volunteerNotices`). Cloudflare Workers Builds for denham-venom-student-status and denham-venom-timeclock succeeded on `2d691bc`. https://students.team8044.org and https://timeclock.team8044.org returned 200, and the live Venom Status bundle contains the Volunteer lists screens. Not checked by the lead: Google sign-in after the deploy (VERIFY) and the first scheduled run of `volunteerNotices:hourly` (VERIFY).

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The tables are additive, so existing volunteer rows stay and are ignored. A revert also drops the cron and the notification category, so volunteers already told about spots would not get later notices.
