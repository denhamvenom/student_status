# Release 2026-12-15: Venom Media M4 Directory and caption templates

**Status: merged and deployed to production on 2026-12-15 ([PR #118](https://github.com/denhamvenom/student_status/pull/118), merge commit `7e2c3d2c616416864af0b521c9f11937f7b1bf4b`).** The owner approved the merge and the production Convex deploy. The PR was retargeted from the M3a branch to main before merge. The deploy to `amicable-eel-413` ran from the clean release worktree on main at `150d632`, 20:08:01 to 20:08:47 UTC.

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
Results are from the work on the branch (round 4); they were not re-run for this note.
- Targeted vitest: 21 files, 745 tests.
- `bun run check:media`: 225 tests.
- Convex codegen: no change.
- Development deployment synced at `84c90a3` (697 functions).
- Reviews:
  - Correctness (Opus): two rounds, all findings fixed.
  - Security gate (full, Opus Reviewer): closed at `11c02c2`. It stayed closed at `29faa00`, and its Low findings were fixed in round 3.
  - Design score: Modern 9, Avoids AI-generic 8, Judge-ready 7. It passed after two required changes.
  - Coach persona re-run on `84c90a3`: passed all nine tasks.
  - Student persona re-run (Haiku): its own report was unreliable, so its claims were checked by hand as Dev Student (Editor) at 390×844 against the development deployment. None reproduced:
    - Copying the Gulf Supply handle, from the row and from the opened sheet, shows “Copied …” and stays signed in. With the clipboard write refused, only the “Couldn’t copy” message appears.
    - The gold “+” on Directory opens New post, which shows the placeholder.
    - “Use in post” on Templates opens `/compose?tpl=…`, which shows the placeholder (that is why it can look like nothing happened).
    - Switching to light mode, signing out and signing in again keeps light mode. The sign-in screen itself always uses the brand colors, in either mode.
  - Round 4 fixes, from the Coach re-run:
    - On a phone, the Directory form’s Save, Cancel and Archive entry stay in a bar at the bottom of the dialog while the fields scroll, so Archive no longer needs a scroll. The Templates form works the same way. Form dialogs now stop above the bottom bar.
    - Team number shows only for the Teams type, and is not saved for other types.
    - “No matches” is read once by a screen reader and shown once on screen.

## Known limitations
- New post is a placeholder until M6.
- The demo data on the development deployment is fictional.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt, 2026-12-15:** merged as `7e2c3d2`. Checks on main at `150d632` before deploy: `bun run lint`, `bunx tsc --noEmit -p .` and `-p convex` exit 0; `bun run check:media` 225 tests, exit 0 (the build needed `VITE_CONVEX_URL` set to the production cloud URL for that one command); full suite `bunx vitest run --maxWorkers=4` 278 files and 4636 tests passed, exit 0. Deploy to `amicable-eel-413` ran 20:08:01 to 20:08:47 UTC. The dry run reported no indexes deleted and schema validation complete. The deploy added 10 indexes and removed none: `captionTemplates.by_archived_and_nameKey`; `directoryEventLinks.by_eventId` and `by_orgId`; `directoryFavorites.by_userId_and_orgId`; `directoryOrgs.by_archived_and_nameKey`, `by_category_and_archived_and_nameKey`, `by_facebookPageId_and_archived`, `by_instagramHandle_and_archived`, `by_instagramUserId_and_archived`, and the `search_text` text index. `MEDIA_SITE_URL` is still not set on production, so Venom Media sign-in stays off until the release milestone. https://students.team8044.org and https://timeclock.team8044.org both returned 200 with working entry files.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The new tables are additive, so reverting is safe.
