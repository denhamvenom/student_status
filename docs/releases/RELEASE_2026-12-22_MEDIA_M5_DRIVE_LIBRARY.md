# Release 2026-12-22: Venom Media M5 Drive library

**Status: not merged, not deployed.** [PR #161](https://github.com/denhamvenom/student_status/pull/161) is a draft on branch `feat/media-m5-drive-library`, based on main at `fe3bb27`. Still to come: the security re-check, the live run on development, CI and the owner's yes.

Commits on the branch: `52da94f`, `204663b`, `028a481`, and `e7538c9` (regenerated Convex API types).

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
- **New optional env names:** `MEDIA_DRIVE_ID`, `MEDIA_DRIVE_SA_EMAIL`, `MEDIA_DRIVE_SA_KEY`, `MEDIA_DRIVE_TEST_FOLDER_ID`, `MEDIA_DRIVE_SCOPE` and `MEDIA_DRIVE_TEAM_CLOUD_URL`.
- **Production must not get these values before M11.** While they are unset, Drive is off there and a copy is refused with a message.
- **No new cron.** The existing 30-minute sweep also handles Drive copies that never finished.
- **Shared with phone uploads:** videos with a GoPro, Android camera motion or DJI GPS track are now refused, and a video with a broken box in its sample table is now refused as damaged. Production has no R2 values, so phone uploads there still refuse with a storage message.
- Venom Status users see no change.

## Validation

| Check | First build (`204663b`) | Fix round (`028a481`) |
| --- | --- | --- |
| Targeted vitest | 13 files, 1080 tests passed | 31 files, 1456 tests passed |
| Drive library tests alone | 102 passed | 135 passed |
| `apps/media` tests | 18 files, 236 passed | Included in targeted vitest |
| `tsc --noEmit` | Passed | Passed |
| `tsc -p convex/tsconfig.backend.json --noEmit` | Passed | Passed |
| `tsc -p convex/tsconfig.json` | 2 known errors, no others | 2 known errors, no others |
| `eslint` on changed files | Passed | Passed |
| `apps/media` lint | Passed | Passed |

- The 2 known errors are missing modules `@/lib/rosterSort` and `@/lib/rosterRequirements` in `src/features/roster-bulk/roster-requirements.ts`. They also exist on main and are fixed by PR #156.
- **Production `convex deploy` cannot pass its type check until PR #156 is merged.**
- CI `check` is green on `204663b`. CI on the final head: TO FILL.
- The full test suite was not run locally.
- Development sync of `028a481` to `third-bandicoot-18` on Dec 22: 792 functions, none removed. It ran with the type check off because of the 2 known errors.

## Reviews
- **Correctness (Opus):** a lost answer at the end of a video copy could delete the file behind a good video; the failure is now recorded first and the file deleted second. Three lower findings are fixed with tests.
- **Security (Opus Reviewer):** one High, described below. Also fixed: no cap on unsaved picture uploads, Drive photos (which may carry GPS) handed out on a link that never expires, and tighter picture and video checks.
  - **High:** saving a picture accepted a file id from the browser and deleted that file when it failed a check. An adult with Media Editor access who could see a signed permission PDF's file id could have deleted that PDF, within an hour of its creation. **This was never released.** Fixed: the browser now sends the picture itself.
- **Wording (Sonnet):** some messages said things that might not be true or that the person could not act on; they are rewritten.
- **Security re-check:** TO FILL: security re-check.

## Live run on development
Synthetic test files only. Files 01 to 09 and 11 go inside the Drive test folder; file 10 goes outside it.

| File | Expected | Result | sha256 match |
| --- | --- | --- | --- |
| 01 big video, 300,000,000 bytes | Ready | TO FILL | TO FILL |
| 02 short clip | Ready | TO FILL | TO FILL |
| 03 photo | Ready | TO FILL | TO FILL |
| 04 PNG cutout | Ready | TO FILL | TO FILL |
| 05 video with location | Refused (location) | TO FILL | Not applicable |
| 06 text renamed to `.jpg` | Refused | TO FILL | Not applicable |
| 07 PDF | Refused | TO FILL | Not applicable |
| 08 photo over 25 MB | Refused | TO FILL | Not applicable |
| 09 photo in a subfolder | Ready | TO FILL | TO FILL |
| 10 photo outside the test folder | Refused | TO FILL | Not applicable |
| 11 photo, 24,685,955 bytes | Ready | TO FILL | TO FILL |

- Time for the 300 MB copy and number of runs: TO FILL.
- Refused files left nothing behind: TO FILL.
- One saved picture stored as `image/jpeg`: TO FILL.

## Known limitations
- No screen uses this until a later milestone.
- A file can be left in Convex storage if a run is killed between storing and recording it, or if its clean-up also fails. The M7 cleanup will cover it.
- Drive photos have no preview until M6.
- A failed copy still counts toward the daily limit, and so does a refused picture.
- GoPro, camera motion and DJI tracks were tested only with synthetic files.
- There is no per-team cap, only per-person limits.

## Production checks after deploy
- PR #156 is merged first.
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Confirm `mediaVariants` and the three new indexes were added and none were removed.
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
