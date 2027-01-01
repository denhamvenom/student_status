# Release 2027-01-____: Venom Media phone upload (M6a)

**Status: not merged and not deployed (PR ____).** Merging and the production deploy need the owner's approval. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-m6a-phone-upload`.

It is built on the sign-out fix ([PR #193](https://github.com/denhamvenom/student_status/pull/193)), which is released first or with it.

Commits on the branch: `d1a361a`, `bfd626c`, `04a9a2d`, `2970a2f`, `e82eb55`, `42e822a`, `9ebb0f5`, `5509407`, `bd70983`, `68e1682` and `ef67e70`, plus the merges `b5d80e9`, `a6355ff` and `cd1265c` (which also brings in `bc17fc3` of the sign-out fix, tests only), plus `____` for the final changes and this note. The head that was released is `____`, merge commit `____`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes, and it is all this release publishes. New functions for adding a photo, listing your unfinished videos and asking whether you may upload. No schema change, no new env name, no new scheduled job and no migration |
| Frontend | Nothing new is published. The Media app has no public site before M11. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Add from phone** in New post, and **New post from phone** in the Media library. With a mouse the buttons say **Add from computer** and **New post from computer**. A Reel or a Story that already has a file says **Replace from phone** or **Replace from computer**.
- The button that opens the team Drive files in New post now says **Add from library** (or **Replace from library**).
- Each photo and video has its own tile: in line, preparing, uploading with a percent, checking, ready. One that fails says why and what to do.
- The bar under a video shows how far it is.
- While files are in line, being prepared or being sent, New post says "Keep Venom Media open until your files are added."
- A video that was cut off can be finished by choosing the same video again on the same device. Unfinished videos are listed, because two of them stop new video uploads.
- The app asks before a video is removed for good, and before you leave with files that aren't in the post yet.
- Without a connection, a video and a photo still in line go on by themselves when you're back. A photo that was being sent needs **Try again**.
- Esc closes the Event, Template and Sponsor lists.
- A very long file name in the Media library is cut after three lines.
- Share from an Android phone: ____

Code:
- Screens: `apps/media/src/compose/` and `routes/Media.tsx`.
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
- The server can tell that a file was uploaded, and what kind of account added it. No screen on this branch shows that; it comes with the review screen in M7.

## Release order
**This release publishes only the Convex change.** The Media app has no public site before M11 (`apps/media` has no Cloudflare Worker yet). The two Cloudflare sites that exist, Venom Status and VenomTime, rebuild on every merge to main and are unchanged.

From M11 on the order matters: **Convex first, then the Media app.** The new app calls functions an older server doesn't have, and sends a value it doesn't know (the person an upload is for). With the other order every new photo and video would be refused. The new server still accepts the old app.

## How to go back
Revert the merge commit on main and redeploy Convex from `wt-release`.

From M11 on, **take the Media app back first**, then Convex. The other way round, the new app would be talking to the old server.

- **Undone:** the new functions, and the new buttons and screens in the code. The sign-out fix goes too if it came in with the same merge.
- **Not undone:** photos and videos already added stay stored. Drafts that use them keep them.
- The schema is the same before and after, so stored rows should not block the redeploy. This was not tried.
- In production there would be no such rows while Media sign-in is off.

## Limits
- A photo that was being sent when the connection dropped needs **Try again**.
- Signing out during an upload stops it without a warning. The draft then says that the file isn't available.
- Replacing the file of a Story or Reel keeps the good one until the new one is in the draft. If New post is closed while a new video is still being checked and the server then refuses it, the draft shows the failed video, and the old one has to be added again from the library.
- After a reload during a replacement video, the old file is still in the post. The half-sent video is listed under "Unfinished videos".
- While a new video replaces a photo that is still in the draft, adding that photo again says it is already in the post, though it isn't on the screen. It can be added once the video is in.
- In a Reel made from a Story, removing the video, or replacing one that has already uploaded, also gives up the Story's earlier photo. Undo right after a removal brings both back.
- A photo chosen again after Remove or a reload can be added twice. The extra copy is in no post but counts toward the person's limit.
- A photo or video added by mistake can't be deleted yet, also after **Remove** once it has been added. It is then in no post but stays stored, and nobody, a Coach included, can delete it. No cleanup is built. It is planned with the publishing work (M9), and the owner decides what it covers before students get the app (M11).
- Files still in line are kept only while the app is open. If the phone closes it, those files have to be chosen again, and the app can't say so afterwards (a video that was partly sent is listed under "Unfinished videos"). The app asks you to keep it open while files are on their way. An iPhone may not ask before the page closes.
- Video tiles in New post show a film icon instead of a picture, so two clips differ only by their names. This is planned as polish.
- While the "Keep Venom Media open" sentence shows, Tag and the platform boxes move down by one line.
- The app can't tell a video still uploading on another device from one that was cut off, so it says both and asks before removing.
- If the answer to starting a video is lost, that video can show twice, once as failed and once as unfinished. The unfinished one can be removed.
- A photo the connection was still holding when another window signed out can still be added to the library of the person who chose it, never to anyone else's.
- A graphic made from an uploaded photo would not be marked as an upload. No screen offers that today.
- If the server stops between storing a photo and saving it, the stored file can stay behind, as for other pictures today.

## What the owner should know
- A photo goes into a post, not into the Media library, which only shows the team's Google Drive.
- A photo used in a post counts as two saved pictures toward a person's limits: the photo and its post shape.
- Server messages such as "Phone uploads aren't turned on for you" say "phone" on a computer too.

## Before M11
- Phone videos go straight to the video storage. The Media build needs the production storage address (`MEDIA_R2_HOST`), and the storage's CORS rule needs the site's address.
- Without either, every phone video fails with "The connection was lost. Check your signal, then try again."
- The check is one real video upload.

## Not changed
- Venom Status and VenomTime.
- The server's picture and video checks were not loosened.
- No DNS change, no new env names and no new scheduled job.
- Nothing is published to Instagram or Facebook, and nothing in Drive is changed.

## Production impact
- One Convex deploy: new functions, additions only. No database change.
- Venom Status and VenomTime rebuild as on every merge, and are unchanged. No Media site is published.

## Validation

| Check | Result |
| --- | --- |
| Lint on the final commit | ____ |
| Tests on the final commit | ____ |
| Type check on the final commit | ____ |
| `check:media` (lint, tests, type check and build) on the final commit | ____ |
| GitHub `check` on the final commit | ____ |
| Real browser: desktop Chrome set up as a 390x844 touch phone, light and dark, also 320 px, 1440x900 and 200% zoom, on `9ebb0f5` | Photos, a photo with a location sent without it, up to 10 files, real MP4 videos of 24 KB and 40 MB, lost connection, leaving, carrying on after a reload, removing and signing out in the middle all worked. 0 High, 1 Medium and 6 Low found and fixed |
| Real browser, re-check on `bd70983` | All points passed, also changing a Story to a Reel during a replacement. 0 High, 0 Medium, 3 Low. Loss of connection was simulated in the browser |
| Trial runs of the tasks as a student, a mentor and a coach, on `bd70983` | Every task that exists on this branch was finished, with nothing High. The one shared trouble was the words "Add from phone", changed since |
| Real browser check of the last changes (button words, offline sentence, Esc, long names) | On `68e1682`: button words (touch and mouse, 320 to 1440), sentences without a connection, Esc and long names all passed. On `ef67e70`: the "Keep Venom Media open" line and the upload bar passed (phone size, 320 px, 1440x900, light and dark, without a connection, reduced motion). Nothing High or Medium. Loss of connection was simulated |
| Design score | Opus Reviewer, December 31, 2026, on `68e1682`: Modern 8, Avoids the AI-generic look 7, Judge-ready 7. Passed, each exactly at the minimum (8 / 7 / 7). Its one fault to fix at once, the sliding upload bar, is fixed in `ef67e70` |
| Real Android phone | ____ |
| Real iPhone | ____ |

This may not be merged until both real phones pass.

## Reviews
- **Server:** correctness 1 Medium, fixed. Security: nothing High or Medium.
- **Screens and uploads:** correctness 2 Medium, fixed. Security 6 Low, all closed or accepted with a reason, and the last fixes re-checked on `42e822a` with nothing High or Medium. Wording and use 2 High and 9 Medium, fixed, both Highs confirmed closed.
- **Fix round after the browser test** (`5509407`): correctness no High, 1 Medium and 5 Low, all fixed in `bd70983` (part of one Low is a limit above), confirmed by new tests and a reading of the changes.
- **Overall review of `68e1682`:** nothing High, 4 Medium and 6 Low. The two in the app are fixed in `ef67e70`. The rest were corrections to this note and the plan, or are limits above.

## Design checks (DESIGN section 11, b to e)
- **b, words:** new or changed on the buttons and lines: "Add from library", "Replace from library", "Add from phone" or "Add from computer", "Replace from phone" or "from computer", "New post from phone" or "from computer", the tile words "In line", "Uploading" and "Checking…", "No connection. It goes on when you’re back online.", "No connection. Check your signal." and "Keep Venom Media open until your files are added." A Sonnet wording review read the upload screens, and its findings are fixed. The new button words and the last two sentences came after it. The banned-words test passes.
- **c, accessibility:** from trial runs as a mentor and a coach would use it, on `bd70983`, New post and the Media library:
  - Passed: Tab order and a visible focus (desktop), names on icon buttons, and 44px touch targets on a phone (only "Skip to content", off screen until the keyboard reaches it, is smaller). Light and dark were judged by eye.
  - Found: Esc did not close the Event and Template lists. Fixed since, with tests.
  - From the code: this branch adds no new color pair and no new animation. With reduced motion on, the styles turn off every animation and transition.
  - Since checked in the running app: with reduced motion on, the upload bar keeps the right width and nothing moves.
  - Not checked: a real screen reader and measured contrast.
- **d, one gold action per screen:** New post: Send for review or Send again (the button in the "Add media" window while it is open). Media library: New post, and Use in post while files are chosen. The buttons this branch adds or renames are not gold.
- **e, DESIGN section 10 checklist:** 18 boxes pass, none fails, and 3 can't be judged without real use (avatars of more than two people, real team photos, real event names).

## Decisions I made
For the owner to overrule.
- Changing who may upload belongs to M10. Until then it is Editors and up.
- A video already in a draft goes on uploading when you leave New post. Files not in the draft yet are stopped if you choose Leave. The exception: a photo that is already being sent, or a video in its last step, can't be stopped. It is stored but in no post, and a photo counts toward the person's limit.
- Someone whose phone uploads are turned off can still cancel an upload they started.
- Files already chosen in the Media library go into the new post along with the uploaded ones.
- With a mouse the button says "Add from computer" instead of "Add from phone", "Add" is now "Add from library", and the Media library's button says "New post from phone" (or computer). The design has "Add from phone" everywhere, and people stumbled over it.
- Esc also closes the Sponsor list, as it does the Event and Template lists.
