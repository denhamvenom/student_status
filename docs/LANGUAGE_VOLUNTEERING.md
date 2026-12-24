# Language: volunteering, Parent side

Area file of [LANGUAGE.md](LANGUAGE.md) (global rules, Roles and Terms live there). Parent-facing Volunteering words; the staff side is in [LANGUAGE_VOLUNTEER_STAFF.md](LANGUAGE_VOLUNTEER_STAFF.md).

## Volunteering (December 16)

Parents sign themselves up to help the team; Coaches and Travel Leads post the spots. The screens call it **Help needed**. A list is a Volunteer list (not tied to an event); an event can also carry jobs. Times are always America/Chicago. Strings live in `src/features/volunteer/parent/copy.ts` and `src/features/volunteer/staff/copy.ts`; the backend's own messages (convex/volunteer.ts, convex/volunteerStaff.ts, convex/lib/volunteerSlots.ts) use the same words.

**Spot and slot.** One place in a list or job is a **spot** everywhere. Parents never see the word "slot", "shift" or "signup". Staff screens may say "slot" only in **Families per slot** (a list) and **time slot** (an event job's own time windows), and "spots" for everything else. The backend tables are called slots; that word does not reach people.

### Words used everywhere

| Idea | Use | Avoid |
|---|---|---|
| The Parent's section and the page's name | Help needed | Volunteer hub, Opportunities, Volunteering (as a page name; "Volunteering" is the notification category) |
| The button that takes a spot | Sign up to help | Register, Claim, Book |
| One place in a list or job | spot (see the note above) | shift (that is the student event shift), slot (to Parents), signup |
| Parent's own spots | Your volunteer spots | My signups, Volunteer history |
| How full a spot is (counts only, never names, to Parents) | {n} of {m} filled (for example "1 of 2 filled"); Full | Spots left: 1, Sold out, Waitlist |
| A spot that covers a whole week | Week of {date} (for example "Week of Mon, Jan 12"; the family covers that whole week) | Wk of, Weekly slot |
| A spot on one day, with a time window | {day} · {start} to {end} (for example "Tue, Jan 13 · 4:00 to 6:00 PM"; "10:00 AM to 2:00 PM" when the two ends differ in AM or PM) | 16:00, 4-6pm |
| Cancel a spot | Cancel my spot | Drop, Withdraw (that is for event signups) |
| Cancel is closed (shown on the spot and as the server's refusal) | This spot is less than 48 hours away. To cancel, ask a Coach or Travel Lead. | Cancellation window closed, You can no longer cancel |
| Notification category, in Settings (Parents only; on by default, in the 5 PM summary, not urgent) | Volunteering. Description: New volunteer spots, a reminder the day before, and changes to spots you signed up for. | Volunteer alerts |

Staff-side rows of "Words used everywhere" (Volunteer lists, New volunteer list, Families per slot and the rest) are in [LANGUAGE_VOLUNTEER_STAFF.md](LANGUAGE_VOLUNTEER_STAFF.md).

### Notices

Generic text: the job's title, the day and the place only, never a person's name. Every Parent notice opens Parent Home at its volunteer section (`/#volunteer`). A notice about a Parent's own spot says to see **Your volunteer spots** on Home; only a notice about new spots says **Help needed**.

| Notice | Words | Avoid |
|---|---|---|
| New spots posted (to linked Parents of current students) | Title: New volunteer spots (a list) or Help needed: {event} (an event job). Body: Families can sign up to help: {job title}. Open Help needed to sign up. | Slot, shift, signup |
| The day before (once) | Title: Volunteering tomorrow: {job title}. Body: {day or week} at {place}. See Your volunteer spots on Home. | |
| A spot, a job or a list was removed (only a spot that had not started) | Volunteer spot removed: Your volunteer spot for {job title} on {day} was removed. See Your volunteer spots on Home. Volunteer list removed / Volunteer job removed: The volunteer list {title} was removed, so your spots are canceled. See Your volunteer spots on Home. You are no longer included (a Parent who is still a current Parent, when the event stops including their student or becomes Mentors-only): Your volunteer spot for {job title} on {day} was removed because this event is no longer open to your student. See Your volunteer spots on Home. | Deleted |
| A Coach or Travel Lead added or removed you | You were added to a volunteer spot: A Coach or Travel Lead added you to {job title} on {day}. See Your volunteer spots on Home. Removing uses Volunteer spot removed, "…was removed by a Coach or Travel Lead." | |
| The event was canceled, moved or changed place (volunteers on that event's jobs; none once it has ended) | Canceled: {event}: {event} on {day} is canceled, so your volunteer spot is not needed. See Your volunteer spots on Home. Back on: {event}: {event} is back on for {day} at {time}, and you are still signed up. See Your volunteer spots on Home. Time changed: {event}: {event} is now {day} at {time} at {place}. Your volunteer spots move with it. See Your volunteer spots on Home. Place changed: {event}: {event} is now at {place}. See Your volunteer spots on Home. | |
| The 5 PM summary | Volunteering: new volunteer spots, {n} volunteer reminders, {n} changes to volunteer spots (new spots are never counted, because several posts join into one line). Body: Open Home to see them. | |
| To the person who made the job, or every Coach and Travel Lead when they no longer are one (Staff category; opens the list's page, or the event for an event job) | A Parent canceled: {job title}. A family canceled a volunteer spot for {day}. Open the job to see who is still signed up. Volunteer spots freed: {job title}. {n} volunteer(s) were taken off {job title} because they no longer qualify for it. Open the job to see who is still signed up. | The Parent's name |

### Parent Home: Help needed and Your volunteer spots

| Place | Words | Avoid |
|---|---|---|
| Help needed card | Help needed; The team needs a hand. Pick a job and the days that work for you.; Sign up to help; Sign up to help with {job title} (the button's accessible name); {n} spot open / {n} spots open; {n} week open / {n} weeks open; {n} day open / {n} days open; {n} time open / {n} times open (the count of what is open, by what the job offers); Show all {n} jobs; Show fewer | slot |
| When it can't load | Help needed could not load. Try again. If it keeps happening, contact a Coach.; Try again (this card also shows, in place of the Help needed card, when the check of whether the account may volunteer fails) | |
| Your volunteer spots | Your volunteer spots; Cancel my spot; You can cancel until {when}. ({when} is "Sat, Jan 9 at 4:00 PM"; when the deadline is exactly midnight it says "the end of Fri, Jan 8", the day before, because "12:00 AM" reads like the end of a day but means its start. December 17.); This event was canceled.; A Coach or Travel Lead added you.; Your volunteer spots could not load. Try again. If it keeps happening, contact a Coach. | My signups |
| Cancel dialog | Cancel {what}?; Keep my spot; Yes, cancel my spot; Canceling…; Canceled: {what}.; Your spot was not canceled. Try again. If it keeps happening, contact a Coach.; This spot is less than 48 hours away. To cancel, ask a Coach or Travel Lead. | |

### Parent sign-up steps

A short wizard: choose spots, then check and sign up, then a done screen.

| Place | Words | Avoid |
|---|---|---|
| Every step | Step {n} of {m}; Close; Back; Continue; Loading… | |
| Step 1 | Choose your spots; Tap each one you can do. You can choose more than one.; Picked; You're signed up; Choose at least one spot, then tap Continue.; That's {n} spots, the most at one time. Tap one to remove it first.; A spot you picked is no longer open, so it was removed from your choices.; This job is no longer open. Close this and pick another. | slot, shift |
| Step 2 | Check and sign up; You are signing up to help with:; When; Where; Event; Details; You can cancel a spot yourself until 48 hours before it starts. After that, ask a Coach or Travel Lead.; Sign up to help; Signing up…; Your spots did not save. Try again. If it keeps happening, contact a Coach. | |
| Done | You're signed up; Thank you! You are signed up for this spot. / Thank you! You are signed up for these {n} spots.; You can see your spots, and cancel them, under Your volunteer spots on Home.; Done | |
