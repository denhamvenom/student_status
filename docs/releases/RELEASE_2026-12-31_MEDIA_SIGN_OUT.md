# Release 2026-12-31: Venom Media sign-out fix

**Status: merged on January 1, 2027, 10:24 AM Central (16:24:51 UTC) ([PR #193](https://github.com/denhamvenom/student_status/pull/193), merge commit `3aef832`). No Convex deploy was needed or made.** The owner approved on January 1, 2027. Main before the merge was `f8da46f` (#197, already live). Venom Media has no published site until M11, so merging doesn't publish it, and nobody sees a change yet. Branch `fix/media-signout-renewal`.

Commits on the branch: `836d90c`, `1e8889c`, `a64fa6c`, `3a5fb22`, `1b5fd66`, `2201dde` (this note) and `bc17fc3` (tests only: a slow first load no longer counts against a test's time limit). The last code change is `1b5fd66`, and the final head was `bc17fc3`.

| Item | Value |
| --- | --- |
| Convex deploy | None needed. Nothing under `convex/` changed. No new env name, table, function, scheduled job or migration |
| Frontend | Venom Media only. Venom Status and VenomTime are unchanged |

## Scope
The fault: Venom Media renews the sign-in in the background. If a renewal finished while someone was signing out, mostly on a bad connection, the device could stay signed in. The next person on it could then see the last person's account.

What people will see:
- Sign out hides the app at once and ends at the sign-in page, also when the connection is slow or drops. This can take up to 8 seconds.
- Other open Venom Media windows in the same browser sign out too.
- If the app is closed or its page crashes in the middle of signing out, the sign-out is finished the next time it is opened there.
- Rarely, the next person is sent back to the sign-in page and has to sign in again. Work they had not saved is lost.

Code: `apps/media/src/session.ts`, `apps/media/src/main.tsx` and their tests.

## How it works
- At the tap on Sign out the app is hidden, and the browser saves a note that a sign-out has started (`venom-media:signing-out`).
- The app waits up to 8 seconds for the server. Then it removes the sign-in from the device, whether the server answered or not.
- A second note (`venom-media:signed-out`) tells the other windows to sign out. Neither note says who signed out.
- The sign-in library holds a browser lock while it renews. The app waits for that lock and then removes the sign-in again.
- When the app opens and finds that a sign-out was not finished, it finishes it before anything else runs.
- A page the browser kept for the Back button loads the start page when it returns after a sign-out.

## Limits
**The browser is ended by force, with no internet.** If the browser is killed, force-stopped, or the whole browser or device crashes right after Sign out is tapped, the earlier person can still be signed in when it is opened again.
- On a computer this was seen up to about 15 seconds after the tap.
- On the virtual Android phone, a force-stop within about 1 second of the tap did it (6 of 6). An ordinary swipe, about 1.3 seconds after the tap, did not (3 of 3).
- On January 1, 2027, a virtual-phone run (connection off) swiped the app away and ended Chrome about a second after the tap, as Android can. The person stayed signed in; no proof was saved that the page took the tap.
- Security: Low at the merge, Medium on the installed Android app after that run. It doesn't stop M6a. Its own pull request must fix it before students get the app (M11).
- Its tests replace 10 swipes a phone: 10 virtual-phone runs that end Chrome, 3 ordinary swipes there that take the app off recent apps, then in the installed app 1 on a real Android and 5 on the iPhone. If the earlier person returns once, that fix doesn't merge.
- The stronger safeguard for this limit is described in [RELEASE_2027-01_MEDIA_SIGN_OUT_RECORD.md](RELEASE_2027-01_MEDIA_SIGN_OUT_RECORD.md).

Other limits:
- After a crash, a second window that was already open stays signed in until the app is next opened in that browser.
- After a crash, one Google sign-in may need a second try.
- A second window that is very slow, or slept through the sign-out, may later send whoever has signed in since back to the sign-in page.
- A sign-in made in another window while a sign-out is still running (up to 8 seconds) is cleared.
- One rare case leaves the person signed in. A second window is opened and closed during the wait, then a renewal ends, then the first window crashes, all within 8 seconds.
- Some old browsers cannot wait for a late renewal (they have no Web Locks). In them a late renewal can still bring the earlier sign-in back in some cases, for example after a crash during sign-out.
- The person's Google account stays signed in in the browser, as before.
- A copied sign-in key works for up to 1 hour after signing out.
- The fix depends on a name inside the sign-in library. A test reads the library and fails if the name changes.

## What the owner should know
"No internet when you sign out? Wait for the sign-in page, then close the browser or app the usual way before you hand the device over. If the browser is forced to stop or the device loses power soon after you tap Sign out, you may still be signed in when it opens again. If so, sign out again."

## Not changed
- Venom Status and VenomTime.
- The server: nothing under `convex/` changed.
- No words on any screen.
- No DNS change, no new env names and no new scheduled job.

## Production impact
- No database or server change, and no Convex deploy.
- After the merge, Cloudflare built Venom Status (16:28 UTC) and VenomTime (16:26 UTC) successfully, and both addresses answered 200. Neither app changed.
- Venom Media has no published site until M11, so merging doesn't publish it, and nobody sees a change yet.

## Validation

| Check | Result |
| --- | --- |
| Lint on `1b5fd66` | Passed |
| App tests on `1b5fd66` | 45 files, 840 passed |
| `check:media` (lint, tests, type check and build) on `1b5fd66` | Passed |
| GitHub `check` on `1b5fd66` | Passed |
| Lint and type checks on the final head `bc17fc3` | Passed |
| App tests on `bc17fc3` | 45 files, 840 passed |
| GitHub `check` on `bc17fc3` | Passed |
| GitHub `check` on main right after the merge | Failed for one reason only: a Venom Status spreadsheet test had the year 2026 written in (1 failed file, 398 passed) |
| GitHub `check` on main after #199 (`926fc24`) fixed that test | Passed (also on `efe42d5`, #200) |
| Real browser, before the fix | The fault was reproduced |
| Real browser, this version, desktop Chrome | Every case of the last round passed: three windows, a crash in the middle, a late or failing renewal, hidden and kept pages, normal use |
| Virtual Android phone, connection off just before the tap: swipe Chrome away about 1.3 seconds after the tap | Signed out, 3 of 3 |
| Same phone: force-stop Chrome within about 1 second of the tap | The person came back, 6 of 6 |
| Same phone: force-stop Chrome 3 seconds after going Home | Signed out, 2 of 2 |

- The phone results come from the tester's report. No log file of those runs was kept.
- **Not tried:** a real Android device, a real iPhone, the installed app, and Google sign-in in these runs. The phones follow with the sign-out record (see that note), before it merges.
- **Also not tried:** the built app with its saved offline copy. The browser runs used the development server.

## Reviews
- **Correctness (Opus):** 1 High and 2 Medium in the first version. All fixed, and the High is confirmed closed.
- **Security (Opus Reviewer):** no High. The Mediums are fixed. On `1b5fd66`: may merge, with the first limit above rated Low.
- **Wording:** no screen words changed, so there was no wording review.

## Decisions I made
For the owner to overrule.
- When the app opens and finds an unfinished sign-out, it clears the sign-in again, after any renewal still running. If in doubt, the person is signed out.
- A window opened while a sign-out is still running clears the sign-in at once. The cost is one extra reload, or a sign-in made in those seconds has to be repeated.
- The rare case that leaves the person signed in (see Limits) is left as it is, on the security reviewer's advice. Closing it would more often break the next person's Google sign-in.
- When a late renewal ends in a window the next person is already using, that window goes back to the sign-in page, so it never goes on showing the earlier person's account.
