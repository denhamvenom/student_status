# Release 2026-12-15: Venom Media M1 access foundation

**Status: merged and deployed to production on 2026-12-15 ([PR #111](https://github.com/denhamvenom/student_status/pull/111), merge commit `b69e4b562acf0af09873a43b9a813948b7d88bd1`).** The owner approved the merge and the production Convex deploy. The deploy to `amicable-eel-413` ran from the clean release worktree on main, 15:39:17 to 15:40:05 UTC.

| Item | Value |
| --- | --- |
| Convex deploy | Yes, additive schema: new `mediaAccess` table with indexes `by_userId` and `by_role`, and new functions |
| Frontend | None: backend only, no screens |

## Scope
Who can use Venom Media. Backend only; Coaches get screens in M2.
- **`mediaAccess` table:** one row per user. No existing table, field or function changes.
- **Role resolver** (`convex/lib/mediaAccess.ts`): reads the stored `appUsers` row, never the session role, so a Parent using their Mentor view is still a Parent. Coaches are always Admin. Students and Parents with staff access cap at Reviewer.
- **When a grant stops working:** any Coach access edit of the account (Mentor and Parent), a new season (Student and Parent), roster deactivation (Student), or account deactivation.
- **Coach-only grant and revoke** (`convex/mediaAccess.ts`): `setMediaRoleForAdult` and `setMediaRoleForStudent`, with a revision check, a reason of 1 to 1,000 characters and an `audit` row. `listForCoach` returns 50 per page.
- **`media/access:me`:** a signed-in person's own Venom Media level and name.
- **Rules worth knowing:** any Coach save in `accounts.updateAdult` ends that Mentor's or Parent's Venom Media access until the Coach grants it again; removing access is always allowed; grants to Coaches are refused; with no active season, Student and Parent grants give no access.
- **Helpers for later milestones:** `canPhoneUpload` and `authorTeamLabel`.
- **Coverage test** (`convex/mediaMatrix.test.ts`): fails if a public Media function is missing from the role table.

## Not changed
- No screens, and no Venom Status or VenomTime behavior.
- Existing tables, fields and functions. Shared files change additively: `convex/schema.ts` (+1 table) and `convex/_generated/api.d.ts` (new modules only).
- The Claude connector cannot reach these changes; a guard test checks that no assistant operation name starts with "media".

## Validation
Results are from the PR body, run on the branch; they were not re-run for this note.
- `bunx vitest run convex/mediaAccess.test.ts convex/mediaMatrix.test.ts`: 124 passed.
- `bunx tsc --noEmit`, `bun run lint` and `bun run build`: exit 0.
- Full suite on the branch: 4 failed, 3888 passed. All 4 failures are timeouts that also fail on main (`f7d8c20`: 5 failed, 3766 passed): `bulkInvites`, `feeBulk` (two) and `wholeTeam`.
- Reviews: correctness (Opus) approve, security (Opus) approve with its findings fixed, wording (Sonnet) approve.
- No dev or production Convex sync before this release.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` "Production releases".
- The function spec lists `mediaAccess:setMediaRoleForAdult`, `mediaAccess:setMediaRoleForStudent`, `mediaAccess:listForCoach` and `media/access:me`.
- **Receipt, 2026-12-15:** merged as `b69e4b5`. Deploy to `amicable-eel-413` ran 15:39:17 to 15:40:05 UTC. The function list went from 679 to 683. The dry run showed only the expected changes: the new indexes `mediaAccess.by_role` and `mediaAccess.by_userId`, plus a blank "Change the server's version for Node.js actions" line.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The `mediaAccess` table is unused by older code and can stay.
