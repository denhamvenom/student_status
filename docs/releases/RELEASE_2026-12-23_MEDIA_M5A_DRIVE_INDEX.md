# Release 2026-12-23: Venom Media M5a Drive index and Media library

**Status: merged and deployed to production on 2026-12-24 ([PR #172](https://github.com/denhamvenom/student_status/pull/172), merge commit `cf7b7fb608718336bf0607f4ef5f5646e35aac87`).** The owner approved the merge and the production Convex deploy of #172 only. Branch `feat/media-m5a-drive-index`, based on main at `d0419a2`. The deploy to `amicable-eel-413` ran from the clean release worktree on main at `cf7b7fb`, 17:25:27 to 17:26:09 UTC.

Commits on the branch: `0d7543d`, `c41d551`, `16233b4`, `4c095f7`, `45f789c`, `7d86c45` (a small CSS fix) and `3b54927` (this note). Main (`6573bd7`) was merged in `7148d82`. `a2b53fa` added the live results to this note and `b76e09f` finished it. Main (`9ed7d47`) was merged in `8199166`, the final head.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new tables, 28 new functions and two new scheduled jobs. No new env names. All additive, no migration |
| Frontend | The Media library screen in Venom Media. Media sign-in is off in production until M11, so nobody sees it there yet. Venom Status and VenomTime are unchanged |

## Scope
Editors and above can look through and search the team Drive's photos and videos in Venom Media:
- The app keeps its own list of the files, with a small preview of each, so the screen does not wait for Drive.
- The list is updated every 10 minutes, and the whole folder is read again every night.
- The screen has a search box, a folder filter and a button that opens Google Drive's Shared Drives. Admins also get "Check now".
- Location data never blocks, hides or limits a file.
- The server reads the Drive; it never changes or deletes anything there.
- Code:
  - Functions: `library.browseIndex`, `library.searchIndex`, `library.folders`, `library.indexStatus` (Editor and above) and `library.refreshIndex` (Admin) in `convex/media/library.ts`.
  - Sync: `convex/media/driveIndex.ts`.
  - Drive access: `convex/media/drive.ts`, still the only code that calls Drive.
  - Preview cleaning: `convex/lib/driveThumbnail.ts`.
  - Screen: `apps/media/src/routes/Media.tsx` and `apps/media/src/mediaLibrary.ts`.
  - Docs lists: `CLAUDE.md`, `docs/DEPLOYMENT.md` and `docs/SENSITIVE_PATHS.md`.

## How it works
- Every 10 minutes a job opens the library's top folder and reads Drive's list of changes. The list is only a hint: each file it names is looked up in Drive before it is shown or hidden.
- A folder change, a removal or an unclear entry makes the app read the whole folder again. That full reading also runs every night at 09:15 UTC.
- A file the full reading did not meet is looked up on its own. It is hidden only when Drive says definitely that it is gone, outside the library, or no longer a photo or video.
- If Drive says the app may not open the library's top folder, everything is hidden at that update. It comes back when the folder can be opened again.
- Previews are fetched, checked, rebuilt without EXIF, location, comments or text (a colour profile is kept) and stored.
- A removed file is hidden and its preview deleted as soon as the app finds out. Its row is deleted after 7 days, unless a copy made from that file uses it.
- The whole library is taken down if the Drive settings are removed, or if Google keeps refusing for 24 hours (the sign-in, or opening the top folder for a reason that is not about access).
- When no preview can be made, the file stays with a plain tile.

## Limits
- "Check now": 6 an hour for the whole team together.
- The screen loads 40 files at a time.
- A preview is at most 200,000 bytes and 1,024 pixels a side. Google is asked for 400 pixels.
- A new version of a file waits 10 minutes for its preview.
- A preview that cannot be made is tried 8 times over about 21 hours. Then the tile stays plain until the file changes.
- A full reading that could not take in everything is tried again after 10 minutes, then less and less often, up to every 6 hours.

## What the owner should know
- A change in Drive takes up to about 10 minutes to show, and a large one can take longer. The nightly reading is the backstop.
- Anyone who has a preview link can open the small preview without signing in, also after they lose access. It stops working when the file is removed or replaced and the app has seen that.
- Every Editor sees the names of the files and folders in the library.
- "Open Shared Drive" opens Google Drive's list of Shared Drives, not the library folder itself.
- Pictures on the screen cannot be chosen or opened yet, and videos do not play.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No DNS change and no new env names.
- Nothing in Drive is changed.

## Production impact
- **New tables:**
  - `driveFiles`: indexes `by_driveFileId`, `by_removed_and_modifiedTime`, `by_removed_and_kind_and_modifiedTime`, `by_folderId_and_removed_and_modifiedTime`, `by_folderId_and_removed_and_kind_and_modifiedTime`, `by_removed_and_seenWalk`, `by_removed_and_thumbState_and_thumbAfter` and `by_removed_and_purgeAfter`; search index `search_text`.
  - `driveFolders`: indexes `by_folderId`, `by_seenWalk_and_state` and `by_path`.
  - `driveIndexState`: index `by_key`.
- **Functions:** 28 more than before the deploy, none removed by M5a: 23 internal in `media/driveIndex` and 5 public in `media/library`. Measured on development on Dec 23: 806 functions before, the same as main then, and 834 after. Production had 802 functions before the deploy and has 830 after it (checked Dec 24).
- **Scheduled jobs:** 16 to 18: `update media drive index` (every 10 minutes) and `rebuild media drive index` (09:15 UTC).
- **Env names:** none new.
- **Drive has no settings in production before M11.** Both new jobs find nothing to do and write nothing, without errors (covered by tests). Production must not get the `MEDIA_DRIVE_*` values before M11.
- **Names of new uploads and copies** are cleaned a little more strictly: more hidden characters are removed, and a long name is never cut through an emoji. This is Venom Media only.
- Venom Status and VenomTime users see no change.

## Validation

| Check | Result |
| --- | --- |
| Backend tests (worker runs) | 1,606 tests in 14 files passed, plus 593 access and matrix tests |
| `apps/media` with `src/lib/media-access` (worker runs) | 426 tests in 22 files passed |
| Lint, both type checks, `check:media` build, `git diff --check` (worker runs) | Passed |
| First build, also run by the lead | 1,506 and 945 tests passed |
| GitHub `check` on `0d7543d`, `16233b4`, `45f789c`, `3b54927` and `7148d82` (main merged) | Green |
| After the merge of main (`7148d82`), run by the lead: backend tests | 1,606 tests in 14 files passed |
| The same: access, upload and screen tests | 1,019 tests passed (939 in 26 files, and 80 upload tests) |
| The same: type checks, lint and `git diff --check` | Passed |
| **GitHub `check` on the final head (`8199166`)** | Green (6 min 1 s) |

- Key rules were each broken on purpose once, and their tests failed as they should.

## Reviews
- **Correctness (Opus):** one High in the first round: a bad file name or page could freeze the index for good. Fixed, re-checked and closed, with no new High.
- **Security (Opus Reviewer):** 8 findings in the first round, all closed or deferred by name. The re-check says the security gate passes. Its three new Low gaps were fixed in `4c095f7`, confirmed by tests and the lead's reading, not re-reviewed.
- **Screen (Sonnet):** no High, 5 Medium and 9 Low. All fixed in `45f789c` except the reading order, which goes down one column and then the next. This was accepted.
- **Student persona, phone-size screen (Haiku, checked by Sonnet):** 9 of 9 tasks done, 11 taps, never stuck, no real problems.
- **Browser check (Sonnet, real development build):** phone 390, 320, 1000, 1200 and 1440 px, light and dark. No sideways scroll, no console errors, Lighthouse accessibility 100 for Student and Coach (measured before the small CSS fix).
  - Two Low layout faults were found and fixed in `7d86c45`: a folder's focus ring cut by 4 px, and a very long folder path spilling out of its chip.
  - The CSS fixes were then confirmed in the running app on phone and desktop sizes, light and dark.
- **Not checked:** a real phone, a screen reader, "Show more media" with real data (the test folder is too small) and a refused "Check now".

## Live run on development
Run on Dec 23 and 24 on `third-bandicoot-18`, with the real Drive: the test folder (Test Media), and for the sharing test a stand-in folder. The app's own Drive access stayed read-only.

- First full reading: about 10 seconds, 12 files in 4 folders, all shown, 11 previews ready.
- The text file renamed to `.jpg` stayed in the library with a plain tile.
- Every later full reading on Dec 23 kept all 12.
- The nightly full reading ran by itself at 09:15 UTC on Dec 24 without problems.

### Drive changes
The lead made the changes on Dec 24, through the lead's own Drive connection, which the owner gave access to the media drive. All new pictures were made up. The 12 older files stayed in the library through every update for these changes.

The lead's Drive connection may change sharing only on things it created, not on Test Media. So the two sharing rows and the folder switch used a stand-in library, not Test Media itself: one of the lead's own test folders (3 pictures, one in a subfolder), shared with the app's read-only test account as Viewer. The development folder setting pointed at it for about 8 minutes.

| Change | Expected | Result |
| --- | --- | --- |
| New photos and new folders uploaded | They appear with previews, and the folders are in the filter | Passed: the normal 10-minute update started by itself 8 seconds after the uploads and took 8 seconds. All 9 pictures in 3 new folders (one a subfolder) were in the library, with all 9 previews ready |
| Photo with location and hidden text | It appears, and its preview has neither | Passed: in the library; the preview has no EXIF, no location and none of the hidden test text |
| File name of 128 characters with an emoji at the cut | It appears with the name cut to 120 characters, no half emoji, and updates keep working | Passed: cut to 120 characters with the emoji whole, and every later update worked |
| Photo never put in the folder | It stays out | Passed: it never appeared, in any update |
| Photo moved out | Hidden, preview deleted | Passed |
| Folder moved out | The folder and its files are hidden | Passed: all 3 pictures (one in a subfolder) hidden, previews deleted, folder gone from the list |
| Photo moved in | It appears | Passed: shown with a preview |
| Folder moved in | The folder and its files appear | Passed: all 3 pictures (one in a subfolder) shown with previews |
| Photo put in the trash | Hidden, preview deleted | Passed |
| Folder put in the trash | The folder and its files are hidden | Passed: its 1 picture hidden, preview deleted |
| Photo renamed | The new name shows | Passed: new name, same preview |
| Library pointed at another folder, then back (stand-in) | Only that folder's files show, and Test Media's come back afterwards | Passed: one update showed only the stand-in's 3 pictures; Test Media's 20 files were hidden, and the 2 old preview links checked no longer opened. After the setting was restored, one update brought back all 20 files with 19 previews (the text file named `.jpg` has none, as before). The stand-in folder then went into the trash |
| Sharing removed (stand-in) | Everything is hidden, and the screen says the team Drive can't be opened | Passed: the next update, started by the lead 12 seconds after access ended, hid all 3 pictures, and all 3 preview links answered "not found". On the real screen, phone and desktop, a Student read "The team Drive can't be opened. Venom Media can't get into it right now. Contact a Coach." and a Coach read "Check that Venom Media can still view it in Google Drive, then choose Check now. If that doesn't help, ask the person who set up Venom Media." No old pictures, file names or folder names showed, and there were no console errors |
| Sharing given back as Viewer (stand-in) | Everything comes back, with previews | Passed: the next update brought all 3 pictures back with previews within seconds, and an open page filled by itself without a reload |
| Old preview links of a trashed photo and a moved-out photo | They no longer open | Passed: both answer "not found" (404) |

The single-file changes and the folder changes were each picked up by one update started by the lead, done about 30 seconds after the last change.

## Known limitations
- A full reading is never complete if the team Drive has more than 1,000 folders, more than 200 pages of items in one folder (about 20,000 items), or folders 20 or more levels below the top. The screen then says the last update didn't finish.
- A folder that keeps failing also leaves the reading incomplete. Then at most 1,000 unmet files are looked up each time, so removals can take longer to show.
- The 24-hour clock does not start when Google answers with success but nonsense.
- After a crash the screen can say it is updating for up to 25 minutes.
- A preview left behind by a crash between storing and saving stays until the M7 cleanup.
- The time next to "Team Shared Drive" is the last successful update. It stays visible while the Drive can't be opened.
- Choosing a folder shows only the files directly in it. Subfolders have their own entry.
- Tapping a picture does nothing until M6.
- The visible "Removed from Drive" note for Reviewers comes with the review screens in M7. The server check for it is built and tested now. That check also answers yes while the whole library is taken down, so the M7 wording must allow for that.
- The reading order goes down one column and then the next (2 columns on a phone, 4 on a wider screen), as in the demo.
- Reading a whole Shared Drive (not the test folder) was not tried against real Drive. M11 checks it before the first production run.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Confirm `driveFiles`, `driveFolders`, `driveIndexState` and their indexes were added and none were removed.
- Confirm there are 28 functions more than before the deploy, and M5a removed none (830 if production still has 802).
- Confirm there are 18 scheduled jobs.
- Confirm no `MEDIA_DRIVE_*` env names exist on production.
- After 10 minutes, confirm `update media drive index` has no failed runs. Check `rebuild media drive index` after its first 09:15 UTC run.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- Sign-in on both still opens Google.
- **Receipt, 2026-12-24:** PR #172 was opened 2026-12-23 20:37 UTC and merged 2026-12-24 17:24:14 UTC as `cf7b7fb`, from head `8199166`. Before the merge main was `9ed7d47`. Production ran `da0aaaa` (PR #175, Convex 1.48.0, 802 functions), and `9ed7d47` only adds documents, so only M5a went out. On the clean `wt-release` at `cf7b7fb`, `bun install --frozen-lockfile` made no changes, with Convex 1.48.0. The dry run reported 13 new indexes on the three new tables (12 plus the search index), none deleted, no component change and the usual blank Node line. The deploy, 17:25:27 to 17:26:09 UTC, to `amicable-eel-413` exited 0. After it production had 830 functions, 28 added (23 in `media/driveIndex`, 5 in `media/library`) and none removed, the same function list as development. Production has 25 env names and none starts with `MEDIA`. `update media drive index` first ran at 17:26:09 UTC, succeeded in 118 ms and wrote nothing: `driveFiles`, `driveFolders` and `driveIndexState` are empty. The production log showed no failures after the deploy (looked until 17:36 UTC). The second run at 17:36:09 UTC also succeeded (222 ms), and the three tables were still empty afterwards. `rebuild media drive index` (09:15 UTC) has not run in production yet. https://students.team8044.org and https://timeclock.team8044.org returned 200, and their Cloudflare builds of `cf7b7fb` succeeded. GitHub `check` on merged main `cf7b7fb` was green (6 min 8 s). Venom Media's own site is not published before M11. Not checked after the deploy: a full sign-in, the Convex dashboard and the scheduled jobs in production (the code in `convex/crons.ts` has 18).

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`.
- **Undone:** the new functions, the two scheduled jobs and the Media library screen.
- **Not undone:** rows and previews stay stored and unused. Their preview links keep working.
- The older schema does not list the three new tables, so their rows should not block the redeploy. This was not tried.
- In production there would be no rows.

## Decisions I made
For the owner to overrule.
- If the Drive settings are removed, the lists are empty at once, and rows and previews are hidden within 10 minutes. If Google refuses for 24 hours in a row, the library is taken down the same way. Production, where nothing was ever indexed, still does nothing.
- A file is never hidden just because a full reading did not meet it. Each such file is looked up live, also when the reading had a problem.
- A full reading that is owed starts only after the list of changes is read to its end.
- The folder list is read once when the screen opens and after an update, not live, to save cost.
- The app calls the top folder `top`, so its real Drive id is not sent for it. The Drive sign-in token goes to Google's picture hosts (`lh<digits>.googleusercontent.com`) and no other picture host.
- A preview is at most 1,024 pixels a side, and a new file version waits 10 minutes for its preview.
- No crop warnings, no selection and no video playback on the library tiles. They belong to M6.
- `refreshIndex` is a mutation.
- Development and production use the same full reading.
- `folders` and `indexStatus` were added to the planned functions.
- No file counts beside folders.
- No photo/video switch.
- The folder list sits at the left from 1200 px.
- Only Admins get "Check now". Editors, including Student Editors, do not.
