# Release 2026-12-28: Team Calendar and running meetings

**Status: merged and deployed December 28, 2026.** PR [#189](https://github.com/denhamvenom/student_status/pull/189), reviewed commit `2d7e4df`, merge `81ee398`. The owner approved the merge and the production deploy together.

## Scope
- A calendar change never ends or shortens a meeting that is running in VenomTime, and never changes its start. A later end still applies while the meeting stays within 18 hours of its own start, and the entry's start is already past or still matches. Coaches are told of a removed entry or a change of time that does not apply.
- A one-time event created in VenomTime, or started by an assistant, starts as Not required, whatever the weekday.
- Team Calendar is checked every 15 minutes, at 10, 25, 40 and 55 minutes past each hour, instead of at 6 AM and 3 PM Central. Refresh still works. The delayed warning shows after an hour without a successful check, or when the last check failed.
- One entry that can't be read is skipped and the rest of the check goes on. VenomTime says how many were skipped.
- Changes found on Google: families get at most one notice an hour for each event or repeating series, and none from 10 PM to 6 AM Central. A change to an event still ahead that starts before the notice would go out is sent at once, at most 3 times in 24 hours for each event or series. Volunteer notices keep their own timing.
- Backend: one optional field (`timeclockCalendarSync.unreadableEntries`) and one table (`googleNotices`). Functions: added `timeclock.keepUnreadableOccurrence` and `eventCalendar.sendHeldNotice`, removed `calendar.scheduledRefresh` (all three internal). Changed: `calendarState.begin`, `finish` and `status` (`status` is public), `eventCalendar.applyObserved` and `sendDeferredSeriesNotices`.

Rules: [DECISIONS.md](../DECISIONS.md#team-calendar-and-running-meetings-december-28-2026), [EVENT_CALENDAR_SYNC.md](../EVENT_CALENDAR_SYNC.md#refresh-and-running-meetings--december-28-2026).

## Receipt
- Merge time: December 28, 2026, 21:53:25 UTC.
- Deploy: production Convex `amicable-eel-413` from `wt-release` at `81ee398`, 21:54:20 to 21:55:00 UTC, exit 0. The dry run showed no index deleted, one added (`googleNotices.by_key`), schema validation complete, no component change, and the known blank "Change the server's version for Node.js actions" line. Functions went from 854 to 855.
- Checks after the deploy: `students.team8044.org` and `timeclock.team8044.org` answered 200. At 21:55 UTC VenomTime served the new words, named the production backend and no development one. The Venom Status app's build did not change, because no screen of it changed.
- Calendar checks: at 01:30 UTC on December 29 the last successful check was 5 minutes old, with no error and no skipped entry. The checks between 22:10 UTC on December 28 and then were not looked at one by one.

## Validation before the merge
- GitHub check passed.
- Locally: 8,789 of 8,789 tests, lint, build, `check:timeclock` and `check:media`.
- Browser look at VenomTime's new lines and form with made-up data at 320, 390 and 1180 wide, light and dark.
- Reviews: correctness, ship; security, two Medium findings fixed and closed on re-check; wording fixes applied.
- Not tried: a real calendar entry changed during a real meeting, a real tablet, a real family notice.

## Known limits
Open rows are in [KNOWN_GAPS.md](../KNOWN_GAPS.md).
- If a running meeting's calendar entry is moved to another day, that entry can't be opened in VenomTime on the new day, so staff start a meeting on the tablet instead. It was already so before this release.
- A second change of the same kind to a running meeting's calendar entry sends no new notice.
- Adding "outreach" to a finished meeting's Google title makes it Not required, even when a Coach marked it Required. It was already so before this release.
- Coach Home recalculates twice at each calendar check.
- When an announced cancellation is undone on Google, the event's permission forms are reset, but Parents aren't told to sign again. It was already so before this release; a fix is being built with the next release.
- Edits made in Venom Status, a change read while an app save or Retry is being sent to Google, and the daily series check still notify at once, at any hour.
- Meetings created before the release keep their Required marks.

## Rollback
Revert the merge on main and deploy main again; this also restores the 6 AM and 3 PM Central schedule. Keep `timeclockCalendarSync.unreadableEntries` and the `googleNotices` table in the schema, because stored rows may use them. A calendar change can again end a running meeting. A family notice that is still waiting is never sent once `eventCalendar.sendHeldNotice` is gone, so first check that no `googleNotices` row has `held` entries, or tell those families another way.
