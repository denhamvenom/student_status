# Release 2026-12-15: Venom Media M4 Directory and caption templates

**Status: Pull request open, awaiting the owner’s merge.** Prepared on branch `feat/media-m4-stack` at head `84c90a3`, to be published as `feat/media-m4-directory-templates`. It is stacked on M3a (`feat/media-m3a-pwa`) and is retargeted to main after M3a merges. Not merged and not deployed. The merge commit, deploy time and checks are added after release.

Commits since M3a (merge commits left out): `87d2cd0`, `11c02c2`, `29faa00`, `84c90a3`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: four new tables and the `media/directory` and `media/templates` functions. The tables are additive |
| Frontend | None published: `apps/media` has no Cloudflare Worker deployed yet. Venom Status and VenomTime are unchanged |

## Scope
- **The Directory** of sponsors, teams, companies, schools and media:
  - Search and a category filter.
  - Stars.
  - Verify, and “Save and verify” in one step.
  - Archive with Undo, and restore.
  - IDs behind “More”.
  - Editors see a read-only sheet.
- **Caption templates** with fields, hashtags and platform text. Reviewers and Admins maintain them, and Editors use them.
- **Text checks:** hidden characters are refused, captions allow emoji joiners, and names refuse every invisible character.
- **New post placeholder** and the Calendar hint.
- **Dialogs** that work under React StrictMode.
- **Server:**
  - Tables: `captionTemplates`, `directoryOrgs`, `directoryFavorites`, `directoryEventLinks`.
  - Functions: `convex/media/directory.ts` and `convex/media/templates.ts`.
  - Every function checks the Venom Media role first.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No Cloudflare deployment, no DNS, no real New post screen (M6).

## Validation
Results are from the work on the branch (round 3); they were not re-run for this note.
- Targeted vitest: 21 files, 744 tests.
- `bun run check:media`: 224 tests.
- Convex codegen: no change.
- Development deployment synced at `84c90a3` (697 functions).
- Reviews:
  - Correctness (Opus): two rounds, all findings fixed.
  - Security gate (full, Opus Reviewer): closed at `11c02c2`. It stayed closed at `29faa00`, and its Low findings were fixed in round 3.
  - Design score: Modern 9, Avoids AI-generic 8, Judge-ready 7. It passed after two required changes.
  - Coach persona re-run on `84c90a3`: passed all nine tasks.
  - Student persona re-run: in progress. Result to be added here.

## Known limitations
- New post is a placeholder until M6.
- The demo data on the development deployment is fictional.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- Record the deploy time and the dry-run result here. Pending.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The new tables are additive, so reverting is safe.
