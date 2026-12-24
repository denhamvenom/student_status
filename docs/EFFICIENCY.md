# Efficiency score

Owner decisions and Phase 1 status: [DECISIONS.md](DECISIONS.md#efficiency-audit-and-phase-1-december-18-2026). Older, smaller measurements: [USAGE_OPTIMIZATION.md](USAGE_OPTIMIZATION.md).

## What the score is for

A single number per app (Venom Status, VenomTime) to benchmark against: does the team's software get cheaper to run and faster to open, or slowly worse? The owner asked for it on December 18, 2026. It is not a grade on the people. The score only compares one run with another, so keep the rubric fixed (version 1.1) and say so when you change anything. It does not replace the read-cost numbers: past Phase 2 the percentage saturates, so choose database work by documents read per day, not by the percentage.

## Rubric v1.1

App score = 0.40 Database and backend + 0.25 Loading + 0.15 Client runtime + 0.20 Code health. The overall score is the mean of the two apps.

**Database and backend.** Every Convex function that people or timers call, every cron, worker and HTTP route is an item.

- An item scores 1.0 (efficient), 0.5 (at risk: it works today but grows with the season, re-runs on a timer or reads far more than it shows) or 0.0 (inefficient: it throws or silently cuts rows past a cap, or reads everything on every run).
- Each item is Hot (the app opening or a role's Home), Warm (weekly screens, routine staff actions, sign-up buttons) or Cold (rare admin work, background jobs).
- A band's score is the plain mean of its items. Area = 0.50 Hot + 0.30 Warm + 0.20 Cold. An empty band gives its weight to the others in proportion. Why bands: hundreds of Cold items at 1.0 must not hide a few failing Home screens.
- Size assumptions: 60 students, 120 parents, 25 staff, 250 events and meeting occurrences per season, about 7,200 attendance intervals per season, 3 seasons kept.

**Client runtime.** Each screen scores max(0, 1 − 0.25 × violations). A violation is any one of: more than 4 of the screen's own live queries on first render; a chain of dependent queries 2 deep (1 violation) or 3 or more deep (2 violations); any query argument driven by a timer; a list that can pass 100 rows with no paging or window; reading more than 10 times what the screen shows; a timer that re-renders the whole screen faster than every 15 seconds. The app shell is counted once, as its own Hot row. Area = 100 × Σ(weight × score) / Σ weight, with Hot 5, Warm 2, Cold 1.

**Loading.** The mean of the checks that apply:

- L1: Lighthouse mobile performance score, median of 3 runs.
- L2: gzip JavaScript until sign-in works. 600 kB or more scores 0, 150 kB or less scores 100, straight line between.
- L3: gzip JavaScript of the heaviest signed-in home. 1,000 kB or more scores 0, 300 kB or less scores 100.
- L4: share of screens loaded only when opened (not for VenomTime).
- L5: caching and assets checklist of 13 yes/no checks (long-cached hashed files, revalidated HTML, small precache, self-hosted subset font, first render not waiting for the font, images sized for display, small first CSS, no blocking CSS, preload hints, compression, kiosk does not reload); share of applicable checks passed.

**Code health.** The mean of eight checks, each 0 to 100:

- C1 lint and C2 types: 100 when CI is clean.
- C3: share of green runs of the main-branch check over the last 9 runs.
- C4: share of source files of 400 lines or fewer.
- C5: type-safety escapes (`any`, `@ts-ignore` and the like) per 1,000 lines; 100 at 1 or fewer.
- C6: dependencies, 100 − 40 per critical advisory − 20 per high − 5 per low, floor 0. One shared lockfile means both apps get the same number. The owner's `convex` pin is noted, not deducted. Weights inferred from one worked line in the audit (100 − 5×40 − 14×20 − 3×5, floored at 0); moderate advisories are not counted and reachability is ignored. Confirm before relying on a C6 value above 0.
- C7: test files per source file, 100 at a ratio of 0.5 or more.
- C8: dead code, 100 − 2 per confirmed dead file − 0.5 per confirmed dead export.

## Baseline and projection (December 18, 2026)

Baseline measured on origin/main `2adda9e`. The audit changed no code and read no production data.

| After | VS DB | VS Load | VS CR | VS CH | **Venom Status** | VT DB | VT Load | VT CR | VT CH | **VenomTime** | **Overall** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 84.1 | 55.8 | 52.5 | 80.7 | **71.6** | 88.9 | 87.3 | 84.4 | 82.7 | **86.6** | **79.1** |
| Phase 1 | 88.9 | 57.5 | 58.7 | 80.7 | **74.9** | 91.1 | 89.4 | 84.4 | 82.7 | **88.0** | **81.4** |
| Phase 2 | 100 | 57.5 | 76.8 | 80.7 | **82.0** | 97.5 | 89.4 | 100 | 82.7 | **92.9** | **87.5** |
| Phase 3 | 100 | 84.7 | 85.9 | 80.7 | **90.2** | 97.5 | 95.7 | 100 | 82.7 | **94.5** | **92.3** |
| Phase 4 | 100 | 84.7 | 85.9 | 91.8 | **92.4** | 97.5 | 95.7 | 100 | 93.2 | **96.6** | **94.5** |

VS = Venom Status, VT = VenomTime, DB = database and backend, CR = client runtime, CH = code health. Rows after the baseline are projections: they assume each package clears its findings completely. The Phase 3 bundle sizes (about 190 kB sign-in, 380 kB homes) and the Phase 4 dependency score (about 60) are estimates. Phase 2 shows the result after both its parts (the larger items alone give 80.6 and 92.0). Phase 5 adds budget tests and does not change the score.

Phases: 1 lists that will fail or silently cut rows (plus the logo); 2 idle and timer-driven reads; 3 loading; 4 code health; 5 budget tests and a quarterly re-score. P4-1 and P4-2 were pulled forward alongside Phase 1.

Other numbers recorded at the baseline, not part of the percentage: about 450,000 documents read per day by the top 15 consumers (an estimate from a usage model, not production data; D-8 would replace it with real numbers); sign-in JavaScript 222.7 kB gzip; any signed-in home 626.6 kB; VenomTime console 132.9 kB; mobile LCP 3.05 s (Venom Status) and 3.35 s (VenomTime).

## How to re-score

Use a fresh worktree of the commit under test and `bun install --frozen-lockfile`. Keep the sizes above and the usage model, and note any change of tools or numbers.

1. **Database and backend.** List every public function, cron and worker. For each, write a read-cost test like `convex/readCost.test.ts`: fixed synthetic data, `await ctx.meta.getTransactionMetrics()` inside `t.run`, and a check on `documentsRead`. Run it with an early-season and an end-of-season fixture; a flat count between them is the goal. Find callers with `git grep -n "api\.<module>\.<fn>\b" -- src apps/timeclock/src` to decide Hot, Warm or Cold. Read `convex/crons.ts` for the schedule.
2. **Client runtime.** Per screen, count its own live queries, the depth of dependent queries and any timer-driven arguments (`git grep -n -E "useQuery|usePaginatedQuery|useQueries|setInterval|useNow|Date\.now\(\)" -- src apps/timeclock/src`).
3. **Loading.** Build both apps with the placeholder URL (`VITE_CONVEX_URL=https://placeholder.convex.cloud`), read gzip sizes from the Vite output, and run Lighthouse mobile 3 times (unauthenticated) against each production site, taking the median. Check cache headers with `curl -I -H "Accept-Encoding: gzip, br"` on a hashed file.
4. **Code health.** CI results on main for C1 to C3; `bun audit` for C6; `bunx knip --reporter compact` for C8, with each hit confirmed by hand.
5. Score, then record the date, the commit and the deltas next to the table above.

## Checks for problems that come back

Run these before closing a Phase 2 or later pull request, and every quarter. They list places to read, not proven bugs. The patterns are starting points added with this document, not audit output. On the whole tree they match hundreds of lines, so use them on new code: run them on changed lines only.

- **(a) A cap that throws, or cuts rows without saying so.** `git grep -n -E "Too many|take\([A-Z_]+ ?\+ ?1\)|take\([0-9]{3,}\)" -- convex ':!*.test.ts'`. On changed lines only: `git diff -U0 origin/main -- convex | grep -E '^\+.*(Too many|take\([A-Z_]+ ?\+ ?1\)|take\([0-9]{3,}\))'`. Each hit should page, show "Show more" or tell the person the list is cut. A throw above a cap turns growth into an outage.
- **(b) Query arguments that follow the clock.** `git grep -n -E "asOf: ?now|useNow\(|Date\.now\(\)" -- src apps/timeclock/src`. On changed lines only: the same `git diff -U0 origin/main -- src apps/timeclock/src | grep -E '^\+.*(pattern)'` idea. A time in a query argument makes Convex re-run the query every time it changes. Use a Chicago day or a server-given "next change at" time instead.
- **(c) Crons more often than daily.** Each one must stop early, with a cheap read, when nothing changed. Read `convex/crons.ts` and the first lines of each handler.
- **(d) Bundle size budget.** A build check that fails when sign-in JavaScript passes about 200 kB gzip, a role home 400 kB or VenomTime 140 kB. Planned as P5-2; until it exists, compare the Vite output with these numbers by hand.

## Re-score, 2026-12-19 (after Phase 1)

Scored with rubric v1.1, unchanged, on origin/main `eb51acc` (Phase 1 PRs #130 to #138, docs #139, and the state-machine PRs #95 and #96). The working files (scratch read-cost tests, logs, per-finding table) are kept by the lead and are not in Git.

| | Venom Status | VenomTime | Overall |
|---|---:|---:|---:|
| Baseline (2026-12-18) | 71.6 | 86.6 | 79.1 |
| Phase 1 projection | 74.9 | 88.0 | 81.4 |
| **Re-score** | **74.8** | **88.5** | **81.7** |

| Area | VS baseline | VS projection | **VS now** | VT baseline | VT projection | **VT now** |
|---|---:|---:|---:|---:|---:|---:|
| Database and backend | 84.1 | 88.9 | **87.3** | 88.9 | 91.1 | **91.1** |
| Loading | 55.8 | 57.5 | **57.5** | 87.3 | 89.4 | **89.4** |
| Client runtime | 52.5 | 58.7 | **58.7** | 84.4 | 84.4 | **84.4** |
| Code health | 80.7 | 80.7 | **83.4** | 82.7 | 82.7 | **85.5** |

Main differences from the projection:
- **Venom Status database 1.6 lower.** `studentHome.summary` and `app.listEvents` did not get cheaper (the plan scored them as fixed). Home's gain is that it no longer runs a second events read beside the summary (about 311 to 156 documents per re-run at 150 events), and Home now says when it shows only some events. The staff Events list and other `listEvents` callers still read up to 200 events.
- **Code health 2.7 to 2.8 higher.** The main-branch check was green on all of the last 9 runs once the flaky tests were fixed (the plan expected that only in Phase 4). The dependency score stays 0: 0 critical but 8 high advisories remain.
- **Client runtime equals the projection for different reasons:** the staff Events list was not windowed (lower), and Student Home dropped from 5 to 4 own queries (higher).
- **Partly fixed, not fully:** the calendar refresh still has no time horizon on Google requests; Zeffy sync no longer throws past 5,000 payments but still reads every student and downloads every payment twice a day (from the state-machine PR #95).
- **Overall range:** changing any one judgement call (five variants were tried) keeps the overall score between 81.1 and 82.0.

Carried unmeasured: findings whose code did not change keep their baseline score without being re-judged (the Phase 2 and 3 items, most background jobs). `app.studentDashboard` was not measured (it has no caller now), so its estimated daily reads stay an estimate. The 450,000 documents a day figure is still a usage-model estimate, not production data (D-8 would replace it). Lighthouse was not re-run, so the loading score carries the baseline LCP. Measured documents per call used the same synthetic fixtures as the baseline, with the season start set to 2026-09-01 so Home's window sits in a real season.

## Re-score, 2026-12-24 (after Phase 2a)

Scored with rubric v1.1, unchanged, on origin/main `6573bd7` (Phase 2a, its removals #173 and the library update #174). The working files are kept by the lead and are not in Git.

| | Venom Status | VenomTime | Overall |
|---|---:|---:|---:|
| Baseline (2026-12-18) | 71.6 | 86.6 | 79.1 |
| Re-score (2026-12-19) | 74.8 | 88.5 | 81.7 |
| Phase 2a projection | 80.6 | 92.0 | 86.3 |
| **Re-score (2026-12-24)** | **82.3** | **92.5** | **87.4** |

| Area | VS 2026-12-19 | VS projection | **VS now** | VT 2026-12-19 | VT projection | **VT now** |
|---|---:|---:|---:|---:|---:|---:|
| Database and backend | 87.3 | 98.3 | **94.8** | 91.1 | 95.3 | **95.5** |
| Loading | 57.5 | 57.5 | **57.4** | 89.4 | 89.4 | **89.4** |
| Client runtime | 58.7 | 71.7 | **71.7** | 84.4 | 100 | **84.4** |
| Code health | 83.4 | 80.7 | **96.3** | 85.5 | 82.7 | **96.5** |

- **2.5 of the 5.7 points come from the dependency check (C6), which went from 0 to 100** after the library update. The projection kept it at 0. With C6 still at 0 the overall is 84.9, which is 1.4 below the projection. C6 is the least certain part of the total: its weights (40 per critical, 20 per high, 5 per low) were inferred from one worked line in the audit.
- **Database:** the staff Events list reads 123 documents at both 150 and 250 events (synthetic data), and a VenomTime status refresh reads about 65 instead of 154. The Parent and Mentor Home summaries and the spreadsheet update got cheaper but still count as at risk, as does the Student Home summary, so the Venom Status database score is below the projection.
- **Client runtime:** VenomTime did not move because its roster still waits for the console status.
- **Loading:** no Phase 3 work yet. Lighthouse was carried from the baseline.
- **Range:** changing any one judgement call keeps the overall between 86.9 and 88.6. Venom Media is not scored.
- **Next by score:** load each screen only when it is opened (P3-4). **Next by reads:** skip unchanged spreadsheets (P2-4b, parked).
