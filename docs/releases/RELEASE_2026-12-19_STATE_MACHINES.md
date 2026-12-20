# Release 2026-12-19: State machine fixes, Wave 1 and Wave 2 (PRs #95 and #96)

**Status: merged to main and deployed to production Convex (amicable-eel-413) on 2026-12-19, each step with the owner's explicit OK ("Merge deploy and do #2 as well"; #2 = set `INVITE_TOKEN_SECRET` on production). Production function count after: 769.**

#95 "Unstick background state machines (Wave 1)" and #96 "Enforce allowed state changes and owner decisions (Wave 2)". The owner decisions of November 17, 2026 are recorded in `docs/DECISIONS.md` (entries dated November 17, 2026, in several sections). Same day as [RELEASE_2026-12-19_EFFICIENCY_PHASE1.md](RELEASE_2026-12-19_EFFICIENCY_PHASE1.md), which ran first.

| Item | Value |
| --- | --- |
| Rollback baseline | main `829f9d8` (Phase 1 plus docs #139; the code is the same as `4139f92`), 760 functions on amicable-eel-413 |
| Convex deploy | Yes, for both PRs |
| Schema | One new table `membershipSyncStops` (#95); optional fields only (#96): `participants.declinedAt`, `participants.declinedBy`, `adultInvitations.tokenNonce`, `parentInvitations.tokenNonce`. No data migration |
| New indexes | `membershipSyncStops.by_state_and_stoppedAt` and `membershipSyncStops.by_studentId_and_kind` (#95). None in #96. No indexes deleted |
| New environment value | `INVITE_TOKEN_SECRET` (optional in `convex/convex.config.ts`), set on development and production (see below) |
| Frontend | Venom Status publishes from main automatically. VenomTime has no screen change (backend only) |

## What people see
Wave 1 (#95): states that could get stuck now end in an honest, visible state. No existing data is changed or deleted.

| Area | Before | After |
| --- | --- | --- |
| Team Calendar push | An event could stay "pending" forever (archived, other season, season-change lock) | Ends "failed" with a plain message and Try again; Google requests time out after 20 seconds |
| Whole Team and subteam enrollment sync | Gave up silently after 30 tries | Records a stop and logs it; can resume safely; cleared by a later completed sync |
| Zeffy sync | Failed for good past 5,000 payments | Looks payments up by index per batch; same results |
| Timeclock close | Sessions over the group size never closed | Closed in batches at the effective end; totals unchanged |
| Invite and contact email | A delivered email could show "failed" | A late delivery confirmation corrects it to "sent" (same attempt and token only) |
| Push | A crashed send stayed "pending"; a late report could overwrite "skipped" | Marked "failed" after 15 minutes with no re-send; "skipped" is kept |

Wave 2 (#96):

| Area | Change |
| --- | --- |
| Repeating-meeting series | One table of allowed status changes at every write; a cancelled or ended series can't be moved to needs review |
| Declined sign-ups | A Coach or Travel Lead decline sticks. Staff re-adding the student or Put back on event clears it. The student sees "Your signup for this event was declined. Ask a Coach or Travel Lead if you think this is a mistake." instead of Sign up. Declines from before this release are unaffected |
| Held fundraiser | Coach-only "Close without crediting": three steps (students not credited, reason, confirm). Audited; no money moves; no retry after close. Failed fundraisers still can't be closed |
| Waiting for background work | A 30-minute limit in the fee bulk, fee mapping and fee priority workers and in season transition; they end in the existing failed state with Try again or Resume transition |
| Invite links | Derived from `INVITE_TOKEN_SECRET` and a per-invite nonce, never returned by queries; the scheduler carries only the id and hash. Without the secret, behavior is unchanged. Existing invites keep working |
| Bulk invites | Status and counters updated together; an internal `recountBatch` exists for repair and was not run |

Not built, by the owner's decision: no Coach screen for sync stops, and no cleanup of push rows stuck before this release.

## Order (UTC, 2026-12-19)
Before merging, the lead merged main into both branches (no conflicts). The last main merges were `ece1f3b` (#95, main `829f9d8` merged in) and `f40944c` (#96, main `81ece41` merged in after #95 landed); PR CI passed on those exact commits. An Opus check of the combined tree at `a91cd5c` (main `4139f92` plus both waves) found no High or Medium issues; later updates only brought in docs #139 and #95 itself. #96 was retargeted from the Wave 1 branch to main before #95 merged, so GitHub did not close it.

| Step | Detail | Functions after |
| --- | --- | --- |
| Development sync | From `feat/state-machines-w2` at `775c646`, 19:34:18 to 19:35:20, `bunx convex dev --once --typecheck enable --codegen disable`, no index deletions. It added 5 indexes on development: the two above and three from Phase 1 that development did not have yet. The shipped tree is `eb51acc`; development was synced from an earlier commit of the same branch (`775c646`), before main was merged into it again | n/a |
| Development secret | `INVITE_TOKEN_SECRET` set on development | n/a |
| #95 merged | `81ece41` at 19:37:40 | |
| #95 deploy | 19:38:45 to 19:39:23. Dry run: target amicable-eel-413, no index deletions, the two new indexes, the known blank "Change the server's version for Node.js actions" line | 760 to 767 |
| Production secret | `INVITE_TOKEN_SECRET` set on production at about 19:39, before #96 was deployed | |
| #96 merged | `eb51acc` at 19:44:37 (main merged into it again first; CI green) | |
| #96 deploy | 19:45:32 to 19:46:08. Dry run: no index deletions, no new indexes, the only remote config change the known Node.js line. `fundraisers.heldStudents` and the bulk invite recount are present | 767 to 769 |
| #141 merged | Media asks for `@convex-dev/auth` ^0.0.100 and the root override is removed. `8f8d685` at 20:05:00. No backend deploy: no resolved version changed | 769 |

## Deploy method
As in the Phase 1 receipt: clean `wt-release` equal to origin/main, `bun install --frozen-lockfile`, `bunx convex deploy --env-file .env.release-production --typecheck enable --codegen disable --dry-run`, then the same with `-y`, then `bunx convex function-spec --env-file .env.release-production`. Function counts are the array length of the `function-spec` output.

## The invite secret
- `INVITE_TOKEN_SECRET` is a server value (random 64 hex characters, at least 32 are required). Development and production each have their own value.
- Each was generated locally and piped into the Convex environment, never printed, and checked by length only.
- Without it, invite behavior is unchanged. Existing invites keep working because acceptance compares the stored hash.
- Rotation rule (from the #96 description): if the secret ever leaks, rotate it and revoke or resend every pending invite. Rotating normally only fails emails still queued at that moment; resending fixes them.

## Checks after
- Main CI green on `eb51acc`.
- students.team8044.org serves a new build: entry `assets/index-0ZB-3zQr.js` (was `index-CUW5BsPI.js`).
- timeclock.team8044.org unchanged: `assets/index-yPEg__cx.js`, because these PRs changed only its backend.
- Function counts after each deploy are in the order table.
- Before merging, from the PR descriptions: each fix has a test that failed before the change. #95: `bun run check` passed lint, typecheck and build, with 3132 of 3134 tests; the 2 failures were `feeBulk` load timeouts that also fail on the old base and pass alone. #96: 3178 of 3181; the 3 failures were known load timeouts (`feeBulk`, `wholeTeam`, `bulkInvites`) that pass alone. Reviews (from the PR descriptions): correctness (Opus), security (Fable) and wording (Sonnet) on both, with all fixes applied. These reviews ran before the December 16, 2026 rule that the Opus Reviewer takes the security seat.

## Limits
- #96's development invite check (one adult and one parent invite, confirming the job arguments carry the hash, not the token) and its two development walkthroughs (held fundraiser close, declined sign-up) were not run in this release; they need real email or the developer sign-in key. The automated tests cover those paths.
- `recountBatch` exists but was not run.
- Exact Worker version IDs are not recorded here. (VERIFY in the Cloudflare dashboard.)
- Deploy order matters when #96 ships: an older open copy of the site does not know the new "inactive" account status, and the new site's held-fundraiser close needs the new backend. Convex was deployed right after each merge for this reason.

## Rollback
Revert the commit(s) on main, then deploy main from `wt-release`. The optional fields and the new table can stay. Invites created with derived tokens keep working after a revert because acceptance compares the stored hash.

## Follow-ups
- The local `env` type widening in `convex/lib/inviteToken.ts` (a comment there says why) can be removed after the next codegen.
- PR #140 removes the four functions Phase 1 kept for cached copies. It is a draft, held until on or after 2026-12-26 because the service worker keeps installed phone apps on old code until they reload. Merge and deploy need the owner's OK.
