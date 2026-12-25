# Release 2026-12-24: Venom Media M6 Compose and graphic templates

**Status: merged and deployed to production on 2026-12-24 ([PR #183](https://github.com/denhamvenom/student_status/pull/183), merge commit `2ee4f23011dcd3b0be4aa7d0fd259a9be339c4bb`).** The owner approved the merge and the production deploy of #183 only. The deploy to `amicable-eel-413` ran from the clean release worktree on main at `2ee4f23`, 23:42:30 to 23:43:10 UTC. Media sign-in is off in production until M11, so nobody sees it there yet. Branch `feat/media-m6-compose`, with main at `ce6d6c5` merged in.

Commits on the branch: `ca04fe1`, `689fd0b`, `8ecc64d`, `5b77e43`, `0c7a843`, `f5e6c24`, `82f58f8`, `52d29cf`, `19deff0`, `6019e62`, `6301cb2`, `4d21ce4`, `3984133`, `bc75dc4`, `7706482`, `3732157` (a cut-out photo is optional), `28a9a8a` (Delete draft at the top of an opened draft), `76dea1b` (release note) and `4fb9141` (real iPhone pictures), plus the merges of main `7915d44`, `db84520` and `9013a90`. The final head was `4fb9141`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: four new tables, three new optional fields and 21 new functions. No new scheduled job and no new env names. All additive, no migration |
| Frontend | Venom Media only: New post, My posts, choosing files in the Media library and Graphic templates. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **New post** (`/compose`): a Post, Reel or Story with a caption, different text for Facebook if wanted, an event, a caption template, a sponsor, photos and videos from the team Drive, a Reel cover, tags (with "In photo"), platforms, a planned date and time, and a preview for each platform.
  - Fields such as the event's date show as small labels inside the caption.
  - It saves by itself. "Send for review" sends it.
  - A sent post can still be changed, and "Send again" puts it back in line. Any approval it had is cleared (approving comes with M7). A sent post can't be deleted.
- **My posts** (`/mine`): the person's own drafts and sent posts.
- **Media library:** files can be chosen and used in a post.
- **Graphic templates** (`/templates?tab=graphic`): four starters (W / L result, Match day, Event countdown, Sponsor thank-you) and the team's own templates.
  - Editors fill them, move and hide what isn't locked, and use the graphic in a post.
  - Reviewers and Admins also change the design, save templates, archive and restore them.
- Code:
  - Functions: `convex/media/posts.ts`, `convex/media/graphicTemplates.ts`, `convex/media/events.ts` and new ones in `convex/media/library.ts`.
  - Rules shared by the screens and the server: `convex/lib/mediaPost.ts`, `mediaFill.ts` and `graphicLayers.ts`.
  - Screens: `apps/media/src/compose/`, `graphicEditor/`, `graphics/` and `library/`.

## How it works
What fills the fields in a caption or on a graphic:
- **Student name and Subteam:** the author types them. The typed words replace the field as plain words and are never looked up. Media stores no separate student record for them. These two fields are not offered on graphics.
- **Sponsor name:** the name of the sponsor the author chose from the Directory. Only active sponsors can be chosen.
- **Time until:** calendar days, Central time, from the planned day (today if there is none) to the event: "today", "tomorrow", "in 9 days". It is frozen when the post is sent. An all-day event is "today" on its first day and has no start time.
- Sending keeps the words and pictures as they were at that moment.
- A graphic is made in the person's browser and saved as its own picture. It counts toward that person's saved-picture limits.

## Limits
- An Instagram caption has at most 2,200 characters, 30 hashtags and 20 @mentions. They are checked on the filled words, not the template. Meta's documentation was read on December 24, 2026. The pages, on developers.facebook.com:
  - `/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md`
  - `/documentation/instagram-platform/content-publishing.md`
  - `/documentation/instagram-platform/instagram-graph-api/reference/error-codes.md`
- Meta's pages state no limit for Facebook text. Ours is the same 2,200.
- A post holds up to 10 files and 20 tags.
- Video length: an Instagram Reel 3 seconds to 15 minutes, a Facebook Reel 3 to 90 seconds, a Story video 3 to 60 seconds and up to 100 MB.
- A person can have 100 drafts and 100 posts in review, and in an hour can start 60 new posts and send 60 times.
- The team can have 60 active graphic templates, each with up to 30 layers. A person can save templates 60 times an hour.

## What the owner should know
- Nobody edits another person's post. Reviewers and Admins can read other people's posts.
- Only a person's own files or team Drive files can go in a post, for every role.
- A post by a Student also stores that Student's subteam, taken from the roster, so it can be labeled later.
- Student Editors see every event except Mentors-only ones, so they also see meetings whose name says "Mentor".
- A photo that leaves the Drive after it was put in a post stays in the post as our own cleaned copy (venom-media repo, `docs/security.md`, "Drive library previews (M5a)").
- A video preview uses a temporary address that works for up to 14 minutes. Anyone who has the address during that time can open the video.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No DNS change, no new env names and no new scheduled job.
- Nothing is published to Instagram or Facebook, and nothing in Drive is changed.

## Production impact
- **New tables:**
  - `posts`: indexes `by_authorId_and_status`, `by_authorId_and_updatedAt` and `by_status_and_scheduledAt`.
  - `postReviews`: index `by_postId_and_at`.
  - `graphicTemplates`: index `by_archived_and_nameKey`.
  - `graphicTemplateVersions`: index `by_templateId_and_version`.
- **New optional fields on `mediaAssets`,** used by finished graphics: `madeFrom`, `graphicTemplateVersionId` and `countsFrom`. No index is added to an existing table.
- **Functions:** 832 before the deploy and 853 after it. 21 were added (16 public and 5 internal) and none removed. After the deploy, development and production have identical function lists, arguments and returns included.
- **Env names:** none new. Production has 25, the same as before, and none starts with `MEDIA`. **Scheduled jobs:** none new. **Migration:** none.
- **Hidden characters are checked more strictly** in Venom Media captions and in names copied from events, files and folders. Ordinary emoji still work.
- Venom Status and VenomTime users see no change.

## Validation

| Check | Result |
| --- | --- |
| App tests, run by the lead on the final head `4fb9141` | 774 passed |
| Server and access tests, run by the lead on `4fb9141` | 2,617 passed |
| Lint, the type checks and the Media build, run by the lead on `4fb9141` | Passed |
| GitHub `check` on the final head `4fb9141` | Green (8 min 27 s) |
| GitHub `check` on merged main `2ee4f23` | Green (6 min 9 s) |
| Finished pictures, Chrome 159 | 20 of 20 passed |
| Finished pictures, Firefox 162 | 20 of 20 passed |
| Finished pictures, iPhone Safari 27.2 (the owner's iPhone, December 24, 2026) | 20 of 20 passed |

- Sample pictures from all three browsers are saved in `apps/media/src/graphics/fixtures/`. A picture made in the background and one made on the page were identical, on the iPhone too.
- **Speed:** in Chrome, adding two large photos (one almost 25 MB) and a damaged file never froze the screen for more than 50 ms.
- **Accessibility** (axe 4.14.1, real development app, phone and desktop, light and dark, Student and Mentor): no WCAG A or AA problem on New post, My posts, Media, Graphic templates or the graphic editor, also on `7706482`. Checked again on `28a9a8a` (phone, light and dark) with the same result.
  - Two minor best-practice notes remain: a heading order in the Layers panel on a phone, and the floating New post button outside a landmark (older).
  - No sideways scroll. All touch targets are 44 px. Never more than one gold action.
- **Keyboard only** (desktop, New post and the graphic editor): Tab reaches everything in screen order, every stop has a visible focus, a dialog keeps the focus and Esc closes it and gives it back, and the arrow keys move a chosen layer. With reduced motion nothing animates.
- **iPhone Safari pictures:** the iPhone writes hidden data into every picture it makes (Exif and Photoshop blocks: only the picture's size, a color setting and an empty block; no place, date or device). The app takes it out before upload. Without that the server refuses all 20. The strict check was not changed. On the iPhone the app makes pictures in the background, and the page never stopped for more than 9 ms there, also with a 48-megapixel photo.

## Reviews
- **Server:** correctness (Opus) 1 High, security (Opus Reviewer) no High. All closed.
- **Picture engine:** correctness (Opus) 1 High (iPhones on iOS 17.1 and older). Closed in the code.
- **New post:** correctness (Opus) 3 High, plus wording and layout (Sonnet). All closed.
- **Graphic templates:** correctness (Opus) 2 High, wording and layout (Sonnet) 6 High. All closed.
- **App security (Opus Reviewer):** no High or Medium, 3 Low and 1 note. All closed. The last one, two taps on Sign out on a bad connection, was closed in `3984133` with a test that fails without the fix. No High or Medium security finding is open. One older Low is under Known limitations.
- **Overall (Opus Reviewer, at `9013a90`):** ready after named fixes, no High. The named fixes are in (Undo when a file is removed, the starters and small layout points).
- **S7, the strict check with real browser pictures:** closed by the Opus Reviewer on the files from the owner's iPhone (Safari 27.2), Chrome 159 and Firefox 162.
- **Design score:** Modern 8, Avoids the AI-generic look 7, Judge-ready 7. The minimums are 8, 7 and 7.
- **Student persona, phone-size screen (390x844), Haiku, real development app:**
  - First round on `7706482`: writing, saving, reloading, sending, editing, sending again, a caption template, a tag and Undo worked. Two things did not: the Student gave up on the Match day graphic because it asked for a cut-out photo, and could not find Delete draft. A Sonnet builder confirmed both by hand, and both are fixed.
  - Second round with a new Student on `28a9a8a`: 5 of 5 tasks done at the first try: a Match day graphic with a Drive photo put in a post; a caption, leaving, and opening the draft again; sending; editing and sending again; deleting a draft. No errors in the browser.

## Design checks (DESIGN section 11, b to e)
- **b, words:** the Sonnet reviews read the new words against DESIGN section 9 and `docs/LANGUAGE.md`. The banned-words test passes.
- **c, accessibility:** see Validation.
- **d, one gold action per screen,** for Editor, Reviewer and Admin: New post on My posts and on the gallery of graphic templates; Send for review or Send again on New post; Use in post on Media while choosing and in the graphic editor; Save template in its dialog.
- **e, DESIGN section 10 checklist:** every box passes in the Opus Reviewer's review. Three can only be judged with real use: avatars of more than two people, real team photos and real post data. "Optional. Central time." stays under the planned date because it helps.

## Live run on development
Real Drive files, real Chrome, made-up accounts. No errors or warnings in the browser.
- **Student, phone (390x844) and desktop (1280x900):** wrote a post, added Drive photos, saved, reopened, chose an event, typed a date, sent, edited and sent again.
- **Also:** an almost 25 MB photo; a damaged file, refused with a way to remove it; a Reel with a 5-second and a 300 MB video and a chosen cover (covers of the big one took up to 12 seconds); a Story; a caption template, sponsor, tag and Facebook text; deleting a draft; two tabs at once (nothing overwritten, and the older one says so); offline and back (saved by itself); signing out, also with unsaved changes.
- **Graphics:** Match day and Event countdown made on a phone and on a desktop, in light and dark, and placed in a new and in an existing post (0.9 to 1.3 seconds). A Mentor on desktop filled a result graphic, saved it as a team template, saved it again, archived it and restored it.
- **Again on `7706482`:** a removed photo came back in its place with Undo and was still there after a reload; a long post is cut with "…" in My posts; a post was sent, edited and sent again; a draft was deleted; all four starters worked in 4:5, 1:1 and 9:16 with a Drive photo.

## Known limitations
- A finished graphic can't be opened again to change it. The person makes a new one.
- Signing out with unsaved changes loses them without a question. This is on purpose: on a shared phone nothing may hold up signing out.
- Older than M6 (since M3a, Low): if the app is renewing the sign-in at the very moment somebody signs out, and the renewal is stuck on a bad connection and then succeeds, that device can stay signed in as that person. M6 doesn't make it more likely.
- Whether an iPhone on iOS 17.1 or older works was only checked in the code.
- Moving layers on a graphic by touch still needs a real iPhone.
- A phone or computer makes pictures on the page instead of in the background when it is too old for that, or when the background part does not start or cannot load its fonts or other drawing files. On the owner's iPhone the page way held up the screen for about 0.6 seconds with a 48-megapixel photo (at most about 0.1 seconds with the other test pictures).
- Firefox stops for about 0.4 seconds while it opens a turned 48-megapixel photo.
- On a very dark photo the purple W on the result starter has little contrast (1.75 to 1).

## Carried forward
- **Right after M6:** the late sign-in renewal at sign-out (see Known limitations). The plan is to block the sign-in library's leave question during sign-out in `main.tsx`, clear the sign-in keys once more on `pagehide`, and end the ordinary sign-out with the same page load. It is Tier 3 and needs a real browser check.
- **C2:** the checkpoint's Mentor and Coach tasks, and "Add from phone", come after M6a (`PERSONAS.md` in venom-media).
- **M7 and M9:** review and publishing check the day words ("tomorrow", "in 9 days") and a graphic's day count against the real posting day. With no planned date they count from the day the post was sent.
- **M7:** approval belongs to the kept words and pictures of that send. `posts.get` still returns the caption a sent Story keeps, so review must show the kept copy. To settle: whether a Student may review a post about a Mentors-only event. Videos in review need a way to play for people who didn't write the post.
- **M9:** hashtags joined without a space, and reading the tag target again at publishing.
- **M10:** a Facebook mix of photos and video. Until then M9 must refuse or handle it.
- **M11:** the production build of Media needs `MEDIA_R2_HOST` before it opens, or video previews stay empty.

## Deploy receipt
All times are on 2026-12-24, in UTC.
- **PR and merge time:** #183 was opened as a draft at 22:37, marked ready at 23:28 and merged at 23:41:31. The owner approved the merge and the production deploy of #183 only.
- **Merge commit:** `2ee4f23011dcd3b0be4aa7d0fd259a9be339c4bb`.
- **Final head:** `4fb9141` (22 commits).
- **Before the deploy:** main was `ce6d6c5` (Coach Home, PR #181) and production ran the same functions, so only M6 went out. The release worktree `wt-release` was clean, on main at `2ee4f23`, equal to origin/main. `bun install --frozen-lockfile` made no changes. Convex 1.48.0.
- **Deployment and deploy time:** `amicable-eel-413`, 23:42:30 to 23:43:10, exit 0.
- **Dry run result:** target `amicable-eel-413`; 6 new indexes on the four new tables, none deleted, no component change, schema validation complete and the usual blank Node line.
- **Functions before and after:** 832 and 853. 21 added (16 public, 5 internal), none removed.
- **Indexes added and removed:** the same 6 were added; none removed.
- **Settings and jobs:** 25 env names, the same as before; none starts with `MEDIA`. No new scheduled job (M6 did not change `convex/crons.ts`).
- **Production log checked until:** 23:48, with no failures after the deploy. `update media drive index` ran at 23:46:09 on the new version and succeeded in 33 ms.
- **Sites and sign-in checked:** https://students.team8044.org and https://timeclock.team8044.org answered 200, and the Cloudflare builds of `2ee4f23` for both succeeded. Sign-in was not checked.
- **Not checked:** a full sign-in on either site, the Convex dashboard and the scheduled jobs list. The nightly library job (09:15 UTC) had not had its first production run; the lead reads the log on December 25 after that time.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`.
- **Undone:** the new functions and screens.
- **Not undone:** posts, templates and finished graphics stay stored and unused.
- The older schema does not list the four new tables, so their rows should not block the redeploy. It also does not list the three new `mediaAssets` fields, so a saved finished graphic would block it. This was not tried.
- In production there would be no such rows while Media sign-in is off.

## Decisions I made
For the owner to overrule.
- Student name and Subteam are typed by the author and never looked up.
- A Story has no caption. The draft keeps the words, in case it becomes a Post again, and they are left out of what is sent.
- Student Editors see every event except Mentors-only ones, also meetings whose name says "Mentor".
- A planned time in the past can't be sent. A canceled event has to be replaced first.
- Sending keeps the words and pictures. A sent post that is sent again goes back in line, also when only filled words changed.
- A photo that leaves the Drive stays in a post it was already put in.
- Removing a file asks nothing and offers Undo instead. Replacing the one file of a Reel or Story has no Undo.
- My posts is one simple list. The groups come with M7. There is no Instagram grid preview, and one platform is previewed at a time.
- Delete draft is at the top when a saved draft is opened. While a new post is being written it stays at the end, so nothing jumps.
- There is no Save button: the screen saves by itself and says so. A sent post is titled "Post", and its button says "Send again" (DESIGN said "Needs approval again").
- A Facebook mix of photos and video, and hashtags joined without a space, are not stopped here. The hashtags are carried to M9 and the mix to M10.
- The four starters are part of the app, so they can't be deleted.
- Only graphics that show when an event is start with the next event. A result starts with none.
- A graphic that counts days remembers the day it counts from. New post shows it and warns when the post is planned for another day. It doesn't stop the post.
- A change to a shorter shape makes the big words smaller. Match day and Event countdown have one even shade over the photo, so the words stay readable in every shape.
- The W on the result starter stays filled in.
- A cut-out photo is optional: a graphic without one leaves it out. A background photo is still asked for, and the author can hide that layer.
- A cut-out photo must be a PNG. The check goes by the file, not by whether it really has a clear background.
- The strict check of finished JPEG files is unchanged. The browser takes the extra information blocks (APP1 and APP13) out before sending.
- The Firefox pause on a turned 48-megapixel photo is accepted as a known exception to the 200 ms rule, because it happens inside Firefox.
- Making a picture on the page (see Known limitations) may go over the 200 ms rule with a very large photo (about 0.6 seconds measured that way on the owner's iPhone). This is accepted, because it is only the fallback: with pictures made in the background, the page on that iPhone never stopped for more than 9 ms.
- Differences from the demo, on purpose:
  - The caption is a labeled box with a border, so it is easy to find and Insert field has a place (DESIGN section 5 says borderless).
  - Reviewers and Admins also get "Send for review". Scheduling comes with M7 and M9.
  - Character counts show from 90% of the limit on.
  - The gallery of graphic templates and the editor are two screens. Undo replaces "Start over".
  - Photos are added in a dialog with the library's own search and folders.
  - The preview and My posts have no Instagram and Facebook logos yet.
