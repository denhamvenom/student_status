# Release 2027-01: Venom Media, approving your own post

**Status: built, not merged (January 1, 2027).** Pull request `____`, merge commit `____`. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-own-approval`.

Commits on the branch: `____`. Final head: `____`.

| Item | Value |
| --- | --- |
| Convex deploy | Yes, to be run after the merge: `media/review:approve` no longer takes `selfApprovalReason` and no longer answers `reason_required`. No schema change, no new table, index, function, scheduled job, env name or migration |
| Frontend | Venom Media only: Review queue and Review post. Venom Status and VenomTime are unchanged |

## Scope
What people will see:
- A Coach or Mentor who may review (Reviewer or Admin access) sees the normal **Approve** button on their own post, with the sentence "This is your post. You can approve it yourself or leave it for another Reviewer." The A key and Undo work as for any post.
- In the Review queue their own post can be ticked and approved together with other posts, and "Select all" includes it.
- No reason is asked. The reason box and the "Approve your own post" button are gone.
- Everyone else sees, on their own post, "This is your post. Another Reviewer has to review it." and no decision buttons.

Code: `convex/media/review.ts`, `apps/media/src/review/`, `apps/media/src/routes/Review.tsx` and `ReviewPost.tsx`, `apps/media/src/copy.ts`, `apps/media/src/index.css`, and their tests.

## The rule
- A person may approve their own post when their stored account role is Coach or Mentor **and** they have Reviewer or Admin access in Venom Media.
- What is approved is the copy kept when the post was sent, at the revision the screen showed, as for any post.
- The audit record of such an approval says `selfApproved`. It is worked out from who wrote the post and who decided.

## Who can't
- Students, also as Reviewers.
- Parents, also with staff access and after switching to Mentor: the stored account role counts, not the role of the session.
- Editors of any role, who can't approve anything.
- Nobody requests changes on or rejects their own post.

## Limits
- No second person has to look at a Coach's or Mentor's own post before it is approved.
- The other limits of the review queue are unchanged: 20 posts in one approval, 600 decisions in an hour, 10 seconds to undo.
- Reasons given for earlier self-approvals stay stored and are shown to Admins and the author, as before.
- Nothing is published yet. An approved post stays "Approved".

## Validation

| Check | Result |
| --- | --- |
| Media server tests and access rules (`convex/media`, `mediaMatrix`, `mediaAccessPolicy`, `mediaAccess`) | 19 files, 1664 passed (January 1, 2027, before commit) |
| App tests (`apps/media`) | 54 files, 1025 passed |
| Lint and type checks | Passed |
| `check:media` | Passed (placeholder Convex address) |
| GitHub `check` | `____` |
| Faults put into the rule one at a time | 14 of 14 made a test fail |
| Browser and phone | Not tried |

## Reviews
`____`

## Production impact
- No database change. The Convex deploy changes one function's arguments and answers. No Media site is published, so no old client calls it.
- Rolling back means reverting the merge and deploying Convex again. Approvals already made stay approved.
