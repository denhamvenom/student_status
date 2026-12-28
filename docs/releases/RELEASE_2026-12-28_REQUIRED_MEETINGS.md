# Release 2026-12-28: Required meetings after the fact

**Status: merged and deployed December 28, 2026.** PR [#187](https://github.com/denhamvenom/student_status/pull/187), reviewed commit `d177fa7`, merge `9b6b7a7`. The owner approved the merge and the production deploy together.

## Scope
- A Coach can mark held meetings Required or Not required on the Attendance page, 7 at a time, with Undo. The Coach's assistant can do the same under the key's approval setting.
- A Not required meeting leaves the required total for every student and becomes an Other meeting. Clock times and hours don't change.
- The student record's attendance cards, Team Reports and the CSV now count Required and Other meetings like Home, instead of Tuesdays and Thursdays.
- Backend: no schema change. Added `attendanceOperations.setRequired`; `attendanceOperations.sessions` also returns `required` and `outreach`; none removed.

Rules: [DECISIONS.md](../DECISIONS.md#required-meetings-after-the-fact-december-28-2026).

## Receipt
- Merge time: December 28, 2026, 18:37:30 UTC.
- Deploy: production Convex `amicable-eel-413` from `wt-release` at `9b6b7a7`, 18:38:26 to 18:39:08 UTC, exit 0. The dry run was clean: no index deleted, no schema change. Functions went from 853 to 854.
- Checks after the deploy: `students.team8044.org` and `timeclock.team8044.org` answered 200. By 18:40:58 UTC `students.team8044.org` served the new build (`build.json` id `9636e483a15c` matched the page's `app-build` tag), named the production backend and no development one, and its LiveApp file held the new wording. One read-only VenomTime look-up through a live assistant connection returned the new fields. Nobody's data was changed.

## Validation before the merge
- GitHub check passed.
- Locally: 8,705 of 8,705 tests (the bulk-fee file ran on its own because it times out next to the others), lint, types, build, `check:timeclock` and `check:media`.
- Browser check with made-up data at 320, 390 and 1280 wide.
- Reviews: correctness, ship; security, one Medium fixed and re-checked, ship; wording fixes applied.
- Not tried: marking a real meeting on production, a real phone, Safari.

## Known limits
- Undo stores an explicit mark instead of returning to the day rule.
- Totals say "updating" for a moment after a change.
- A change covers 7 meetings at most.
- An unscheduled subteam meeting on a Required weekday counts as Required for everyone until a Coach marks it Not required.

## Rollback
Revert the merge on main and deploy main again. Stored marks stay and still count on Home, the Attendance page and the attendance spreadsheet, but the student record's attendance cards, Team Reports and the CSV go back to counting Tuesdays and Thursdays without them, and the older version has no way to change a mark.
