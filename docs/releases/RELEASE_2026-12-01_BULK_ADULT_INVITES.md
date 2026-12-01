# Release 2026-12-01: Bulk adult invitations (CSV)

**Status: merged as PR #104 (main `ea962df`; branch commits `4eeb3c1`, `b2f7995`, `d0ce150`, `6a25e30`) and deployed to production Convex on 2026-12-01.** Frontend: Cloudflare Workers build for main; the Timeclock build succeeded and the Student Status build was in progress at the time of writing (VERIFY).

| Item | Value |
| --- | --- |
| Development Convex deploy | Synced from the branch at `d0ce150` (later commits are frontend only) |
| Production Convex deploy | `bunx convex deploy` from a clean main equal to origin/main at `ea962df`, 2026-12-01; function-spec shows the four `adultBulkInvites` functions |
| Schema | Additive: optional `adultInvitations.name`; new table `adultInviteBatches` |
| Email | Production invitation email is enabled |

## Scope
- Coach-only CSV bulk invitations for Mentors and Travel Leads on Users & Roles, as a 2-step wizard: choose file, then review and send.
- A template download has a fictional example row. Columns: Name, Email, Role, Money editing, Health export. Money editing and Health export grants apply to Travel Leads only.
- Coaches are still invited one at a time.
- Limits: 50 rows per file; 100 invitations per Coach, refilling gradually each day.
- Existing accounts and open invitations are skipped.
- The name is stored and used in the greeting; the name from sign-in wins.
- Upload records (`adultInviteBatches`) are deleted after 30 days by a daily cron.
- New functions: `adultBulkInvites:preview`, `create`, `result`, `purgeOldBatches`.
- Owner decisions: `docs/DECISIONS.md`, "Bulk adult invitations" (November 30, 2026).

## Validation
- `bun run lint`, `typecheck` and `build` pass.
- Full suite with `--maxWorkers=2 --testTimeout=120000`: 3205 of 3206 pass. The one failure is the known slow `convex/feeBulk.test.ts` timeout, which passes alone (9/9).
- Reviews: correctness (Opus), security (Fable), UX and wording (Sonnet), fix verification (Opus).
- Four Coach browser walkthroughs on the development deployment.

## Not verified
- Live email send was never exercised: development has invitation email off. The owner will confirm with the first real invitees.
- The final 1024 and 1280 px overflow fix and the hint and reason placement were not confirmed in a browser.
- Long names can clip without hover text.
- Pre-existing, not changed: the "already has an account" check is case-sensitive on stored emails; invitation tokens are visible in scheduled-function arguments.

## Rollback
Revert the merge commit on main and redeploy Convex from main. The new table and the optional field are additive, so no data change is needed.
