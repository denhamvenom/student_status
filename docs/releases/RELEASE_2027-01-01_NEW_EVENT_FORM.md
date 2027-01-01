# Release 2027-01-01: One New event form

**Status: merged and published January 1, 2027.** PR [#205](https://github.com/denhamvenom/student_status/pull/205), final head `492e5e4`, merge `3c11b37`. The owner approved the release on January 1, 2027.

## Scope
- Venom Status screens only. No change in `convex/`, `shared/`, `apps/`, settings or libraries.
- One **+ New event** button opens one form for every type. The + Team meeting sheet and the earlier long form are replaced.
- The form starts on Team meeting or activity and asks little for a meeting: name, day and times, one time or repeating, and Attendance. More screens appear only when the event needs them.
- Attendance is asked for Team meetings for everyone, and only of a Coach.
- A Mentor keeps a short version: Basics, then Check and create.

Rules: [DECISIONS.md](../DECISIONS.md#one-new-event-form-december-31-2026). Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#new-event-december-31). Team Calendar choice: [EVENT_CALENDAR_SYNC.md](../EVENT_CALENDAR_SYNC.md).

## Receipt
- Merge time: January 1, 2027, 22:46:47 UTC (4:46 PM Central).
- Venom Status site: published from the merge at 22:48:50 UTC (4:48 PM Central) and serves a new version.
- VenomTime site: rebuilt at 22:47:46 UTC from unchanged code.
- Both sites answered 200.
- No Convex deploy was needed or done.
- People with Venom Status open see "A new version is ready" and choose Refresh.
- The live app was not tried in a signed-in browser.

## Validation before the merge
- GitHub check passed on `492e5e4`.
- On `492e5e4`: 2,735 + 3,453 backend tests, the 9 `feeBulk` tests, 3,381 app and tools tests, 1,017 Venom Media tests, lint, typecheck, build, `check:timeclock` and `check:media`.
- Reviews were done before the release.

## Known limits
Two small wording limits, not fixed:
- "Only a meeting for everyone can be Required" is slightly narrow. Other events for everyone that are not Outreach can count as Required too.
- "{n} events created." also counts the later dates of a repeat.

Adding parts to, or changing the type of, an event that already exists is a later release.

## Rollback
A plain revert of the merge is enough, since only screens changed. Events made with the new form stay and keep working. The rollback steps of earlier releases still apply.
