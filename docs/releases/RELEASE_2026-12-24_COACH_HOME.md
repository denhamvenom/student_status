# Release 2026-12-24: Coach Home

**Status: prepared. Not merged, not deployed.** Branch `feat/coach-home`. The merge and the production Convex deploy each need the owner's OK.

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

Decisions: [DECISIONS.md](../DECISIONS.md#coach-home-december-17-2026). The owner still has to confirm one: while permission form signing is paused, Needs you leaves forms out, including signed forms waiting for review.

Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#coach-home-december-24).

## Release order
1. Merge the pull request. The websites publish on merge, before the Convex deploy.
2. Deploy production Convex from main.

Until the backend deploy, the affected blocks on every Coach’s Home cannot load, and Try again does not help yet. These are Needs you, Coming up, Volunteer needs, Who's here now and Season reminders, plus the numbers and key dates from the same lookups. The Team, Events and Money pages work. Home recovers within about 5 minutes after the deploy, or with Try again.

So get both approvals together and deploy right after merging. If the deploy fails and can't be fixed at once, revert the merge.

## Validation

| Check, on commit `2778192` | Result |
| --- | --- |
| Full test suite | 358 files and 7,488 tests passed, no timeouts |
| Lint, type checks and build | Passed. The developer preview is not in the build |
| VenomTime checks | Passed |
| Venom Media checks | Passed (335 tests) |
| Browser check with made-up data: all 8 preview states at 390 and 1280 px wide | No sideways scroll, no button or link under 44 px, links correct |

## Reviews
- **Correctness (Opus):** 1 High and 4 Medium found and fixed.
- **Security (Opus Reviewer):** safe to merge; 2 Low found and fixed.
- **Wording (Sonnet):** 1 High found and fixed.
- **Overall (Opus Reviewer):** ready after listed fixes; 3 Medium, 2 of them fixed. The third is the signed-in run listed under Not done.

Final re-check of `56d4991`:
- **Correctness (Opus):** ready, no new High or Medium.
- **Security (Opus Reviewer):** safe to merge, nothing new.
- **Wording (Sonnet):** its points were applied in `2778192`. It rated one High: Team does not show who waits for a FIRST check. Checked in the code: each student on Team shows "Waiting for Coach approval", so it is not a blocker, but Team has no filter for those students.

## Not done
- A signed-in run against a real backend.
- A screen reader.
- The jumps to the signups section on the event page and to Profile corrections on Users & Roles have not been tried in a browser, because they need a signed-in run.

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
- Merge commit and time: to be filled in by the lead.
- Deploy time and result: to be filled in by the lead.
- Checks after the deploy: to be filled in by the lead.
