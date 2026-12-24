# Release 2026-12-22: Venom Media M5 Drive library

**Status: merged and deployed to production on 2026-12-23 ([PR #161](https://github.com/denhamvenom/student_status/pull/161), merge commit `e286be182b6c993cc2ea4902871c52a9df5d158b`).** The owner approved the merge and the production Convex deploy of #161 only. Branch `feat/media-m5-drive-library`, based on main at `456e3eb`. The deploy to `amicable-eel-413` ran from the clean release worktree on main at `e286be1`, 17:16:40 to 17:17:52 UTC.

Commits on the branch: `52da94f`, `204663b`, `028a481` and `e7538c9` (regenerated Convex API types), then the owner's two changes in `d565d4e`, `0a9ccbf`, `77c98a7` and `41439c3`. Main was merged in `961cbdb`, `e06babf`, `339d1ab` and `75fbf0b`. A small CSS fix for long dialog titles and this note follow.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: two new tables, one new field, four new indexes, 20 new functions and six optional env names. All additive, no migration |
| Frontend | One Venom Media screen: a saved picture limits section on Settings, for Admins. Media sign-in is off in production until M11, so nobody sees it there yet. Venom Status and VenomTime look and work the same |

## Scope
The server side of the Venom Media Drive library, and one Settings section:
- Editors and above can take a checked copy of a photo or video from the team Drive. Photos are kept in Convex storage and videos in private R2 storage.
- Editors and above can save finished pictures made from a photo.
- Each person can list their own copies and uploads. A ready photo has a preview link, also one copied from Drive.
- A Media Admin can set each person's saved-picture limits.
- Location data never blocks, hides or limits a photo or video (owner, Dec 23).
- The server reads the Drive; it never changes or deletes anything there.
- Code:
  - Functions: `library.snapshot`, `library.uploadVariant`, `library.myAssets`, `library.pictureLimits` and `library.setPictureLimits` in `convex/media/library.ts`; the background copy in `convex/media/libraryNode.ts`.
  - Drive access: `convex/media/drive.ts`, the only code that calls Drive.
  - Checks: `convex/lib/mediaSpec.ts` (pictures) and `convex/lib/videoCheck.ts` (videos).
  - Screen: `apps/media/src/routes/PictureLimits.tsx`.

## Limits
- Photos up to 25,000,000 bytes and 210 megapixels. Videos up to 300,000,000 bytes. Saved pictures up to 8,000,000 bytes each.
- Drive copies, per person: 60 an hour and 2 GiB a day.
- Saved pictures, per person: the standard is 120 an hour and 250 MB a day (1 MB is 1,000,000 bytes).
  - A Media Admin can set one person's limits on Settings: 1 to 1,000 an hour and 10 to 5,000 MB a day.
  - A change starts at once and restarts that person's count. It is audited.
  - Coaches always have the standard limits.

## What the owner should know
- A video keeps its location, also when it is posted later. Whether Meta removes it was not checked. This includes phone videos filmed at home. A camera or drone video can hold the whole route, not just one point.
- Anyone who has the preview link of a Drive photo can open the original without signing in, also after the person who shared it loses access. The link never expires, and the original may carry its location.
- Nobody is warned that a file carries a location, including the person who reviews the post.
- Saved pictures use the same Convex storage as Venom Status and are not cleaned up before M7. An Admin who raises limits a lot uses more of it.
- Real GoPro, Android and DJI footage was not tried.
- The 300 MB cap is short for high-quality GoPro clips.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No DNS change.
- No Drive listing, thumbnails or video preview. These come in later milestones.

## Production impact
- **New tables:** `mediaVariants` (indexes `by_assetId_and_target` and `by_storageId`) and `mediaPictureLimits` (index `by_userId`).
- **New field:** `mediaAssets.r2UploadId`. **New index:** `mediaAssets.by_storageId`.
- **Functions:** 20 new, none removed. Production had 786 functions before the deploy, equal to main `456e3eb`, and has 806 after it (checked Dec 23, 17:18 UTC).
- **New optional env names:** `MEDIA_DRIVE_ID`, `MEDIA_DRIVE_SA_EMAIL`, `MEDIA_DRIVE_SA_KEY`, `MEDIA_DRIVE_TEST_FOLDER_ID`, `MEDIA_DRIVE_SCOPE` and `MEDIA_DRIVE_TEAM_CLOUD_URL`.
- **Production must not get these values before M11.** While they are unset, Drive is off there and a copy is refused with a message.
- **No new cron.** The existing 30-minute sweep also handles Drive copies that never finished.
- **Phone uploads change too:** videos with location data are now accepted, and a video with no movie header is now refused as damaged. Production has no R2 values, so phone uploads there still refuse with a storage message.
- Venom Status users see no change.

## Validation

| Check | First build (`204663b`) | Fix round (`028a481`) | Merged head (`339d1ab`) | Change round (`75fbf0b`) |
| --- | --- | --- | --- | --- |
| Targeted vitest | 13 files, 1080 tests passed | 31 files, 1456 tests passed | 51 files, 1870 tests passed | 53 files, 1985 tests passed |
| Drive library tests alone | 102 passed | 135 passed | 135 passed | Included in targeted vitest |
| `apps/media` tests | 18 files, 236 passed | Included in targeted vitest | 18 files, 236 passed | 19 files, 261 passed* |
| `tsc --noEmit` | Passed | Passed | Passed | Passed |
| `tsc -p convex/tsconfig.backend.json --noEmit` | Passed | Passed | Passed | Passed |
| `tsc -p convex/tsconfig.json` | 2 known errors, no others | 2 known errors, no others | Passed | Passed |
| `eslint` on changed files | Passed | Passed | Passed | Passed* |
| `apps/media` lint | Passed | Passed | Passed | Passed |

- \* Run on the content of `41439c3`, as was the `check:media` build, which passed.
- The 2 known errors were two missing modules that main also had; PR #156 fixed them.
- CI `check` was green on `75fbf0b` (Dec 23). The final head `9206471` adds only the dialog CSS fix and this note; its CI `check` was green (345 files, 6382 tests passed, plus `apps/media` 19 files, 261 passed), and so was CI on merged main `e286be1`.
- The full local suite on `9206471` had 4 time-outs; see the receipt below.
- Development (`third-bandicoot-18`) was synced with the type check on at `77c98a7` (807 to 810 functions) and at `75fbf0b` (810 to 806: only the four functions that PR #140 removed on main). Before the production deploy it differed from production by exactly M5's 20 functions; since the deploy the two function lists are the same.

## Reviews
First build:
- **Correctness (Opus):** a lost answer at the end of a video copy could delete the file behind a good video; the failure is now recorded first and the file deleted second. Three lower findings are fixed with tests.
- **Security (Opus Reviewer):** one High, described below. Also fixed: no cap on unsaved picture uploads, and tighter picture and video checks. One fix, no preview link for Drive photos, was later reversed: the owner decided on Dec 23 that they get one.
  - **High:** saving a picture accepted a file id from the browser and deleted that file when it failed a check. An adult with Media Editor access who could see a signed permission PDF's file id could have deleted that PDF, within an hour of its creation. **This was never released.** Fixed: the browser now sends the picture itself.
- **Wording (Sonnet):** some messages said things that might not be true or that the person could not act on; they are rewritten.
- **Security re-check (on `028a481`):** all seven findings closed, no new ones.
- **Carried to M7:** the cleanup deletes only files Media can prove it stored.

The owner's two changes:
- **Correctness (Opus):** approved. Three Low, all fixed: a video with no movie header is refused as damaged, a Coach is not told to ask a Coach, and the form's arguments are tested.
- **Security (Opus Reviewer):** one Medium, fixed: an email address could show as a name in the Admin's list (never released). Two Low accepted by the lead: the restart and access points under “Decisions I made”.
- **Security re-check of the fixes:** closed. The Medium is fixed (the name is filtered on the server, so an address never reaches the browser), no new findings, and the security gate for this round is closed.
- **Wording (Sonnet):** two must-fix messages and five smaller ones changed. Daily and hourly limit messages now say “in 24 hours” or “in an hour”, because the counting window can start at any time of day.

## Live run on development
Run on Dec 22 and 23 on `third-bandicoot-18`, with fictional accounts and synthetic files in the real Drive test folder, through the development-only read-only Drive account. In the first run, file 11 and the saved pictures ran on `961cbdb` and the other files on `e06babf`. File 05 was run again at `77c98a7`. The final video check (`75fbf0b`) was also run locally on files 01, 02 and 05: all accepted, with the right sha256.

| File | Expected | Result | sha256 match |
| --- | --- | --- | --- |
| 01 big video, 300,000,000 bytes | Ready | Ready: copy 46 s, ready 60 s after the request, 1 run | Yes |
| 02 short clip, 1,724,394 bytes | Ready | Ready in 8 s | Yes |
| 03 photo | Ready | Ready in 6 s | Yes |
| 04 PNG cutout | Ready | Ready in 6 s | Yes |
| 05 video with location, 1,724,424 bytes | Ready | Ready in 7 s (the first run refused it under the old rule) | Yes, in the local run |
| 06 text renamed to `.jpg` | Refused | Refused `bad_header`; nothing stored | Not applicable |
| 07 PDF | Refused | Refused `type_not_allowed` before any copy | Not applicable |
| 08 photo over 25 MB, 29,436,370 bytes | Refused | Refused `too_large` before any copy | Not applicable |
| 09 photo in a subfolder | Ready | Ready in 6 s | Yes |
| 10 photo outside the test folder | Refused | **Not run live** | Not applicable |
| 11 photo, 24,685,955 bytes | Ready | Ready: copy 7 s. Asked again the next day: reused, no second copy | Yes |

- **File 10 was not run live,** because its Drive id was not available. In its place: a made-up id was refused `not_in_library` live, automated tests cover outside files, and the M0 S8 run (Dec 14) showed that Google refuses this kind of account a file outside the folder.
- Refused files left nothing behind: the text file stored nothing, and the PDF and the large photo were refused before any copy.
- Preview link of Drive photo 03: it opens, 83,060 bytes, matching.
- Saved pictures: a 161-byte picture and a 7,990,000-byte picture (15 s over HTTP) were both stored as `image/jpeg` with matching size. A picture cut short was refused `bad_header` and nothing was stored.
- To get the file ids, a temporary internal read-only listing ran once on development from a local throwaway branch; it was removed, confirmed gone, never pushed and is not in the pull request.
- The test copies stay on development.

**Picture limits** (run at `77c98a7` and again at `75fbf0b`, same result):
- The list showed the three people with working access and no Coach, with name, level, numbers and revision only.
- A Student was refused both functions.
- At 1 an hour, the first picture was saved and the second refused `too_many_pictures`.
- Raised to 3 an hour and 10 MB a day, the next picture (7,990,000 bytes) was saved at once and the one after refused `daily_picture_limit`.
- A save with an old revision was refused, and so was a limit of 9 MB a day. The limits were put back to standard.

**Screen** (development build, Edge):
- 1440×900 light and 390×844 dark, opened by keyboard: two field errors at once with focus on the first, save, message, focus back on the row's button, back to standard and the discard question.
- No sideways scroll or console errors. The phone button is 44 px. An Editor does not see the section.
- Found and fixed: the close button wrapped under a long dialog title on a phone.

## Known limitations
- Copying and saving have no screen until a later milestone.
- A file can be left in Convex storage if a run is killed between storing and recording it, or if its clean-up also fails. The M7 cleanup will cover it.
- A failed copy still counts toward the daily limit, and so does a refused picture.
- There is no per-team cap, only per-person limits.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Confirm `mediaVariants`, `mediaPictureLimits` and the four new indexes were added and none were removed.
- Confirm production has 806 functions (786 before, 20 added) and none were removed.
- Confirm no `MEDIA_DRIVE_*` env names exist on production.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt, 2026-12-23:** PR #161 was opened 2026-12-22 15:19 UTC and merged 2026-12-23 17:04:34 UTC as `e286be1`, from head `9206471`; the merged tree is identical to that head. Production ran main `456e3eb` (786 functions) before the deploy; the only change from `456e3eb` to `e286be1` is #161. Checks on `wt-release` at `e286be1`: `bun install --frozen-lockfile` made no changes; `tsc -p .`, `tsc -p convex`, lint, `apps/media` lint and `check:media` with the placeholder URL exit 0. The full local suite on `9206471` passed 342 of 345 files and 6378 of 6382 tests. The 4 failures were time-outs: 2 in `convex/feeBulk.test.ts`, 1 in `convex/notificationFanout.test.ts` and 1 in `convex/media/library.test.ts`. Targeted reruns passed (`feeBulk` alone, 9 of 9; `library` and `notificationFanout` with a 60 s limit, 149 of 149; `library` alone, 138 of 138), but they are not a clean suite. GitHub's `check` passed all 6382 tests on the same files. The `library.test.ts` time-out is a test weakness, not an app fault: some video-copy tests take close to the 5 s limit, and an overrun also fails the next test. The dry run at 17:04:38 UTC reported no index deletions and four index additions: `mediaAssets.by_storageId`, `mediaPictureLimits.by_userId`, `mediaVariants.by_assetId_and_target` and `mediaVariants.by_storageId`. The deploy, 17:16:40 to 17:17:52 UTC, added the same four and removed none. At 17:18 UTC production had 806 functions, 20 added and none removed, the same function list as development. None of the 80 env names on production starts with `MEDIA_`, so Drive and uploads stay off. https://students.team8044.org and https://timeclock.team8044.org returned 200; on both, the Google sign-in button reached accounts.google.com with no error page and no page errors (nobody signed in). Not checked after the deploy: a full Google sign-in, the scheduled jobs list and the Convex dashboard.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`.
- **Undone:** the new functions, the Settings section and the new video and sweep behavior. Phone uploads turn away videos with location data again.
- **Not undone:** stored files, R2 objects, audit rows and any `mediaAssets`, `mediaVariants` or `mediaPictureLimits` rows stay. The older code does not use the copies, saved pictures or limits.
- The older schema does not list `mediaVariants` or `mediaPictureLimits`. Convex documents that a schema checks only the tables it lists, so their rows should not block the redeploy. This was not tried.
- It does check `mediaAssets`: if any row still has `r2UploadId` (a Drive video copy that was running, or whose clean-up R2 had not confirmed), the older schema rejects it. Clear those rows before redeploying. This could only happen where Drive is on.

## Decisions I made
For the owner to overrule.
- One Drive caller, with all folder and file checks inside it.
- `snapshot` returns at once and copies in the background.
- Drive videos get the same server check as phone uploads, plus a match with Drive's own md5.
- Pictures are sent as bytes, and no public Media function accepts a file id. This changes the plan's `generateUploadUrl`.
- Standard per-person limits: 60 copies an hour, 2 GiB copied a day, 120 pictures an hour and 250 MB of pictures a day.
- A saved change to a person's limits restarts their count, with no cap on how often. Each change is audited.
- A person's limits stay when their access ends and apply again when it returns.
- Coaches always have the standard limits.
- A video with no movie header is refused as damaged.
- A ready copy is shared by all Editors; a copy still running belongs only to the person who started it.
- 25 MB and 300 MB are read as decimal.
- Photos up to 210 megapixels.
- A story picture that is not 9:16 is noted, not refused.
- A missing file and a file outside the folder get the same answer.
- No new cron.
- Drive listing, thumbnails, Drive screens and video preview stay in later milestones.
