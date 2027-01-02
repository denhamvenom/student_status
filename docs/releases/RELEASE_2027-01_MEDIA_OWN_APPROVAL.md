# Release 2027-01: Venom Media, approving your own post

**Status: built, not merged (January 1, 2027).** Pull request #210, merge commit `____`. Media sign-in is off in production until M11, so nobody sees this there yet. Branch `feat/media-own-approval`.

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
- When the file of their own post is gone or not ready, the author is told to edit the post and choose another one, not to request changes.
- A Student or Parent with Reviewer access sees, on their own post, "This is your post. Another Reviewer has to review it." and no decision buttons.

Code: `convex/media/review.ts`, `apps/media/src/review/`, `apps/media/src/routes/Review.tsx` and `ReviewPost.tsx`, `apps/media/src/copy.ts`, `apps/media/src/index.css`, and their tests.

## The rule
- A person may approve their own post when their stored account role is Coach or Mentor **and** they have Reviewer or Admin access in Venom Media.
- What is approved is the copy kept when the post was sent, at the revision the screen showed, as for any post.
- The audit record of such an approval says `selfApproved`. It is worked out from who wrote the post and who decided.

## Who can't
- Students, including those with Reviewer access.
- Parents, also with staff access and after switching to Mentor: the stored account role counts, not the role of the session.
- Editors of any role, who can't approve anything.
- Nobody requests changes on or rejects their own post.

## Limits
- No second person has to look at a Coach's or Mentor's own post before it is approved.
- The other limits of the review queue are unchanged: 20 posts in one approval, 600 decisions in an hour, 10 seconds to undo.
- Reasons given for earlier self-approvals stay stored and are shown to Admins and the author, as before.
- Nothing is published yet. An approved post stays "Approved".
- The screen shows the same name as author and approver but has no separate "own post" mark. The stored record has it.

## Validation

| Check | Result |
| --- | --- |
| All Media tests and access rules (`apps/media`, `convex/media*`, `convex/lib/media*`, `src/lib/media-access`) | 79 files, 3199 passed (January 1, 2027, before commit) |
| App tests in `check:media` | 54 files, 1033 passed |
| Lint and type checks | Passed |
| `check:media` | Passed (placeholder Convex address) |
| GitHub `check` | `____` |
| Faults put into the rule one at a time | 20 of 20 made a test fail (14 in the rule, 6 in the later words and access test) |
| Browser and phone | Not tried |

## Reviews
| Review | Result |
| --- | --- |
| Correctness (Opus), on `b6f202f` | 0 High, 0 Medium |
| Security (Opus Reviewer), on `b6f202f` | 0 High, 0 Medium |
| Wording (Sonnet) | 1 High and 1 Medium, about the words on an own post with an unusable file. Both changed here |

## Decisions I made
For the owner to overrule.
- "Select all" also ticks a Coach's or Mentor's own posts, so they can be approved together without opening each one. Posts with a warning stay out.

## Production impact
- No database change. The Convex deploy changes one function's arguments and answers. No Media site is published, so no old client calls it.
- Rolling back means reverting the merge and deploying Convex again. Approvals already made stay approved.
