# Release 2026-12-30: Meetings made in Venom Status on VenomTime

**Status: merged and deployed December 30, 2026.** PR [#191](https://github.com/denhamvenom/student_status/pull/191), reviewed commit `24df6bd`, merge `46315f0`. The owner approved the merge and the production deploy together.

## Scope
- A timed event of the active season that lasts at most 18 hours and has not ended is on VenomTime from the same save, on Team Calendar or not. Edits and cancellations follow at once. Longer and all-day events are listed only through Team Calendar.
- When Team Calendar learns of the event, or listed the entry first, the two become one meeting and keep attendance and the Required mark. If both had been opened, both stay. A chosen existing entry counts as connected only after Google confirms it; until then both are listed.
- The running meeting rule also covers changes saved in Venom Status. Coaches get at most one notice per meeting and kind of change.
- A meeting that is not on Team Calendar, and not being added or connected, starts as Not required; the others follow the weekday rule. A Coach's Required mark stands when a rename adds "outreach".
- Students and Parents don't see an opened meeting of another audience, unless the student has clock times in it. One that counts as Required stays listed, without its name. `dashboardReports.familyAttendance` gives its session cards and older meeting history to Coaches only; Students and Parents get the counters and an empty card list.
- An assistant key without at least See on Events doesn't get an unopened meeting that Team Calendar doesn't list yet, and sees an opened one as "Team meeting". An assistant still can't cancel an open meeting or change its time, and is refused some changes while an event is being connected.
- When an announced cancellation is undone, Parents whose student's permission form it reset are told once to sign again.
- An edit saved in Venom Status wins over an older Google version. A later Google edit still applies.
- Meetings made in Venom Status that Team Calendar doesn't list don't count toward the 100 VenomTime sessions a month; unscheduled events still stop once the month holds 150 sessions of any kind.
- No screen changed.
- Backend: `timeclockOccurrences` gains source `"app"`, an optional `eventId` and the index `by_eventId`; `permissionCoverage` gains an optional `resetNoticeDue`. Functions: added `timeclock.alignUpcomingEvents` (internal), none removed, and no other function's arguments, returns or visibility changed.

Rules: [DECISIONS.md](../DECISIONS.md#meetings-made-in-venom-status-on-venomtime-december-28-2026), [EVENT_CALENDAR_SYNC.md](../EVENT_CALENDAR_SYNC.md#meetings-from-venom-status-on-venomtime--december-28-2026).

## Receipt
- Merge time: December 30, 2026, 15:58:50 UTC.
- Deploy: production Convex `amicable-eel-413` from `wt-release` at `46315f0`, 15:59:48 to 16:00:26 UTC, exit 0. No meeting was open. The dry run and the deploy showed no index deleted, one added (`timeclockOccurrences.by_eventId`), schema validation complete, and the known blank "Change the server's version for Node.js actions" line. Functions went from 855 to 856.
- Checks after the deploy: `students.team8044.org` and `timeclock.team8044.org` answered 200. The server log showed no error between the deploy and 16:11 UTC. GitHub's check on main passed.
- Calendar check: the first one on the new version ran at 16:10:22 UTC and succeeded, with no skipped entry. `timeclock.alignUpcomingEvents` ran with it and had nothing to add.

## Validation before the merge
- GitHub check passed.
- Locally: 8,855 of 8,855 tests, lint, types, build, `check:timeclock` and `check:media`.
- Reviews: correctness, ship; security, three Medium findings (one of them in the first round of fixes) and several Low ones fixed, ship on the last re-check; documents checked against the code.
- Not tried: a real tablet, a real event saved and opened on it, a real calendar entry joining a saved event, a real notice to Coaches or Parents.

## Known limits
Open rows are in [KNOWN_GAPS.md](../KNOWN_GAPS.md).
- A Student's or Parent's held count for Other and Outreach meetings can include a meeting that is not in their list, because it was for another audience. A very short page of the meeting list can also show that a hidden meeting exists, but not its name or exact time.
- A meeting started by hand on the tablet is not joined with the same meeting saved in Venom Status, so both are listed.
- A meeting saved in Venom Status without Team Calendar, while Google already lists the same meeting, shows twice on VenomTime; on the regular day only Google's starts as Required.
- A permission form reset by a cancellation made before the release is still not told.
- Marking a meeting that already counts as Required saves no mark, so adding "outreach" to its title can still make it Not required. A meeting renamed before the release stays as it is.

## Rollback
A plain revert is refused; follow [DEPLOYMENT.md](../DEPLOYMENT.md#recovery-and-open-risks), the paragraph "Meetings made in Venom Status on VenomTime". Keep `timeclockOccurrences` source `"app"`, `eventId`, the `by_eventId` index and `permissionCoverage.resetNoticeDue`. After the older code is live, cancel unopened `"app"` rows before anyone opens one, because older code lists them and opens them under the weekday rule. This release adds no function for that, and it is a production data change.
