# Release 2027-01-01: Subteam attendance and who a meeting is for

**Status: merged and deployed January 1, 2027.** PR [#198](https://github.com/denhamvenom/student_status/pull/198), final head `4cf37a5`, merge `30030eb`. The owner approved the release on January 1, 2027.

## Scope
- A student, a linked Parent and the Coach (on the student record) see Subteam meetings: a line for each subteam, CAD and Leadership group the student is in, or was in when a meeting was held for it, with meetings attended, meetings held and a percentage. There is no goal and no combined number.
- A Coach sees Subteam attendance (each group and its students) and Who meetings were for on the Attendance page.
- At a subteam meeting, a student counts as there after at least 30 minutes in a row. A subteam meeting that ran under 45 minutes counts for nobody. Only meetings opened since this release can count.
- A meeting for certain subteams never counts toward required attendance and can't be marked Required. Whole-team meetings keep their own rules.
- VenomTime asks who an unscheduled meeting is for: the whole team or certain subteams. Anyone can still clock in. A meeting from an event for certain subteams takes the event's subteams.
- A Coach, or the Coach's assistant, can correct who an opened meeting was for. It changes no clock times. An assistant needs See and change on Attendance, and can also name subteams when it starts a one-time VenomTime event.
- The note on an optional meeting now says it does not count against required attendance.
- Backend: optional `timeclockSessions.subteams` and `subteamRosterId`, optional `timeclockSessionReportStates.qualifiedStudentIds`, the table `timeclockSubteamRosters` (who was in each group when a meeting opened) with the index `by_seasonId`, and the index `timeclockSessions.by_seasonId_and_subteams`. Functions: added `subteamAttendance.overview`, `meetings` and `student` (queries) and `setMeetingSubteams` (mutation), all public; none removed. `timeclock.createUnscheduled` takes an optional `subteams`.

Rules: [DECISIONS.md](../DECISIONS.md#subteam-attendance-and-who-a-meeting-is-for-december-28-and-30-2026). How it works: [ATTENDANCE_REPORT_IMPLEMENTATION.md](../ATTENDANCE_REPORT_IMPLEMENTATION.md#subteam-attendance). Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#subteam-attendance-and-who-meetings-were-for-december-30), [LANGUAGE.md](../LANGUAGE.md#venomtime-who-a-meeting-is-for-december-30).

## Receipt
- Merge time: January 1, 2027, 18:18:26 UTC (12:18 PM Central). Main already held [#201](https://github.com/denhamvenom/student_status/pull/201) (`00d83bd`, tests only: four test files with a fixed clock) when this merged.
- Sites: Both sites published from the merge: VenomTime at 18:19 UTC and Venom Status at 18:21 UTC.
- Deploy: production Convex `amicable-eel-413`, after the merge, about 18:20 UTC (12:20 PM Central). No VenomTime meeting was open, checked twice. Functions went from 862 to 866. Two indexes added (`timeclockSessions.by_seasonId_and_subteams` and `timeclockSubteamRosters.by_seasonId`), none deleted.
- Checks after the deploy: no failed background work among the last 200 scheduled, and both sites answered 200. The first calendar check after the deploy (12:25 PM Central) ran without errors.
- The live app was not tried in a signed-in browser.
- Reload every VenomTime tablet once, so it asks who a meeting is for. Until then it works as before and starts whole-team meetings.

## Validation before the merge
- GitHub check passed on `4cf37a5`.
- Locally, on `decd224` (same code; `4cf37a5` only adds main's documents): 2,618 + 3,216 backend tests, the 9 `feeBulk` tests, 2,940 app and tools tests, lint, typecheck, build, `check:timeclock` and `check:media`.
- Reviews: correctness, security and wording.

## Known limits
These are open rows in [KNOWN_GAPS.md](../KNOWN_GAPS.md).
- Meetings opened before this release, and meetings brought in by a history import, never count for a subteam.
- Who is in each group is recorded when a meeting opens. A student added to a subteam after that isn't counted for it.
- A student who joined a group after its meetings isn't told that the group met before.
- VenomTime doesn't show who a running meeting is for, and can't change it.
- Marking a whole series Required or Not required skips a held meeting that was corrected to certain subteams. Its older mark returns if it is changed back to the whole team.
- A meeting for specific students or Mentors only can't be set to Whole team in Who meetings were for.

## Rollback
Once a meeting has been opened with this release, a plain revert is refused; follow [DEPLOYMENT.md](../DEPLOYMENT.md#recovery-and-open-risks), the paragraph "Subteam attendance" and its steps. Keep `timeclockSessions.subteams` and `subteamRosterId` with the index `by_seasonId_and_subteams`, the `timeclockSubteamRosters` table with its index, and `timeclockSessionReportStates.qualifiedStudentIds`. Afterwards, a Coach chooses Recalculate attendance.
