Accepted gaps, consult only when asked. Owner decision (October 28, 2026): do not remind at session start.

| Gap | Area | Why accepted | Suggested fix | Date added | Status |
| --- | --- | --- | --- | --- | --- |
| Team attendance CSV export lacks Build weekday/weekend attended/held and Build hours columns. | Attendance breakdown | Export expansion is deferred. | Add the missing Build columns to the team export. | October 28, 2026 | Open |
| No Coach screen to override a session's Required classification; the stored `requiredOverride` field is backend only. | Attendance breakdown | Coach control is deferred. | Add a Coach override control using the existing field. | October 28, 2026 | Open |
| Manual earlier-meetings entry screen remains; `attendanceMeetings` and `attendanceRecords` are empty and unused. | Attendance | Manual entry is deferred. | Build the earlier-meetings entry screen when needed. | October 28, 2026 | Open |
| Staff-profile wizard reappears for Coaches and Travel Leads after every full page load, even after Skip for now. | Staff profile | Pre-existing behavior is accepted for now. | Persist the skip choice across page loads. | October 28, 2026 | Fixed in source November 2026: Skip for now lasts 7 days per account on this device (`src/lib/staff-setup-skip.ts`). |
| Attendance list pages may hold fewer than 10 rows. | Attendance | Short pages are accepted. | Use `isDone` to decide whether to show Show more. | October 28, 2026 | Open |
| Required is decided when a session is processed. | Attendance | Kickoff changes do not automatically reclassify processed sessions. | Run Recalculate attendance after a kickoff change. | October 28, 2026 | Open |
| Attendance breakdown paging, Weekday/Weekend values and team Build columns have not been checked with real data; development has none. | Attendance breakdown | Real-data verification awaits release. | Verify these values and paging after release. | October 28, 2026 | Open |
| The first Student Home hero slide (FIRST registration, Invite a parent) is a tall mostly empty card at all widths; milestone titles truncate at 390px. | Student Home | Design has no compact equivalent. | Design a compact slide and readable milestone titles. | October 28, 2026 | Open |
| Coach Season page overflows at 390px. | Coach Season | Deferred to its redesign, as recorded in HANDOFF. | Fix the narrow layout during that redesign. | October 28, 2026 | Open |
| Mentor Home is an interim stack (next invitations, subteams line, announcements, profile disclosure); the designed Mentor home page is not built. | Mentor Home | Planned for the next sprint (owner, November 4, 2026). | Build the designed Mentor home page, like the Parent and Student homes. | November 3, 2026 | Open |
| A Travel Lead can add or remove Mentor invitations on any current event, including Coach-only required Everyone/Subteams events (`mentorInvites.requireInviter`). | Mentor invitations | Current policy. | If the owner wants it, limit Coach-only events to Coaches. | November 3, 2026 | Open |
| Events list card titles are not links (only View next / meeting links are), and the list has no filters beyond Show canceled. | Events list | Deferred. | Make titles open the event and add type/audience filters. | November 3, 2026 | Open |
| Virtual (Discord) events always save with no permission form; the owner has not decided whether some should require one. | Event setup | Waiting on an owner decision. | Allow an optional permission form if the owner decides so. | November 3, 2026 | Closed November 4, 2026: owner decided virtual events never need permission forms (DECISIONS). |
| About 20 pre-existing server checks accept a stored `travelLead` flag on any role (`coach \|\| travelLead`, or `mentor && !travelLead` when blocking Mentors) instead of the canonical `coach \|\| (mentor && travelLead)`. | Access checks | Pre-existing; new sprint code uses the canonical rule. | Switch each check to the canonical rule with a regression test per area. | November 4, 2026 | Fixed November 8, 2026 by PR #83: one strict rule in `convex/lib/staffRule.ts`. |
| No roster bulk edit; CAD and Leadership cannot be assigned from the roster subteam dropdown. | Roster | Deferred. | Add bulk edit and CAD/Leadership choices to the roster. | November 4, 2026 | Open |
| Student Home wording: the Highlights carousel, FIRST registration and Consent & Release jargon, and open signups shown with a doubled "optional" label. | Student Home | Deferred wording pass. | Plain-language rewrite per LANGUAGE.md; show "optional" once. | November 4, 2026 | Open |
| Full-suite runs time out under load in `feeBulk`, `bulkInvites`, `financeExport`, `wholeTeam` and others; each file passes alone. | Tests | Accepted known issue by the owner (November 4, 2026). | Raise per-test timeouts or split slow fixtures; never weaken assertions. | November 4, 2026 | Open |

## Status annotations (2026-12-17)

These notes annotate the rows above; the rows themselves are unchanged. Row names are the first words of the Gap column.

- "Mentor Home is an interim stack": (Stale as of 2026-12-17: the designed Mentor Home page shipped 2026-11-07, PR #75, `b790a69`; see [receipt](releases/RELEASE_2026-11-07_MENTOR_HOME.md) and DECISIONS.md "Mentor Home and Mentor meetings". The row is not marked Closed here; closing it needs the owner's nod.)
- "Manual earlier-meetings entry screen remains": (Conflict noted 2026-12-17: DECISIONS.md "Attendance breakdown" says the earlier records page is removed. Not resolved here; whether any such screen exists has not been checked. The conflicting line is annotated in DECISIONS.md too.)
- "Attendance breakdown paging, Weekday/Weekend values and team Build columns have not been checked with real data": (Update 2026-12-17: the attendance breakdown was released 2026-10-28, PR #50; see [receipt](releases/RELEASE_2026-10-28_ATTENDANCE_BREAKDOWN.md). No receipt records the real-data check.)
- "Coach Season page overflows at 390px": (Stale as of 2026-12-17: the redesign is no longer recorded in HANDOFF.md, so the pointer in "Why accepted" is dead; the gap itself was not rechecked.)
- "About 20 pre-existing server checks accept a stored `travelLead` flag": (Update 2026-12-17: DECISIONS.md "Event audiences and recurring meetings" still says the loose checks are listed in HANDOFF.md; that sentence is annotated there.)

## Gaps recorded in release receipts (added 2026-12-17)

Gaps that were written only in release receipts. Sources are named so the owner can accept, schedule or drop each one. None was rechecked in code.

| Gap | Area | Source | Status |
| --- | --- | --- | --- |
| In the bulk adult invitations flow, the "already has an account" check is case-sensitive on stored emails; invitation tokens are visible in scheduled-function arguments; long names can clip without hover text. Pre-existing, not changed by that release. | Bulk adult invitations | [receipt](releases/RELEASE_2026-12-01_BULK_ADULT_INVITES.md) | Open (owner to decide) |
| The fail-closed withdrawal reader throws an "Ask a Coach" error when one student has more than 100 withdrawal rows for one event, which can block the Coach signups list or that student's Home. | Withdrawals | [automatic withdrawal receipt](releases/RELEASE_2026-11-06_AUTOMATIC_WITHDRAWAL.md), [withdrawals receipt](releases/RELEASE_2026-11-07_WITHDRAWALS.md) | Open (low) |
| Receipt-recorded limitations: volunteer Phase 2 is not built (overview, spreadsheet tab, assistant look-ups); no Staff Home volunteer pointer; the daylight-saving fall-back hour is not handled for shifts; Parents cannot see signup answers; Mentor drive and hotel answers are not used by Transport or Rooming; there is no Coach team-wide Mentor overview. Volunteer retention is in [BACKLOG.md](BACKLOG.md#product). | Volunteering, signups, Mentor Home | [volunteer receipt](releases/RELEASE_2026-12-16_VOLUNTEER_SIGNUPS.md), [event signups receipt](releases/RELEASE_2026-10-30_EVENT_SIGNUPS.md), [Mentor Home receipt](releases/RELEASE_2026-11-07_MENTOR_HOME.md) | Open (owner chooses which belong here or in the backlog) |
