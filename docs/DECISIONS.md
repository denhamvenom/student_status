# Project decisions

Read this before changing parent linking, consent/PDF, finance, rooms/waitlists or retention. These are carried-forward owner decisions, not claims that every operational safeguard is complete.

## Parent linking

- Invitations are seven-day, single-use, and tied to the matching email.
- Require explicit good-faith parent/legal-guardian relationship and authority attestation. Email control does not independently prove guardianship or sign consent.
- Preserve inbox privacy, the one-hour resend guard and revocation/access checks.

## Product name

- October 25 owner decision: the app shown to people is **Venom Status** (was Student Status): page titles, sign-in, About/Privacy/Terms, emails, PDF metadata and messages. Infrastructure names (GitHub repository `student_status`, Convex project, Cloudflare Workers, domains, code identifiers and internal docs) are unchanged unless the owner asks separately. A production `PARENT_INVITE_EMAIL_FROM` value, if set, overrides the default sender name and must be updated there.

## Developer sign-in

- October 25 owner decision: the development deployment (`third-bandicoot-18`) offers a developer sign-in so the owner and Claude can test every role without Google. It signs in only to fixed fictional accounts on the reserved `developer.example.invalid` domain: Coach, Mentor, Travel Lead, Parent, Parent with staff access, and Student (a seventh, Travel Lead with Money editing access, was added November 9). It never signs in, creates, links or changes a real account.
- November 9, 2026 owner decision: a seventh fictional account, Travel Lead with Money editing access, is added for testing fees and payments. It is development only and has the same guards as the others; it has no Health export access.
- It works only when all of these hold: the backend is the hard-coded development URL, the server switch `DEVELOPER_SIGN_IN_ENABLED=true` is set, and the request carries the server-held `DEVELOPER_SIGN_IN_KEY`. Reserved-domain sessions are refused whenever those conditions stop holding. The sign-in panel exists only in local development builds; the production build fails if any of it is bundled.
- Never set the switch or key on production. Fictional accounts and their family links hold synthetic data only. Real Google and parent-email sign-in still need a human check before releases that touch authentication.

## Consent/PDF

- Require completed Student setup and a Parent-confirmed structured profile before the approved populated PDF workflow.
- Preserve the exact reviewed/signed artifacts, acknowledgment and typed verified name.
- Preserve the approved original one-page design, lossless continuation for genuine overflow and all historical receipts.
- Active OTC/Medication Choices are superseded; do not introduce a new workflow for them.
- October 25 owner decision: the permission form is not in use yet, so its PDF wording may change. Approved: "Reference code" (not "Reviewed PDF SHA-256"), "TEST SIGNATURE (FICTIONAL)" and "How it was signed" on the signature page, "Medications" (not "Prescriptions"), "Information unavailable", "PERMISSION FORM - CONTINUATION", and a footer showing only the form version (no internal IDs). The title "Field Trip Permission & Medical Release" stays.
- October 22 owner decision: real PDF signing is deferred until the owner is ready. Do not enable it without a later explicit instruction; preserve approved wording and existing evidence. This decision does not assert or change the current production flag; check that setting when signing work resumes.

## Finance

- Use integer cents, preserve personal-payment/fundraising source lineage and retain append-only evidence.
- An internal withdrawal return is not a cash payout. Cancel unpaid extras; keep unpaid main debt unless explicitly cancelled; reallocate returned funds away from the withdrawn event.
- Fundraising credits cannot be paid to a family.
- Coach-reviewed departing personal funds may move to team with explicit source, amount, reason and audit. A separate family authorization is not required; archival/season close never sweeps funds automatically.
- November 9, 2026 owner decisions (usability audit, branch `feat/usability-audit`, not yet released):
  - **Edit payment.** A Coach, or a Travel Lead with Money editing access (checked on the server), can edit a recorded payment's amount, method, check/receipt number or student, with a required reason. The original is never overwritten. An amount change is a recorded correction re-applied in fee order. Moving a payment to another student zeroes the original and records it on the new student. Setting the amount to $0 undoes a mistaken payment. Every edit keeps who, when, why, before and after, and shows in Recent changes. Carried-over payments and payments already moved can't be edited. A move records the payment on the new student only after the original is corrected to $0, in the same step. If an edit stops partway, the payment shows that it stopped, with Try again and Cancel this move (Cancel this edit when the student isn't changing) for a Coach or a Travel Lead with Money editing access. Cancelling needs a reason. It keeps the payment at its original amount on the original student, puts any money already released back on that student's fees in order, and unlocks the account. The cancel shows in the payment's changes and Recent changes with who, when and why. Each edit adds one line in Recent changes per student it touches.
  - **Overpayment check.** Recording a payment asks for confirmation when it would leave a student $1,000 or more over Balance due. Cash payments and cash money returned need no check/receipt number.
  - **Fee payment order.** A new fee with no payment order goes after the existing fees.
- Special family refund requests require separate review.
- Available same-season fundraising transfers require Coach authority or Travel Lead plus the finance grant.
- If original award credits are insufficient, hold a proposed reduction; do not silently create debt or claw credits back.
- **Team money on fundraisers (December 3, 2026).** Money from sponsors, mentors or others that belongs to the team and never to a student is recorded on the fundraiser as lines (a name of 1 to 100 characters, an amount above $0 and an optional note; no payment records). It counts in the fundraiser's Raised and Team share, with the breakdown "Includes $X of team money". Coaches and Travel Leads see it; Mentors, Students and Parents never do. A Coach, a Travel Lead with Money editing, or an assistant key (always with the Coach's approval) can add (in the app the reason is optional and defaults to "Added: {name}"; the assistant must give one, and its lines show the key's name in the history); only a Coach or a Travel Lead with Money editing can remove or correct, with a reason of at least 8 characters, and the line stays in the history (a correction is a removal plus a new line). Not allowed on a closed fundraiser, or while amounts are posting or need review. It never changes student balances, the ledger, fee payments or the per-student totals. The Money spreadsheet has its own Team money section and total; the student tables are unchanged.

## Rooms/waitlists

- Waitlists are chronological and manually promoted.
- Student room groups stop at four. A fifth occupant requires an explicit adult exception and reason; never six or mixed categories.
- The deadline blocks student room/group/invitation changes; supported adult corrections remain audited.
- A genuine reenrollment receives a new waitlist position.

## Events and roster

- October 23 owner decision: past events move into a staff-only archive. Students and Parents lose event access, including old links, room/travel/withdrawal views and permission receipts covering archived events. Event-specific unfinished requirements leave their views. Preserve participation, attendance, signed evidence, charges, payments and balances; archival never cancels money owed. Coaches and Travel Leads can read archived events from current and previous seasons.

- Only a linked Parent or Coach sets independent travel; Students, including adult Students, cannot set it. A Student without a linked Parent asks the Coach. The flag alone does not prove who set it; use available audit evidence.
- Travel Leads can create events and review join requests. They may set event fees in New event without a finance-edit grant; confirmed participation triggers charges. Team codes, parent invitation control and access revocation remain Coach-only; Travel Lead roster presentation stays read-only.
- A confirmed Student may leave a Whole Team event immediately after confirmation. Release participation/room placement, preserve a durable in-app Coach notice and keep any nonzero-fee disposition in the normal review path. Coach dismisses notices; Travel Leads may read them. Re-enrollment/reactivation does not silently restore an earlier withdrawal. No email/text notification is implied.
- November 6, 2026 owner decision: a Student's event withdrawal takes effect immediately, with no Coach/Travel Lead review, when no money and no logistics commitment is involved: no event fee, no event charge owed or paid, no room membership or room request, no confirmed team-transport seat (team transport on and not independent travel), and no other request in review. Whole Team events are excluded: leaving one uses the Whole Team leave path with its Coach notice. Shift signups are cleared, not treated as commitments. The withdrawal is still recorded as an approved request (full, $0) with an `autoWithdraw` audit entry and no Coach review digest; re-enrollment still needs a Coach. Anything else keeps the normal review path.
- November 6, 2026 owner decisions (withdrawal follow-up): (A) a withdrawal from any Coach-assigned event always goes to Coach/Travel Lead review, even when free. (B) A Coach can "Put back on event" a withdrawn student from the event's Signups and capacity section (a Travel Lead too, but only for events a Coach did not assign); it needs the current season, an active event and student, finished enrollment and an open place. It is an explicit action: the approved withdrawal is kept and marked reinstated (who and when), the student returns as Signed up, money moved by a reviewed withdrawal is not reversed (the Coach is warned), rooms and shifts are not restored, and an audit entry is written. Re-enrollment checks (student signup, Whole Team and subteam auto-enrollment, Home open signups) ignore reinstated withdrawals. (C) A Student, never a Parent, can undo their own automatic withdrawal until the event starts, while the event is still current, not archived or canceled, not Coach-assigned, finished enrolling and has an open place; they return to their earlier status (a Waitlisted student rejoins at the end of the waitlist; nobody moves up), rooms and shifts are not restored, and a Coach-reviewed withdrawal can't be undone this way.
- November 7, 2026 owner decision: the automatic "Put back" fee rule is deferred. For now, Put back on event (Coach/Travel Lead) and a Student's Undo never add, restore or change a charge or ledger entry; money stays exactly as the withdrawal decision left it, and the audit entry records that no charge was changed. The Put back control and its success message tell the Coach or Travel Lead to check the student's charges for the event and add the fee by hand with the existing charge tools if the student should pay. The rule for a returning student's fee is in [BACKLOG.md](BACKLOG.md#product).
- December 1, 2026 owner decision (Edit students on a "Specific students" event): a Coach, never a Travel Lead, may remove a student from a required "Specific students" event with Edit students even when the student has a fee, payment or permission form for that event.
  - Money: the student no longer owes that event's fee. It goes through the existing withdrawal path as a Coach-started full withdrawal with unpaid fees canceled.
  - Money already applied to that fee goes back to the student's account and is applied to their other open fees automatically. Anything left stays in the account for the Coach's season-end decision.
  - Permission forms stay on record untouched.
  - The money part finishes in the background, a few seconds later. Until then the student shows as "Being removed"; the signup ends when it finishes, as for any approved withdrawal.
  - The student and Parents get "Removed from {event}", not "Withdrawal approved".
  - Still blocked: a student with a withdrawal request on record (pending ones are decided on Withdrawal requests); Travel Leads; optional events.
  - Repeating meetings: a "This and all future meetings" change is refused before anything is written when a removed student has fees on more than one of the affected meetings. The Coach removes them one meeting at a time with "This meeting only".
  - A change is also refused, with nothing written, while that student's money is still being updated.
- Travel Team means students selected by mentors/Coaches through an application for out-of-state and local travel. It is distinct from Travel Lead and the event's team-transport requirement.
- Canonical subteams are Build, Electrical, Machining, Programming and Business/Media. No Unassigned choice is offered; existing missing assignments stay missing. The owner deferred stored conversion: Mechanical maps to Build; Business, Outreach and superseded Business and Media map to Business/Media only through reviewed, authorized migration.

## Setup and FIRST

- Students and linked Parents share profile/birth-date values within existing role boundaries; Students gain no access to Parent medical fields. Preserve initial Student subteam selection, Coach corrections and legacy assignments.
- Completed shared information is reused for a second Parent; personal account answers remain scoped. Save/resume and multi-child selection must not overwrite another child's profile.
- FIRST verification is once per student/season and requires both team acceptance and Consent & Release to be Coach-verified. Self-report does not clear readiness; reopening needs a reason and blocks Competitions again. New seasons start unverified; legacy event completions do not silently count as season-wide verification.
- FIRST invitation/reporting follows age/birthday eligibility: do not direct minors to adult self-report. All Competitions inherit the season-wide status; Outreach/Team and historical evidence are preserved.

## Admin contact

- Admin contact (owner decision October 25): Coach-only setup errors offer Contact admin; requests are recorded and emailed to admin@team8044.org; no student data.

## Redesign dashboards

- October 25 owner decisions for the planned redesign. Mentors keep Profile as their landing page until the redesign, which gives them a small dashboard. A Parent with staff access who has switched to Mentor or Travel Lead sees a "{Student's name} needs you" badge when Parent-side items are waiting (needs a new query). Parents see signups as view-only ("{Student's name} can sign up until…"); only the student signs up or withdraws, which keeps that responsibility with the student.
- October 26–27 owner decisions for Student Home (Claude Design "Student Home — chosen direction", October 26). The design's colors replace the old palette on Student screens first; other roles follow in their own redesigns. Phone and desktop light artboards differ and are kept as drawn; only small text that missed WCAG AA is adjusted. Brand: logo mark and "VENOM STATUS".
- Student Home tiles: Highlights (the swipeable card stack at the top), Open signups, What's left, Balance due and Participation. No Parents tile and no Your events tile.
- Highlights (named October 27) leads with the most important things to do, at most three cards, in this order: Invite a parent (while none is connected; parent-side reminders fold into it), FIRST registration (remind your parent, or finish it yourself at 18+), an overdue fee (past the event start until fee due dates exist), a permission form your parent has not completed, other event forms you complete, then Room choice. Within a type the soonest due comes first; urgent styling only when overdue or due within 7 days. Everything stays in What's left too. After the to-do cards come up to five pinned announcements from a Coach or Travel Lead (newest pin first, optional show-until date), then the countdown: Kickoff before kickoff, the next Competition after it, in days and then hours inside 48 hours.
- Signing up from Home opens a sheet with the fee, spots left (counts only, never names) and what happens next. "Fundraise" replaces "Pay now" on Home and opens the fundraiser section of Money; the Money page's fundraiser card keeps "Pay Now" (October 27: same link).
- Participation rings: Meetings counts held meetings this season (from August, excluding Outreach) and resets with a new season; Outreach is attended of held this season; Build hours is clocked time at Build meetings from kickoff, against a per-season target a Coach sets on the Season page.

## Event audiences and recurring meetings

November 2026 sprint decisions (released November 4, 2026; behavior in [EVENT_AUDIENCES_AND_SERIES.md](EVENT_AUDIENCES_AND_SERIES.md)).

- **One native Google series per app series.** An app series on Team Calendar is one Google recurring master (RRULE), not one Google event per meeting. Single-meeting edits become instance exceptions.
- **"This and all future" always splits.** Editing or cancelling from a meeting onward ends the old series the day before and moves later meetings into a new series; it never rewrites earlier meetings. It is refused if Timeclock attendance exists on or after the chosen meeting.
- **Tuesday meetings adopt the existing Google series.** A Coach imports the existing Tuesday "Team Meeting" Google series instead of creating an app-owned one; meetings link to the existing Google instance IDs that Timeclock already uses, so Tuesday attendance history stays attached. Import makes no Google write and sends no notifications. The duplicate guard refuses an overlapping app series. The empty `attendanceMeetings` table stays unused.
- **Virtual events never need permission forms.** Virtual events also have no overnight, rooming or travel (server-enforced).
- **Mandatory group events are Coach-only.** Only a Coach can create or edit a required Everyone (Whole Team) or required Subteams event or series; Travel Leads can create optional events and required events for specific students.
- **Location wording stays "Virtual (Discord)".**
- **Season end is May 31.** The `+ Team meeting` fast path defaults a repeating meeting to end on the next May 31 (`seasonEndDate`).
- **Family event projection.** Students and Parents receive events only through the minimized family projection (`familyEvent` in `convex/lib/eventProjection.ts`); fields not meant for families are never returned to them.
- **Travel Lead canonical rule.** Travel Lead authority means `role === "coach"` or (`role === "mentor"` and `travelLead`), evaluated on the session-resolved viewer (a Parent acts as a Travel Lead only in a session where that granted staff role is selected). A `travelLead` flag on any other account grants nothing. New code uses this rule; older loose checks are listed for tightening in HANDOFF.md.
- **Mentor invitations on Coach-only events (current policy).** A Travel Lead can add or remove Mentor invitations on any current event, including Coach-only required events; revisit only if the owner asks (KNOWN_GAPS).

## Mentor Home and Mentor meetings

November 6–7, 2026 owner decisions (release candidate `feat/mentor-home`, not yet released; behavior in [EVENT_AUDIENCES_AND_SERIES.md](EVENT_AUDIENCES_AND_SERIES.md)).

- **All Mentors can create Team meetings** (November 6). Every Mentor, not only Travel Leads, can create one-time or repeating Team meetings, always optional: Everyone (open signup), Subteams, specific students or Mentors only. No required audiences, fees, travel, overnight, rooms, permission forms, Team Calendar or other event types; at most 12 hours long. Only the creator edits or cancels a Mentor meeting; Mentors cannot change events a Coach or Travel Lead created.
- **Mentor self sign-up** (November 6). A Mentor can sign up for any upcoming current-season event of any type, except an event for specific subteams that include none of the Mentor's subteams. Fees, travel, overnight, rooming and permission forms do not make an event invite-only. The only questions are "Can you drive students?" (events with travel) and "Do you need a hotel room?" (overnight events). For a repeating series the Mentor chooses every meeting, just this one, or the next N meetings, and can skip one meeting or leave the series.
- **Parents with a Mentor or Travel Lead grant are Mentors first, Parents second** (November 6). They get Mentor Home, meetings, sign-up and Mentor notifications whatever role their session selected; their Parent data access does not widen. A Parent acting as Travel Lead may see Mentors' sign-up answers and counts (supersedes the earlier non-parent-Travel-Lead-only rule for these reads).
- **Separate "Meetings and events" notification category** (November 6). New events a Mentor can sign up for (M4) and activity on meetings a Mentor created (M5) use their own Mentor-only category, on by default, in the 5 PM summary; the Staff setting no longer controls them.
- **Competitions & trips** (November 7). On the Mentor Join list this group holds competitions and overnight trips only; Fundraisers, Outreach and Team meetings stay under Meetings & events even when they involve travel. Competitions and trips are for the whole team, never marked "for your subteam".
- **Team meetings default to one-time and optional** (November 7). `+ Team meeting` starts as a one-time, optional meeting; a Coach can still choose Required or Repeat (a repeating meeting still defaults to end May 31).
- **The `+ Team meeting` sheet stays a single screen** (November 9). Owner decision: it is an approved exception to the step-by-step wizard rule because it is a fast path, and More options opens the full New event wizard.
- **Simplified Mentor Home** (November 7), per the approved mockup: the next event, Who's here now (students of the Mentor's subteams clocked in now) and what needs an answer. Full lists live on the Schedule page (Going, Join, Created by me). Coaches and Travel Leads see who created an event and a "Mentor meeting" tag.

## Usability audit (November 9, 2026)

November 9, 2026 owner decisions from the usability audit (branch `feat/usability-audit`, not merged or released).

- **Ask a Coach.** Signed-in Parents, Students and Mentors can send a short message (topic and message) to coach@team8044.org. The recipient is fixed on the server and Reply-To is the sender. The email includes the sender's name, role, sign-in email and the names of students they already have access to, never health or money data. Limits: 3 per hour and 10 per day per account. Messages are emailed and not kept in app tables; Convex keeps the send record (with the message) for about a week. Coaches and Travel Leads don't see it.
- **Event Readiness** lists only events with requirements to complete (or team transport). Columns that don't apply are hidden. Permission form status shows only while signing is open. Shifts count toward readiness (changed November 10; this replaces the November 9 "shifts are information only" rule): a confirmed student below the event's minimum shifts is not ready, in Event readiness, the Team roster and the Parent and Student views. The page shows each student's signed-up count against the minimum and links to the signups. While signing is paused, an unsigned required form still keeps a student from being ready and keeps the event listed; the response carries only an event-level count for the "not marked ready" note, not a per-student reason. The list reads at most 100 events (25 requirements and 25 charges each), about 5,100 documents against Convex's 32,000 limit.
- **Ask a Coach delivery failures.** The sender sees "Sent" once the message is queued. If the email service later rejects it, or retries run out, the failure is logged (account id and attempt only, never the message or contact details) and the message is not retried further. No status is shown to the sender. Surfacing failures in the app is a possible later change.
- **Sign-in email code step.** It keeps the sign-in email in this browser for up to 15 minutes, never the code. It is cleared on success or Back.
- **Team roster.** Requirements chips: Needs attention, FIRST registration, Permission form (while open), Balance due, Missing profile information. Needs attention (November 10 definition, replacing the November 9 one) means a student who is confirmed for their next event and still has an open item on it: a payment, permission form, FIRST registration, shifts, room choice or another requirement. "Something to know" notes never count, and students who are only pending or waitlisted don't count. Balance due, Permission form and Missing profile information keep their own chips. Bulk select offers Copy reminder (text only, nothing is sent) and Export list.
- **Mentor scope.** Who's here now lists names and clock-in times for the Mentor's subteams only. Join defaults to the Mentor's subteams plus whole-team items, with Show all subteams. Team report defaults to the Mentor's subteams and shows no health, money or contact data. The Mentor Team report shows up to 40 students and says so when the list is cut off. Mentor "New meeting" notices go only for whole-team or the Mentor's-subteam meetings, not specific-students audiences.
- **Google sign-in** always shows the account chooser, and wrong-account screens offer "Use a different Google account".

## Usability audit follow-up (November 10, 2026)

November 10, 2026 owner decisions, implemented on `feat/usability-audit` (not merged or released). Where they conflict with the November 9 lines above, these win.

- **Two kinds of custom event requirement.** "Something to know" is information only: it is never a task and never counts toward ready. "Checked off by a Coach or Travel Lead" is a requirement the staff member marks done (it can have a due date). Students and Parents never check requirements off. Existing requirements default to checked off. The New event and event page wizards ask for the kind first.
- **Shifts count toward readiness.** A confirmed student below the event's minimum shifts is not ready, in Event readiness, the Team roster and the family views. Students pick shifts on the event page; Parents see them but cannot pick for the Student.
- **Parent setup lands on Home.** A Parent with unfinished setup is no longer sent to the setup page. Home shows a "Finish setup" card (and a What's left item) that opens the complete setup wizard there; `/setup` still works as a link. Students still land on setup until their profile is done.
- **Session length stays at 30 days** (owner, November 10). Sign-in sessions end 30 days after sign-in; no change.
- **Recording a payment.** There is no default payment method: the person chooses how it was paid. After recording, "Record another" asks whether the next payment is for the same student or someone else.
- **Season transition.** "Mark all as Returning" sets every listed student not already Returning; each can be changed afterward.
- **Past events un-archives.** An archived event whose end moves into the future is un-archived and returns to the live event lists.
- **Mentor Join order.** Chosen-students items appear after subteam and whole-team items.
- **Inbox Older.** Any notice whose linked event has ended goes under Older.
- **Money reasons.** A reason for a money action needs at least 8 characters everywhere.
- **Record payment** is 3 steps; the note is entered on Review.

## Attendance breakdown

- October 27–28 owner decisions. Required meetings are non-Outreach sessions on Tuesdays before Build Season kickoff and Mondays from kickoff (America/Chicago); they drive Home's ring and are worded "Required meetings". Other meetings are the remaining non-Outreach sessions, listed by date and title when provided.
- Outreach is a calendar title match or the Outreach event flag; Coach and Travel Lead can set it, and an explicit unmark wins over the title. Stored flags let a Coach change what counts later (no UI yet).
- Build hours show on Attendance like Home once Build Season starts, listing every Build day (Attended/Missed, minutes). A Weekday vs Weekend split is kept for Travel Team decisions (Weekend = Saturday + Sunday, Build Season only).
- The earlier-records tables were empty and unused; the earlier records page is removed.

## Team spreadsheets (November 12, 2026)

- The Student roster spreadsheet keeps parent or guardian name, relationship, phone and email and the linked parent accounts. It lives in the General folder, so Coaches and Travel Leads (and anyone the owner shares General with) can see them. This intentionally widens guardian contact access beyond the app's Coach-only roster detail.
- Links to Money spreadsheets show in the app to any Coach or Travel Lead (a Parent acting as Travel Lead included), the same rule as the app's money views, not only to people with Money editing access. Health links stay with Coaches and Travel Leads who have Health export access.
- Sharing model: only the owner and the Venom Status service account are members of the shared drive. Each folder (General, Money, Health, Events) is shared individually with the people who need it. The parent folder (Venom Status Reports) is not shared.
- Events folder: a fourth required folder, **Events**, holds every per-event spreadsheet, because Events will be shared more widely than General. Links to it show to any Coach or Travel Lead, like General. Each event's Fees file is in the Money folder and its Travel emergency file is in the Health folder (owner-confirmed November 12, 2026).
- Season archive (owner decision, November 12, 2026): when a season ends, its spreadsheets move into an Archive folder inside their own folder (General/Archive/<season>, Money/Archive/<season>, Health/Archive/<season>, Events/Archive/<season>), so who can open them never changes. The separate top-level Archive folder is no longer used; the setup wizard no longer asks for it.
- Travel emergency files only for events with team travel, an overnight stay or a required permission form (owner decision, November 12, 2026).
- Event question answers stay in the Events folder; the owner will avoid health questions on event signups (owner decision, November 12, 2026).
- Readiness has no money items. The Adult roster includes Parents, in a separate Parents tab. Attendance shows Build hours (matching the app) and All clocked hours (owner decisions, November 12, 2026).
- Rollout (owner decision, November 12, 2026): deploy to production with `GOOGLE_SHEETS_EXPORT_ENABLED` off; turn updates on only after the owner confirms the sharing of the General, Money, Health and Events folders.
- Drive files and their version history are part of the yearly retention review (see Retention).

## Brand alignment (November 30, 2026)

Owner decisions; design in [BRAND_ALIGNMENT.md](design/BRAND_ALIGNMENT.md). Branch `feat/brand-alignment`, not yet released.

- Venom Status and VenomTime share the VenomFab look: dark `#0b0d10` page, `#111419` cards, `#292f38` borders in dark mode; theme choices (light, dark, system) and the default (system) are unchanged.
- Purple (`#7650b7`) is the primary, selected and focus color. Gold `#f2c94c` is reserved for the wordmark suffix, warnings and counts; it is no longer used for buttons, links, current navigation or focus rings. In dark mode, links are light purple (`#c3aef2`).
- Headings use Nasalization. It is not used for money, tables, buttons, chips, labels, small text or PDFs. Canaith and Anton are removed.
- Wordmark: **VenomStatus** and **VenomTime** appear only in app headers and as installed-app names; everywhere else it is "Venom Status" (see LANGUAGE.md). The Timeclock app is shown to people as **VenomTime**; folder, package, Worker, function, table and storage names keep "timeclock".
- The Student shell uses the dark bar instead of the purple gradient (replaces the October 26-27 gradient header; the light lavender surfaces stay). Sign-in and public pages get a dark brand band so the gold suffix never sits on white.
- In Venom Status the avatar menu holds Dark mode and Sign out ("Account menu"). VenomTime has no avatar menu: it is a shared device, so it keeps its own dark-mode switch and PIN sign-out.
- Body font is `Helvetica, Arial, "Segoe UI", system-ui, sans-serif`. "Helvetica Neue" is left out: it rendered wide on a team Windows machine, and the VenomFab font files are not licensed for our apps.
- VenomTime gets a web manifest (name and short name "VenomTime", theme and background `#0b0d10`) and the page title "VenomTime". This overrides the brief's section 5, which said to add none. Venom Status installs as "VenomStatus".
- Not changed: strings returned from `convex/` that say "Timeclock" wait for a backend sync decided by the integration owner.

## Bulk adult invitations (November 30, 2026)

Owner decisions; branch `feat/bulk-adult-invites`, not yet released. Behavior lives in `convex/adultBulkInvites.ts`, `convex/lib/adultInvitations.ts` and `shared/adult-invite-rows.ts`.

- **Coach-only, Mentor and Travel Lead only.** A Coach can invite many adults from a CSV on Users & Roles. The file can invite only Mentors and Travel Leads; Coaches are still invited one at a time with the existing form, and a Coach row is refused with a clear message. The server decides every rule again; the page's review is only a preview.
- **Columns.** Name, Email, Role (Mentor or Travel Lead), Money editing (Yes or No), Health export (Yes or No). Money editing access and Health export access are for Travel Leads only: a row that asks for them without Travel Lead is flagged for fixing, never changed silently. Headings, case, spacing and Yes/No words are read forgivingly; a byte order mark, CRLF and Windows-1252 files work.
- **Name.** The Name is stored on the invitation, shown in the pending list and used in the email greeting. A name is plain text only: no control, bidirectional or other invisible characters (zero-width joiners and non-joiners are allowed, for Persian and Indic names), no web or email addresses, at most 100 characters. When the invitation is accepted, the sign-in name wins; the invitation Name is used only when the account has no real name. An email-code sign-in names the account by its address, which counts as no name.
- **Existing people.** An email that already has an account or an open (unexpired) invitation is skipped and shown on the review step; nothing is replaced. An email invited less than an hour ago is skipped too, like the single form's one-hour wait. An expired invitation is replaced, as the single form does. The same email twice in one file is flagged.
- **Template.** A blank template with the heading row and one fictional example row (`example.invalid`). A row with an `@example.invalid` address can never be sent, on the page or on the server.
- **Limits.** At most 50 people per file and 100 invitations per Coach at once, with the allowance refilling gradually (about four an hour, so fully back after a day) rather than resetting at a fixed time (only invitations actually created count; the single form is not counted). Queued emails are spaced 600 ms apart.
- **Safety.** The upload is a step-by-step wizard (choose a file, then review and send). The review lists every Travel Lead and every Money editing access and Health export access grant by name and email before sending. A repeated submit with the same key returns the first result and creates nothing twice. Each invitation writes the same audit entry as a single invitation. A Coach sees the results only of their own uploads.
- **Upload records are deleted after 30 days.** The record of each upload (it holds email addresses, including skipped people) is deleted 30 days after it is created, by a daily cleanup (`purgeOldBatches` in `convex/adultBulkInvites.ts`). After that the results screen says the results are no longer available and points to the Invitations list. The invitations themselves are not affected.

## Assistant keys (December 2, 2026)

Owner decisions for assistant keys (branch `feat/assistant-agent`, not yet released). Behavior lives in `convex/assistantKeys.ts`, `convex/lib/assistant*Ops.ts` and `shared/assistant-keys.ts`.

- **Student data an assistant may receive.** Allowed: names, subteams and groups, event signups, fees, payments and funds, attendance, and FIRST and form status (received or not). Blocked: health details (only whether health information is complete), and phone numbers, emails and home addresses of students, parents, guardians and emergency contacts. Every read builds its answer from an explicit allow-list of fields; nothing from an app query is passed through whole.
- **Never possible with any key:** creating, changing or revoking keys; roles, accounts and sign-in emails; linking parents; season transitions; permanent deletions or purges; signing as a parent or recording a signed or paper permission form (paper slips deferred by the owner); approving requests; Zeffy, Team Calendar or other connection settings; payouts and transfers out of a student's account; editing recorded payments; changing health information.
- **Approval is one narrative question per request**, built by the server from records (never from assistant text), with one Approve and an outline Deny; per-student lines sit behind Show details. Anything the Coach must know (families told, fees created, forms needing a new signature, Team Calendar updated, students not added yet, the reason) is in the question or a one-to-two-line note under it.
- **No "No confirmation" choice.** Keys ask first for every change, or for sensitive changes only. Keys saved earlier with "No confirmation" are read as "Confirm every change"; no migration is needed. Roster changes, new events, event details, canceling an event and Edit students always ask first, because they can add or cancel fees, tell families, void signed forms or update Team Calendar. Changes made right away show in the key's Recent activity.
- **Server switch.** Assistant keys work only where the server setting `ASSISTANT_KEYS_ENABLED` is `true`; otherwise every key, key creation and approval is refused and the page says they are turned off. Any Coach can revoke any key; the owner is told and the revocation is audited.
- **Batch payments.** One request may record up to 50 payments for several students with one approval, each through Record payment's own path with its own retry key.
- **Unusual-use alerts and Pause (December 3, 2026).** Any Coach can Pause and Resume any key on Admin → Assistant keys (audited; the owner is told if someone else did). A paused key is refused on every call (403 `paused`), and its waiting requests stay but cannot be approved until it is resumed. An hourly check tells the owning Coach, at most once per key per kind per day, about many reads (500 in a day), repeated refusals (20 in an hour), many requests for approval (15 in a day) and a first use after 14 quiet days; alerts also show in the key's Recent activity. A key that makes 3 times the reads or refusals level is paused automatically, with a notification saying why. Key lifetimes stay at 30 days, 90 days or 1 year by the owner's choice; they were not shortened.
- **Claude custom connector (December 3, 2026).** Venom Status is also a remote MCP server at `<deployment>.convex.site/mcp`, so Claude on claude.ai, Claude Desktop and Claude Duet can connect by URL (the owner uses a personal Pro plan). Because the form takes only a name and URL, Claude signs in through Venom Status (OAuth 2.1 with automatic registration, S256 PKCE, only Claude's own return address `https://claude.ai/api/mcp/auth_callback`), and the MCP endpoint and sign-in were built together. A Coach approves each connection on the `/connect` screen; non-Coaches are refused. A connection is an assistant key underneath (same scopes, confirmation mode, expiry, pause, alerts, revoke, renew and Recent activity on Admin → Assistant keys); the Coach is told when one is made. Connections default to **60 days** and are renewable; the choices are 30, 60 and 90 days and 1 year (renewing any key may now also choose 60 days). Tools are split into separate look-up (reads only), preview and change tools, plus who-am-I, list and check-request. Sending Venom Status data to Anthropic's cloud through the connector is accepted; the student-data allow-list above still applies (no health details, phone numbers, emails or addresses). Reusing an old sign-in renewal or code disconnects the app and tells the Coach. The endpoint also accepts an assistant key as a bearer value. `ASSISTANT_KEYS_ENABLED` off turns the connector, sign-in and discovery off too. Code: `convex/assistantMcp.ts`, `convex/assistantOAuth.ts`, `convex/assistantOAuthHttp.ts`, `convex/lib/assistantRun.ts`.
- **Connector sign-in refinements (December 3, 2026, after review).** A sign-in renewal sent again within 60 seconds of its first use, while the renewal that replaced it is still unused, is treated as a retry after a lost answer: the unused replacement is voided and a fresh pair is issued, with the same expiry rules. Later reuse, or reuse after the replacement was used, still disconnects the app and tells the Coach. Disconnecting from the app's side (for example removing the connector in Claude) also tells the Coach. A connection request on the `/connect` screen lasts 5 minutes. Renewing a Connected app that is no longer signed in is refused with a plain message to reconnect from Claude, and the app is marked as needing to reconnect. Limits outsiders can reach can't block real sign-ins: /token counts only failed guesses, /authorize is limited per registered app, and registration at the cap of unused apps removes the oldest unused one.

## Retention

- Bulk adult invitation upload records (emails, including skipped people) are deleted automatically 30 days after creation (owner decision, November 30, 2026). Invitations are not affected and keep their own rules. This is separate from the five-year review below.
- Five years runs from the latest archival after reactivation and triggers review, not automatic erasure. Automatic deletion remains unauthorized.
- Review profile/contact/health, attendance, participation, financial history and permission evidence together. Preserve shared Parent/other-student records, Coach-reasoned holds and immutable signing history. An unresolved balance, dispute, safety incident or preservation requirement pauses relevant disposal until a recorded review/release decision.
- DS Robotics Foundation operates Denham Venom Team 8044; admin@team8044.org handles verified requests.
- Keep authorized exports in organization-controlled storage; track required official copies, remove temporary device/download copies after use and include retained exports in the same review/hold process. No automatic export inventory or remote deletion is claimed. Verify requester identity before supported corrections; never rewrite signed evidence.
- Disposal and backup coverage remain unproven; see [Security/Recovery](BACKLOG.md#securityrecovery). Do not certify legal compliance from these notes.
