# Release 2026-12-25: assistant meetings, Past events and VenomTime

**Status: merged and deployed December 25, 2026.** Branch `feat/assistant-meetings-timeclock`, PR #185, commit `156c781`, merge `3b6d960`. The owner approved the merge and the production deploy together.

| Item | Value |
| --- | --- |
| Convex deploy | Yes. No public function added, removed or changed; no schema, index, env name or scheduled job change |
| Frontend | Venom Status: the assistant connections page (Attendance can be See and change; texts). VenomTime's screens did not change |

## Scope
An assistant can now:
- List, create, change and cancel repeating meetings, and change when they end.
- Read signup answers and shift signups.
- Read Past events.
- Read VenomTime: today's events, who is clocked in, this season's events and each student's times.
- Start a one-time VenomTime event.

It still can't clock anyone in or out; open a Team Calendar event in VenomTime; extend or end a VenomTime event; correct attendance; or cancel or retime an event that VenomTime has open.

Existing connections keep their stored levels. Ones with Events or Attendance access gained the new look-ups, and ones with See and change on Events gained the repeating-meeting changes. Starting a VenomTime event needs Attendance set to See and change.

Decisions: [DECISIONS.md](../DECISIONS.md#assistant-meetings-past-events-and-venomtime-december-25-2026).

## Release order
1. Merge the pull request. The websites publish on merge.
2. Deploy production Convex from main at once, because until then the new Attendance level is offered but not accepted.

## Validation
On commit `156c781`:
- GitHub check passed (390 test files, and 43 for Venom Media).
- Locally: lint and types passed; the app build, `check:timeclock` and `check:media` (774 tests) passed; 980 of 980 related tests; assistant connector 24 of 24.
- Local full runs were never clean. The last one had 6 failures in 8,644: five timeouts, plus one failure in the same file as a timeout. The four files passed alone. That run was before the last small fix; the GitHub check ran on the final code.
- No signed-in trial on the development deployment and no development sync were done.

## Reviews
- **Correctness (Opus):** 1 Medium, fixed.
- **Security (Opus Reviewer):** findings fixed and re-checked; final verdict: ship.
- **Wording (Sonnet):** 1 High, fixed and re-checked.

## Known limits
- Street addresses typed in signup answers can't be recognized, so they are not hidden. Some long numbers that are not phone numbers are hidden.
- Requirement labels in the older event look-ups are not masked.
- An assistant's cancel that fails to reach Google can show again in VenomTime after a refresh.
- When a person cancels or retimes an event in Venom Status, VenomTime lists the old entry until its next Calendar refresh. This is existing behavior, not part of this release.

## Rollback
Revert the merge on main and deploy main again. Before that, set any connection whose Attendance level is See and change back to See only.

The older code (`7a07cdd`) offers Attendance up to See only. A stored See and change still works for the older attendance look-up and gives no Attendance change. But the connections page still lists Attendance under what the connection can change, and saving an edit to that connection is refused (“Attendance can be seen at most. Choose a lower access level.”) until See only is picked. Requests for the new operations are no longer listed, either waiting or under Recent activity, so they can't be approved. If an assistant changed an event's time and that change never reached Team Calendar, check the event in VenomTime: a full Calendar refresh under the older code can mark it canceled and close it.

## Receipt
- Pull request: [#185](https://github.com/denhamvenom/student_status/pull/185).
- Merge time: December 25, 2026, 23:45:22 UTC.
- Deploy: production Convex `amicable-eel-413` from `wt-release` at `3b6d960`, 23:46:18 to 23:47:01 UTC, exit 0. The dry run was clean: no index deleted, no schema change.
- Checks after the deploy: `students.team8044.org` and `timeclock.team8044.org` answered 200; `students.team8044.org` served the new build by 23:47:48 UTC; a check through live assistant connections showed the new operations, and one read-only VenomTime look-up answered. No change was made through an assistant.
