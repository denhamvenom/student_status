# Database and frontend optimization - October 21, 2026

> Historical (2026-10-21; the branch merged as PR #31); durable facts are in DEPLOYMENT.md and SECURITY.md. The efficiency score and later audit (December 18, 2026): [EFFICIENCY.md](EFFICIENCY.md).

Development branch: perf/reduce-database-reads-2026-10-21, based on released main 357bd4f (v0.1.0-onboarding.11). User requested convex-cost and web-perf, minimal complexity, and verified development savings before production. No production approval for this work.

## Changes

- Coach roster time arguments stay stable until the earliest event start passes. A Coach-only indexed nextTransition query supplies that boundary, including archived events because they affect the existing bounded upcoming window. Real data changes still flow through Convex subscriptions. Hidden tabs catch up when visible.
- Timeclock event/calendar queries use a stable Chicago day-start argument. Existing 15-second visible clock computes event expiry and calendar freshness locally from subscribed records. Mutation-side authorization and time checks remain unchanged. Chicago midnight changes the query argument, including DST transitions.
- Roster rows reuse FIRST status already read by competition readiness. Team finance reports defer summaries until accounts are ready and query failed accounts only when required.
- Sign-in loads its existing UI first; authenticated workspaces load through React lazy/Suspense after viewer resolution. Public invitation routes retain their existing behavior. No new dependency, cache, table, index, background job, or service.

## Measured development savings

| Workload | Before | After | Interpretation |
|---|---:|---:|---|
| Actual Timeclock component, one simulated quiet hour | 241 argument sets per event/calendar query | 1 each | 99.6% fewer time-driven subscription argument sets, including initial load |
| Coach roster, quiet visible hour | 60 time-argument changes | 0 | Excludes initial subscription and genuine data updates |
| Coach roster, hour with one event boundary | 60 changes | 1 | Refresh occurs at event start + 1 ms |
| Team report before accounts ready, 12 synthetic students | 27 documents / 8,736 bytes | 15 / 4,104 | 44.4% fewer documents; 53.0% fewer measured bytes |
| Competition roster details, 12 synthetic students | 76 documents / 19,162 bytes | 64 / 16,582 | 15.8% fewer documents; 13.5% fewer measured bytes |
| Public sign-in JS, browser decoded resource sizes | 1,316,381 bytes | 644,454 bytes | 51.0% less initial JavaScript; authenticated code deferred, not deleted |
| Public sign-in JS, build gzip estimates | 374.03 KB | 197.60 KB | 47.2% smaller initial compressed JS |

Backend measurements use convex-test transaction metrics in convex/readCost.test.ts with the same synthetic fixture before/after. They are development measurements, not production billed bytes. Timing argument tests are src/lib/roster-refresh.test.ts and src/timeclock-event-clock.test.ts. Actual Timeclock browser harness uses original main source versus current source, mocked queries and a simulated clock; it makes no backend writes. Its snapshots/JSON remain ignored under tmp/perf-timeclock.

Chrome DevTools trace on local optimized production-mode builds connected to development: sign-in LCP 433 ms before / 419 ms after, CLS 0.00 both, no CPU/network throttling. This small timing difference is not claimed as a reliable speed improvement. The measurable improvement is download size. Render-blocking estimated savings were zero, so no speculative CSS rewrite was made. Full authenticated download is deferred and includes a small chunk-loading overhead.

## Verification

- Independent Astra focused review: no blockers in auth/invitation loading, timer boundaries/visibility, local expiry, or read reuse.
- Integrated regression: 596 tests / 112 files passed; separate fee-bulk suite 9 tests passed, including the historically slow >500-charge case (21.90-second suite). Total 605 passed. No tests skipped in these combined runs.
- Scoped source lint, root typecheck/build, and Timeclock lint/typecheck/build passed. Existing root large-chunk advisory remains; no dependency changes.
- Development third-bandicoot-18 sync succeeded with typecheck enabled. Production amicable-eel-413 unchanged.
- Actual Timeclock browser comparison: event button expires at one minute, calendar-delayed warning appears, 241-to-1 argument sets, no horizontal overflow at phone width.
- Sign-in before/after at 390px dark and 1440px light: identical visible copy, working role navigation, no overflow. Parent invitation route loads the deferred workspace and shows its existing unavailable-link recovery state without submitting a form.

## Limits and next step

Savings depend on open-page duration and actual record updates. No guarantee of a particular monthly bill reduction; the usage dashboard includes accumulated historical consumption that these changes cannot erase. Broad Timeclock event ranges, minute calendar cron and healthy team-total scans remain unchanged; no speculative index or aggregate infrastructure was added. Further work should follow observed post-release usage.

Ready for owner development review, then explicit release authorization. Real development app uses localhost:5173; optimized build preview is 127.0.0.1:5185 (sign-in UI/performance review only; OAuth redirect settings remain the normal development origin).

## October 21 follow-up: attendance reports and kiosk status (steps 2–3)

Owner authorized these two steps in development only, explicitly excluding schema changes and production deployment. Existing indexes and tables are unchanged; no packages or persistent caches were added.

### Implemented

- Summary-only attendance calls omit session cards and legacy checkmark history. The full attendance page shares its report result with its heading/summary instead of mounting a second report subscription.
- The server supplies the next relevant refresh time (kickoff, future session/legacy meeting, or open-session timing). Quiet reports keep stable arguments. Open history retains its existing 30-second elapsed-time updates and exact end boundaries; hidden tabs catch up when visible. Convex subscriptions remain live.
- Kiosk status reuses a session read within the current query transaction. A validated active interval in the selected event proves prior activity, avoiding a redundant history lookup. Other statuses retain an indexed first-record lookup regardless of history length. Locks, interval ownership, authorization, cross-event conflicts and out/no-activity distinctions are preserved.

### Matched synthetic measurements

| Kiosk workload | Documents before / after | Bytes before / after | Database queries before / after |
|---|---:|---:|---:|
| 12 students active in selected event | 71 / 47 | 20,151 / 12,889 | 55 / 31 |
| 100 students active in selected event, 50 earlier visits each | 511 / 311 | 145,467 / 83,377 | 407 / 207 |
| 100 students active in another event, 50 earlier selected-event visits each | 511 / 412 | 145,467 / 111,213 | 407 / 308 |
| 100 students without activity | 111 / 111 | 37,787 / 37,787 | 207 / 207 |

Matched HEAD-baseline and optimized query fixtures: selected-event bytes fell 42.7% at 100 students; other-event bytes fell 23.5%. Checked-out cost remained unchanged. Tests cap active sessions at the supported 100 students; there is no new full-history scan. Baseline source was temporary and is not part of the app.

Attendance comparison on one finalized synthetic session: full history 38 documents / 8,285 bytes / 93 database queries; summary-only 34 / 6,753 / 85. This is full-versus-summary on the new implementation, not a matched old-version billing measurement. The full-history path adds two indexed future-boundary probes; the benefit comes mainly from fewer requests and avoiding duplicate/history work.

### Development verification

- Independent Astra review found no blockers in authorization, live dependencies, boundaries, summary gates or transfer behavior.
- Application source lint and root typecheck/build passed. Plain `bun run check` stops at lint because ignored local preview/bundle artifacts are included by the existing broad lint command; source lint excluded only tmp and .tmp-* artifacts.
- Integrated regression: 609 passed, three heavy tests timed out under parallel load. Those suites were rerun with one worker; fee-bulk and finance-export passed. One existing bulk-invite daily-limit test then hit its random window-boundary nondeterminism; isolated test and full 26-test suite passed afterward. Installed limiter randomizes the fixed-window start, while that test advances 183 seconds; no application changes were made for this unrelated test. Final kiosk suite has 12 passing tests (two extra workloads added after integrated run).
- Final development sync to third-bandicoot-18 succeeded with typecheck. Production, schema and indexes are unchanged.
- Real signed-in localhost clients connected to development: synthetic clock-in appeared on a second kiosk client; clock-out there updated the first kiosk; the actual attendance report updated elapsed and completed-visit duration without a reload. Local report wrapper uses the normal auth provider and actual report components, not mock backend data. Synthetic account-specific screenshots and URLs stay ignored under tmp/attendance-live.
- Existing development season is 2027–28 and lacks a verified kickoff boundary, so season totals show the existing unavailable state. Session details are live. Known-year aggregate totals and correction behavior are covered by backend tests.

Browser timer measurements, final visual checks and publication checkpoint are recorded below after completion.

Final browser evidence: actual-component simulated quiet hour reduced summary argument sets 121 to 1 and full-page sets 242 to 1 (two subscriptions to one). Simulated live updates changed text without new arguments; exact future boundary and hidden/resume checks passed. Harness and results are ignored under tmp/perf-attendance. Real development event automatically closed at its effective end; both kiosk and report changed state without reload. Report desktop/light and phone/dark layouts were inspected with no horizontal overflow. No visible production layout was redesigned.

Historical idle kiosk baseline before the next change: with no selected event, operator access, today's events, calendar status, roster and console selection remained subscribed; clockStatus was skipped. The visible15-second timer did not issue repeated time-argument queries. Calendar synchronization still ran every minute on the server even without kiosks.

## October 21 follow-up: calendar cadence and fixed event roster

> Superseded December 28, 2026 for the calendar schedule and freshness warnings (in source, not yet released): Team Calendar is checked every 15 minutes. The text and counts below are the October 21 record. See [DECISIONS.md](DECISIONS.md#team-calendar-and-running-meetings-december-28-2026).

Owner approved calendar synchronization at 6 AM and 3 PM America/Chicago, with manual Refresh. The later clarification supersedes the initial live-roster proposal: refresh the student list daily while idle and when selecting an event, then hold the list fixed during that selection. Clock-in/out status remains live. Browser reloads fetch a new snapshot; student data is not persisted in browser storage.

Calendar scheduling is implemented and synced only to development third-bandicoot-18. Four UTC candidate invocations accommodate daylight saving time; the two outside the correct Chicago hours exit before database/network work. Automatic sync attempts fall from 1,440 to two per day (99.86% fewer), while cron invocations fall to four (99.72% fewer). Manual refreshes are additional. These are schedule counts, not measured monthly billing savings. An execution delayed beyond the scheduled local hour is skipped; Refresh provides recovery. Calendar changes/cancellations can wait until the next sync, but already-known event end times still close sessions automatically.

Manual refresh requires an active Coach or Mentor, preserves the existing 50-second throttle and sanitized failures, and reports refreshed/skipped/failed. Freshness warnings follow the twice-daily schedule with five minutes of grace. Eleven backend tests cover authorization, refresh outcomes, DST, generation fencing and freshness boundaries.

The roster is now a one-shot memory snapshot: one idle read per Chicago day per mounted view, a new read on event selection, and no automatic roster reads during that event, including midnight. Returning to idle reuses that day's idle snapshot. Initial reloads and explicit failed-read retries are additional reads. The snapshot is discarded with the operator view; no student data enters local storage. Live clock status, device selection, event availability and calendar status subscriptions remain intact. Device selection watches the current browser profile's console record so other tabs can select an event even while this tab is idle. Clock mutations still validate current eligibility and conflicts server-side.

Focused snapshot tests measured one fetch over 240 same-day local timer ticks, a second at idle midnight, one on event selection, and zero additional fetches over 5,760 ticks spanning 24 hours of that event. Tests also cover switching events, same-day idle reuse, retry, stale-response fencing and StrictMode pending-request deduplication. These measure the snapshot helper and scope transitions, not production billing or a full-browser 24-hour trace.

Final independent Astra review found no blockers. Source lint, strict types and both application builds passed. Integrated regression passed all 628 tests in 115 files with one worker. The restricted run could not load test modules; the same full suite outside that temporary-file restriction passed without assertion changes. Existing root lint still excludes ignored tmp/.tmp-* preview artifacts for source-only validation.

Real signed-in localhost verification against development exercised manual refresh success, its pending/disabled state, and the immediate-repeat cooldown recovery message. Phone/dark and desktop/light controls were inspected with no horizontal overflow. Live clock hooks are unchanged; the earlier two-client live clock-in/out and automatic-close evidence above remains applicable, while this change's new snapshot behavior is verified by targeted tests and review. No new real attendance records were created for this follow-up. No schema/index/dependency changes, production deployment or main merge occurred.
