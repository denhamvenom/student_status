# Release 2026-12-15: Venom Media M2 access polish

**Status: merged and deployed to production on 2026-12-15 ([PR #115](https://github.com/denhamvenom/student_status/pull/115), merge commit `0ca1ba32853bd8cfac591a622c672156179edc31`).** The owner approved the merge. No Convex change in this note. The Venom Status change went live with the production deploy from main at `150d632` (20:08:01 to 20:08:47 UTC, see M4).

| Item | Value |
| --- | --- |
| Convex deploy | None: `git diff --stat origin/main..HEAD -- convex` shows no changes |
| Frontend | Venom Status: Users & Roles and Parent staff access screens. VenomTime and Venom Media are unchanged |

## Scope
Changes on Users & Roles and Parent staff access in Venom Status:
- The “saving ends Venom Media access” warning comes first in the dialog and names the level.
- After such a save, one notice reads “Saved. Venom Media access ended for X.”, with a Give again button. Focus moves to the notice, and the screen reader announces it.
- The Give again dialog gives the real cause.
- Archive student says “Their Venom Media access ends too.” when the student has access.
- The Coaches list has a hint.
- The Show role select has more room at phone width.

## Not changed
- No server change and no change to who can have access.
- VenomTime and Venom Media behavior.

## Validation
Results are from the work on the branch (round 3); they were not re-run for this note.
- Vitest on 3 files: 291 tests.
- Lint, `tsc` and build all pass.
- Reviews:
  - Correctness (Opus): approved with changes, then a re-check approved with changes. All findings are fixed.
  - Wording review: applied.
  - Coach persona run: its findings were fixed in round 2.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Users & Roles and Parent staff access open and save as before.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt, 2026-12-15:** merged as `0ca1ba3`. Released from main at `150d632`. No Convex change in this note. By 20:08:59 UTC the live Venom Status bundle contained the new strings "Their Venom Media access ends too" and "Show Mentors and Travel Leads". https://students.team8044.org and https://timeclock.team8044.org both returned 200 with working entry files.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. There is no Convex change to undo.
