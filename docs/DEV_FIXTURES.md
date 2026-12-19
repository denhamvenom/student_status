# Development fixtures and scenarios

Fictional data on the development deployment (`third-bandicoot-18`). Setup, ports and sign-in are in [DEVELOPMENT.md](DEVELOPMENT.md). Never run any of this against production. Test routing is in TESTING.md.

Commands here that use `bunx convex run` are lead only, announced, and run against the development deployment `third-bandicoot-18` (CLAUDE.md §Test and build split). A run that sends email needs the owner's OK first: the development deployment's Resend sends real email.

## Fictional operations rehearsal

`developmentRehearsal:ensure` is an owner-invoked internal mutation for the approved development deployment. It inserts two fictional, unlinked students, an overnight approval event with one pending signup and one waitlisted signup, and clearly labeled synthetic personal payments and fundraising credits. It checks the exact development deployment URL, the active Coach email supplied by the operator, and Coach ownership of the active season. An audit marker makes a repeat invocation return the same fixture; if reserved records have changed or exist without the marker, it stops for manual review. It never creates sign-in accounts or links a parent. Run it only after reviewing the selected development deployment and synchronizing this code there. Replace the placeholder with the authorized development Coach's email; do not paste that address into repository files:

```powershell
bunx convex run --deployment dev developmentRehearsal:ensure '{"expectedCoachEmail":"<COACH_EMAIL>"}'
```

The command returns identifiers for the fictional students and event; do not paste them into repository files. Do not run the fixture against production or rerun the original bootstrap seed. The fixture is a development aid, not a reset or a complete end-to-end rehearsal. With a real, authorized Coach session in the development app, review `/events`, the event's `/events/:eventId` operations panel, `/events/:eventId/rooming`, `/withdrawals`, `/finances`, and Coach `/attendance`. Use only fictional amounts and descriptions. Student and parent UI actions require their own authorized linked accounts; the fixture's students deliberately have no login identity. The same module also exports `ensureHistoricalChargeFixture`.

The backend multi-role tests use mocked Convex identities and fictional `example.invalid` accounts. They exercise signup, approval, room release, withdrawal return and reallocation, payout recording, fundraising transfer, and role and family-link boundaries without touching the development database:

```powershell
bunx vitest run convex/operationsRehearsal.test.ts convex/developmentRehearsal.test.ts
```

Passing those tests does not prove real Google sign-in, multi-account browser behavior, or the live Coach workflow. Record live UI rehearsal results separately in review notes, including which routes and roles were exercised and any gaps encountered.

## Invitation layout check

`bun scripts/parent-invites-browser-check.mjs` against the running frontend. It writes synthetic screenshots/results to ignored test-results/. Use /parents?review=student, /enroll?review=coach, and /invite-parent?review=parent for read-only fixture screens. If sandboxed Vitest fails on temporary-file ENOENT errors, rerun outside the sandbox; do not weaken tests or suppress failures.

## Student Home scenarios

`developerScenarios:apply` puts the developer Student into a named state for screenshots. It refuses to run unless the backend is the development URL, developer sign-in is enabled and a season is active, and it touches only records it created (prefixed `SCENARIO`). Confirm `.env.local` names `dev:third-bandicoot-18` first.

```powershell
bunx convex run developerScenarios:apply '{"scenario":"busyWeek"}'   # also allDone, newStudent; reset when finished
```

The validator accepts five scenarios: `busyWeek`, `allDone`, `newStudent`, `reset` and `forget`. `forget` makes the tool stop using earlier `SCENARIO` records after a manual review. The command above has no `--deployment dev`; it relies on `.env.local`, so confirm that first.

While a scenario is active the fictional teammate Jordan is enrolled in Whole Team events. The development season has no verified kickoff, so the before-kickoff countdown is checked on the local fixture page `/__student-home-preview` (development builds only). Screenshots go outside Git with the student-status-prototype-verification skill; compare with `test-results/smoke`.

## Other fixture facts

- `bootstrap:seedSynthetic` must not be rerun against populated development data. Test fixtures are self-contained in `convex/*.test.ts` and are never imported into the live database.
- `bootstrap.provisionDevelopmentMentor` and `grantDevelopmentTravelLead` are also exported by `convex/bootstrap.ts` for development provisioning.
