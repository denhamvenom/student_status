# Release 2026-12-24: Coach Home

**Status: prepared. Not merged, not deployed.** Branch `feat/coach-home`. The merge and the production Convex deploy each need the owner's OK.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: two new Coach-only queries, `coachHome.summary` and `coachHome.whoIsHere`. No schema change, nothing stored, no new env names, no migration |
| Frontend | Venom Status: the Coach's new Home and Team pages |

## Scope
What changes for people:
- A Coach's first page (`/`) is now Home: Needs you, a three-number summary, Coming up, Volunteer needs, Who's here now, Team money, Pinned and key dates, Season reminders.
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

Between the two steps, Home shows "didn’t load" with Try again in Needs you, Coming up, Volunteer needs, Who's here now and Season reminders. The numbers and key dates that come from the same lookups do not show either. The Team, Events and Money pages work. Home recovers by itself within about 5 minutes after the deploy, or with Try again.

## Validation

| Check | Result |
| --- | --- |
| Full test suite, on commit `ee37682` | 358 files and 7,470 tests passed |
| Lint and type checks | Passed |
| VenomTime and Venom Media checks, on commit `37c7b78` | Passed |
| Final counts, on the merged head | To be filled in by the lead |

## Reviews
- Correctness (Opus).
- Security (Opus Reviewer).
- Wording (Sonnet).

## Not done
- A signed-in run against a real backend.
- A screen reader.

## Production impact
- Two new read-only queries. Nothing is stored and no scheduled job is added.
- Old copies of the app are not affected: no existing function is changed or removed by this release.

## Rollback
Revert the merge commit on main. The sites publish the old pages. The two queries can stay deployed: nothing is stored.

## Receipt
To be filled in by the lead: pull request, merge commit and time, deploy time and result, and the checks after the deploy.
