# Release 2027-01-01: Meetings started on VenomTime in Venom Status

**Status: merged and deployed January 1, 2027.** PR [#204](https://github.com/denhamvenom/student_status/pull/204), final head `1550be2`, merge `06ae9f7`. The owner approved the release on January 1, 2027.

## Scope
- A meeting started on VenomTime, or by an assistant, is also a plain Team event in Venom Status for the same people: the whole team or the chosen subteams. Meetings started before this release get no event.
- The event asks for nothing: sign-up is closed and no notice or reminder is sent. It is never added to Team Calendar or Google.
- VenomTime says who will see the name before it is typed, and starting the meeting takes the operator PIN. A name with a web address gets no event. If the event can't be saved, the meeting still starts.
- The meeting starts as Not required and counts as before. Changing, moving or canceling its event changes no clock time. A new name reaches the meeting.
- A Coach can rename such a meeting in Past events, in the current season. Correcting who a meeting was for also changes its event, until someone edits the event (a rename counts), signs up, is invited or adds something to it.
- Lists and reports make room for many more events in a season, since each tablet meeting now adds one.
- Backend: optional `events.importedFrom`, `timeclockOccurrences.renamedInApp` and `timeclockSessions.buildOverride`, and one index, `roomMemberships.by_studentId`. One function added, `timeclock.showMeetingInApp` (internal); none removed. `timeclock.createUnscheduled` takes an optional `showInApp` and `pin`.

Rules: [DECISIONS.md](../DECISIONS.md#meetings-started-on-venomtime-in-venom-status-december-30-2026). How it works: [EVENT_CALENDAR_SYNC.md](../EVENT_CALENDAR_SYNC.md#meetings-started-on-venomtime-in-venom-status--december-30-2026), [TIMECLOCK_BACKEND_HANDOFF.md](../TIMECLOCK_BACKEND_HANDOFF.md#meetings-started-on-venomtime). Words: [LANGUAGE_COACH_SCREENS.md](../LANGUAGE_COACH_SCREENS.md#meetings-started-on-venomtime-december-31), [LANGUAGE.md](../LANGUAGE.md#venomtime-who-a-meeting-is-for-december-30).

## Receipt
- Merge time: January 1, 2027, 21:08:03 UTC (3:08 PM Central).
- Sites: both published from the merge: VenomTime at 21:08:57 UTC and Venom Status at 21:10:38 UTC.
- Deploy: production Convex `amicable-eel-413`, from main after the merge, about 21:09 UTC (3:09 PM Central). No VenomTime meeting was open, checked twice. Functions went from 866 to 867. One index added (`roomMemberships.by_studentId`), none deleted.
- Checks after the deploy: no failed background work among the last 200 scheduled, and both sites answered 200.
- The first calendar check clearly after the deploy (3:25 PM Central) ran without errors.
- `TIMECLOCK_OPERATOR_PIN` is set on production, confirmed January 1, 2027 at 3:22 PM Central. Only that it is set was checked; the value was not read.
- The live app was not tried in a signed-in browser.
- Reload every VenomTime tablet once. A page opened before this release starts meetings as before, without a PIN and without an event.

## Validation before the merge
- GitHub check passed on `1550be2`.
- On `1550be2`: 2,633 + 3,269 backend tests, the 9 `feeBulk` tests, 3,117 app and tools tests, 840 Venom Media tests, lint, typecheck, build, `check:timeclock` and `check:media`.
- Reviews: correctness, security and wording.

## Known limits
These are open rows in [KNOWN_GAPS.md](../KNOWN_GAPS.md).
- A meeting started on VenomTime can't be added to Team Calendar or connected to an entry there.
- A meeting without an event can't be renamed: one with a web address in its name, or one started from a page that wasn't reloaded.
- A Coach can't rename such a meeting once its season is over.
- The event of such a meeting that is moved to another day isn't listed on VenomTime that day.
- The event keeps its planned end when the meeting ends early or is extended.

## Rollback
Once one tablet meeting has created an event, a plain revert is refused, because the older schema doesn't accept the new data. Fix forward, or keep the optional fields `events.importedFrom`, `timeclockOccurrences.renamedInApp` and `timeclockSessions.buildOverride`. See [DEPLOYMENT.md](../DEPLOYMENT.md#recovery-and-open-risks), the paragraph "Meetings started on VenomTime in Venom Status". The rollback steps of earlier releases still apply.
