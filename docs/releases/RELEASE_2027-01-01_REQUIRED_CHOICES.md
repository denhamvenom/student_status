# Release 2027-01-01: Choosing which meetings are Required

**Status: merged and deployed January 1, 2027.** PR [#197](https://github.com/denhamvenom/student_status/pull/197), feature commit `9a153a6`, merge `f8da46f`. The owner approved the release on January 1, 2027.

## Scope
- A Coach can choose Required or Not required for one meeting, for it and all later meetings of its series, or for the whole series, before or after they are held, in the app or through their assistant. Travel Leads see the choice but can't change it. Meetings added to a series later follow its choice.
- The event page has a new Attendance line. A change to several meetings runs in the background; if it stops partway, Try again is on the event page and under Attendance → Required meetings.
- Not required applies to every student, including those who came. Clock times and hours don't change, and nobody is notified.
- A meeting for certain subteams, certain students or Mentors only, and an Outreach meeting, can't be Required. A meeting from Team Calendar that no one has opened yet and is not for everyone no longer counts as Required on the regular day. A meeting already opened keeps what it counts as.
- Only a Coach can add meetings to a series marked Required. A season change can't be confirmed while a change to several meetings is unfinished.
- Choosing Required for a meeting planned for 1 hour or less warns that most or all students will be marked down. Credit still needs 1 hour in a row during the planned time.
- The signup badges now read Required signup and Optional signup.
- VenomTime's message for the monthly limit on unscheduled events now says to save the meeting as an event in Venom Status, or add it to Team Calendar.
- An assistant needs See and change on Attendance. Requests that were already waiting for approval when this went live, to mark meetings Required or to change a series, ask for approval again.
- Backend: optional `events.countsRequired` and `eventSeries.requiredChoices`, and the table `requiredChoiceJobs` with the indexes `by_seasonId_and_state` and `by_groupKey_and_state`. Functions: added `requiredMeetings.forEvent`, `setForEvent`, `retry` and `unfinishedChanges` (public) and `run` and `step` (internal), none removed.

Rules: [DECISIONS.md](../DECISIONS.md#choosing-required-for-one-meeting-or-a-series-december-30-2026). Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#attendance-line-on-an-event-page-december-30).

## Receipt
- Merge time: January 1, 2027, 16:17:22 UTC (10:17 AM Central). Both sites, Venom Status and VenomTime, published from the merge.
- Deploy: production Convex `amicable-eel-413`, after the sites, about 16:19 UTC. No VenomTime meeting was open. Functions went from 856 to 862. Two indexes added (both on `requiredChoiceJobs`), none deleted.
- Checks after the deploy: no failed background work among the last 200 scheduled, and the calendar check ran without errors. The live app was not tried in a signed-in browser.

## Validation before the merge
- GitHub check passed on `9a153a6`.
- Locally: 2,593 + 3,169 backend tests, the 9 `feeBulk` tests, 2,895 app and tools tests, lint, typecheck, build, `check:timeclock` and `check:media`.
- Reviews: correctness, security and wording.

## Known limits
The first is an open row in [KNOWN_GAPS.md](../KNOWN_GAPS.md); the other two are rules in [DECISIONS.md](../DECISIONS.md#choosing-required-for-one-meeting-or-a-series-december-30-2026).
- The warning about a meeting planned for 1 hour or less shows only when it is marked Required. Making a Required meeting shorter, or adding short meetings to a Required series, shows no warning.
- A held meeting that counts as Required but is Outreach or only for some people can be marked Not required, but not back.
- An edit to "This and all future meetings" splits a series, and a choice stops at the split.

## Rollback
Once any choice is saved, a plain revert is refused; follow [DEPLOYMENT.md](../DEPLOYMENT.md#recovery-and-open-risks), the paragraph "Choosing which meetings are Required" and its steps. Keep `events.countsRequired`, `eventSeries.requiredChoices` and the `requiredChoiceJobs` table with both indexes. First let running changes finish and have a Coach select Try again on any that stopped. Afterwards, a Coach checks every meeting opened while the older code ran, because its mark doesn't correct itself.
