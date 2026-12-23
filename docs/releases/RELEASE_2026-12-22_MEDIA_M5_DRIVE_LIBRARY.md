# Release 2026-12-22: Venom Media M5 Drive library

**Status: not merged, not deployed.** [PR #161](https://github.com/denhamvenom/student_status/pull/161), branch `feat/media-m5-drive-library`, based on main at `47ee8ab`. Reviews are closed and the live run on development is done. Waiting for the owner's yes.

Commits on the branch: `52da94f`, `204663b`, `028a481`, and `e7538c9` (regenerated Convex API types). Main was merged into the branch in `961cbdb`, `e06babf` and `339d1ab`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: one new table, one new field, new indexes and six optional env names. All additive, no migration |
| Frontend | None published: no screen uses this yet. Venom Status and VenomTime look and work the same |

## Scope
The server side of the Venom Media Drive library, with no screens:
- Editors and above can take a checked copy of a photo or video from the team Drive. Photos are kept in Convex storage and videos in private R2 storage.
- Editors and above can save finished pictures made from a photo.
- Each person can list their own copies and uploads.
- The server reads the Drive; it never changes or deletes anything there.
- Server:
  - Functions: `library.snapshot`, `library.uploadVariant` and `library.myAssets` in `convex/media/library.ts`; the background copy in `convex/media/libraryNode.ts`.
  - Drive access: `convex/media/drive.ts`, the only code that calls Drive.
  - Checks: `convex/lib/mediaSpec.ts` (pictures) and `convex/lib/videoCheck.ts` (videos).

## Limits
- Photos up to 25,000,000 bytes and 210 megapixels.
- Videos up to 300,000,000 bytes.
- Saved pictures up to 8,000,000 bytes each.
- The per-person limits are listed under “Decisions I made”.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No screen, no Cloudflare deployment, no DNS.
- No Drive listing, thumbnails or video preview. These come in later milestones.

## Production impact
- **New table:** `mediaVariants`, with indexes `by_assetId_and_target` and `by_storageId`.
- **New field:** `mediaAssets.r2UploadId`.
- **New index:** `mediaAssets.by_storageId`.
- **Functions:** 18 new, none removed. Production has 790 functions, equal to main `47ee8ab` (checked read-only on Dec 23, about 15:00 UTC), so it should have 808 after the deploy.
- **New optional env names:** `MEDIA_DRIVE_ID`, `MEDIA_DRIVE_SA_EMAIL`, `MEDIA_DRIVE_SA_KEY`, `MEDIA_DRIVE_TEST_FOLDER_ID`, `MEDIA_DRIVE_SCOPE` and `MEDIA_DRIVE_TEAM_CLOUD_URL`.
- **Production must not get these values before M11.** While they are unset, Drive is off there and a copy is refused with a message.
- **No new cron.** The existing 30-minute sweep also handles Drive copies that never finished.
- **Shared with phone uploads:** videos with a GoPro, Android camera motion or DJI GPS track are now refused, and a video with a broken box in its sample table is now refused as damaged. Production has no R2 values, so phone uploads there still refuse with a storage message.
- Venom Status users see no change.

## Validation

| Check | First build (`204663b`) | Fix round (`028a481`) | Merged head (`339d1ab`) |
| --- | --- | --- | --- |
| Targeted vitest | 13 files, 1080 tests passed | 31 files, 1456 tests passed | 51 files, 1870 tests passed |
| Drive library tests alone | 102 passed | 135 passed | 135 passed |
| `apps/media` tests | 18 files, 236 passed | Included in targeted vitest | 18 files, 236 passed |
| `tsc --noEmit` | Passed | Passed | Passed |
| `tsc -p convex/tsconfig.backend.json --noEmit` | Passed | Passed | Passed |
| `tsc -p convex/tsconfig.json` | 2 known errors, no others | 2 known errors, no others | Passed |
| `eslint` on changed files | Passed | Passed | Passed |
| `apps/media` lint | Passed | Passed | Passed |

- The 2 known errors on the earlier commits were missing modules `@/lib/rosterSort` and `@/lib/rosterRequirements` in `src/features/roster-bulk/roster-requirements.ts`. They also existed on main. PR #156, merged on Dec 22, fixed them.
- Until PR #156 merged, a production `convex deploy` could not pass its type check.
- CI `check` was green on `204663b`.
- CI `check` on the final head: see the pull request.
- The full test suite was not run locally.
- Development sync of `028a481` to `third-bandicoot-18` on Dec 22: 792 functions, none removed. It ran with the type check off because of the 2 known errors.
- Development was synced again on Dec 23 at `e06babf` with the type check on: 807 functions, none removed.

## Reviews
- **Correctness (Opus):** a lost answer at the end of a video copy could delete the file behind a good video; the failure is now recorded first and the file deleted second. Three lower findings are fixed with tests.
- **Security (Opus Reviewer):** one High, described below. Also fixed: no cap on unsaved picture uploads, Drive photos (which may carry GPS) handed out on a link that never expires, and tighter picture and video checks.
  - **High:** saving a picture accepted a file id from the browser and deleted that file when it failed a check. An adult with Media Editor access who could see a signed permission PDF's file id could have deleted that PDF, within an hour of its creation. **This was never released.** Fixed: the browser now sends the picture itself.
- **Wording (Sonnet):** some messages said things that might not be true or that the person could not act on; they are rewritten.
- **Security re-check (same reviewer, on `028a481`):** all seven findings are closed and there are no new ones. Its conditions were green CI and a live run with one Drive photo, one Drive video and one saved picture near 8 MB; the live run is done.
- **Carried to later milestones:** M6 strips picture metadata on the server. The M7 cleanup deletes only files Media can prove it stored.

## Live run on development

Run on Dec 22 and 23 on `third-bandicoot-18`, with synthetic test files in the real Drive test folder, through the development-only read-only Drive account, signed in as the fictional Dev Coach. File 11 and the saved pictures ran on `961cbdb`; everything else ran on `e06babf`. No Media code differs between those commits and `339d1ab`.

| File | Expected | Result | sha256 match |
| --- | --- | --- | --- |
| 01 big video, 300,000,000 bytes | Ready | Ready: copy 46 s, ready 60 s after the request, 1 run | Yes |
| 02 short clip, 1,724,394 bytes | Ready | Ready in 8 s | Yes |
| 03 photo | Ready | Ready in 6 s | Yes |
| 04 PNG cutout | Ready | Ready in 6 s | Yes |
| 05 video with location | Refused (location) | Refused `location_found` after the copy; object deleted | Not applicable |
| 06 text renamed to `.jpg` | Refused | Refused `bad_header`; nothing stored | Not applicable |
| 07 PDF | Refused | Refused `type_not_allowed` before any copy | Not applicable |
| 08 photo over 25 MB, 29,436,370 bytes | Refused | Refused `too_large` before any copy | Not applicable |
| 09 photo in a subfolder | Ready | Ready in 6 s | Yes |
| 10 photo outside the test folder | Refused | **Not run live** | Not applicable |
| 11 photo, 24,685,955 bytes | Ready | Ready: copy 7 s. Asked again the next day: reused, no second copy | Yes |

- **File 10 was not run live,** because its Drive id was not available. In its place: a made-up id was refused `not_in_library` live, automated tests cover outside files, and the M0 S8 run (Dec 14) showed that Google refuses this kind of account a file outside the folder.
- Time for the 300 MB copy and number of runs: 46 s in 1 run. It was ready 60 s after the request, server check included.
- Refused files left nothing behind: the location video's object was deleted (R2 confirmed), the text file stored nothing, and the PDF and the large photo were refused before any copy.
- Saved pictures: a 161-byte picture and a 7,990,000-byte picture (15 s over HTTP) were both stored as `image/jpeg` with matching size. A picture cut short was refused `bad_header` and nothing was stored.
- To get the file ids, a temporary internal read-only listing ran once on development from a local throwaway branch; it was removed, confirmed gone, never pushed and is not in the pull request.
- The test copies stay on development: 6 ready files, 2 failed rows and 2 pictures.

## Known limitations
- No screen uses this until a later milestone.
- A file can be left in Convex storage if a run is killed between storing and recording it, or if its clean-up also fails. The M7 cleanup will cover it.
- Drive photos have no preview until M6.
- A failed copy still counts toward the daily limit, and so does a refused picture.
- GoPro, camera motion and DJI tracks were tested only with synthetic files.
- The video check looks for location in the standard location boxes, in location text in the file’s metadata boxes and in the GoPro, camera motion and DJI tracks. Location stored another way, such as in a subtitle track, is not detected.
- There is no per-team cap, only per-person limits.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Confirm `mediaVariants` and the three new indexes were added and none were removed.
- Confirm production has 808 functions (790 before, 18 added) and none were removed.
- Confirm no `MEDIA_DRIVE_*` env names exist on production.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt:** TO FILL (date, merge commit, deploy times, dry run result, check results).

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`.
- **Undone:** the new functions and the new video and sweep behavior.
- **Not undone:** stored files, R2 objects, audit rows and any `mediaAssets` or `mediaVariants` rows stay. The older code does not use the copies or saved pictures.
- The new table and indexes are additive. In production they should hold no Drive data, because Drive is off.
- If any `mediaAssets` row still has `r2UploadId` (a Drive video copy that was running, or whose clean-up R2 had not confirmed), the older schema rejects it. Clear those rows before redeploying. This could only happen where Drive is on.

## Decisions I made
For the owner to overrule.
- One Drive caller, with all folder and file checks inside it.
- `snapshot` returns at once and copies in the background.
- Drive videos get the same server check as phone uploads, plus a match with Drive's own md5.
- Pictures are sent as bytes, and no public Media function accepts a file id. This changes the plan's `generateUploadUrl`.
- Per-person limits: 60 copies an hour, 2 GiB copied a day, 120 pictures an hour and 250 MB of pictures a day.
- A ready copy is shared by all Editors; a copy still running belongs only to the person who started it.
- 25 MB and 300 MB are read as decimal.
- Photos up to 210 megapixels.
- Source photos may keep EXIF or GPS, because only re-encoded pictures are ever published. So they get no preview link.
- GoPro, camera motion and DJI GPS tracks are refused, also for phone uploads.
- A story picture that is not 9:16 is noted, not refused.
- A missing file and a file outside the folder get the same answer.
- No new cron.
- Listing, thumbnails, screens and video preview stay in later milestones.
