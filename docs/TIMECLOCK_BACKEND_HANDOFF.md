# Timeclock backend handoff

Current-status note (October 17): this is a historical foundation handoff; scaffold/worktree/frc8044.org statements describe that earlier stage. Integrated frontend is now in main release 60505b4; approved host timeclock.team8044.org. Shared production Convex deployed successfully from that revision with existing Calendar/PIN settings. Worker/domain hosting is complete; signed-out page and deep-link reload verified. Production sign-in and live-device proof remain pending. See ../HANDOFF.md and HOSTING_RELEASE_LOG.md.

Historical foundation status: implemented in development; frontend scaffold only. Final Git checkpoint and PR are recorded in the publication section below. This document is the contract for the separate frontend chat, not permission to deploy production.

## Ownership and starting point

The integration worktree is `Development Version/student-status-timeclock-foundation` (Stale as of 2026-12-17: no such worktree path exists; the convention is `wt-<feature>`), branch `feature/timeclock-backend`, based on freshly fetched `origin/docs/timeclock-coordination` at `5eacf42`. The original `student-status-app` checkout and the stacked draft PRs were preserved. No main merge.

Student Status stays at root (`src/`, root Vite config, `dist/`, port 5173). Timeclock lives in `apps/timeclock/` with its own package, Vite/TypeScript config, `dist/`, Wrangler configuration, and port 5174. There is exactly one root `convex/`. No shared package was necessary for this foundation.

The Timeclock chat may implement its frontend under `apps/timeclock/` on a separate branch/worktree from the published checkpoint. Root dependencies, lockfile, schema, backend, generated files, auth, scheduling and shared attendance contracts belong to this Student Status integration owner. Request coordinated dependency/API changes; do not independently edit or synchronize the shared backend. Never switch another chat's checkout. Only this integration owner may run backend synchronization.

## Commands

Run from repository root:

```sh
bun install --frozen-lockfile
bun run dev                 # Student Status frontend only
bun run dev:timeclock       # separate frontend only
bun run check               # root lint, types, backend tests, root build
bun run check:timeclock     # workspace lint, strict types, build
bun run build:timeclock
bun run cloudflare:check    # root packaging dry-run
bun run cloudflare:timeclock # workspace packaging dry-run
```

Set `VITE_CONVEX_URL` in each app's ignored `.env.local`; the workspace has a blank `.env.example`. Only the public Convex endpoint is exposed to Vite. Keep account addresses, keys, PIN, and student records out of Git/GitHub, PRs, screenshots and test artifacts. Tests use fictional records and run with `edge-runtime`. Windows temporary module ENOENT is an environment issue; rerun outside the sandbox without weakening tests.

Only the integration owner uses `bunx convex dev --once` after verifying/announcing `daniel-eiland / denham-venom-student-status / dev:third-bandicoot-18`. Do not run `start.ps1 -Mode Dev` or `dev:backend` from the frontend chat; that would start a competing backend watcher.

## Auth and server configuration

Existing Google identity integration is shared, requesting only basic identity. Calendar authorization is separate. OAuth redirects accept only the configured Student Status origin with `/` or `/invite-parent`, and configured Timeclock origin with `/`. Arbitrary origins, protocol-relative destinations, backslashes, credentials, fragments and other paths are denied. Both use the same existing Convex Google callback.

`SITE_URL` remains the Student Status origin; `TIMECLOCK_SITE_URL` is the Timeclock origin. Development uses localhost ports 5173 and 5174. Use `localhost` for sign-in, not the Vite terminal's 127.0.0.1 spelling, because redirects are exact. No production or preview origin is allowlisted.

Student Status keeps its existing deployment-URL storage namespace to preserve current sessions. Timeclock uses explicit `timeclock:<deployment-url>` namespace. Both use origin-local storage; no shared cookies, token forwarding or copied auth storage. App origins are not authorization scopes: every backend API checks the current active role. Normal session expiry and revocation remain functional. No new timeout was introduced: installed Convex Auth defaults are 30 days total and 30 days inactivity; both deployment override variables were verified absent.

Server-only variables:

- `TIMECLOCK_OPERATOR_PIN`
- `TIMECLOCK_CALENDAR_ID`
- `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL`
- `TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY` (PEM)
- `TIMECLOCK_SITE_URL`

Existing Google client/signing variables remain unchanged. Never put server variables in `VITE_` settings. Development PIN and Calendar configuration are set privately. The dedicated service account has no project-wide data roles and the owner shared the selected calendar read-only. Direct Calendar read returned HTTP 200. Deployed minute polling subsequently completed successfully with stored occurrences and no sync error. No Calendar write scopes, attendee lists, descriptions, or credentials are sent to the frontend.

The Mentor Google test-user entry was added with owner approval. Provisioning requires first verified Google sign-in and is guarded to this development deployment; `internal.bootstrap.provisionDevelopmentMentor` refuses to change an existing Student, Parent, Coach or inactive role. Live account verification status is recorded below.

## API types and common behavior

Use `api` from root `convex/_generated/api` and `Id` from `convex/_generated/dataModel`. Derive argument/return types with Convex `FunctionArgs` and `FunctionReturnType`; do not duplicate domain interfaces. Backend definitions are `convex/timeclock.ts`, `timeclockRoster.ts`, `calendarState.ts`, `timeclockPinControl.ts`; pure calculation rules are `convex/lib/timeclock.ts` (server ownership, no need to import into UI).

Times are epoch milliseconds. Session, occurrence, interval, correction and student IDs are typed Convex IDs. Public operations require active Coach or Mentor, including Mentor + travelLead; Student, Parent and inactive identities are denied. Coach-only APIs are noted below. Existing legacy attendance writes are now Coach-only even for Travel Leads.

Clock command results use `ok`, optional `code`, and operation-specific fields listed below. Expected state failures return structured results so expiry settlement and PIN failure throttling commit. Auth/argument validation and query capacity errors throw: handle these as visible errors without logging sensitive arguments. Use a fresh random `key` (12–128 URL-safe characters) for a new command; retry the exact same request with the same key after network uncertainty. A key is scoped to actor and cannot be reused for changed arguments (`KEY_REUSED`). Failed command results are also remembered; after fixing input/PIN or refreshing stale state, start a new command key. PIN is excluded from stored command fingerprints/results.

### Roster

- `timeclockRoster.operatorStatus({})` → `{allowed, role: 'coach'|'mentor'|null}`; safe access screen.
- `timeclockRoster.list({})` → `{students: [{studentId,displayName,subteam:string|null,collision:boolean}],unreviewedCount}`. Active season/active students only, sorted server-side by full surname, showing chosen first name + surname initial. Subteam appears only for duplicate display names. Flag unresolved collisions visibly rather than inventing or revealing more identity fields.
- Coach only: `namesForReview({})` gives student ID, legal name, optional structured names and review flag. `reviewNames({studentId,firstName,lastName,reason})` → null, audited. Existing names are never guessed by splitting legalName; unreviewed students are excluded and clock commands reject them. Newly approved joins preserve supplied structured names as unreviewed. Full Coach migration UI remains frontend work.

### Events and console

- `timeclock.todayEvents({asOf})` → array of `{occurrenceId,title,allDay,scheduledStart:number|null,scheduledEnd:number|null,effectiveEnd:number|null,sessionId:Id|null,state:'unopened'|'open'|'closed'|'cancelled',available,revision,needsReview}`. Refresh the client `asOf` on date boundaries/periodically; backend mutations use server time.
- `openOccurrence({occurrenceId,allDayEnd?,key})` → `{ok,sessionId?,existing?,code?}`. First confirmed all-day opening establishes a shared start at server time and selected end. Concurrent devices reuse it. Past all-day events cannot be opened. An all-day end more than 18 hours from now returns `EVENT_TOO_LONG` (December 2026); timed Team Calendar events are not limited.
- `createUnscheduled({title,durationMs,subteams?,key,showInApp?,pin?})` → `{ok,occurrenceId?,sessionId?,code?}`. `subteams` (added December 30, 2026) names the groups the meeting is for, from the five subteams, CAD and Leadership; leave it out for the whole team, which also keeps the call valid on an older backend. An unknown name returns `UNKNOWN_SUBTEAM`. Anyone can still clock in, and no length is refused, but a subteam meeting that runs under 45 minutes counts for nobody; see [subteam attendance](ATTENDANCE_REPORT_IMPLEMENTATION.md#subteam-attendance). `openOccurrence` takes the groups from the event's audience. Before sending `subteams`, VenomTime asks `subteamAttendance.student({})`: a plain error means the backend is older, so nothing is created. Positive duration and nonempty short title establish a shared scheduled window at creation. Limits (December 2026): 18 hours (`EVENT_TOO_LONG`, `limit` in hours), 10 per operator per Chicago day (`UNSCHEDULED_DAY_LIMIT`), and none once the Chicago month holds 100 sessions (`UNSCHEDULED_MONTH_LIMIT`). Released December 30, 2026: sessions of `"app"` rows don't count toward the 100, and the limit also applies once the month holds 150 in all. A retry with the same key still returns the event it made.
- `consoleStatus({profileId})` → `{revision,selectedSessionId:Id|null,session:null|{state:'open',scheduledStart,scheduledEnd,effectiveEnd,revision,openedAt?,title?,forSubteams?:true},activityStatus?:true,canEndEvent?:true}`. `canEndEvent: true` (December 2026) is present only for a Coach whose console has an open event selected; show End event only then. `forSubteams: true` (December 31, 2026) is present only when the meeting is for certain subteams, so the End event question uses their 45-minute limit. `title` (the occurrence title, added December 2026) lets an active kiosk show its heading without subscribing to `todayEvents`; the kiosk subscribes to `todayEvents` only while choosing an event. `activityStatus: true` is still sent only for VenomTime screens already open: they subscribe to `timeclockRoster.clockActivity` when it is present and would otherwise call `clockStatus`, which was removed on December 23, 2026. Current VenomTime does not read it. Do not remove it with those screens possibly still open.
- `selectConsole({profileId,expectedRevision,selectedSessionId?,pin?})` → `{ok,revision?,selectedSessionId?,code?}`. Omit selection to clear. Leaving a live selected event requires PIN. Stale revisions return `STALE_CONSOLE` with current state.

Frontend must create one random 16–128 character `profileId` per browser profile, stored as a nonsensitive local preference. Coordinate initial creation across tabs (e.g. Web Locks + localStorage), subscribe to `consoleStatus` in every tab, and use server-selected session rather than per-tab state. A closed session projects null selection; return to event selection. Local storage clearing cannot be prevented. Full console behavior is not implemented in this scaffold.

### Clocking, transfer and extension

- `previewGroup({sessionId,studentIds})` → `{ok:true,sessionRevision,expected:[{studentId,intervalId:Id|null,sessionId:Id|null}],conflicts:[{studentId,sessionId,intervalId?}]}` or `{ok:false,code}`.
- `clockGroup({sessionId,mode:'in'|'out'|'transfer',expectedRevision,expected,pin?,key})` → `{ok,at?,count?,code?,studentId?,revision?,limit?}`. Send preview expected entries unchanged. A one-student group is the individual operation. Transfer requires explicit user confirmation and server PIN. Mixed groups can transfer conflicts and clock free students in atomically; no silent transfer. Stale state rejects the entire requested group. Already elapsed source sessions are settled and require a fresh preview.
- `clockOutAll({sessionId,expectedRevision,key})` → `{ok,at?,count?,code?}`. Acts on the current server set in one transaction. Ordinary in/out has no PIN requirement.
- `extend({sessionId,halfHours,expectedRevision,pin,key})` → `{ok,effectiveEnd?,extensionMs?,revision?,code?}`. Integer half-hours, total maximum eight per event, only while open, including existing extension time. No reopening.
- Coach only: `endEvent({sessionId,expectedRevision,pin,key})` → `{ok,at?,count?,sessionId?,revision?,code?}` (December 2026). Clocks out everyone still clocked in and closes the session at server time with close reason `coach_ended`; `count` is the number clocked out. `scheduledEnd` and `effectiveEnd` stay as they were, so corrections up to the original end work once that time has passed. Other operators get `COACH_ONLY`. Before the scheduled start it returns `NOT_STARTED`. Who ended the event is kept in the audit log (`eventEnded`). It works while a season change is in progress. The monthly attendance report judges leaving early against the time the event ended.
- `timeclockPinControl.authorizeSignOutControl({pin})` → `{ok:true}` or `{ok:false,code:'PIN_INVALID'|'PIN_RATE_LIMITED'|'PIN_UNCONFIGURED'}`. Gate the in-app button, then call normal auth signOut only after success. The scaffold intentionally contains no operator sign-out button yet. Do not wrap or disable underlying token revocation, expiry, or browser storage controls.

Typical codes: `STUDENT_UNAVAILABLE` (December 2026: a student who is no longer active in the season or whose name needs review; `studentId` names them. clockGroup used to throw here, which a kiosk took for a lost response), `EXPIRED`, `FINISHED`, `UNAVAILABLE`, `STALE_SESSION`, `STALE_STUDENT`, `TRANSFER_REQUIRED`, `TRANSFER_CONFLICT`, `ALREADY_IN`, `NOT_IN_EVENT`, `PIN_REQUIRED`, `PIN_INVALID`, `PIN_RATE_LIMITED`, `PIN_UNCONFIGURED`, `INVALID_GROUP`, `EVENT_CAPACITY`, `CLOCK_IN_LIMIT` (December 2026: at most 100 clock-ins per student per meeting, transfers in included; returns `studentId` and `limit`, changes nobody in the request, and never applies to clocking out), `GROUP_TOO_LARGE`, `EXTENSION_LIMIT`, `EVENT_TOO_LONG`, `UNSCHEDULED_DAY_LIMIT`, `UNSCHEDULED_MONTH_LIMIT`, `COACH_ONLY`, `NOT_STARTED` (these five December 2026), `INVALID_WINDOW`, `UNKNOWN_SUBTEAM`, `KEY_REUSED`. Re-query/preview after stale state. Show PIN retry feedback without persisting entered PIN. Failed PIN attempts are rate-limited per authorized operator using the Convex rate-limiter component.

### Attendance and Coach correction

- Coach-only `summary({sessionId,studentId,asOf})` → null or `{sessionId,studentId,state,totalMs,earlyMs,scheduledMs,extendedMs,longestScheduledMs,qualifies,intervalCount,needsReview}`.
- Coach-only `correctionEvidence({sessionId,studentId})` → `{intervals,corrections}` with immutable original IDs/times/actors and appended correction IDs/targets/kind/times/reason/actor/time. Generated types are authoritative.
- Coach-only `correctInterval({sessionId,studentId,kind:'add'|'replace'|'void',originalIntervalId?,targetCorrectionId?,inAt?,outAt?,reason,key})` → `{ok,correctionId?,code?}`. Closed/cancelled sessions only. Add has no target; replace/void targets an original interval OR an added correction's ID. Corrections append evidence; do not mutate original history. Reason 5–1000 characters. Corrected intervals cannot overlap other effective intervals, including other events. There is no manual threshold override. A clock-out time later than now or than the effective end returns `INVALID_TIME`. Errors include `SESSION_OPEN`, `REASON_REQUIRED`, `INVALID_CORRECTION`, `INVALID_CORRECTION_TARGET`, `INVALID_INTERVAL`, `INVALID_TIME`, `OVERLAP`, `CROSS_EVENT_OVERLAP`, `HISTORY_LIMIT`.

One uninterrupted scheduled overlap of at least 3,600,000 ms qualifies; separate visits never combine. Total, early, scheduled and extended time are distinct. Extensions never contribute to qualification. Open summaries are provisional; closed schedule windows are frozen against later Calendar changes. Student Status reporting/admin UI integration is a later milestone; legacy boolean attendance remains identified legacy evidence, with no fabricated intervals. Travel participants, fees and readiness are untouched by clocking.

## Lifecycle and operational bounds

Server-scheduled jobs close at exact effective end, even when execution is late; revision/end checks neutralize stale jobs after extension/rescheduling. Clock mutations settle expired sessions and return a structured rejection without undoing closure. Calendar cancellation closes active intervals at detection, flags review and preserves history. A changed scheduled end moved into the past stops an open event at detection; it does not rewrite previous interval times. Open future revisions preserve added extension duration; established all-day windows remain fixed and flagged for review if Calendar changes. Finished sessions never reopen automatically. (Superseded December 28, 2026, the day of its release, for calendar cancellation and an end moved into the past: neither one ends or shortens a running meeting. See the next paragraphs.)

Calendar polling runs once per minute (Stale as of 2026-12-17: `convex/crons.ts` runs the refresh at UTC `0 11,12,20,21 * * *`, which is 6 AM and 3 PM Central, and `convex/lib/calendarSchedule.ts` allows a 5-minute grace) with freshness/error projection `calendarState.status({now})` → `{configured,lastSuccessAt,lastAttemptAt,stale,error}`. Three minutes without successful refresh is stale (Stale as of 2026-12-17: staleness is the last scheduled slot plus `CALENDAR_REFRESH_GRACE_MS`, 5 minutes, not 3 minutes). During outages, already-open events use the last confirmed schedule. Refreshes use pagination, sync tokens, one full retry on HTTP410, and generation fencing. Full synchronization reconciles missing occurrences; it does not delete history. Initial/full scan begins 60 days in the past. Bounds: 20 Calendar pages and 1,000 reconciliation batches of 100 rows per run (only the active season's rows are reconciled); errors are surfaced rather than claimed successful. (Superseded December 28, 2026, the day of its release, for the schedule and freshness rule in this paragraph: see below.)

**Calendar rules from December 28, 2026** (released December 28, 2026; owner decisions in [DECISIONS.md](DECISIONS.md#team-calendar-and-running-meetings-december-28-2026)):

- `crons.ts` runs `calendar.refresh` every 15 minutes, at minutes 10, 25, 40 and 55 (`10,25,40,55 * * * *`), so an end moved later still arrives before a meeting that ends on the quarter hour closes (`calendar.scheduledRefresh` is gone). `calendarState.status` is stale when unconfigured, when the last refresh failed, or after an hour without a success. It also returns an optional `skippedEntries` count; skipped entries set no `error` and do not make it stale.
- A removed, missing or changed entry never closes or shortens an open session. The session's start never changes. Only a later end moves it: at most 18 hours after the session's own start, and only when the entry's start is already past or matches the session's. Coaches get the "Meeting still running" notice for the rest, and for a later end that applies while the entry's start changed. A session opened from an all-day entry keeps the operator's window, even if the entry is given a time later. No new session ends with `calendar_cancelled`, `calendar_end_moved_into_past` or `calendar_missing_on_full_refresh`; older records keep those reasons.
- `openOccurrence` joins a running meeting even after its entry was removed. `todayEvents` also lists meetings held today whose entry has moved to another day, and a finished one is not listed again on the new day. A finished session opened from an all-day entry stays on each of that entry's days.
- `createUnscheduled` stores `requiredOverride: false`.
- An unreadable entry (including one with a date outside 2000 to 2100) is skipped and its id kept in `timeclockCalendarSync.unreadableEntries`, at most 50 (see [EVENT_CALENDAR_SYNC.md](EVENT_CALENDAR_SYNC.md#refresh-and-running-meetings--december-28-2026)). The field is optional; while a row holds it, an older schema would not validate.

Command receipts (`timeclockCommands`, retry keys) are kept at least 7 days (D-10). A daily cron (`timeclock.purgeCommandReceipts`, 10:00 UTC) deletes older ones only when a late retry can no longer apply twice: the command's session is closed or gone (clock in/out, transfer, clock out all, extend and end event then return `FINISHED`), or the kind finds its own earlier effect (`openOccurrence` finds the session, `createUnscheduled` the event made with the same key, `correctInterval` the correction saved with it, historical corrections fail the revision check). Receipts of a session that is still open stay until it closes. After a receipt is purged: a reused key with different details is caught only among manual events (`createUnscheduled`) or within the same session and student (`correctInterval`); a receipt that recorded a refusal is checked again on a late retry and may then succeed, still at most once; a late historical-correction retry gets "This meeting changed"; and a success whose answer was lost comes back as `FINISHED` on a late retry (clock commands, extend, open).

Technical limits fail closed: 100 students per atomic command and simultaneously open per event; 100 clock-ins per student per meeting; 500 corrections per student per meeting (`HISTORY_LIMIT`); 100 open-session records in the today view; 500 season roster records; 500 candidate timed/all-day selection records; 500 original/correction history records per bounded view and cross-event correction scan. These are implementation limits, not new team attendance policies. Large recurring calendars or long history may need indexed pagination work before production. Full frontend, reporting, historical Sheets import, monitoring/retention and production readiness remain separate work.

### Meetings made in Venom Status

Released December 30, 2026. Behavior: [EVENT_CALENDAR_SYNC.md](EVENT_CALENDAR_SYNC.md#meetings-from-venom-status-on-venomtime--december-28-2026).

- `timeclockOccurrences.source` gains `"app"` (`sourceKey` is the event id). The optional `eventId` is on every `"app"` row, and on `"calendar"` rows once Venom Status knows the entry; index `by_eventId`. Look up between events and rows only with `eventOccurrences` and `eventForOccurrence` (`convex/lib/timeclockReads.ts`). A connected entry's row keeps `eventId` when the entry is deleted on Google (`applyObserved`), because a link without `calendarEtag` no longer says whose meeting it was.
- `alignEventOccurrence` (`convex/timeclock.ts`) brings an event's rows in line with the saved event, and writes nothing when they already are. It acts only for the active season and not during a season change. It adds a row only for a timed, uncanceled event of at most 18 hours that has not ended. A finished meeting's row is not changed, and an open one follows the running meeting rules above.
- **Rule for new code:** every write of an event's name, time, canceled state, season or Team Calendar connection calls `alignEventOccurrence` in the same transaction. Code that removes a Calendar claim first reads the rows with `eventOccurrences` and passes them as `known`.
- `alignUpcomingEvents` (internal, 50 events per transaction) is the repair run with each calendar check.
- `openOccurrence` copies what the event says to the new session (`openingMarks`, `convex/lib/requiredChoice.ts`): a meeting for only some people gets `requiredOverride: false`; otherwise a Coach's saved choice (`events.countsRequired`) becomes the override; with no choice, an `"app"` row whose event has no `calendarChoice` gets `false`, and any other meeting gets none (weekday rule).
- `attendanceReport` reads at most 250 rows with a start time in one month, from every source, canceled ones included. Above that, the month shows an error.

### Meetings started on VenomTime

Released January 1, 2027 ([receipt](releases/RELEASE_2027-01-01_TABLET_MEETINGS.md)). Behavior: [EVENT_CALENDAR_SYNC.md](EVENT_CALENDAR_SYNC.md#meetings-started-on-venomtime-in-venom-status--december-30-2026).

- `createUnscheduled` with `showInApp: true` also makes the meeting an event. It checks `pin` before anything else (`PIN_REQUIRED`, `PIN_INVALID`, `PIN_RATE_LIMITED`, `PIN_UNCONFIGURED`; nothing is started, and the same key works again with the right PIN). Without `showInApp`, as a page from before sends it, there is no PIN and no event. Send both only when `consoleStatus.startsShowInApp` is present: an older backend refuses them. The assistant's `timeclock.createEvent` always makes the event and takes no PIN.
- The server takes invisible characters out of the name and joins repeated spaces, then `titleShownInApp` looks for a web address.
- To make the event it runs `showMeetingInApp` in its own nested transaction after opening the session. It saves the event with `createTabletEvent` (`convex/lib/createEventCore.ts`) and puts `eventId` on the same `"manual"` row. If it throws, only the event is undone, the server logs an error, and the meeting still starts.
- A repeated `key` returns the first meeting and makes no second event. After its receipt is deleted (7 days), a retry for a meeting that was renamed or moved in Venom Status returns `KEY_REUSED`.
- `todayEvents` rows gain `shownInApp: boolean`. `consoleStatus` gains `startsShowInApp?: true`: this backend takes `showInApp` and `pin`. Say who will see the name before the person types it.
- `events.importedFrom: "tablet"` marks the event. `signupClosesAt` equals its start, and `asksForSignups` (`convex/lib/eventAudienceRules.ts`) keeps it out of Home's sign-up lists until a Coach removes that deadline or sets a later one.
- `setMeetingSubteamsFor` changes the event's audience too while `eventFollowingGroups` finds that nobody has added anything to the event. `subteamAttendance.meetings` rows then have `eventFollows: true`. Rows of a meeting with an event have `hasEvent: true`, whether or not it follows. `consoleStatus` sends the session's `openedAt`: count how long it has run from the later of `scheduledStart` and `openedAt`.
- `renameFinished` gives a finished meeting the new name of its event. `timeclockSessions.outreachOverride` and `buildOverride` keep what it counted as; read them with `outreachForSession` and `buildDayForSession`, never the name alone. `timeclockOccurrences.renamedInApp` marks a name that didn't come from the tablet.
- `eventCalendar.update` takes a past (archived) event only from a Coach, only with `importedFrom`, and only a new `name`.

## Verification and publication

Astra accepted source for synthetic development after reported blockers were fixed. Sol implemented core and Calendar/auth in parallel; root integrated scaffold, roster, dependencies and configuration. Root check passed: lint, strict types, 73 tests across 12 files, and Student Status build. Workspace lint/types/build and both Wrangler dry-runs passed. Existing Student Status bundle-size advisory remains. Tests cover roles/minimization, PIN throttling, idempotency, simultaneous cross-event clocking, all-or-nothing groups/transfers, exact late closure, stale jobs, half-hour extension, schedule revision/cancellation, all-day concurrency, 60-minute boundaries/DST, append-only corrections, OAuth allowlist, Calendar HTTP410 recovery and generation fencing. They are automated synthetic tests, not a complete live multi-device UI rehearsal.

Development synchronization succeeded with the rate-limiter component. The actual scheduled Calendar refresh was observed successful after synchronization. Actual Google sign-in returned to localhost:5174, initially denied the unprovisioned account, and reactively showed Connected as Mentor after verified development provisioning. Read-only database inspection confirmed existing Coach/Student/Parent roles stayed unchanged. Existing Student Status Coach pages remained usable against the updated backend; a fresh Coach Google OAuth round trip also passed at localhost:5173 after the auth change. No production operation, main merge, real student import, or full Timeclock interface was performed.

## Published frontend baseline

Historical: the frontend is merged; use the worktree rule in CLAUDE.md §Git and releases (a `wt-<feature>` worktree from `origin/main`). The recipe below is kept as history.

Implementation checkpoint: `c39c7f77d0c30fe784cb8bfcd313d4cbaea6b425`, published on `feature/timeclock-backend`. [Draft PR 5](https://github.com/denhamvenom/student_status/pull/5) targets `docs/timeclock-coordination`. This initial checkpoint predates the reactive clock-status follow-up below. For a new frontend worktree, fetch and use the latest published backend branch; record its resolved commit. For an existing frontend branch, merge the published backend update without resetting frontend work:

```sh
git fetch origin
git worktree add -b feature/timeclock-frontend ../student-status-timeclock-ui origin/feature/timeclock-backend
```

Use a different unique branch/directory if those already exist. Never reset an existing frontend branch. Read this handoff and CLAUDE.md first; limit frontend edits to apps/timeclock and coordinate shared changes. Copy only the public endpoint into its ignored workspace .env.local, run locked install and dev:timeclock. Do not run a backend watcher or deployment. Root shared backend is already synchronized in development. The existing real Mentor tester works; existing synthetic roster names still need Coach review before Timeclock clocking. Test fixtures are self-contained in convex/*.test.ts and must not be imported into the live database automatically. Do not rerun bootstrap:seedSynthetic against populated development data.

## Frontend coordination follow-up

The foundation's Timeclock Vite server was stopped after its sign-in rehearsal. Its exact command line and port were verified before stopping; port 5174 was released to the isolated frontend worktree. Student Status on port 5173 was preserved. The integration checkout must not restart the Timeclock frontend while the frontend chat owns that port.

Existing synthetic roster name review remains a Coach action, not an inferred migration. The Coach can read `timeclockRoster.namesForReview({})`, compare structured first/last fields against an explicit source, then call `reviewNames({studentId,firstName,lastName,reason})`. Missing fields must remain unreviewed until confirmed; do not split legalName automatically. The original seed's source code provides explicit fictional fixture construction for its two generated students, but any separately joined profile still requires its own confirmation. The public operator roster excludes all unreviewed entries and reports their count. A name-review screen is not part of this backend/scaffold milestone. Automated tests supply explicitly structured fictional names; do not run the old live seed against populated data.

### Reactive per-student clock state

`api.timeclockRoster.clockActivity({sessionId: Id<"timeclockSessions">})` is the live operational subscription for the selected event. It returns `{sessionId, state: "open"|"closed"|"cancelled", revision, students: [{studentId, status: "in"|"out"|"no_activity", activeSessionId: Id<"timeclockSessions">|null, activeIntervalId: Id<"timeclockIntervals">|null, hasConflict: boolean}]}`. `students` lists only students with an original visit in the selected session or a consistent open visit in an open session of the active season; a student who is not listed is `no_activity` with no active visit and no conflict. Join these rows by studentId to `timeclockRoster.list` and preserve that roster's server-provided display order. The query reads no student documents, so rows can include inactive or unreviewed students: ignore rows that are not on the roster. No names, email, health, finance or correction reasons are returned here. (The older `clockStatus`, which listed every roster student, was removed on December 23, 2026.)

Only active Coach/Mentor operators can subscribe. The selected session must belong to the active season. `in` means a consistent open lock/interval in the selected open session. `out` means original selected-session activity exists but the student is not currently in that session. `no_activity` means no original interval in that selected session. A student may be `out` or `no_activity` while `hasConflict` is true because the active interval is in another event. Closed/invalid pointers are not projected as active. Query state updates reactively across devices when intervals, locks or sessions change.

`clockActivity` cost (checked in `convex/timeclockActivity.test.ts`): one document per student with a visit in the selected session, one per student clocked in anywhere, plus the open sessions; it does not grow with past sessions or repeated taps.

This subscription supplies operational button state, not corrected historical attendance. Coach corrections remain in the summary/evidence APIs. It uses persisted server state without reading the wall clock: while a scheduled close is delayed, disable elapsed-event controls using the session effectiveEnd; authoritative mutations still settle/reject expiration. Group commands use a fresh previewGroup. A one-student tap (December 2026) sends clockGroup once with the live status as `expected`: mode `in` never transfers, and the server rejects stale state, so a `TRANSFER_REQUIRED`, `STALE_STUDENT` or `STALE_SESSION` answer sends the kiosk back to previewGroup and, for a conflict, the transfer step with explicit PIN confirmation (`apps/timeclock/src/tapFlow.ts`). A student already shown in another event goes straight to the preview. Subscription state never authorizes a silent transfer. The existing 500-record roster bound applies.

## Parallel frontend checkpoint — October 12, 2026

Frontend owner published `feature/timeclock-frontend` at `c73a6a3fb6a29f0495c462810af5d5b3f733dd4a`, draft PR #6 based on `feature/timeclock-backend`. Scope is `apps/timeclock` only. Owner reports Astra review, 34 synthetic browser scenarios and root/workspace checks passed. Live multi-device rehearsal still requires explicit Coach-reviewed synthetic names. Student Status operations consumes unchanged Timeclock APIs and adds a Coach attendance/name review interface. Neither milestone authorizes production or a main merge.
