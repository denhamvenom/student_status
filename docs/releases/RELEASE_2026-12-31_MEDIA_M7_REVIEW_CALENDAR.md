# Release 2026-12-31: Venom Media M7 Review queue and Calendar

**Status: merged and deployed on January 1, 2027 ([PR #195](https://github.com/denhamvenom/student_status/pull/195), merge commit `55d2bfb`).** The owner approved the merge and production deploy. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-m7-review`.

Commits on the branch: `701e70a` (server), `186354d` (Review queue and Review post), `501b4cf` (review fixes), `08e2042` (calendar, bell and notification choices), `3f762ff` (review findings), `331f58e` (one gold button on My posts, wording, this note), then the fixes from the persona round and its re-check. Main was merged into the branch (`3aef832`, `efe42d5` and, last, `06ae9f7`). Final head: `ebfcccc`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new tables, 13 new indexes and 14 new functions. No new optional field on an existing table. One list of allowed values grows: a `postReviews` row can now say `undone`. No new scheduled job and no new env names. All additive, no migration |
| Frontend | Venom Media only: Review queue, Review post, Calendar, My posts, the notes on New post, the bell and the notification choices in Settings. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Review queue** (`/review`, Reviewers and Admins): posts waiting for review, longest waiting first, all of them or one subteam's. Approve, Request changes and Reject on each. Up to 20 posts can be approved together. Request changes and Reject are one post at a time.
- **Review post** (`/review/…`): the copy the author sent, with its pictures or video, texts, planned time, event and tags, the warnings, and earlier decisions.
- **Calendar** (`/calendar`): posts and events by week, month or list, in Central time, with a status filter, counts and the next event. With the filter on Draft or Needs changes it says that only your own show here. The month has a key to its marks.
- **My posts:** two groups, "To do" (drafts and returned posts) and "Submitted". A returned post shows what the Reviewer wrote and "Fix this". A rejected post shows "Rejected".
- **Bell:** notices inside the app. **Settings:** which notices a person gets.
- Code:
  - Functions: `convex/media/review.ts`, `calendar.ts` and `notifications.ts`, and new ones in `convex/media/posts.ts`. Shared helpers in `convex/media/events.ts`.
  - Screens: `apps/media/src/review/`, `calendar/`, `bell/` and `routes/`.

## Changed after the persona round
Screens and words only; the server is as it was.
- **Calendar:** says that only your own drafts, or only your own posts that need changes, show under those filters. When events show and posts don't, one short line replaces the large empty block. The Status arrow has more room, and longer choices are no longer cut off on phones.
- **Review queue:** after the subteam filter changes, the preview shows only a post from the chosen list, or nothing. Undo pressed after a filter change no longer opens a post of another subteam. On a wide screen the bar with the chosen posts stays under the page header, and the preview's title stays below the header at the end of the list.
- **Words:** the message after Request changes names the post. A rejected post reads "Rejected" on Review post. "2 flagged" is now "2 with a warning". The reason box for your own post has its own hint. A returned post says "send it for review", as its button does.
- **My posts on the phone:** the round + button stays while a post needs changes, without the gold.
- **Bell:** a "rejected" notice opens the rejected post.

## How it works
Deciding:
- What is approved is the copy kept when the post was sent, never a later edit. If the post was sent again since the screen was opened, the decision is refused.
- Nobody decides on their own post, except that a Coach may approve their own, one at a time, with a reason. The reason is written to the audit record. On the Media screens only Admins and that Coach see it.
- Request changes needs a note. Reject takes a note if wanted, and cancels the post for good.
- A warning does not stop an approval, except a file that isn't ready. The warnings: the planned time has passed; "today", "tomorrow" or "in 9 days" is no longer true, or counts to an event that is canceled or deleted; a finished graphic counts days from another day; a file can't be found in the Team Shared Drive; a file isn't ready; the queue could not check every picture inside graphics (the post's own page checks them all).
- A person can undo their own decision for 10 seconds, while nothing else has happened to the post. The post waits for review again and Reviewers are told again. The `postReviews` rows are only ever added to. The decisions that still stand are kept in `postDecisions`.

Who sees what:
- Only its author can open a post as it stands. Reviewers read the sent copy. Before this release Reviewers and Admins could open other people's posts.
- A Reviewer can play a post's video while the sent copy is the current one. The address works for up to 14 minutes, and anyone who has it in that time can open the video.
- A Student never gets a post, or a note, about an event they may not see, also as a Reviewer.
- On the calendar a person sees their own posts (not canceled ones) and other people's from "In review" on. An Editor sees only the title, type, platforms, time and status of other people's posts, and can't open them. Other people's drafts and returned posts are not on it, and the screen says so under those two filters. A post with no planned time is not on the calendar.

Calendar and bell:
- Phones open the calendar on the list, desktops on the week.
- Reviewers and Admins are told when a post is sent. The notice goes away once the post is decided. The author is told of a decision, and the notice goes away if it is undone.
- Choices: "Posts to review" (Reviewers and Admins), "Decisions on my posts" and "Posts that failed". All are on until turned off. No push and no email.
- Review keys: J and K move, A approves, R asks for changes, Z undoes, ? lists them. They can be turned off on that device.

## Limits
- A person can make 600 decisions in an hour, counted by post. Undo is not counted.
- An author can have 30 posts in review. This is checked when a draft or a returned post is sent. Sending an approved post again, or undoing a decision, is not checked and can put an author above 30.
- One calendar request returns the earliest 100 posts of its range, at most 62 days. When some are left out the screen says so.
- One bulk approval: 20 posts. A note or a reason: 1,000 characters.
- The bell counts up to 100 unread notices.

## What the owner should know
- **Accepted leak.** A Student with a Media role can work out that posts are hidden from them. From a short page of the Review queue (Student Reviewers): that a hidden post exists, roughly when it was sent, and its subteam. From the calendar, when a range holds more than 100 posts: how many are hidden and roughly when they are planned or scheduled. Never the title, author or id. Recorded in `docs/SENSITIVE_PATHS.md`.
- **Nothing is published yet.** An approved post stays "Approved". Nothing schedules it or sends it to Instagram or Facebook.
- **What cannot be proved before publishing exists (M9):**
  - Posts being scheduled, publishing, published, partly published or failed. No screen or function puts a post in these states yet.
  - The "published", "partly published" and "failed" notices. The function that writes them exists and nothing calls it, so the "Posts that failed" choice has nothing to turn off yet.
  - The warnings against the real posting time. They compare with the planned time, or with now.
- "Try again" and "Ask to try again" for a failed post are not built.
- **Deferred to M9:**
  - A place where Reviewers find approved posts with no date. Today such a post leaves the queue and is not on the calendar; a Reviewer reaches it only through a link, such as a notice in the bell.
  - Undo after leaving the screen. Today the Undo message ends there.
- **Not proven:** that a video still plays after its 15-minute link has expired. It played again just after that time, but the 5-second test clip may have been held by the browser.
- Old notices, decisions and sent copies are not cleaned up. `docs/DECISIONS.md` records the storage exception and what of it is built; the cleanup job belongs to M9.
- New posts by a Student store the subteam under its current name.

## Not changed
- Venom Status and VenomTime behavior and sign-in.
- No DNS change, no new env names, no new scheduled job and no new package.
- Nothing is published to Instagram or Facebook, and nothing in Drive is changed.

## Production impact
- **New tables:**
  - `postDecisions`: indexes `by_postId_and_decision_and_at` and `by_reviewId`.
  - `mediaNotifications`: indexes `by_userId_and_createdAt`, `by_userId_and_readAt_and_createdAt`, `by_postId_and_userId_and_kind`, `by_postId_and_kind` and `by_postId_and_userId_and_runKey`.
  - `mediaNotificationPrefs`: index `by_userId`.
- **New indexes on existing tables:**
  - `posts`: `by_status_and_submittedAt`, `by_status_and_authorTeamLabel_and_submittedAt`, `by_status_and_scheduledAt_and_plannedAt` and `by_authorId_and_status_and_scheduledAt_and_plannedAt`.
  - `postReviews`: `by_postId_and_decision_and_at`.
- **New functions,** 14 (13 public and 1 internal), none removed:
  - `media/review`: `queue`, `get`, `approve`, `requestChanges`, `reject`, `undo`.
  - `media/calendar`: `range`.
  - `media/notifications`: `mine`, `unreadCount`, `markRead`, `preferences`, `setPreference`.
  - `media/posts`: `videoPreview`, and `previewKey` (internal).
- **Changed:** `media/posts.get` answers only the author. `get` and `listMine` also return what the Reviewer wrote.
- **Env names:** none new. **Scheduled jobs:** none new. **Migration:** none.
- Video playback uses the video storage settings that M4a added.

## Tests and reviews

| Check | Result |
| --- | --- |
| App tests, before main (`06ae9f7`) was merged in | `bun run check:media`: 1,000 passed in 53 files |
| Server and access tests, before main (`06ae9f7`) was merged in | `bunx vitest run convex/media convex/lib/media convex/mediaMatrix.test.ts convex/mediaAccessPolicy.test.ts src/lib/media-access`: 2,048 passed in 23 files |
| Lint, type checks and Media build, before main (`06ae9f7`) was merged in | Passed: `bun run typecheck`, and `bun run check:media` (Media lint, tests and build) |
| GitHub `check` on the final head `ebfcccc` | Passed (6 minutes 39 seconds) |
| GitHub `check` on merged main | Not checked |
| Live run on development (real build) | No run of a production build is recorded here. The persona round used the development server |
| Persona round (C3) | Dec 31, 2026 at `331f58e`: Student (two visits), Mentor and Coach. High 1. See below |

Persona round findings:
- **High 1, fixed** (Mentor): the calendar showed "No posts" for a Student's returned post under "Needs changes" and did not say why.
- **Medium, fixed:** the preview kept another subteam's post after a filter change, and the Request changes message named no post (Mentor). The + button left My posts, and the "rejected" notice did not open the post (Student). The approve bar scrolled out of view (Coach).
- **Medium, deferred to M9** (Coach): no place for approved posts with no date, and Undo ends on leaving the screen.
- **Medium, not changed** (Student, first visit): adding media can take about 30 seconds while the screen says "Saved", and two Stories both read "Untitled Story".
- **Low:** fixed the empty block on the calendar, the Status arrow, the month key, "Canceled" on a rejected post, the send-again sentence, "flagged" and the reason hint. The others are as they were.
- **Re-check** by the Mentor on Jan 1, 2027 at `c504761`: all five points fixed (the High, the filter preview, the message, the approve bar, the calendar at 390 px). One new Medium, the preview title under the header at the end of the queue, fixed since. One new Low, left: the calendar's counts stay totals for all statuses while a status filter is on.

- **Correctness (Opus),** two passes: no High. All Medium findings fixed.
- **Security (Opus Reviewer),** two passes: no High. Every finding fixed or accepted (see "Accepted leak"). The last re-check passed.
- **Wording and ease of use (Sonnet):** one High, fixed, and its re-check passed. All Medium findings fixed.

## Deploy receipt
All times are January 1, 2027, in UTC (Central is UTC minus 6 hours).
- **PR and merge time:** #195, merged at 21:35:17.
- **Merge commit:** `55d2bfb58c2431b2dba35936d2de0ad6503bea56`.
- **Final head:** `ebfcccc25583098662d08af28cb22bc8e09ce889`.
- **Before the deploy (main and production):** main was `06ae9f7` (#204, another session's release), which that session had already deployed to production at about 21:09. Production had 867 functions, so only M7 and M8 went out. `wt-release` was clean, on main and equal to `origin/main`; `bun install --frozen-lockfile` made no changes; Convex 1.48.0.
- **Deployment and deploy time:** production `amicable-eel-413`, 21:36:11 to 21:36:59, exit 0.
- **Dry run result:** target `amicable-eel-413`; 13 new indexes, none deleted; no component change; schema validation complete; the usual blank Node line.
- **Functions before and after:** 867 to 881: 14 added (13 public, 1 internal), none removed.
- **Indexes added and removed:** the 13 indexes of the dry run were added; none removed.
- **Settings and jobs:** 25 setting names before and after, none starting with `MEDIA` or `META`. No new scheduled job and no new setting.
- **Production log checked until:** 21:43 (after M8's deploy too): no failures after the deploys.
- **Sites and sign-in checked:** the site builds of `55d2bfb` succeeded (VenomTime 21:36:02, Venom Status 21:37:28). After both releases, students.team8044.org and timeclock.team8044.org answered 200. Sign-in was not checked.
- **Not checked:** a signed-in look at either live site, and the Convex dashboard. `apps/media` has no public site before M11.

## Rollback
Revert the merge commit on main and redeploy main from `wt-release`.
- **Undone:** the new functions and screens. Reviewers and Admins can open other people's posts again.
- **Not undone:** decisions, notices and choices stay stored and unused. Posts keep the status they had.
- The older schema does not list the three new tables, so their rows should not block the redeploy. It also does not allow `undone` in `postReviews`, so one such row would block it. This was not tried.
- In production there would be no such rows while Media sign-in is off.

## Decisions I made
For the owner to overrule.
- A Student Reviewer never gets a post, or a note, about an event they may not see.
- Only its author can open a post as it stands. Reviewers read the sent copy.
- The leak described above is accepted.
- The reason a Coach gives for approving their own post is shown only to Admins and to that Coach.
- Limits: 600 decisions an hour for each person, 30 posts in review for each author, 100 posts in one calendar range (see "Limits").
- `postReviews` stays append-only, and the decisions that stand are kept in `postDecisions`, so Undo leaves the record whole.
- The note is optional for Reject and required for Request changes.
- "Published" notices have no off switch, and there is no weekly events choice.
- The Undo message ends when the person leaves the screen.
- Phones open the calendar on the list, desktops on the week.
- While a post on My posts needs changes, "Fix this" on the first one is the one gold button: New post and the phone's round + button stay, without the gold.
- The calendar still shows drafts and returned posts to their author only. The screen now says so.
- A Reviewer has no list of approved posts with no date until M9.
- Not built here: a new post straight from an event, an Edit button on Review post, and the cleanup job (M9).
