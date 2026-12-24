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

| Check | Result |
| --- | --- |
| Full test suite, on commit `ee37682` | 358 files and 7,470 tests passed |
| Lint and type checks | Passed |
| VenomTime and Venom Media checks, on commit `37c7b78` | Passed |
| Final counts, on the merged head | To be filled in by the lead |

## Reviews
- **Correctness (Opus):** 1 High and 4 Medium found and fixed.
- **Security (Opus Reviewer):** safe to merge; 2 Low found and fixed.
- **Wording (Sonnet):** 1 High found and fixed.
- **Overall (Opus Reviewer):** ready after listed fixes; 3 Medium, 2 of them fixed. The third is the signed-in run listed under Not done.
- **Final re-check: RUNNING. Result to be filled in by the lead.**

## Not done
- A signed-in run against a real backend.
- A screen reader.

## Known limits
Choices for the owner:
- Home does not list an event that has already started.
- Home does not show driver details waiting for approval.
- "Open Attendance" does not list who is clocked in.

## Production impact
- Two new read-only queries. Nothing is stored and no scheduled job is added.
- Old copies of the app are not affected: no existing function is changed or removed by this release.

## Rollback
Revert the merge commit on main. The sites publish the old pages. The two queries can stay deployed: nothing is stored.

## Receipt
To be filled in by the lead: pull request, merge commit and time, deploy time and result, and the checks after the deploy.
