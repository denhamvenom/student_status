# Project instructions

## Project overview

Student Status (shown to people as Venom Status) helps Team 8044 Coaches, Mentors, Travel Leads, Parents and Students manage accounts, events, travel readiness, attendance, permission forms and student funds. Timeclock gives Coaches and Mentors a shared clock-in/out console whose attendance feeds Student Status; each role sees only the records and actions it is allowed to access.

## Start and handoff

- At the start of every session, read HANDOFF.md before exploring code. Only open files relevant to the current task.
- Verify the actual repository, branch and dirty state; preserve unrelated work and stay within this repository unless I expand scope.
- HANDOFF.md is the short current status. Dated plans, audits and release receipts are historical; my later explicit decisions take precedence.
- Read docs/DECISIONS.md before changing anything involving roles, parent linking, consent, money, rooms or retention.
- Read docs/LANGUAGE.md before changing or auditing any words people see (screens, emails, PDFs, errors).
- Read docs/BACKLOG.md only when I ask for backlog work or the current task relates to an item in it; do not read it at every session start.
- Do not create new markdown or notes files unless I ask. Progress notes go in HANDOFF.md. New release receipts go in docs/releases/.
- When I say 'handoff', 'new window', or 'time for a new context window', or I am ending a session, use the existing student-status-context-checkpoint skill; do not create a replacement skill.

## Stack and commands

- Bun; React Router 7 Data Mode SPA; Vite; strict TypeScript; Tailwind 4; shadcn Base UI. Convex is the only domain backend.
- Keep the approved architecture; do not add frameworks, databases or infrastructure without a task requirement.
- Student Status stays at repository root: `bun run dev`; Timeclock: `bun run dev:timeclock`; Venom Media: `bun run dev:media` (port 5175).
- `bun run check` runs lint, types, tests and Student Status build; `bun run check:timeclock` checks Timeclock; `bun run check:media` lints, tests and builds Venom Media (`bun run build:media` builds it alone).
- `bun run cloudflare:check`, `bun run cloudflare:timeclock` and `bun run cloudflare:media` are packaging dry-runs.
- `start.ps1 -Mode Dev` and `bun run dev:backend` synchronize Convex; frontend-only work must not start a backend watcher.

## Code map

- App entry/navigation: `src/main.tsx`, `src/LiveApp.tsx`, `src/AppShell.tsx`.
- Accounts/auth: `src/SignIn.tsx`, `convex/accounts.ts`, `convex/auth.ts`, `convex/lib/access.ts`.
- Developer sign-in (development only): `src/DeveloperSignIn.tsx`, `convex/developerSignIn.ts`.
- Parent linking: `src/ParentInvites.tsx`, `convex/parentInvites.ts`, `convex/parentInviteEmail.ts`, `convex/parentEmailAuth.ts`.
- Setup/FIRST: `src/SetupWizard.tsx`, `src/StaffSetupWizard.tsx`, `src/FirstRegistration.tsx`, `convex/setupWizard.ts`, `convex/firstRegistration.ts`.
- Events: `src/features/operations/EventOperations.tsx`, `convex/admin.ts`, `convex/eventOperations.ts`, `convex/eventEnrollment.ts`.
- Repeating meetings: `convex/eventSeries.ts`, `convex/eventSeriesCalendar.ts`.
- Withdrawals: `src/Withdrawals.tsx`, `convex/withdrawals.ts`, `convex/lib/withdrawalState.ts`.
- Mentor Home/meetings/invitations: `src/features/mentor-home/`, `src/features/mentor-invites/`, `convex/mentorHome.ts`, `convex/mentorMeetings.ts`, `convex/mentorInvites.ts`.
- Rooms/transport: `src/features/operations/RoomOperations.tsx`, `src/Travel.tsx`, `convex/rooms.ts`, `convex/travel.ts`.
- Announcements: `src/features/announcements/`, `convex/announcements.ts`.
- Notifications/push/PWA: `src/notifications/`, `src/pwa/`, `convex/notifications.ts`, `convex/push.ts`.
- Attendance report: `src/features/operations/AttendanceOperations.tsx`, `convex/attendanceReport.ts`.
- Reports: `src/DashboardReports.tsx`, `src/TeamReports.tsx`, `convex/dashboardReports.ts`, `convex/teamReports.ts`.
- Finance: `src/CoachFinanceWorkspace.tsx`, `convex/finance.ts`, `convex/financeOperations.ts`, `convex/financialSources.ts`, `convex/lib/money.ts`.
- Fees: `src/FeeAdministration.tsx`, `convex/feeDefinitions.ts`, `convex/feePayments.ts`, `convex/chargeAdmin.ts`.
- Zeffy: `src/ZeffySync.tsx`, `convex/zeffy.ts`, `convex/zeffyActions.ts`, `convex/lib/zeffy.ts`.
- Season/history: `src/SeasonAdministration.tsx`, `convex/seasonAdmin.ts`, `convex/seasonTransition.ts`, `convex/seasonHistory.ts`.
- Consent/PDF: `src/PermissionWorkflow.tsx`, `src/SecurePermissionPdf.tsx`, `src/lib/field-trip-pdf.ts`, `convex/permissionsV2.ts`, `convex/permissionsV2Pdf.ts`.
- Calendar sync: `src/features/operations/EventCalendarOperations.tsx`, `convex/eventCalendar.ts`, `convex/calendar.ts`, `convex/calendarState.ts`, `convex/crons.ts`.
- Timeclock frontend: `apps/timeclock/src/main.tsx`, `apps/timeclock/src/rosterSnapshot.ts`, `apps/timeclock/src/eventClock.ts`.
- Timeclock backend: `convex/timeclock.ts`, `convex/timeclockRoster.ts`, `convex/timeclockPinControl.ts`, `convex/timeclockHistoryImport.ts`.
- Shared UI: `src/components/ui/`, `src/styles.css`, `src/shadcn.css`; Timeclock-specific controls: `apps/timeclock/src/components/ui/`.
- Schema/generated contracts: `convex/schema.ts`, `convex/_generated/`; deterministic domain helpers: `convex/lib/`.

## Convex

<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.
Before working on Convex code, always read `convex/_generated/ai/guidelines.md`; its API and pattern rules take precedence over training assumptions.
Optional vendor guidance can be installed with `npx convex ai-files install`; review resulting instruction edits and keep downloaded bundles out of Git.
<!-- convex-ai-end -->

## Privacy and authorization

- Never put real student records, health/financial data, signed forms, exports, snapshots, credentials, tokens, PINs or account-specific browser evidence in Git/GitHub, including private repositories, PRs and CI artifacts.
- Use synthetic data in fixtures, tests and documentation. Keep approved operational records in the backend and private evidence outside version control.
- Derive identity and enforce role, capability and per-record access on the server. Return minimized projections; hiding a control is not authorization.
- Keep domain/query/health/finance data out of browser persistence and Zustand; UI stores hold only ephemeral state. Preserve the implemented origin-local authentication storage contract.
- Secrets belong in server deployment configuration, never frontend VITE variables. Do not print secret values.
- Announce and verify the exact deployment before any sync. Production actions require my explicit authorization; prior release receipts grant no new authority.

## Timeclock

- `apps/timeclock/` and Student Status share root `convex/`, authentication, attendance and Calendar contracts.
- The lead (see "Git and releases") owns integration of shared schema, generated API, auth, Calendar, dependencies and lockfile; coordinate changes through it and do not run competing backend syncs.
- Frontend-only Timeclock work uses its own Vite app and existing API types. Consult `docs/TIMECLOCK_BACKEND_HANDOFF.md` only for relevant contracts; reconcile its historical notes with current code.
- Shared-device operators should be ordinary Mentors; a PIN does not remove the backend privileges of a Coach session.

## Delivery, design and testing

- Finish usable workflows, including failure/recovery and required access checks. Preserve agreed requirements; record optional refinements once in HANDOFF.md.
- A flow that asks several questions is a step-by-step wizard. Reuse the existing wizard parts: `src/components/StepWizard.tsx`, the event sign-up wizard (`src/features/event-signup/SignupWizard.tsx`) and the New Event steps (`src/features/event-setup/NewEventSteps.tsx`).
- Reuse approved labels, tokens and Base UI components. My latest decisions precede the preserved prototype; additions inherit its visual language without losing approved behavior.
- My visual reference is https://denhamvenom.github.io/student_status/; do not assume sibling checkouts or design archives exist or open them without scope authorization.
- For prototype/visual evidence work, use the existing student-status-prototype-verification skill. Compare representative changed phone/desktop and light/dark states; distinguish observed behavior from source or fixture evidence.
- Persona walkthroughs (a role's view of the changed screens) follow docs/PERSONAS.md.
- Big user-facing releases add a senior-overall review seat on the "Opus Reviewer" profile (Opus, extra-high reasoning). Fable is not used (owner decision, December 16, 2026).
- Tests: Only write tests that protect real app behavior or reproduce a fixed bug. Do not test framework or library behavior, do not write snapshot tests, and do not write tests that just mirror the current code. Prefer table-driven tests over near-duplicates.
- Review coherent workflows and concrete blockers; re-review changed areas, and after two correction rounds reassess the smallest resolution rather than repeating whole-app reviews.
- Target checks to real risks; run integrated checks at coherent milestones and repeat only for relevant changes or unresolved failures. Documentation-only work needs diff and reference review, not application tests.
- Separate implemented, reviewed, tested, user-accepted, published and production-verified claims. Use `(VERIFY)` only where confirmation of actual production status matters; do not mark ordinary implementation facts, policies or known testing gaps.

## Git and releases

- As of October 25, 2026, the main Claude Code session (see CLAUDE.md) is the project lead and integration owner. A PandaCode lead session counts as the lead too (December 16, 2026). Workers, subagents, Codex and other sessions are helpers unless I say otherwise.
- Follow the branch/workflow I request; otherwise consult `docs/REPOSITORY.md`. The lead is the integration owner; helpers must not sync the backend or write to Git unless I explicitly say so.
- Standing OKs for the lead (owner decision, December 16, 2026), no need to ask each time: create worktrees and branches from current origin/main and copy the ignored `.env.local` into the worktree; remove a worktree or branch only when it has no uncommitted or unpushed work and belongs to no other session; run `convex codegen`; commit and push feature branches and open pull requests; run announced development Convex syncs (`third-bandicoot-18`), one at a time, from a clean worktree whose branch includes current origin/main, and then `developerSignIn:ensurePersonas`. Pushing or merging to main, publishing and production deploys still need my explicit OK each time. Helpers never get these OKs.
- Parallel sessions: each chat or feature works in its own Git worktree (`git worktree add ../wt-<feature> -b feat/<feature> origin/main`, or a Claude Code worktree). Do not switch branches, stash, reset, restore or clean in the shared `student-status-app` folder unless I approve the guard hook's prompt for that exact command.
- Development Convex sync (`convex dev`, `bun run dev:backend`, `start.ps1 -Mode Dev`) runs only from a worktree with a clean tree whose branch includes current origin/main. Announce the deployment first, run one sync at a time, and expect each sync to replace whatever was synced last.
- Production (`convex deploy`, merging to main) needs my explicit approval each time and goes one feature at a time from an up-to-date main after the PR is merged: merge PR -> pull main -> deploy main -> notify. Never deploy a feature branch to production.
- After a production deploy, other sessions rebase or merge origin/main before their next development sync.
- Retarget stacked PRs to main before deleting their base branch; otherwise GitHub closes them and refuses to reopen them.
- `convex codegen` prints "Uploading functions to Convex" but deploys nothing; check what a deployment runs with `bunx convex function-spec`, and never treat codegen as a sync.
- Stage explicit paths only; never commit another session's files.
- In Claude Code, `.claude/hooks/parallel-work-guard.mjs` blocks unsafe Convex sync/deploy; shared-checkout Git rewrites now prompt the owner for approval (owner decision November 11, 2026; set `STUDENT_STATUS_GUARD_NO_ASK=1` to block them instead); see `docs/REPOSITORY.md` (Parallel sessions).
- Review staged content for private data and secrets; preserve published history and verify pushes before claiming remote backup.
- Main is connected to automatic frontend builds. Permission to edit or commit locally is not permission to push main, merge, publish or deploy.
- Keep release scope, validation limitations and rollback evidence in `docs/releases/`; do not duplicate progress narratives across old trackers.
