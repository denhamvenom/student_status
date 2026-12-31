# Release 2026-12-31: Venom Media M7 Review queue and Calendar

**Status: not merged, not deployed ([PR #195](https://github.com/denhamvenom/student_status/pull/195)).** Merging and deploying to production each need the owner's approval. Media sign-in is off in production until M11, so nobody will see this there yet. Branch `feat/media-m7-review`.

Commits on the branch: `701e70a` (server), `186354d` (Review queue and Review post), `501b4cf` (review fixes), `08e2042` (calendar, bell and notification choices), `3f762ff` (review findings), plus `____` (the last round, with this note). Final head: `____`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes: three new tables, 13 new indexes and 14 new functions. No new optional field on an existing table. One list of allowed values grows: a `postReviews` row can now say `undone`. No new scheduled job and no new env names. All additive, no migration |
| Frontend | Venom Media only: Review queue, Review post, Calendar, My posts, the notes on New post, the bell and the notification choices in Settings. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- **Review queue** (`/review`, Reviewers and Admins): posts waiting for review, longest waiting first, all of them or one subteam's. Approve, Request changes and Reject on each. Up to 20 posts can be approved together. Request changes and Reject are one post at a time.
- **Review post** (`/review/…`): the copy the author sent, with its pictures or video, texts, planned time, event and tags, the warnings, and earlier decisions.
- **Calendar** (`/calendar`): posts and events by week, month or list, in Central time, with a status filter, counts and the next event.
- **My posts:** two groups, "To do" (drafts and returned posts) and "Submitted". A returned post shows what the Reviewer wrote and "Fix this". A rejected post shows "Rejected".
- **Bell:** notices inside the app. **Settings:** which notices a person gets.
- Code:
  - Functions: `convex/media/review.ts`, `calendar.ts` and `notifications.ts`, and new ones in `convex/media/posts.ts`. Shared helpers in `convex/media/events.ts`.
  - Screens: `apps/media/src/review/`, `calendar/`, `bell/` and `routes/`.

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
- On the calendar a person sees their own posts (not canceled ones) and other people's from "In review" on. An Editor sees only the title, type, platforms, time and status of other people's posts, and can't open them. A post with no planned time is not on the calendar.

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
| App tests on the final head | ____ |
| Server and access tests on the final head | ____ |
| Lint, type checks and Media build on the final head | ____ |
| GitHub `check` on the final head | ____ |
| GitHub `check` on merged main | ____ |
| Live run on development (real build) | ____ |
| Persona round (C3) | ____ |

- **Correctness (Opus),** two passes: no High. All Medium findings fixed.
- **Security (Opus Reviewer),** two passes: no High. Every finding fixed or accepted (see "Accepted leak"). The last re-check passed.
- **Wording and ease of use (Sonnet):** one High, fixed, and its re-check passed. All Medium findings fixed.

## Deploy receipt
To fill in at release.
- **PR and merge time:** ____
- **Merge commit:** ____
- **Final head:** ____
- **Before the deploy (main and production):** ____
- **Deployment and deploy time:** ____
- **Dry run result:** ____
- **Functions before and after:** ____
- **Indexes added and removed:** ____
- **Settings and jobs:** ____
- **Production log checked until:** ____
- **Sites and sign-in checked:** ____
- **Not checked:** ____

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
- While a post on My posts needs changes, "Fix this" on the first one is the one gold button: New post is quiet, and the phone's round + button is hidden on that screen.
- Not built here: a new post straight from an event, an Edit button on Review post, and the cleanup job (M9).
