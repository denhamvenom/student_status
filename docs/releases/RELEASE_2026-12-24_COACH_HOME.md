# Release 2026-12-24: Coach Home

**Status: merged and deployed December 24, 2026.** Branch `feat/coach-home`, PR #181, merge `9ec7753`. The owner approved the signed-in trial, then the merge and production deploy together.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: two new Coach-only queries, `coachHome.summary` and `coachHome.whoIsHere`. No schema change, nothing stored, no new env names, no migration |
| Frontend | Venom Status: the Coach's new Home and Team pages, and links into the event page and Users & Roles |

## Scope
What changes for people:
- A Coach's first page (`/`) is now Home: Needs you, a three-number summary, Coming up, Volunteer needs, Who's here now, Team money, Pinned and key dates, Season reminders.
- Needs you also covers profile corrections, FIRST registrations to check, event sign-ups waiting for approval and withdrawals that stopped.
- Links from Home open the right section on the event page and on Users & Roles.
- The student roster moved to its own Team page (`/team`).
- A Coach's laptop tabs are Home, Team, Events, Money, Admin. The phone bar is Home, Team, Events, Money, More. Event readiness is under More.
- The Team Calendar alert that names the events now shows on the Coach's Events page.
- `/enroll?tab=bulk` opens Bulk Invite.
- Travel Leads and every other role are unchanged.

Decisions: [DECISIONS.md](../DECISIONS.md#coach-home-december-17-2026). Confirmed by the owner, December 24, 2026: while parents' online signing is off, Needs you leaves permission forms out, including signed forms waiting for review. A “signed forms to review” row is to be added before signing is turned on.

Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#coach-home-december-24).

## Release order
1. Merge the pull request. The websites publish on merge, before the Convex deploy.
2. Deploy production Convex from main.

Before the backend deploy, the affected blocks on every Coach’s Home could not load, and Try again did not help. These were Needs you, Coming up, Volunteer needs, Who's here now and Season reminders, plus the numbers and key dates from the same lookups. The Team, Events and Money pages did not depend on it. Home was expected to recover within about 5 minutes after the deploy, or with Try again.

So the deploy followed right after the merge. The fallback for a deploy that failed and could not be fixed at once was to revert the merge.

## Validation

| Check, on commit `2778192` | Result |
| --- | --- |
| Full test suite | 358 files and 7,488 tests passed, no timeouts |
| Lint, type checks and build | Passed. The developer preview is not in the build |
| VenomTime checks | Passed |
| Venom Media checks | Passed (335 tests) |
| Browser check with made-up data: all 8 preview states at 390 and 1280 px wide | No sideways scroll, no button or link under 44 px, links correct |

Signed-in trial on `third-bandicoot-18` with the fictional accounts, on `ed0697b`, at 1280 and 390 px:
- Home loaded with real lookups. All 17 links inside the app opened the right page with no page errors.
- The signups section on the event page opened and came into view, stayed closed after being closed by hand, and stayed closed without the link. Profile corrections came into view.
- Home’s FIRST count (2) matched the two “Waiting for Coach approval” badges on Team.
- A correction request sent by the fictional Parent appeared on the Coach’s Home without a reload, opened from the row, and left Home after it was declined.
- Travel Lead (laptop and phone), Mentor, Parent and Student had no Needs you block and kept their own pages. At `/team`, Mentor, Parent and Student get “Page unavailable” and a Travel Lead goes to their Home.
- Found, older than this release and not changed by it: the Season page scrolls sideways on a phone (91 px at 390 px wide).
- The trial’s development sync removed six indexes of the unreleased Venom Media M6 tables on `third-bandicoot-18`. The tables were empty; M6’s own sync rebuilds the indexes.

The GitHub check passed on `ed0697b`.

## Reviews
- **Correctness (Opus):** 1 High and 4 Medium found and fixed.
- **Security (Opus Reviewer):** safe to merge; 2 Low found and fixed.
- **Wording (Sonnet):** 1 High found and fixed.
- **Overall (Opus Reviewer):** ready after listed fixes; 3 Medium, 2 of them fixed. The third was the signed-in run, since done (see Validation).

Final re-check of `56d4991`:
- **Correctness (Opus):** ready, no new High or Medium.
- **Security (Opus Reviewer):** safe to merge, nothing new.
- **Wording (Sonnet):** its points were applied in `2778192`. It rated one High: Team does not show who waits for a FIRST check. Checked in the code: each student on Team shows "Waiting for Coach approval", so it is not a blocker, but Team has no filter for those students.

## Not done
- A screen reader.

## Known limits
Choices for the owner:
- Home does not list an event that has already started.
- Home does not show driver details waiting for approval.
- "Open Attendance" does not list who is clocked in.
- Team has no filter for students waiting for a FIRST check.
- A Coach can only approve a FIRST registration reported too early, not send it back, so its row stays until FIRST is done. The unfinished work in `wt-roster-first` covers sending back.

## Production impact
- Two new read-only queries. Nothing is stored and no scheduled job is added.
- Old copies of the app are not affected: no existing function is changed or removed by this release.

## Rollback
Revert the merge commit on main. The sites publish the old pages. The two queries can stay deployed: nothing is stored.

## Receipt
- Pull request: [#181](https://github.com/denhamvenom/student_status/pull/181).
- Merge commit and time: `9ec7753`, December 24, 2026, 20:49:29 UTC.
- Deploy time and result: production Convex from `wt-release` at `9ec7753`, 20:50:22 to 20:51:03 UTC, exit 0. The dry run was clean: no index deleted or added, no component change. Only `coachHome:summary` and `coachHome:whoIsHere` were added; no function was removed.
- Checks after the deploy: `students.team8044.org` served the new build with Coach Home by 20:51:49 UTC and answered 200; `timeclock.team8044.org` answered 200; both new lookups refuse a signed-out caller (“You are not signed in. Sign in to continue.”); a short look at the production logs a few minutes after the deploy showed no Coach Home errors other than those two refused signed-out checks. The lead did not sign in to the live app.
