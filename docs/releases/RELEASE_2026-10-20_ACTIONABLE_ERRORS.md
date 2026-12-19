# Actionable error production release - October 20, 2026

Owner accepted the localhost scenarios and authorized normal production release of PR30. Release identifier: v0.1.0-onboarding.11. Implementation source: 67c2145.

Expected failures use explicit public error data and shared frontend formatting across Student Status. Parent invitations explain the one-hour cooldown and inbox/spam checks; answers remain available after failure. Network/session failures have recovery guidance; unexpected failures and legacy internal job diagnostics use safe contextual fallbacks.

Independent review has no blockers. Scoped lint, typecheck/build, development sync and eight phone/desktop browser scenarios passed. Broad regression initially passed 585 of 587; the two failures were corrected and all ten tests in those files passed on rerun. Eight fee-bulk tests passed separately; the historical >500-charge timeout remains unresolved. See ../ACTIONABLE_ERRORS.md for detailed evidence.

Production target: amicable-eel-413. No schema change, index deletion, data migration, seed, real invitation or financial write is part of this release. Existing main-only Cloudflare builds deploy Student Status and Timeclock after merge. Exact merged revision and final build/live verification belong in the GitHub release notes.

Rollback baseline: main 9deefe7; Student Status Worker 32f462c1-93ec-42fa-b964-8499f80a3a17 and Timeclock 0c126495-d6dc-4d1f-9617-1a1fabbab030. Code rollback does not undo records written after release. New saved error strings remain strings under the existing schema.

## Moved from docs/ACTIONABLE_ERRORS.md (2026-12-17)

The lines below were moved here verbatim from `docs/ACTIONABLE_ERRORS.md` (its title and branch note, Evidence, Local review and Remaining boundary). The Behavior paragraph stays in `docs/ACTIONABLE_ERRORS.md`. The October 20 text below is historical; the status of its "Remaining boundary" is noted after it.

# Actionable errors - development verification, October 20

Branch: fix/actionable-errors-2026-10-20, based on released main 9deefe7. The old development-review-fixtures and sibling parent-email-invitations branches shared that commit; no divergent source needed merging.

## Evidence

- Independent Astra source review completed with no unresolved blockers, including the final Coach-access guard correction.
- Broad host regression: 109 files, 587 tests; 585 initially passed. The two failures were a legacy diagnostic expectation and a Coach-access error being masked. Dashboard reports (7 tests) and family-link migration (3 tests) passed after correction. No remaining failure in this selected suite.
- Fee-bulk suite run separately: 8 passed, 1 excluded. The historical >500-charge case timed out at 30 seconds; it remains an unresolved preexisting limitation, not a passing test. Sandbox multi-file runs lost temporary files, so reliable regression runs used the host environment.
- Error formatter/public-error contracts/parent invitations: 33 tests passed. These verify public error data, privacy fallback, contact validation, Promise results and cooldown guidance.
- Scoped source lint, application typecheck and production build passed. Build retains the existing chunk-size advisory. Final touched-file lint is recorded with the checkpoint.
- Development backend third-bandicoot-18 synchronized with typecheck enabled. No production deployment or main merge.
- Actual SetupWizard component: 8 browser checks passed at 390px dark and 1440px light across cooldown, network, session and unexpected errors. Entered email stays present, retry remains enabled, and no horizontal overflow was observed. Screenshots are ignored local artifacts under test-results/error-messages.

## Local review

Real development app: http://127.0.0.1:5173

Isolated actual-component review: http://127.0.0.1:5182/setup?scenario=cooldown

The review uses a fictional student and mocked failures; enter parent@example.test and click Invite a parent. Scenario links switch error cases. This demonstrates actual UI components without sending email or modifying records. It is not evidence of a real invitation being sent. Temporary harness and screenshots stay out of Git.

## Remaining boundary

Owner localhost acceptance and explicit production authorization are pending. Development email remains disabled and Calendar writes production-only. No real student data, email deliveries or financial writes were used for verification.

(resolved: owner accepted; released as v0.1.0-onboarding.11, see this receipt and CHANGELOG.md)
