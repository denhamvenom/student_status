# Release 2027-01: Venom Media sign-out record

**Status: built, not merged.** Pull request `____`, merge commit `____`. Branch `fix/media-signout-record`, stacked on Share from Android (M6a). Venom Media has no published site until M11, so merging doesn't publish it.

| Item | Value |
| --- | --- |
| Convex deploy | None needed. Nothing under `convex/` changed. No new env name, table, function, scheduled job or migration |
| Frontend | Venom Media only. Venom Status and VenomTime are unchanged |

## Scope
The fault: on the virtual Android phone, in the installed app and without a connection, someone tapped Sign out and swiped the app away. Android ended the app about 1 second after the tap. When it was opened again, the person was still signed in. The likely reason, not proven yet: nothing the app had saved after the tap had reached the phone's storage. This was the first limit in [RELEASE_2026-12-31_MEDIA_SIGN_OUT.md](RELEASE_2026-12-31_MEDIA_SIGN_OUT.md).

What people will notice: nothing, except that a sign-out that was interrupted this way should now hold. The phone runs below still have to show it. No words on any screen changed.

Code: `apps/media/src/signOutRecord.ts` (new), `apps/media/src/session.ts`, `apps/media/src/main.tsx`, a comment in `apps/media/killSwitchSw.js`, and the tests.

## How it works
- The first thing the tap on Sign out does is save the ID of the sign-in that is ending. It goes into a small database of its own (`venom-sign-out-record`), and the browser is asked to put it on the disk at once. The database is open from the start of the app, so the write does not wait for it. The aim is that the ID is saved before the phone ends the app.
- If that write fails, for example because the browser closed the database while the app was in the background, it is tried once more. Signing out does not wait for it.
- When the app opens and someone is signed in, it first reads that record. If it names the sign-in that is still stored, the app finishes the sign-out the way it already did after a crash: sign-in, uploads and shared files are cleared, and the other windows are told.
- Every sign-in has a new ID, and renewing a sign-in keeps its ID. So an old record can't sign out anyone who signs in later, whether the same person or someone else.
- The record is never removed, only replaced by the next sign-out. It holds the ID only: no sign-in key, no name and no email address.
- The app waits at most 1 second for the record. If the answer comes later and it names the stored sign-in, the app is hidden and the start page loads, which finishes the sign-out. With nobody signed in there is no wait.
- If the browser's storage is blocked or missing, the app opens and signs out as before.

## Limits
- If the app is stopped within about 0.2 seconds of the tap, or the device loses power, the earlier person can still be signed in the next time. The 0.2 seconds is an estimate and has not been measured.
- If the browser's storage never answers, that start takes 1 second longer and leaves things as they were before this change.
- Only the last sign-out is recorded. If one person signs out, the next signs in and out again, and the app is stopped, all before the browser has saved anything, the first person can come back.
- The fix depends on how the sign-in library builds its keys. A test reads the installed library and fails if that changes.
- The other limits of the December 31 note still apply.

## Checks

| Check | Result |
| --- | --- |
| Type checks, lint, app tests and `check:media` on the working copy | Passed: 66 files, 1,477 tests |
| Each new rule broken once on purpose (36 breaks) | A test failed every time |
| First load of the app | 466.96 kB before, 468.12 kB now (145.75 kB and 146.18 kB compressed) |
| GitHub `check` | `____` |
| Virtual Android phone, without this change: swipe the app away, ended about 1 second after the tap | Still signed in (one logged run) |
| Same phone, with this change, 10 runs | `____` |
| Same phone: sign in again as the same and as another person, then restart twice | `____` |
| Time the start waits for the record on a phone | `____` |
| Real Android phone and real iPhone | `____` |

## Reviews
- **Security (Opus Reviewer):** 0 High, 0 Medium, 3 Low.
- **Correctness (Opus):** 0 High, 0 Medium, 2 Low. One of them is the same as in the security review.
- Of these, the second try for a failed write and the wording are fixed, and the missing tests are added. That only the last sign-out is recorded is accepted (see Limits).
- **Wording:** no screen words changed.

## How to go back
Revert the merge. Sign-out then works as in the December 31 note. The small database stays on devices and nothing reads it. It needs no clean-up.

## Decisions I made
For the owner to overrule.
- The kill switch does not delete the record. It leaves the sign-in itself on the device, so without the record an interrupted sign-out would come undone. The database has a name the kill switch does not look for, and a test checks that.
- During the wait the page stays empty. It already is while the first screen's code loads, so nothing flashes.
- If the sign-out note from the tap did reach the disk, the app doesn't wait for the record, because it already knows what to do.
