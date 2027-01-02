# Release 2027-01-____: Venom Media phone upload (M6a)

**Status: not merged and not deployed (PR #194).** Merging and the production deploy need the owner's approval. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-m6a-phone-upload`.

The sign-out fix it is built on ([PR #193](https://github.com/denhamvenom/student_status/pull/193)) is already merged and live in main (merge commit `3aef832`).

M7 ([PR #195](https://github.com/denhamvenom/student_status/pull/195)) and M8 ([PR #196](https://github.com/denhamvenom/student_status/pull/196)) are already released, each with its own note: #195 merged as `55d2bfb` and was deployed on January 1, 2027 at 3:36 PM Central, and #196 merged as `c5e86b6` and was deployed the same day at 3:39 PM Central. This branch has main with both in it. **This note is about M6a alone**: what it says is new, or not changed, leaves M7 and M8 out.

Commits on the branch: `d1a361a`, `bfd626c`, `04a9a2d`, `2970a2f`, `e82eb55`, `42e822a`, `9ebb0f5`, `5509407`, `bd70983`, `68e1682` and `ef67e70`, plus the merges `b5d80e9`, `a6355ff` and `cd1265c` (which also brings in `bc17fc3` of the sign-out fix, tests only), plus `____` for the final changes and this note. The head that was released is `____`, merge commit `____`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes, and it is all this release publishes. New functions for adding a photo, listing your unfinished videos and asking whether you may upload. M6a itself has no schema change, no new env name, no new scheduled job and no migration. What M7 and M8 brought of those is in their own notes and is already released |
| Frontend | Nothing new is published. The Media app has no public site before M11. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Add from phone** in New post, and **New post from phone** in the Team Library. With a mouse the buttons say **Add from computer** and **New post from computer**. A Reel or a Story that already has a file says **Replace from phone** or **Replace from computer**.
- The button that opens the team Drive files in New post now says **Add from Team Library** (or **Replace from Team Library**).
- Messages from the server call those files the **Team Library** too.
- Each photo and video has its own tile: in line, preparing, uploading with a percent, checking, ready. One that fails says why and what to do.
- The bar under a video shows how far it is.
- While files are in line, being prepared or being sent, New post says "Keep Venom Media open until your files are added."
- A video that was cut off can be finished by choosing the same video again on the same device. Unfinished videos are listed, because two of them stop new video uploads.
- The app asks before a video is removed for good, and before you leave with files that aren't in the post yet.
- Without a connection, a video and a photo still in line go on by themselves when you're back. A photo that was being sent needs **Try again**.
- Esc closes the Event, Template and Sponsor lists.
- A very long file name in the Team Library is cut after three lines.
- While the app asks whether someone may upload, the button says **Checking…** and can't be pressed. If asking fails, the button is there anyway, because the server checks every upload.
- Opened without a connection, the app showed only grey boxes for as long as that lasted, for everyone with a saved sign-in. After a few seconds it now says "No connection. Check your signal." Opened by a share, it also says that the shared files stay on the phone for up to an hour.
- **Share from an Android phone**: with Venom Media installed, photos and videos can be shared to it from other apps. See "Share from Android" below.

Code:
- Screens: `apps/media/src/compose/` and `routes/Media.tsx`.
- Share: `apps/media/src/share/`, `routes/ComposeShared.tsx`, `public/sw.js`, `public/manifest.webmanifest`, `killSwitchSw.js`, and the parts in `session.ts`, `Gate.tsx` and `Shell.tsx` that clear the shared files and say whose they are.
- Uploads: `apps/media/src/upload/`. Photos are prepared by `apps/media/src/graphics/`.
- Server: `convex/media/library.ts`, `uploads.ts`, `access.ts` and `convex/lib/mediaUpload.ts`, `mediaLibrary.ts`.

## How it works
**Who may add files.** Everyone with a Venom Media role (Editor, Reviewer or Admin), which includes students who are Editors. The server checks this for every upload. There is no screen to change it yet (that comes with M10).

**Photos.**
- Every photo is made anew on the device before it is sent. Where it was taken, and the camera details, are left behind. The original never leaves the device.
- The whole picture is kept, at most 4096 pixels on the longest side.
- The server takes only such a cleaned JPEG.

**Videos.**
- Videos are sent as they are (owner decision, December 23, 2026). A video keeps whatever the phone wrote into it, which can include where it was filmed.
- MP4 or MOV, up to 300 MB.

**Safety.**
- Signing out, a sign-in that ends, or another person signing in stops all uploads on that device.
- Each new upload names the person it is for. The server refuses it when someone else is signed in by the time it arrives.
- The server can tell that a file was uploaded, and what kind of account added it. The review screen of M7 shows it.

## Share from Android
**What people see.**
- In another app they choose Share, then Venom Media. The app opens on **Shared files**.
- The screen says the files were "Shared from another app". Each share has its time and its number of files, the newest first, and each file its picture, name and size. Each file has Remove. With two or more there is a Remove all that asks first.
- When something of the last share was left out, it says how many, why, and what to do. When a share brought nothing at all, it says that.
- **Add to a new post** puts the files on the screen in New post, the same way as Add from phone and with the same checks, and New post opens at its media. Nothing is uploaded before that. A file that came meanwhile stays under Shared files.
- **Not now** leaves the files there. On every other screen one line says how many shared files there are, with a button to see them.
- Files shared while nobody was signed in are given to the next person who signs in on that phone, and the screen says so. Until then the sign-in page says "Sign in to see what you shared. Files stay on this phone for up to an hour."
- Someone whose phone uploads are off sees the files and can remove them, but not add them. The screen says that uploads are off, and doesn't list what was left out.

**Limits.**
- JPG, PNG, MP4 and MOV. A photo up to 25 MB, a video up to 300 MB.
- 10 files and 600 MB for everything that is there, however many times something was shared.
- One hour from each share. A later share does not give earlier files more time.
- A HEIC photo can't be added. The screen says so and asks for a JPG copy.

**What Android does to the open window.** Every share closes the open app window and opens a new one. So:
- Text that wasn't saved yet and uploads under way are lost at that moment. The app can't ask first. A saved draft is still there.
- Kinds of files the app doesn't list are dropped by Android without telling the app. The screen therefore never says that everything arrived.

**Where the files are.** Only on that phone, in the browser's own storage, until they are added, removed or an hour old. The person is stored as a hash, not as an id. Signing out, losing access, or someone else signing in deletes them. A shared title, text or link is never read.

**No Share on an iPhone.** Apple doesn't let web apps receive shared files. There, people use Add from phone.

## Release order
**This release publishes only the Convex change.** The Media app has no public site before M11 (`apps/media` has no Cloudflare Worker yet). The two Cloudflare sites that exist, Venom Status and VenomTime, rebuild on every merge to main and are unchanged.

From M11 on the order matters: **Convex first, then the Media app.** The new app calls functions an older server doesn't have, and sends a value it doesn't know (the person an upload is for). With the other order every new photo and video would be refused. The new server still accepts the old app.

## How to go back
Revert the merge commit on main and redeploy Convex from `wt-release`.

From M11 on, **take the Media app back first**, then Convex. The other way round, the new app would be talking to the old server.

- **Undone:** the new functions, and the new buttons and screens in the code. The sign-out fix, M7 and M8 stay: they were merged on their own before.
- **Not undone:** photos and videos already added stay stored. Drafts that use them keep them.
- M6a itself doesn't change the schema, so stored rows should not block the redeploy. This holds for going back to main with M7 and M8 in it, not to an older one. It was not tried.
- In production there would be no such rows while Media sign-in is off.

## Limits
- A photo that was being sent when the connection dropped needs **Try again**.
- Signing out during an upload stops it without a warning. The draft then says that the file isn't available.
- Replacing the file of a Story or Reel keeps the good one until the new one is in the draft. If New post is closed while a new video is still being checked and the server then refuses it, the draft shows the failed video, and the old one has to be added again from the phone or the Team Library.
- After a reload during a replacement video, the old file is still in the post. The half-sent video is listed under "Unfinished videos".
- While a new video replaces a photo that is still in the draft, adding that photo again says it is already in the post, though it isn't on the screen. It can be added once the video is in.
- In a Reel made from a Story, removing the video, or replacing one that has already uploaded, also gives up the Story's earlier photo. Undo right after a removal brings both back.
- A photo chosen again after Remove or a reload can be added twice. The extra copy is in no post but counts toward the person's limit.
- A photo or video added by mistake can't be deleted yet, also after **Remove** once it has been added. It is then in no post but stays stored, and nobody, a Coach included, can delete it. No cleanup is built. It is planned with the publishing work (M9), and the owner decides what it covers before students get the app (M11).
- Files still in line are kept only while the app is open. If the phone closes it, those files have to be chosen again, and the app can't say so afterwards (a video that was partly sent is listed under "Unfinished videos"). The app asks you to keep it open while files are on their way. An iPhone may not ask before the page closes.
- Video tiles in New post show a film icon instead of a picture, so two clips differ only by their names. This is planned as polish.
- While the "Keep Venom Media open" sentence shows, Tag and the platform boxes move down by one line.
- A video that was closed partway can be added again by mistake instead of carried on, because "Unfinished videos" is easy to miss. It happened once on the owner's iPhone. A known small point.
- The app can't tell a video still uploading on another device from one that was cut off, so it says both and asks before removing.
- If the answer to starting a video is lost, that video can show twice, once as failed and once as unfinished. The unfinished one can be removed.
- A photo the connection was still holding when another window signed out can still be stored for the person who chose it, never for anyone else.
- A graphic made from an uploaded photo would not be marked as an upload. No screen offers that today.
- If the server stops between storing a photo and saving it, the stored file can stay behind, as for other pictures today.

- On the installed Android app, signing out without a connection and swiping the app away about a second later can bring the sign-in back at the next start. Seen once on the virtual phone, in a run harsher than an ordinary swipe (the process was also ended by a command). Its own fix is pull request #208, separate from this release and required before the Media site opens (M11). That fix held in 10 of 10 runs on the virtual phone.
- **Share:** the app has to be installed from Chrome on Android, and opened once before the first share. Without that, or with the phone's storage blocked or full, Share doesn't work and the rest of the app does.
- **Share:** an app that is already installed can take a day or more to show up as a place to share to, or to learn of a change to the kinds of files. Installing it again is faster.
- **Share:** any website can open the Shared files screen with files of its own. That is why it says where files came from, and why nothing is uploaded before Add. Such files also count toward the 10.
- **Share:** files that were added and not uploaded yet are only in the open page, as with Add from phone. A new share at that moment loses them. The screen says what to do with files that were left out: with more than 10, add these to a post, wait until they're all added, then share the rest for another post. When the 600 MB are full or a file arrived empty, add it in New post with Add from phone, which doesn't close the app.
- **Share:** a file that is shared while a sign-out still waits for the connection is offered to the next person who signs in on that phone within the hour, under "Nobody was signed in when this was shared" (or "these were"). Going to the other app hides Venom Media, and that finishes the sign-out first. This is accepted: it is the same as sharing while nobody is signed in.
- **Share:** when a sign-out was cut off and the app starts again later, what was shared in between is deleted without a word. This is accepted.
- **Share:** when a share fails while nobody is signed in, the sign-in page doesn't say so.
- **Share:** if the phone's storage doesn't answer, the app gives up after about 10 seconds and says that the share didn't come through, or offers Try again. An update of the app waits for it 2 seconds at most.
- **Share:** on the virtual Android phone, the second of two 300 MB videos in one share arrived empty, both times it was tried. This has not been tried on a real Android phone yet. The screen says that a file arrived empty and sends people to Add from phone.
- **Share:** shared files can't go into a draft that already exists, only into a new post. In a draft, Add from phone does it.

## What the owner should know
- A photo goes into a post, not into the Team Library, which only shows the team's Google Drive.
- A photo used in a post counts as two saved pictures toward a person's limits: the photo and its post shape.
- Server messages such as "Phone uploads aren't turned on for you" say "phone" on a computer too.

## Before M11
- Phone videos go straight to the video storage. The Media build needs the production storage address (`MEDIA_R2_HOST`), and the storage's CORS rule needs the site's address.
- Without either, every phone video fails with "The connection was lost. Check your signal, then try again."
- The check is one real video upload.

## Not changed
- Venom Status and VenomTime.
- The server's picture and video checks were not loosened.
- M6a itself brings no DNS change, no new env names and no new scheduled job. For M7 and M8 see their notes.
- Nothing is published to Instagram or Facebook, and nothing in Drive is changed.

## Production impact
- One Convex deploy. M6a itself only adds functions and doesn't change the database. M7 and M8 are already deployed.
- Venom Status and VenomTime rebuild as on every merge, and are unchanged. No Media site is published.

## Validation

| Check | Result |
| --- | --- |
| Lint on the final commit | On the code of the final commit: `bun run --cwd apps/media lint` passed with 0 errors |
| Tests on the final commit | On the code of the final commit: 3,687 passed in 93 files (`bunx vitest run apps/media convex/media convex/lib/media src/lib/media-access`) |
| Type check on the final commit | On the code of the final commit: `bun run typecheck` passed with 0 errors |
| `check:media` (lint, tests, type check and build) on the final commit | On the code of the final commit: passed, with 1,443 tests in 66 files. First load: 466.96 kB of script (145.75 kB gzip) and 89.21 kB of styles (18.09 kB gzip) |
| GitHub `check` on the final commit | ____ |
| Real browser: desktop Chrome set up as a 390x844 touch phone, light and dark, also 320 px, 1440x900 and 200% zoom, on `9ebb0f5` | Photos, a photo with a location sent without it, up to 10 files, real MP4 videos of 24 KB and 40 MB, lost connection, leaving, carrying on after a reload, removing and signing out in the middle all worked. 0 High, 1 Medium and 6 Low found and fixed |
| Real browser, re-check on `bd70983` | All points passed, also changing a Story to a Reel during a replacement. 0 High, 0 Medium, 3 Low. Loss of connection was simulated in the browser |
| Trial runs of the tasks as a student, a mentor and a coach, on `bd70983` | Every task that exists on this branch was finished, with nothing High. The one shared trouble was the words "Add from phone", changed since |
| Real browser check of the last changes (button words, offline sentence, Esc, long names) | On `68e1682`: button words (touch and mouse, 320 to 1440), sentences without a connection, Esc and long names all passed. On `ef67e70`: the "Keep Venom Media open" line and the upload bar passed (phone size, 320 px, 1440x900, light and dark, without a connection, reduced motion). Nothing High or Medium. Loss of connection was simulated |
| Share: tests with the real service worker over a stand-in for the phone's storage | Limits, reasons, the hour, whose files they are, signing out, storage that doesn't answer, and Add. 74 times a fault was put into the code on purpose, one at a time, and each made a test fail |
| Share on a **virtual** Android phone (not a real one), with the built app | First on `6f805fd`, 16 cases. Then on `5e3b9ef`: all repeated cases passed, except two 300 MB videos in one share, of which the second arrived empty. Also the app stopped by force right after a page load: still signed in, 3 of 3 |
| Share on a real Android phone: first share, a share while the app is open, signed out, signing out, HEIC, a large video, a full phone | Not tested yet |
| Share: real desktop browser at 390, 320 and 1440 px, light and dark, on `5e3b9ef` | All ten states passed. Nothing High or Medium, 6 Low. The files were put straight into the storage, and uploads were held |
| Share on the virtual Android phone, last words, on `788b030`, January 1, 2027 | The changed words and the "Checking…" button: 3 of 3 passed |
| Share: second desktop browser look, on `788b030`, January 1, 2027 | 7 of 7 points passed. 0 High, 0 Medium, 2 Low: one (someone whose uploads are off was still told to add) is fixed since, and one is accepted (at 320 px with all six reasons at once you scroll to see the files) |
| Design score | Opus Reviewer, December 31, 2026, on `68e1682`: Modern 8, Avoids the AI-generic look 7, Judge-ready 7. Passed, each exactly at the minimum (8 / 7 / 7). Its one fault to fix at once, the sliding upload bar, is fixed in `ef67e70` |
| Design score of the Share screens | January 1, 2027, on `5e3b9ef`: Modern 8, Avoids the AI-generic look 7, Judge-ready 7. Passed, each exactly at the minimum (8 / 7 / 7) |
| Real Android phone | Not tested yet |
| Real iPhone | January 1, 2027, the owner's iPhone, the built app of `bd6ccc8` (branch `fix/media-signout-record`, which contains this branch), opened from the Home Screen over a private address, on the development copy. Passed: sign in and install; ten photos at once (four were made smaller to 4096 pixels); a photo taken with location on (none of the 22 stored picture files had location or camera details); a 208 MB, 2 minute 11 second video with the phone locked in the middle; the same video with the app closed in the middle, carried on and finished as one upload, with a stored file identical to the uninterrupted ones; moving and resizing graphic layers by touch (the owner's word, nothing stored). The owner once added a closed video again instead of carrying it on (see the limits). HEIC: the iPhone handed over JPEG files |

The iPhone has passed. This may not be merged until a real Android device passes too.

## Reviews
- **Server:** correctness 1 Medium, fixed. Security: nothing High or Medium.
- **Screens and uploads:** correctness 2 Medium, fixed. Security 6 Low, all closed or accepted with a reason, and the last fixes re-checked on `42e822a` with nothing High or Medium. Wording and use 2 High and 9 Medium, fixed, both Highs confirmed closed.
- **Fix round after the browser test** (`5509407`): correctness no High, 1 Medium and 5 Low, all fixed in `bd70983` (part of one Low is a limit above), confirmed by new tests and a reading of the changes.
- **Overall review of `68e1682`:** nothing High, 4 Medium and 6 Low. The two in the app are fixed in `ef67e70`. The rest were corrections to this note and the plan, or are limits above.

## Design checks (DESIGN section 11, b to e)
- **b, words:** new or changed on the buttons and lines: "Add from Team Library", "Replace from Team Library", "Add from phone" or "Add from computer", "Replace from phone" or "from computer", "New post from phone" or "from computer", the tile words "In line", "Uploading" and "Checking…", "No connection. It goes on when you’re back online.", "No connection. Check your signal." and "Keep Venom Media open until your files are added." A Sonnet wording review read the upload screens, and its findings are fixed. The new button words and the last two sentences came after it. The banned-words test passes.
- **c, accessibility:** from trial runs as a mentor and a coach would use it, on `bd70983`, New post and the Team Library:
  - Passed: Tab order and a visible focus (desktop), names on icon buttons, and 44px touch targets on a phone (only "Skip to content", off screen until the keyboard reaches it, is smaller). Light and dark were judged by eye.
  - Found: Esc did not close the Event and Template lists. Fixed since, with tests.
  - From the code: this branch adds no new color pair and no new animation. With reduced motion on, the styles turn off every animation and transition.
  - Since checked in the running app: with reduced motion on, the upload bar keeps the right width and nothing moves.
  - Not checked: a real screen reader and measured contrast.
- **d, one gold action per screen:** New post: Send for review or Send again (the button in the "Add media" window while it is open). Team Library: New post, and Use in post while files are chosen. The buttons this branch adds or renames are not gold.
- **e, DESIGN section 10 checklist:** 18 boxes pass, none fails, and 3 can't be judged without real use (avatars of more than two people, real team photos, real event names).

## Decisions I made
For the owner to overrule.
- Changing who may upload belongs to M10. Until then it is Editors and up.
- A video already in a draft goes on uploading when you leave New post. Files not in the draft yet are stopped if you choose Leave. The exception: a photo that is already being sent, or a video in its last step, can't be stopped. It is stored but in no post, and a photo counts toward the person's limit.
- Someone whose phone uploads are turned off can still cancel an upload they started.
- Files already chosen in the Team Library go into the new post along with the uploaded ones.
- With a mouse the button says "Add from computer" instead of "Add from phone", "Add" is now "Add from Team Library", the screen called "Media library" is now "Team Library", and that screen's button says "New post from phone" (or computer). The design has "Add from phone" everywhere, and people stumbled over it.
- Esc also closes the Sponsor list, as it does the Event and Template lists.
- Share, in the order of the screen:
  - The title is "Shared files", not "New post", because nothing is in a post yet.
  - Add takes only the files that were on the screen, in the order shown. One that came since stays under Shared files, and the line under the top bar leads to it.
  - Remove on one file doesn't ask. The original is still on the phone. Remove all asks.
  - After Remove all, or when the last file is removed, the focus goes to the button that is there (New post or Close).
  - A gold button on this screen turns gray while it can't be pressed, so its words can be read.
  - The line about shared files is under the top bar on every other screen. It moves the screen down once when it appears, and stays put from one screen to the next.
  - It says nothing when the phone's storage can't be read. The Shared files screen does.
  - It comes back with its count already there after the Shared files screen, so the screen doesn't move again.
  - The newest share is at the top, with what was left out of it. That way it can't be read as part of an earlier one.
  - New post opens at its media at once, without a moving scroll, so there is nothing to change for reduced motion.
  - The words for a lost connection come after 4 seconds, as New post has done, or at once when the phone itself says it is offline.
  - The shared files are deleted at the tap on Sign out, and once more when the sign-out ends. What is shared after that end is nobody's: see the limits.
  - The kill switch also deletes the shared files in browsers that can't list what they store.
