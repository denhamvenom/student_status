# Attendance report implementation and evidence

Updated October 13, 2026. Stored projections, durable workers, aggregate counters, Timeclock invalidation hooks and the family reporting UI are implemented in the current development branch. This describes source reviewed in this wave, not production or visual acceptance. G4 remains partial because other dashboard/reporting workflows are unfinished.

## Public report contract

`convex/dashboardReports.ts` exposes `familyAttendance({studentId, asOf, paginationOpts?})` to an active current-season student, actively linked parent or Coach. Ordinary Mentors and Travel Leads cannot use this family endpoint. The response contains minimized session cards and counters, not raw intervals, correction reasons, acting-account IDs or health data. Released December 30, 2026: session cards and legacy meeting history go to Coaches only; students and parents get the counters and an empty card list.

Session cards paginate the season's `timeclockSessions` index by scheduled start, including absences. The default and server maximum are ten cards. The app requests none (`includeHistory: false`). Closed/cancelled cards use materialized summaries. A missing summary means zero only when the session report is ready and current. Open cards compute provisional evidence using the latest corrections and the elapsed `asOf` cutoff.

`totalsScope: currentFinalized` explicitly identifies verified totals as current finalized evidence, not a historical reconstruction at `asOf`. Closed cards also show current finalized evidence. `asOf` filters the card list and legacy meeting dates and caps open elapsed time. Latest corrections and the current applicable schedule prevail. The verified updated timestamp is the maximum of the season backfill and latest session-report timestamp.

Only closed sessions without `needsReview` enter held-session and qualifying-attendance counters. Tuesday/Thursday classification uses America/Chicago scheduled start. Qualification requires one uninterrupted scheduled hour; shorter visits do not combine, and early/extended time does not qualify. Verified Outreach remains unavailable because there is no explicit Timeclock category. Legacy checkmarks remain separate and exclude future/cancelled meetings.

Responses are `ready`, `updating` or `failed`. Verified totals are null until season enumeration is complete and there are no pending/failed finalized session projections or stale cards. Legacy totals remain independently readable. Coach controls can rebuild; families cannot alter projection state.

## Stored data and aggregation

- `timeclockAttendanceSummaries`: one derived student/session row with duration buckets, qualification, scheduled start/weekday, session revision, report generation, eligibility state, evidence timestamp and version 1.
- `timeclockSessionReportStates`: session coverage, generation/revision, state, originals/corrections/verify phase, cursor, processed count and sanitized failure metadata. The season/updatedAt index supports report freshness.
- `timeclockAttendanceReportMembers`: deduplicated student/session work membership, reused across generations, with projected-generation marker.
- `attendanceReportBackfills`: durable season enumeration state, cursor, processed count and sanitized failure metadata.
- `attendanceStudentTotals`: one row per season and student with clocked time at held sessions, in total and by Chicago week. Written with each summary by `projectAttendanceMember`; read only by the Attendance spreadsheet.
- `attendanceStudentTotalsBackfills`: one row for the fill of those totals (`running`, `checking`, `complete`). The scheduled spreadsheet update starts it and compares the totals with the summaries every 7 days. A fill that stopped restarts at the next scheduled spreadsheet update (5 AM or 6 PM) once it has had no step for an hour; wrong rows are corrected and logged ("Attendance totals were different"). Recalculate attendance also rebuilds them. Nobody runs it by hand. Why it is safe beside live projections: `convex/lib/attendanceTotals.ts`.

After redeploying over a backend rollback, a Coach chooses Recalculate attendance, because attendance saved while the older version ran is not in the stored totals. The same applies to the shared development deployment after another branch was synced over it.

`@convex-dev/aggregate` stores held/pending/failed session counts and per-student qualifying counts, partitioned by season and weekday. Duration buckets remain in individual summaries; aggregate duration totals are not implemented. Summary and aggregate replacements are transactional. Pending or failed finalized sessions gate all verified totals, including cancellation/review rebuilds while old student contributions are being removed.

Original intervals and corrections remain authoritative and append-preserved in application workflows. Voids retain the evidence subject, so rediscovery also projects zero attendance and removes previous qualifying contributions. Workers do not implement arbitrary source-deletion reconciliation; future import/deletion tooling must preserve or explicitly rebuild that invariant.

## Workers and invalidation

`convex/lib/attendanceReports.ts` increments a separate report generation for every affected source transaction. Open sessions are ready only for provisional display; finalized sessions become rebuilding. Stale generation/revision/phase/cursor jobs return without changes.

`attendanceReportMaintenance.ts` enumerates five season sessions per transaction. Session discovery pages 100 originals or corrections, then projects up to five deduplicated students per transaction, reading the session, event and season once for the page. Closing a 30-student meeting normally takes eight steps: two for discovery and six for projection. Convex may add one empty step when the last page is exactly full. Each evidence history is guarded at 500 originals and 500 corrections per student/session. Projection, aggregate changes, member marker and cursor commit together through nested `processSessionPage`; the outer worker catches a rolled-back page error and records a sanitized failed state. Season pages use the same nested-transaction pattern. Retrying a season rebuild restarts enumeration; per-session rebuild restarts discovery with a new generation. Duplicate jobs cannot advance an already-advanced cursor.

Actual Timeclock hooks cover session creation, final session closure (including scheduled and expiry closure), extension, calendar window/cancellation/review changes and accepted corrections. Group in/out/transfer and bulk out do not invalidate a session that is still open (D-6, owner decision 2026-12-18): its report state holds nothing a tap changes and no report reads it before close, so taps from several consoles no longer write the same document; closure invalidates it. A tap that touches a session that is no longer open still invalidates it. Stored command replay returns before invalidation. Closed-session calendar handling retains its existing frozen schedule semantics. Legacy attendance writers stay independent. Future report-affecting editors, imports and fixture writers must explicitly initialize/invalidate projections.

## Query and worker budgets

A maximum-size family page with ten open sessions reads at most 10 × (501 original + 501 correction) evidence documents, plus up to 501 legacy meetings and 501 legacy records: 11,022 evidence/legacy documents before small authentication, session, occurrence, state, summary and aggregate-index overhead. The owner estimates about 11,070 application documents including that metadata, plus seven aggregate calls with tree-traversal cost. Closed cards do not perform evidence fanout. The requested count is enforced server-side, not merely a UI convention. Native endCursor pagination can expand a page beyond numItems, so the query additionally caps maximumRowsRead at eleven (preserving any lower caller budget) and rejects pages larger than ten before hydration. It never silently truncates an expanded page. Native splitCursor/pageStatus metadata is preserved. The implementation owner reports a passing regression for endCursor expansion, rejection before hydration, a caller row budget of three and invalid row budgets. Histories above the supported guard fail closed rather than truncate. Aggregate component reads add tree traversal cost, so this arithmetic is not an exact deployment profiler measurement or a byte-budget guarantee.

Each projection page processes up to five members, each with at most 1,002 source documents plus bounded metadata/aggregate operations. Database queries are the limit that matters (72 to 192 per student in most of a season, about 350 at worst), so five worst-case students stay under half of Convex's 4,096. The small page also limits the calls into the aggregate component (up to 12 per student) and leaves room to record a failure in the same transaction. A correction still rebuilds its whole session: every reader compares the summary's generation with the session's. Discovery and season pages stay small. No whole-season ledger/evidence scan is performed in a family query. Arbitrarily long per-session histories and legacy histories above 500 remain explicit unsupported guards, not silently claimed scalability.

## Verification and remaining limits

Source review confirmed nested rollback, revision/generation/cursor fences, cancellation/review pending gates, minimized family output and actual update timestamps. The implementation owner reports eleven passing attendance-maintenance tests covering authorization and the ten-card bound; paginated unique subjects and correction-only evidence; actual corrections and replay; cancellation/review removal; scheduled closure/source equivalence; failure/repair; more than 500 held sessions; injected post-summary aggregate failure and namespace repair; report timestamp/cutoff semantics; actual group/bulk-out coalescing; and actual calendar window/cancellation changes. Dashboard tests separately cover family authorization, revoked links, corrected uninterrupted qualification, split visits and legacy separation.

Root reports full lint/build and 145 tests across 25 files passing for this wave. This reviewer inspected source and test cases; these suite results are attributed to their runners. The 500-plus-session test exercises aggregate reads and card pagination, not a measured production-scale backfill. Dedicated maximum-fanout/byte-limit load measurement and every possible Timeclock transition interleaving are not established by those tests.

Development synchronization, live synthetic multi-role rehearsal, phone/desktop and light/dark visual checks remain distinct evidence steps owned by the integration agent. There is no production deployment, real signing approval, final visual approval or full G4/G5 completion implied by this document.


## Subteam attendance

Added December 30, 2026. Rules: [DECISIONS.md](DECISIONS.md#subteam-attendance-and-who-a-meeting-is-for-december-28-and-30-2026). Code: `convex/subteamAttendance.ts`, `convex/lib/subteamAttendance.ts`, `src/features/subteam-attendance/`.

- `timeclockSessions.subteams` names the groups a meeting was for (absent: not for certain subteams). Opening a meeting takes them from its event; the tablet or an assistant names them for an unscheduled one. Index `by_seasonId_and_subteams` reads only the meetings that have them.
- `timeclockSubteamRosters` records who was in each group when a meeting opened (`subteamRosterId`). Meetings share a record until someone's groups change. A meeting opened before this existed, or in a season with more than 1,000 active students, has no record and can't count for a subteam.
- A finished projection of a subteam meeting stores `qualifiedStudentIds` on its report state: everyone who qualified, by the same one-hour rule, from any group.
- `student({studentId?})` (the student, a linked parent or a Coach) returns one line per group the student is or was in: `{group,attended,held,percentage|null,current}`. `overview({})` (Coach) returns each group's meeting count and members. `meetings({paginationOpts})` (Coach) lists opened meetings with who each was for. `setMeetingSubteams({sessionId,subteams})` (Coach; an empty list means the whole team) invalidates the meeting's projection and writes an audit entry.
- A meeting for certain subteams never counts in the team's required rate: `requiredForSession` (`convex/lib/attendanceReports.ts`) answers no before it looks at `requiredOverride` or the weekday. The mark stays, so a meeting changed back to the whole team counts as it did before.
- Whether an opened meeting can be marked Required depends on who it was for (`whoFor`), not on who its event is for now. A meeting with no `subteamRosterId` and an event for certain subteams is taken as that event's.
- `meetings` also returns `required` (now) and `requiredIfWholeTeam`, so the check step can say when required attendance changes.
- Held means closed, not needing review and totals ready. A student's count for a group covers only that group's meetings held while the student was in it.
- `student` and `overview` return `state` (`ready`, `updating`, `failed`). The screens show no numbers unless it is `ready`, because a meeting still being worked out is left out of them.
- Bounds: 1,000 subteam meetings in a season and 500 students in the Coach's overview; more is refused, not cut short.
- The screens and the tablet are published before the backend. On a backend without these functions the screens show nothing new, and the tablet starts no meeting for certain subteams and says why; a whole-team meeting sends no `subteams` argument.
- Rollback: [DEPLOYMENT.md](DEPLOYMENT.md#recovery-and-open-risks).

## October 13 confirmed season boundary

The Coach selected automatic FIRST kickoff day as the start of build season, superseding the proposed Coach-configured date. Official 2027 kickoff is January 9, 2027, verified October 13, 2026 from https://www.firstinspires.org/programs/frc/game-and-season . Use the kickoff calendar day in the application's America/Chicago reporting zone, with an explicit competition year and source provenance. Unknown future years must remain unavailable until an official date is verified; do not infer a recurring weekday rule or parse arbitrary season labels. The isolated calendar helper and three tests are implemented (verified 2026/2027 dates, Chicago date boundary, unknown-year unavailable); report/schema integration is not yet implemented. Outreach classification decision remains pending.
