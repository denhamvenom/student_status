# Release 2026-12-16: Venom Media M4a R2 video storage

**Status: awaiting the owner's merge and production deploy ([PR #117](https://github.com/denhamvenom/student_status/pull/117), ready batch: #117 only).** Fill in the receipt below after the deploy.

Commits on the branch (merge commits left out): `ce05172`, `32ff86f`, `705fed8`, `7693b52`. Main was merged into the branch three times: `385042b` (M4 and others), `8bc0a8a` (CI and the access policy test) and `73e8ddb` (volunteer sign-ups #123). The only conflict was the generated `api.d.ts`, which codegen regenerated.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new tables, a 30-minute cron and optional env names. All additive |
| Frontend | None published: no screens in this milestone. Venom Status and VenomTime are unchanged |

## Scope
The server side of Venom Media video uploads to private Cloudflare R2 storage, with no screens:
- An in-repo SigV4 signer (no new dependency).
- Multipart upload sessions.
- A streamed server check of the finished file: sha256, magic bytes and location atoms.
- A clean-up cron, “abort expired media uploads”, every 30 minutes.
- Server:
  - Functions: `convex/media/uploads.ts` and `convex/media/uploadCheck.ts`.
  - Tables: `mediaAssets`, `uploadSessions` and `mediaSettings`.
  - Client upload code in `apps/media/src/upload/multipart.ts`.

## Limits
- 2 open uploads per person.
- 2 GiB a day per person.
- 20 upload starts an hour per person.
- Videos up to 300,000,000 bytes.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No upload screen, no Cloudflare deployment, no DNS. The screens come in later milestones.
- Browser CORS from the Media origin is proven when the upload screen arrives. S5 proved it on Nov 29 with presigned PUTs.
- The app cannot delete finished videos yet.

## Production impact
- **New tables and indexes:**
  - `mediaAssets`: `by_createdBy_and_createdAt`, `by_driveFileId_and_driveMd5`, `by_state_and_deleteAfter`.
  - `uploadSessions`: `by_userId_and_state`, `by_state_and_sweepAt`.
  - `mediaSettings`: `by_key`.
- **New cron:** “abort expired media uploads”, every 30 minutes.
- **New optional env names:** `MEDIA_R2_ACCOUNT_ID`, `MEDIA_R2_BUCKET`, `MEDIA_R2_ACCESS_KEY_ID`, `MEDIA_R2_SECRET_ACCESS_KEY` and `MEDIA_R2_CLOUD_URL`.
- **Production has no R2 values.** Uploads refuse with a storage message and the cron does nothing.
- **No production env change is needed now.** The production bucket, its token and its 1-day abort lifecycle rule come at M11.
- Venom Status users see no change.

## Validation
- CI `check` is green on `73e8ddb`.
- Lead's local run on `73e8ddb`: `bun run lint` and both `tsc` passes exit 0. Targeted vitest: 14 files, 682 tests, covering R2, the video check, uploads, the matrix, the access policy, client upload, volunteer and notifications.
- The earlier full suite at `385042b`: 284 files, 4864 tests. It was not re-run for this note.
- **Live dev test, 2026-12-16,** on `third-bandicoot-18` with the dev bucket. It used the real client upload code, signed in as the fictional developer Coach:
  - A 300,000,000-byte synthetic MP4 in 36 parts: upload 23.9 s, server check 12 s or less, ended `ready`, and the sha256 matched the local file.
  - A 9 MB file with bad magic bytes: ended `failed` with `bad_header`, and the object was deleted.
  - A 9 MB MP4 with a location atom: ended `failed` with `location_found`, and the object was deleted.
  - This proves the IMPLEMENTATION §16 M4a S2 condition: a 300 MB streamed check within Node action limits.
  - The 300 MB synthetic test object stays in the dev bucket.
- Reviews:
  - Correctness (Opus): approved after fix round 1.
  - Security gate (full, Opus Reviewer): closed at `705fed8`. Its Low findings were fixed in `7693b52`.
  - Signer test vectors: 5 of 7 confirmed against live AWS pages. They cover every signing path the app uses.

## Known limitations
- No upload screen until a later milestone.
- Finished videos cannot be deleted from the app yet.
- The dev data is fictional.

## Production checks after deploy
- Dry run first from a clean `wt-release` equal to origin/main, per `docs/REPOSITORY.md` “Production releases”.
- Confirm the three tables and their indexes were added and none were removed.
- Confirm the cron “abort expired media uploads” is listed and its runs do nothing.
- Student Status and VenomTime Google sign-in still work.
- https://students.team8044.org and https://timeclock.team8044.org return 200.
- **Receipt:** to fill after the deploy (merge commit, checks on main, deploy time, indexes added).

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`. The new tables are additive and hold no data in production, so reverting is safe.
