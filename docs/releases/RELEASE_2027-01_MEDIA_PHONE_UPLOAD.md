# Release 2027-01-____: Venom Media phone upload (M6a)

**Status: not merged and not deployed (PR ____).** Merging and the production deploy need the owner's approval. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-m6a-phone-upload`.

It is built on the sign-out fix ([PR #193](https://github.com/denhamvenom/student_status/pull/193)), which is released first or with it.

Commits on the branch: `d1a361a`, `bfd626c`, `04a9a2d`, `2970a2f`, `e82eb55`, `42e822a`, `9ebb0f5`, `5509407` and `bd70983`, plus the merges `b5d80e9` and `a6355ff`, plus `____` for the last changes and this note. The head that was released is `____`, merge commit `____`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes, before the Media app. New functions for adding a photo, listing your unfinished videos and asking whether you may upload. No schema change, no new env name, no new scheduled job and no migration |
| Frontend | Venom Media only. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Add from phone** in New post, and **New post from phone** in the Media library. With a mouse the buttons say **Add from computer** and **New post from computer**. A Reel or a Story that already has a file says **Replace from phone** or **Replace from computer**.
- The button that opens the team Drive files in New post now says **Add from library** (or **Replace from library**).
- Each photo and video has its own tile: in line, preparing, uploading with a percent, checking, ready. One that fails says why and what to do.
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
- The server marks such a file as uploaded, with the kind of account that added it, for the review screen that comes with M7.

## Release order
**Convex first, then the Media app.** The new app calls functions the live server doesn't have yet, and sends a value it doesn't know (the person an upload is for). With the other order every new photo and video would be refused. The new server still accepts the old app.

Merging to main rebuilds the sites by itself, about 1.5 minutes after the merge, and the usual order is merge, then deploy Convex ([DEPLOYMENT.md](../DEPLOYMENT.md)). So for a few minutes the Media app can be ahead of the server. Media sign-in is off in production until M11, so nobody can upload then. How the order was kept: ____

## How to go back
Take the Media app back first, then Convex. The other way round, the new app would be talking to the old server.

1. Revert the merge commit on main. The sites rebuild by themselves.
2. Redeploy Convex from `wt-release`.

- **Undone:** the new buttons, screens and functions. The sign-out fix goes too if it came in with the same merge.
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
- A photo added by mistake can't be taken down yet. Whether the 7-day cleanup in M7 covers it is the owner's decision.
- The app can't tell a video still uploading on another device from one that was cut off, so it says both and asks before removing.
- If the answer to starting a video is lost, that video can show twice, once as failed and once as unfinished. The unfinished one can be removed.
- A photo the connection was still holding when another window signed out can still be added to the library of the person who chose it, never to anyone else's.
- A graphic made from an uploaded photo would not be marked as an upload. No screen offers that today.
- If the server stops between storing a photo and saving it, the stored file can stay behind, as for other pictures today.

## What the owner should know
- A photo goes into a post, not into the Media library, which only shows the team's Google Drive.
- A photo used in a post counts as two saved pictures toward a person's limits: the photo and its post shape.
- Server messages such as "Phone uploads aren't turned on for you" say "phone" on a computer too.

## Not changed
- Venom Status and VenomTime.
- The server's picture and video checks were not loosened.
- No DNS change, no new env names and no new scheduled job.
- Nothing is published to Instagram or Facebook, and nothing in Drive is changed.

## Production impact
- One Convex deploy: new functions, additions only. No database change.
- Cloudflare rebuilds the sites on every merge to main. Only Venom Media behaves differently, and its sign-in is off in production until M11.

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
| Real browser check of the last changes (button words, offline sentence, Esc, long names) | ____ |
| Design score | ____ |
| Real Android phone | ____ |
| Real iPhone | ____ |

This may not be merged until both real phones pass.

## Reviews
- **Server:** correctness 1 Medium, fixed. Security: nothing High or Medium.
- **Screens and uploads:** correctness 2 Medium, fixed. Security 6 Low, all closed or accepted with a reason, and the last fixes re-checked on `42e822a` with nothing High or Medium. Wording and use 2 High and 9 Medium, fixed, both Highs confirmed closed.
- **Fix round after the browser test** (`5509407`): correctness no High, 1 Medium and 5 Low, all fixed in `bd70983` (part of one Low is a limit above), confirmed by new tests and a reading of the changes.

## Decisions I made
For the owner to overrule.
- Changing who may upload belongs to M10. Until then it is Editors and up.
- A video already in a draft goes on uploading when you leave New post. Files not in the draft yet are stopped if you choose Leave.
- Someone whose phone uploads are turned off can still cancel an upload they started.
- Files already chosen in the Media library go into the new post along with the uploaded ones.
- With a mouse the button says "Add from computer" instead of "Add from phone", "Add" is now "Add from library", and the Media library's button says "New post from phone" (or computer). The design has "Add from phone" everywhere, and people stumbled over it.
- Esc also closes the Sponsor list, as it does the Event and Template lists.
