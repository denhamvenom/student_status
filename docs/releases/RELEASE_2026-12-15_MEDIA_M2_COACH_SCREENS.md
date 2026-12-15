# Release 2026-12-15: Venom Media M2 Coach access screens

**Status: prepared on branch `feat/media-m2-grant-ui` at head `b0c4ff8` ([PR #112](https://github.com/denhamvenom/student_status/pull/112)); not merged and not deployed.** The owner approved the merge and the production Convex deploy for this release on 2026-12-15. The merge commit, deploy time and checks are added after release. This PR is stacked on M1 (#111); it is retargeted to main after #111 merges.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: one new Coach-only query, `mediaAccess:statusForPeople` |
| Frontend | Venom Status root (Users & Roles column and student record card), published by the automatic main build |

## Scope
Coach screens in Venom Status to give, change and end Venom Media access.
- **Users & Roles, Mentors and Coaches:** a new "Venom Media access" column. A Coach shows "Full access (Coach)". A Mentor can be None, Editor, Reviewer or Admin.
- **Users & Roles, Parent staff access:** the same column. A Parent with staff access can be None, Editor or Reviewer.
- **Student record:** a Venom Media card offering None, Editor or Reviewer.
- **One dialog for every change:** pick a level, give a reason of 1 to 1,000 characters and save. Save stays off until something changes.
- **Ended access:** shows as "Ended (was Editor)" with a "Give again" button.
- **Warnings:** Edit access and the Parent staff access card warn first when a save will end someone's Venom Media access.
- **If the lookup fails:** only the Venom Media cell shows "Could not load"; the rest of the page keeps working.
- **Server:** `statusForPeople` takes at most 50 account and student ids and returns only the stored level, working level and revision.
- **Words:** `docs/LANGUAGE.md` gets a Venom Media section.

## Not changed
- The save mutations are M1's; no other server change.
- No Venom Media app (M3) and no VenomTime change.

## Timing note
The frontend builds automatically on merge. For the minutes between the merge and the Convex deploy, the Venom Media access column can show "Could not load". The rest of the page works.

## Validation
Results are from the PR body, run on the branch; they were not re-run for this note.
- `bunx vitest run src/lib/media-access.test.ts convex/mediaAccess.test.ts convex/mediaMatrix.test.ts`: 263 passed.
- Agreement test: 19 person states times 4 levels check that the server accepts exactly the levels the screen offers.
- `bunx tsc --noEmit`, `bun run lint` and `bun run build`: exit 0.
- Full suite: 259 files, 4,034 passed, 0 failed.
- Reviews: correctness (Opus) approve after one fix round, security (Opus) approve, wording and UX (Sonnet) approve with changes applied.
- **Not yet done:** the Coach test run on the development deployment with synthetic accounts (Mentor list give, change and end; Edit access warning; Parent staff access card; student record states; light and dark; keyboard; 360px table). It needs a dev Convex sync.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` "Production releases".
- The function spec lists `mediaAccess:statusForPeople`.
- https://students.team8044.org returns 200 and Users & Roles shows the Venom Media access column.
- Record the deploy time and the dry-run result here.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The column disappears with the frontend revert. The new query is unused by older code.
